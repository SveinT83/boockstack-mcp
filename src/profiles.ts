import { randomUUID } from 'node:crypto';
import type { Scope, Access } from './access.js';
import type { Principal } from './auth.js';
import type { Config } from './config.js';
import { AppError } from './errors.js';
import { hash, identityKey, type Store } from './store.js';

export type Profile = {
  id: string;
  label: string;
  mode: 'reader' | 'writer';
  account?: string;
  accountId?: number;
  owner?: string;
  revision: number;
  targets: Scope[];
  ceiling?: Scope[];
  // Only human token registration can authorize access based on native permissions alone.
  nativeRead?: boolean;
  nativeWrite?: boolean;
  expiresOn?: string;
  enabled: boolean;
  members: string[];
};
export function profileIdentity(config: Config, subject: string): Principal {
  return {
    issuer: config.publicOrigin + '/machine-profile',
    subject,
    machine: true,
    scopes: [],
    expiresAt: 0,
  };
}
const key = (id: string) => '@profile/' + id;
export function seedProfiles(store: Store) {
  const reader: Profile = {
    id: 'agent-leser',
    mode: 'reader',
    label: 'Felles håndbøker',
    targets: [],
    enabled: true,
    revision: 1,
    members: [],
  };
  store.db
    .prepare('INSERT OR IGNORE INTO machine_access VALUES (?,?)')
    .run(key(reader.id), JSON.stringify(reader));
}
const osloDate = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Europe/Oslo',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
export function expiredOn(date?: string) {
  return !!date && date <= osloDate.format(new Date());
}
export function catalog(config: Config, store: Store) {
  const rows = store.db
    .prepare("SELECT data FROM machine_access WHERE subject GLOB '@profile/*' ORDER BY subject")
    .all() as { data: string }[];
  return rows.map((row) => {
    const p: Profile = JSON.parse(row.data);
    const connection = store.status(profileIdentity(config, p.id));
    const expired = expiredOn(p.expiresOn);
    return {
      ...p,
      connection,
      expired,
      active:
        !expired &&
        p.enabled &&
        connection.connected &&
        (p.nativeRead || p.nativeWrite
          ? (p.mode === 'reader'
              ? p.nativeRead === true && !p.nativeWrite
              : p.nativeWrite === true && !p.nativeRead) && p.ceiling?.length === 0
          : !!p.targets.length && within(p.targets, p.ceiling ?? [])),
    };
  });
}
export type Catalog = ReturnType<typeof catalog>;
function within(targets: Scope[], ceiling: Scope[]) {
  return targets.every((t) =>
    ceiling.some(
      (s) =>
        s.book === t.book &&
        (s.chapter ? s.chapter === t.chapter : s.page ? s.page === t.page : true),
    ),
  );
}
export const stale = () =>
  new AppError('STALE_GRANT', 'Tildelingen er endret. Last inn på nytt.', 409);
export function saveProfile(store: Store, item: Profile) {
  const {
    id,
    label,
    mode,
    revision,
    targets,
    enabled,
    ceiling,
    nativeRead,
    nativeWrite,
    expiresOn,
    account,
    accountId,
    members,
    owner,
  } = item;
  if (
    (mode === 'writer' &&
      ([...targets, ...(ceiling ?? [])].some((t) => t.page) ||
        members.length > 1 ||
        members.some((s) => s !== owner))) ||
    (nativeRead && mode !== 'reader') ||
    (nativeWrite && mode !== 'writer') ||
    (nativeRead || nativeWrite ? ceiling?.length !== 0 : ceiling && !within(targets, ceiling))
  )
    throw new AppError(
      'PROFILE_LIMIT',
      'Sjekk godkjent område og at hver skriver har egen konto.',
      403,
    );
  const data = JSON.stringify({
    id,
    label,
    mode,
    revision: revision + 1,
    targets,
    enabled,
    ceiling,
    nativeRead,
    nativeWrite,
    expiresOn,
    account,
    accountId,
    members,
    owner,
  });
  const changed =
    revision === 0
      ? store.db.prepare('INSERT OR IGNORE INTO machine_access VALUES (?,?)').run(key(id), data)
      : store.db
          .prepare(
            "UPDATE machine_access SET data=? WHERE subject=? AND json_extract(data,'$.revision')=?",
          )
          .run(data, key(id), revision);
  if (!changed.changes) throw stale();
}

