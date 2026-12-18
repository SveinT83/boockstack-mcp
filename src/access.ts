import { importSPKI, jwtVerify } from 'jose';
import { z } from 'zod';
import { type Principal } from './auth.js';
import { BookStack, credentialsSchema } from './bookstack.js';
import { Config, READ_SCOPE, WRITE_SCOPE, readPrivateFile } from './config.js';
import { AppError, Log, publicError } from './errors.js';
import {
  machineIdentity,
  machineSubject,
  MACHINE_PATH,
  machineGrants,
  verifyMachine,
} from './machine.js';
import { hash, identityKey, Store } from './store.js';

const id = z.number().int().positive();
export const scope = z
  .object({ book: id, chapter: id.optional(), page: id.optional() })
  .strict()
  .refine((s) => !(s.chapter && s.page));
export type Scope = z.infer<typeof scope>;
export type Access = { read: Scope[]; write: Scope[] };
const scopes = z.array(scope).max(250);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const agent = z
  .object({
    subject: machineSubject,
    userId: z
      .string()
      .regex(/^pc-td-[a-f0-9-]{36}$/)
      .optional(),
    label: z.string().max(150).optional(),
    initialPin: digest.optional(),
    manager: z.boolean().default(false),
    flexible: z.boolean().default(false),
    nativeFile: z.string().startsWith('/').optional(),
    // Only accounts already in the machine namespace may be adopted.
    legacy: z.boolean().default(false),
    gatewayOnly: z.boolean().default(false),
    areas: z.array(machineSubject).default([]),
    shared: z.boolean().default(true),
    expiresAt: z.iso.datetime(),
  })
  .strict();
const policySchema = z
  .object({
    admins: z.array(z.string().min(1)),
    delegates: z
      .array(
        z
          .object({
            sub: z.string().min(1),
            targets: z.array(machineSubject),
            areas: z.array(machineSubject),
          })
          .strict(),
      )
      .default([]),
    gateway: z
      .object({ issuer: z.string().url(), publicKey: z.string(), serverId: z.uuid() })
      .strict()
      .optional(),
    reader: scopes,
    writers: z.array(
      z
        .object({ area: machineSubject, scope: scopes.refine((a) => a.every((s) => !s.page)) })
        .strict(),
    ),
    agents: z.array(agent),
  })
  .strict()
  .superRefine((p, c) => {
    for (const values of [
      p.agents.map((a) => a.subject),
      p.agents.flatMap((a) => (a.userId ? [a.userId] : [])),
      p.writers.map((w) => w.area),
      [...p.admins, ...p.delegates.map((d) => d.sub)],
    ]) {
      if (new Set(values).size !== values.length)
        c.addIssue({ code: 'custom', message: 'Duplicate identity or area' });
    }
    for (const a of p.agents)
      if ((a.manager && a.shared) || (!a.legacy && !a.userId))
        c.addIssue({ code: 'custom', message: 'Missing gateway identity' });
  });
type Policy = z.infer<typeof policySchema>;
type Agent = z.infer<typeof agent>;
type State = {
  extraRead?: Scope[];
  revision: number;
  revoked: boolean;
  area?: string;
  targets?: Scope[];
  pin?: string;
  legacyDisabled?: boolean;
};
const denied = () => new AppError('MACHINE_DENIED', 'Maskintilgangen er ikke godkjent.', 403);
const login = () =>
  new AppError('MCP_LOGIN_REQUIRED', 'Ugyldig eller utløpt maskinidentitet.', 401);
function policy(config: Config): Policy {
  try {
    return policySchema.parse(JSON.parse(readPrivateFile(config.machinePolicyFile!)));
  } catch {
    throw new AppError('MACHINE_POLICY_UNAVAILABLE', 'Maskinpolicy er utilgjengelig.', 503);
  }
}
function state(store: Store, subject: string): State | undefined {
  const row = store.db.prepare('SELECT data FROM machine_access WHERE subject=?').get(subject) as
    { data: string } | undefined;
  return row && JSON.parse(row.data);
}
function inherited(config: Config, a: Agent): State | undefined {
  if (!a.legacy || !config.machineGrantsFile) return;
  const grants = machineGrants.parse(JSON.parse(readPrivateFile(config.machineGrantsFile)));
  const active = grants.filter(
    (g) => g.subject === a.subject && Date.parse(g.expiresAt) > Date.now(),
  );
  if (active.length)
    return {
      pin: a.initialPin,
      revision: 0,
      revoked: false,
      area: active.some((g) => g.allowWrite) ? a.areas[0] : undefined,
    };
}
function effective(p: Policy, a: Agent, s: State): Access {
  const ceiling =
    a.flexible && s.area
      ? (s.targets ?? [])
      : (p.writers.find((w) => w.area === s.area && a.areas.includes(w.area))?.scope ?? []);
  const write = (s.targets ?? ceiling).filter(
    (t) =>
      ceiling.some((v) => t.book === v.book && (!v.chapter || v.chapter === t.chapter)) && !t.page,
  );
  return {
    read: [...(a.shared ? p.reader : []), ...(a.flexible ? (s.extraRead ?? []) : []), ...write],
    write,
  };
}
export async function authenticateMachine(
  config: Config,
  store: Store,
  token: string,
): Promise<Principal> {
  if (!config.machinePolicyFile) {
    if (state(store, '@managed')) throw login();
    return verifyMachine(config, token);
  }
  const p = resolved(config, store);
  let a: Agent | undefined,
    pin: string | undefined,
    expiresAt: number,
    legacy: Principal | undefined;
  if (token.startsWith('bs_agent_')) {
    legacy = verifyMachine(config, token);
    a = p.agents.find((v) => v.legacy && !v.gatewayOnly && v.subject === legacy!.subject);
    expiresAt = legacy.expiresAt;
  } else {
    if (!p.gateway) throw login();
    try {
      const { payload } = await jwtVerify(token, await importSPKI(p.gateway.publicKey, 'EdDSA'), {
        algorithms: ['EdDSA'],
        typ: 'bookstack-machine+jwt',
        issuer: p.gateway.issuer,
        audience: config.publicOrigin + MACHINE_PATH,
        requiredClaims: ['exp', 'iat', 'sub', 'jti'],
        maxTokenAge: 45,
      });
      if (
        payload.aud !== config.publicOrigin + MACHINE_PATH ||
        payload.server !== p.gateway.serverId ||
        payload.exp! - payload.iat! > 45
      )
        throw login();
      a = p.agents.find((v) => v.userId === payload.sub);
      pin = digest.parse(payload.key_hash);
      expiresAt = payload.exp!;
    } catch {
      throw login();
    }
  }
  if (!a || Date.parse(a.expiresAt) <= Date.now()) throw login();
  const s = state(store, a.subject) ?? inherited(config, a);
  // A new, verified worker may discover tools before a native token is staged.
  // Never treat a revoked or expired grant as a pending enrollment.
  if (!s && !legacy && !a.legacy && !a.manager && pin && a.initialPin === pin) {
    return {
      ...machineIdentity(config, a.subject),
      machine: true,
      pending: true,
      access: { read: [], write: [] },
      expiresAt,
      scopes: [READ_SCOPE],
    };
  }
  if (a.legacy && !s?.legacyDisabled && !inherited(config, a)) throw login();
  if (!s || s.revoked || (legacy ? s.legacyDisabled : !pin || s.pin !== pin)) throw login();
  const access = effective(p, a, s);
  if (a.legacy && !s.legacyDisabled && !inherited(config, a)?.area) access.write = [];
  if (legacy && !legacy.scopes.includes(WRITE_SCOPE)) access.write = [];
  return {
    ...machineIdentity(config, a.subject),
    machine: true,
    manager: !legacy && a.manager,
    access,
    expiresAt: Math.min(expiresAt, Date.parse(a.expiresAt) / 1000),
    scopes:
      access.write.length || (!legacy && a.manager) ? [READ_SCOPE, WRITE_SCOPE] : [READ_SCOPE],
  };
}