export type Route = {
  id: string;
  label: string;
  expiresOn?: string;
  access: Access;
  mode: Profile['mode'];
  active: boolean;
};
export function routes(profiles: Catalog, subject: string): Route[] {
  return profiles
    .filter(
      (p) =>
        p.members.includes(subject) &&
        (p.mode === 'reader' || (p.owner === subject && p.members.length === 1)),
    )
    .map((p) => ({
      id: p.id,
      label: p.label,
      expiresOn: p.expiresOn,
      mode: p.mode,
      active: p.active,
      access: {
        ...(p.active && p.nativeRead && p.mode === 'reader' && !p.targets.length
          ? { nativeRead: true }
          : {}),
        ...(p.active && p.nativeWrite && p.mode === 'writer' && !p.targets.length
          ? { nativeRead: true, nativeWrite: true }
          : {}),
        read: p.active ? p.targets : [],
        write: p.active && p.mode === 'writer' ? p.targets : [],
      },
    }));
}
export function combined(active: Route[]): Access {
  return {
    ...(active.some((p) => p.access.nativeRead) ? { nativeRead: true } : {}),
    ...(active.some((p) => p.access.nativeWrite) ? { nativeWrite: true } : {}),
    read: active.flatMap((p) => p.access.read),
    write: active.flatMap((p) => p.access.write),
  };
}

export function registryRevision(profiles: Catalog) {
  return hash(JSON.stringify(profiles.map((p) => [p.id, p.revision])));
}
export type Intent = 'machine' | 'assign' | 'register' | 'rotate' | 'remove';
export interface Preview {
  registryRevision?: string;
  profile: string;
  revision: number;
  intent: Intent;
  members: string[];
  added: string[];
  removed: string[];
  affected: string[];
  confirmation: string;
  expires: number;
}
export function preview(
  store: Store,
  actor: Principal,
  p: Pick<Profile, 'id' | 'revision' | 'members'>,
  intent: Intent,
  members: string[],
  registryRevision?: string,
): Preview {
  const delta = {
    profile: p.id,
    registryRevision,
    revision: p.revision,
    intent,
    members,
    added: members.filter((s) => !p.members.includes(s)),
    removed: p.members.filter((s) => !members.includes(s)),
    affected: [...new Set([...p.members, ...members])],
    confirmation: randomUUID(),
    expires: Date.now() + 600000,
  };
  store.db
    .prepare(
      "DELETE FROM machine_access WHERE subject GLOB '@preview/*' AND json_extract(data,'$.expires')<=?",
    )
    .run(Date.now());
  store.db
    .prepare('INSERT INTO machine_access VALUES (?,?)')
    .run(
      '@preview/' + delta.confirmation,
      JSON.stringify({ ...delta, actor: hash(identityKey(actor)) }),
    );
  return delta;
}
export function inspectPreview(store: Store, actor: Principal, confirmation: string): Preview {
  const row = store.db
    .prepare('SELECT data FROM machine_access WHERE subject=?')
    .get('@preview/' + confirmation) as { data: string } | undefined;
  if (!row) throw stale();
  const { actor: owner, ...data } = JSON.parse(row.data);
  if (owner !== hash(identityKey(actor)) || data.expires <= Date.now()) throw stale();
  return data;
}
export function consume(store: Store, actor: Principal, confirmation: string) {
  const plan = inspectPreview(store, actor, confirmation);
  store.db.prepare('DELETE FROM machine_access WHERE subject=?').run('@preview/' + confirmation);
  return plan;
}