export function initializePolicy(config: Config, store: Store) {
  if (!config.machinePolicyFile) return;
  policy(config);
  store.db.prepare("INSERT OR IGNORE INTO machine_access VALUES ('@managed','{}')").run();
}
function resolved(config: Config, store: Store) {
  const p = policy(config);
  const shared = state(store, '@reader');
  if (shared) p.reader = shared.targets ?? [];
  return p;
}
export function registerPerson(config: Config, store: Store, person: Principal) {
  if (!config.machinePolicyFile || person.machine || person.issuer !== config.issuer) return;
  store.db
    .prepare(
      'INSERT INTO people(identity,label) VALUES (?,?) ON CONFLICT(identity) DO UPDATE SET label=excluded.label',
    )
    .run(identityKey(person), person.label ?? person.subject);
}
function humanAdmin(config: Config, p: Policy, store: Store, actor: Principal) {
  return (
    !actor.machine &&
    actor.issuer === config.issuer &&
    (p.admins.includes(actor.subject) ||
      !!store.db
        .prepare('SELECT 1 FROM people WHERE identity=? AND admin=1')
        .get(identityKey(actor)))
  );
}
export function people(config: Config, store: Store, actor: Principal) {
  const { p } = authority(config, store, actor);
  if (!humanAdmin(config, p, store, actor)) throw denied();
  const rows = store.db.prepare('SELECT identity,label,admin FROM people').all() as {
    identity: string;
    label: string;
    admin: number;
  }[];
  return rows.flatMap((r) => {
    const [issuer, subject] = JSON.parse(r.identity);
    return issuer === config.issuer
      ? [
          {
            subject,
            label: r.label,
            admin: !!r.admin || p.admins.includes(subject),
            fixed: p.admins.includes(subject) || actor.subject === subject,
          },
        ]
      : [];
  });
}
export function setAdmin(
  config: Config,
  store: Store,
  actor: Principal,
  sub: string,
  enabled: boolean,
  log: Log,
  correlationId: string,
) {
  if (!people(config, store, actor).some((r) => r.subject === sub && !r.fixed)) throw denied();
  store.db
    .prepare('UPDATE people SET admin=? WHERE identity=?')
    .run(Number(enabled), identityKey({ issuer: config.issuer, subject: sub }));
  log({
    event: 'admin_changed',
    actor: hash(identityKey(actor)).slice(0, 16),
    target: hash(identityKey({ issuer: config.issuer, subject: sub })).slice(0, 16),
    enabled,
    correlationId,
  });
}
function authority(config: Config, store: Store, actor: Principal) {
  if (!config.machinePolicyFile || actor.expiresAt * 1000 <= Date.now()) throw denied();
  const p = resolved(config, store);
  if (actor.machine) {
    const manager = p.agents.find((a) => a.manager && a.subject === actor.subject);
    if (
      !actor.manager ||
      actor.issuer !== config.publicOrigin + MACHINE_PATH ||
      !manager ||
      state(store, manager.subject)?.revoked
    )
      throw denied();
    return {
      p,
      delegate: {
        sub: actor.subject,
        targets: p.agents.filter((a) => !a.manager && !a.legacy).map((a) => a.subject),
        areas: p.writers.map((w) => w.area),
        provision: true,
      },
    };
  }
  if (actor.issuer !== config.issuer) throw denied();
  const delegate = p.delegates.find((d) => d.sub === actor.subject);
  if (!delegate && !humanAdmin(config, p, store, actor)) throw denied();
  return { p, delegate };
}
export function canManage(config: Config, store: Store, actor: Principal) {
  try {
    authority(config, store, actor);
    return true;
  } catch {
    return false;
  }
}
const change = { subject: machineSubject, revision: z.number().int().nonnegative() };
export const commandSchema = z
  .object({
    action: z.enum(['list', 'bind', 'assign', 'rotate', 'revoke', 'reader', 'refresh']),
    subject: change.subject.optional(),
    revision: change.revision.optional(),
    area: machineSubject.optional(),
    targets: scopes.optional(),
    keyHash: digest.optional(),
    read: scopes.optional(),
  })
  .strict();
type Command = z.infer<typeof commandSchema>;

export async function manage(
  config: Config,
  store: Store,
  upstream: BookStack,
  actor: Principal,
  input: unknown,
  log: Log,
  correlationId: string,
) {
  const parsed = commandSchema.safeParse(input);
  if (!parsed.success) throw new AppError('INVALID_GRANT', 'Ugyldig tildeling.', 400);
  const cmd: Command = parsed.data;
  const audit = {
    event: 'machine_access',
    actor: hash(identityKey(actor)).slice(0, 16),
    action: cmd.action,
    agent: cmd.subject,
    correlationId,
  };
  try {
    const { p, delegate } = authority(config, store, actor);
    const provision = !delegate || 'provision' in delegate;
    const sharedRevision = state(store, '@reader')?.revision ?? 0;
    const visible = p.agents.filter(
      (a) =>
        a.subject !== actor.subject &&
        a.userId !== actor.subject &&
        (!delegate || delegate.targets.includes(a.subject)),
    );
    function describe(a: Agent) {
      const s = state(store, a.subject) ?? inherited(config, a);
      const connection = store.status({
        ...machineIdentity(config, a.subject),
        machine: true,
        scopes: [],
        expiresAt: 0,
      });
      const active =
        !!s &&
        (!a.legacy || s.legacyDisabled || !!inherited(config, a)) &&
        !s.revoked &&
        Date.parse(a.expiresAt) > Date.now() &&
        connection.connected &&
        (!!s.pin || (!s.legacyDisabled && !!inherited(config, a)));
      return {
        subject: a.subject,
        label: a.label,
        flexible: a.flexible,
        extraRead: s?.extraRead,
        manager: a.manager,
        userId: a.userId,
        revision: s?.revision ?? 0,
        active,
        expiresAt: a.expiresAt,
        role: s?.area ?? 'reader',
        revoked: s?.revoked ?? false,
        connection,
        staged: store.status(vaultIdentity(config, a.subject)).connected,
        nativeSource: a.nativeFile ? 'file' : a.legacy ? 'existing' : 'vault',
        gatewayBound: !!s?.pin,
        legacy: a.legacy && !a.gatewayOnly && !s?.legacyDisabled,
        effective: active ? effective(p, a, s!) : { read: [], write: [] },
        allowed: p.writers.filter(
          (w) => a.areas.includes(w.area) && (!delegate || delegate.areas.includes(w.area)),
        ),
        shared: a.shared ? p.reader : [],
      };
    }
    if (cmd.action === 'list') {
      log({ ...audit, result: 'ok' });
      return {
        delegated: !!delegate,
        provision,
        sharedRevision,
        reader: p.reader,
        agents: visible.filter((a) => !cmd.subject || cmd.subject === a.subject).map(describe),
      };
    }
    if (cmd.action === 'reader') {
      if (
        !provision ||
        cmd.revision !== sharedRevision ||
        !cmd.targets ||
        cmd.subject ||
        cmd.area ||
        cmd.keyHash ||
        cmd.read
      )
        throw denied();
      store.db
        .prepare('INSERT OR REPLACE INTO machine_access(subject,data) VALUES (?,?)')
        .run('@reader', JSON.stringify({ targets: cmd.targets, revision: sharedRevision + 1 }));
      log({ ...audit, result: 'ok', targets: cmd.targets });
      return {
        delegated: !!delegate,
        provision,
        sharedRevision: sharedRevision + 1,
        reader: cmd.targets,
        agents: [],
      };
    }
    const a = visible.find((v) => v.subject === cmd.subject);
    if (!a || cmd.revision === undefined || (a.manager && cmd.action === 'assign' && a.flexible))
      throw denied();
    const current = state(store, a.subject) ?? inherited(config, a);
    if (cmd.revision !== (current?.revision ?? 0))
      throw new AppError('STALE_GRANT', 'Tildelingen er endret. Last inn på nytt.', 409);
    if (
      !provision &&
      delegate &&
      (cmd.action !== 'assign' ||
        !current ||
        current.revoked ||
        (current.area && !delegate.areas.includes(current.area)))
    )
      throw denied();
    if (cmd.action !== 'assign' && (cmd.area || cmd.targets || cmd.read)) throw denied();
    if (cmd.action !== 'rotate' && cmd.action !== 'bind' && cmd.keyHash) throw denied();
    if (cmd.action !== 'bind' && (!current || current.revoked)) throw denied();
    const next: State = {
      ...current,
      revision: cmd.revision + 1,
      revoked: cmd.action === 'revoke',
    };
    if (cmd.action === 'assign') {
      if (a.flexible && provision) {
        if (cmd.area && (!cmd.targets?.length || cmd.area === 'reader')) throw denied();
        next.extraRead = cmd.read;
      } else if (
        cmd.read ||
        (cmd.area &&
          (!a.areas.includes(cmd.area) ||
            !p.writers.some((w) => w.area === cmd.area) ||
            (delegate && !delegate.areas.includes(cmd.area))))
      )
        throw denied();
      next.area = cmd.area;
      next.targets = cmd.targets;
      if (
        cmd.targets &&
        (!cmd.area ||
          !cmd.targets.length ||
          effective(p, a, next).write.length !== cmd.targets.length)
      )
        throw denied();
    }
    let native: import('./store.js').Credentials | undefined, version: string | undefined;
    if (cmd.action === 'bind' || cmd.action === 'rotate' || cmd.action === 'refresh') {
      if (cmd.action === 'bind' && current && !current.revoked) throw denied();
      if (Date.parse(a.expiresAt) <= Date.now()) throw denied();
      if (cmd.action !== 'refresh') {
        const pin = cmd.keyHash ?? (cmd.action === 'bind' && !current ? a.initialPin : undefined);
        if (!a.userId || !pin || pin === current?.pin) throw denied();
        next.pin = pin;
        next.legacyDisabled = true;
      }
      if (cmd.action === 'bind') {
        delete next.area;
        delete next.targets;
        delete next.extraRead;
      }
      if (a.nativeFile) {
        try {
          native = credentialsSchema.parse(JSON.parse(readPrivateFile(a.nativeFile)));
        } catch {
          throw new AppError(
            'NATIVE_TOKEN_REQUIRED',
            'Opprett token i BookStack og legg det i godkjent hemmelighetslager.',
            409,
          );
        }
      } else {
        if (!a.legacy) {
          const identity = vaultIdentity(config, a.subject);
          if (!store.status(identity).connected)
            throw new AppError(
              'NATIVE_TOKEN_REQUIRED',
              'Legg et eget maskintoken i hemmelighetslageret først.',
              409,
            );
          native = store.get(identity);
        } else {
          if (cmd.action === 'refresh') throw denied();
          native = store.get({
            ...machineIdentity(config, a.subject),
            machine: true,
            expiresAt: 0,
            scopes: [],
          });
        }
      }
      version = await upstream.validate(native);
      if (JSON.stringify(authority(config, store, actor).p) !== JSON.stringify(p)) throw denied();
    }
    store.db
      .transaction(() => {
        if ((state(store, a.subject)?.revision ?? 0) !== cmd.revision)
          throw new AppError('STALE_GRANT', 'Tildelingen er endret.', 409);
        if (native && version) {
          if (!a.legacy)
            store.assertDedicated(
              config.issuer,
              config.publicOrigin + MACHINE_PATH,
              a.subject,
              native.tokenId,
            );
          store.save(machineIdentity(config, a.subject), native, version);
        }
        store.db
          .prepare('INSERT OR REPLACE INTO machine_access(subject,data) VALUES (?,?)')
          .run(a.subject, JSON.stringify(next));
      })
      .immediate();
    log({
      ...audit,
      result: 'ok',
      revision: next.revision,
      area: next.area,
      targets: next.targets,
    });
    return {
      delegated: !!delegate,
      provision,
      sharedRevision,
      reader: p.reader,
      agents: [describe(a)],
    };
  } catch (error) {
    log({ ...audit, result: publicError(error).code });
    throw error;
  }
}

// Only a human administrator may stage a dedicated account through the vault form.
// This identity is never consulted on a document request.
function vaultIdentity(config: Config, subject: string): Principal {
  return {
    ...machineIdentity(config, subject),
    issuer: config.publicOrigin + '/machine-vault',
    machine: true,
    scopes: [],
    expiresAt: 0,
  };
}
export async function stageNative(
  config: Config,
  store: Store,
  upstream: BookStack,
  actor: Principal,
  subject: string,
  input: unknown,
  log: Log,
  correlationId: string,
) {
  const { p, delegate } = authority(config, store, actor);
  const a = p.agents.find((v) => v.subject === subject);
  if (delegate || actor.machine || !a || a.legacy || a.nativeFile) throw denied();
  const result = credentialsSchema.safeParse(input);
  if (!result.success) throw new AppError('INVALID_TOKEN', 'Ugyldig tokenformat.', 400);
  const version = await upstream.validate(result.data);
  if (authority(config, store, actor).delegate) throw denied();
  const target = vaultIdentity(config, subject);
  store.assertDedicated(
    config.issuer,
    config.publicOrigin + MACHINE_PATH,
    subject,
    result.data.tokenId,
  );
  store.save(target, result.data, version);
  log({
    event: 'native_staged',
    agent: subject,
    actor: hash(identityKey(actor)).slice(0, 16),
    correlationId,
  });
}
