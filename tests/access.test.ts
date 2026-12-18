import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPair, exportSPKI, SignJWT } from 'jose';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID, randomBytes } from 'node:crypto';
import { config, fixture, token, alice, bob, bobKey, aliceKey } from './helpers.js';
import { hash } from '../src/store.js';
import { machineIdentity, MACHINE_PATH } from '../src/machine.js';
import { registerPerson } from '../src/access.js';

function decode(res: any) {
  const body = res.body?.result
    ? res.body
    : JSON.parse(
        res.text
          .split('\n')
          .find((s: string) => s.startsWith('data: '))
          .slice(6),
      );
  return JSON.parse(body.result.content[0].text);
}
async function accessSetup(t: any, gatewayOnly = false, multiple = false) {
  const dir = mkdtempSync(join(tmpdir(), 'machine-test-'));
  const machinePolicyFile = join(dir, 'policy'),
    machineGrantsFile = join(dir, 'grants');
  const { publicKey, privateKey } = await generateKeyPair('EdDSA', { extractable: true });
  const gateway = {
    issuer: 'https://gateway.example.org',
    publicKey: await exportSPKI(publicKey),
    serverId: randomUUID(),
  };
  const userId = 'pc-td-' + randomUUID(),
    managerId = 'pc-td-' + randomUUID(),
    pin = hash('virtual'),
    expiresAt = new Date(Date.now() + 600000).toISOString();
  const subject = 'agent',
    old = 'bs_agent_' + randomBytes(32).toString('base64url');
  const others = ['second', 'third'].map((subject) => ({
    subject,
    userId: 'pc-td-' + randomUUID(),
    flexible: true,
    initialPin: hash(subject),
    expiresAt,
  }));
  const p = {
    admins: ['alice'],
    gateway,
    agents: [
      ...(multiple ? others : []),
      { subject, userId, flexible: true, initialPin: pin, expiresAt },
      {
        subject: 'ceo',
        userId: managerId,
        initialPin: hash('ceo'),
        manager: true,
        shared: false,
        legacy: true,
        gatewayOnly,
        expiresAt,
        areas: ['historical'],
      },
    ],
    reader: [{ book: 1029, page: 1030 }],
    writers: [{ area: 'historical', scope: [{ book: 90 }] }],
  };
  writeFileSync(machinePolicyFile, JSON.stringify(p), { mode: 0o600 });
  writeFileSync(
    machineGrantsFile,
    JSON.stringify([{ subject: 'ceo', tokenSha256: hash(old), expiresAt, allowWrite: true }]),
    { mode: 0o600 },
  );
  const calls: string[] = [];
  const actors: string[] = [];
  let rejectWrites = false;
  const pages = [
    { id: 1030, book_id: 1029, chapter_id: 0, markdown: 'A', html: 'do not leak rendered include' },
    { id: 1031, book_id: 1029, chapter_id: 0, name: 'hidden' },
    { id: 22, book_id: 3, chapter_id: 7, markdown: 'draft' },
    { id: 23, book_id: 4, chapter_id: 8, name: 'hidden' },
    { id: 24, book_id: 3, chapter_id: 8, name: 'hidden' },
  ];
  const f = fixture(
    async (url, init) => {
      const path = new URL(String(url)).pathname.replace('/api/', '');
      calls.push(init!.method + ' ' + path);
      const auth = new Headers(init?.headers).get('authorization');
      actors.push(auth?.split(':')[0] ?? '');
      if (rejectWrites && init?.method === 'PUT') return Response.json({}, { status: 403 });
      if (path === 'system') return Response.json({ version: 'v26.09.2' });
      if (path === 'pages/902')
        return Response.json({ id: 902, book_id: 90, chapter_id: 0, markdown: 'legacy' });
      if (path === 'chapters/7') return Response.json({ id: 7, book_id: 3 });
      if (path === 'chapters/8') return Response.json({ id: 8, book_id: 4 });
      if (path === 'pages' && init?.method === 'POST') return Response.json(pages[2]);
      if (path === 'pages' || path === 'search')
        return Response.json({
          total: 99,
          data: pages.map((x) => ({
            ...x,
            type: 'page',
            chapter_id: path === 'search' ? undefined : x.chapter_id,
            preview_html: 'hidden',
          })),
        });
      if (path === 'pages/99') return Response.json({}, { status: 403 });
      return Response.json(pages.find((x) => path === 'pages/' + x.id) ?? {});
    },
    { ...config, machinePolicyFile, machineGrantsFile },
  );
  f.store.save(alice, aliceKey, 'v26.09.2');
  t.after(async () => {
    await f.close();
    rmSync(dir, { recursive: true });
  });
  const jwt = (sub = userId, key_hash = pin, claims = {}) =>
    new SignJWT({ server: gateway.serverId, key_hash, ...claims })
      .setProtectedHeader({ alg: 'EdDSA', typ: 'bookstack-machine+jwt' })
      .setSubject(sub)
      .setIssuer(gateway.issuer)
      .setAudience(config.publicOrigin + MACHINE_PATH)
      .setJti(randomUUID())
      .setIssuedAt()
      .setExpirationTime('30s')
      .sign(privateKey);
  const machine = async (name: string, args: any, bearer?: string) =>
    f
      .http()
      .post(MACHINE_PATH)
      .set('Host', f.host)
      .set('Accept', 'application/json, text/event-stream')
      .set('MCP-Protocol-Version', '2025-11-25')
      .set('Authorization', 'Bearer ' + (bearer ?? (await jwt())))
      .send({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'bookstack_' + name, arguments: args },
      });
  const api = async (cmd: any, user = 'alice') =>
    f
      .http()
      .post('/api/machines')
      .set('Host', f.host)
      .set('Authorization', 'Bearer ' + (await token(user)))
      .send(cmd);
  const { session, csrf, setup } = await f.login();
  const post = (path: string, params: any) =>
    f
      .http()
      .post('/setup/' + path)
      .set('Host', f.host)
      .set('Cookie', session)
      .set('Origin', config.publicOrigin)
      .type('form')
      .send({ csrf, ...params });
  const stage = () => post('machine-token', { subject, ...bobKey, dedicated: 'yes' });
  return {
    f,
    calls,
    others,
    actors,
    refuseWrites: () => {
      rejectWrites = true;
    },
    api,
    machine,
    jwt,
    userId,
    pin,
    managerId,
    subject,
    old,
    post,
    stage,
    session,
    setup,
  };
}
test('TRN-3: actual MCP transport with signed fixture, isolated native mock and immediate revocation', async (t) => {
  const { f, calls, api, machine, jwt, userId, pin, subject, stage } = await accessSetup(t);
  const bind = { action: 'bind', subject, revision: 0 };
  assert.equal((await api(bind)).status, 409);
  assert.equal((await stage()).status, 303);
  assert.equal((await api(bind)).body.agents[0].role, 'reader');
  assert.equal((await api(bind)).status, 409);
  const read = (id: number, key?: string) => machine('read', { kind: 'pages', id }, key);
  const signed = await jwt();
  assert.equal(decode(await read(1030, signed)).data.markdown, 'A');
  assert.equal(decode(await read(1031)).code, 'DOCUMENT_DENIED');
  assert.equal(decode(await read(99)).code, 'BOOKSTACK_PERMISSION_DENIED');
  for (const key of [
    await jwt(userId, hash('wrong')),
    await jwt('pc-td-' + randomUUID()),
    await jwt(userId, pin, { server: randomUUID() }),
    await token(),
  ])
    assert.equal((await read(1030, key)).status, 401);
  const create = {
    parent: { kind: 'chapter', id: 7 },
    format: 'markdown',
    content: 'test',
    name: 'synthetic',
  };
  assert.equal((await machine('create_page', create)).status, 403);
  const grant = {
    subject,
    revision: 1,
    action: 'assign',
    area: 'ops',
    targets: [{ book: 3, chapter: 7 }],
  };
  assert.equal((await api({ ...grant, targets: [{ book: 3, page: 22 }] })).status, 403);
  assert.equal((await api(grant)).status, 200);
  assert.equal(decode(await machine('create_page', create)).data.id, 22);
  assert.equal(decode(await machine('update_page', { id: 22, name: 'changed' })).data.id, 22);
  for (const id of [23, 24]) {
    assert.equal(decode(await read(id)).code, 'DOCUMENT_DENIED');
    assert.equal(decode(await machine('update_page', { id, name: 'no' })).code, 'DOCUMENT_DENIED');
  }
  assert.equal(
    decode(await machine('create_page', { ...create, parent: { kind: 'chapter', id: 8 } })).code,
    'DOCUMENT_DENIED',
  );
  assert.deepEqual(
    calls.filter((x) => /^(PUT|POST)/.test(x)),
    ['POST pages', 'PUT pages/22'],
  );
  for (const r of [
    await machine('browse', { kind: 'pages' }),
    await machine('search', { query: 'test' }),
  ]) {
    assert.deepEqual(
      decode(r).data.data.map((x: any) => x.id),
      [1030, 22],
    );
    assert(!r.text.includes('hidden'));
    assert(!r.text.includes('total'));
  }
  const next = hash('next');
  assert.equal((await api({ subject, action: 'rotate', revision: 2, keyHash: next })).status, 200);
  assert.equal((await read(1030, signed)).status, 401);
  const rotated = await jwt(userId, next);
  assert.equal(decode(await read(1030, rotated)).data.id, 1030);
  const revoke = await f.call(
    'bookstack_machine_manage',
    { action: 'revoke', subject, revision: 3 },
    await token(),
  );
  assert.equal(decode(revoke).data.agents[0].active, false);
  const before = calls.length;
  assert.equal((await read(1030, rotated)).status, 401);
  assert.equal(calls.length, before);
  for (const secret of [pin, bobKey.tokenSecret, next, signed])
    assert(!JSON.stringify([f.records, (await api({ action: 'list' })).body]).includes(secret));
  assert(
    f.records.some(
      (r) => r.agent === subject && r.document === 23 && r.result === 'DOCUMENT_DENIED',
    ),
  );
});
test('administrator enrollment is web-only, CSRF protected and rechecked on every call', async (t) => {
  const { api, f, post, session, setup, subject } = await accessSetup(t);
  registerPerson(config, f.store, bob);
  const list = { action: 'list' };
  assert.match(setup.text, /setup\/machines/);
  assert.equal((await api(list, 'bob')).status, 403);
  assert.equal((await post('admin', { subject: 'bob', admin: 'yes', csrf: 'bad' })).status, 403);
  const admin = (enabled: boolean) =>
    post('admin', { subject: 'bob', admin: enabled ? 'yes' : '' });
  assert.equal((await admin(true)).status, 403);
  registerPerson({ ...config, machinePolicyFile: 'configured' }, f.store, bob);
  assert.equal((await admin(true)).status, 303);
  assert.equal((await api(list, 'bob')).status, 200);
  assert.equal((await admin(false)).status, 303);
  assert.equal((await api(list, 'bob')).status, 403);
  assert.equal(
    (await post('machine-token', { subject, ...aliceKey, dedicated: 'yes' })).status,
    409,
  );
  assert.equal(
    (await post('machines', { action: 'reader', revision: 0, targets: '2/3, 1029#1030' })).status,
    303,
  );
  assert.deepEqual((await api(list)).body.reader, [
    { book: 2, chapter: 3 },
    { book: 1029, page: 1030 },
  ]);
  const screen = await f.http().get('/setup/machines').set('Host', f.host).set('Cookie', session);
  assert.match(screen.text, /Administratorer via Keycloak/);
  assert(!screen.text.includes(aliceKey.tokenSecret));
});
test('legacy credentials stay separate; signed manager may bind others but cannot grant itself or create admins', async (t) => {
  const { api, f, machine, managerId, old, jwt, subject, stage } = await accessSetup(t);
  const key = await jwt(managerId, hash('ceo'));
  assert.equal(decode(await machine('connection_status', {}, old)).data.connected, false);
  f.store.save(
    machineIdentity(config, 'ceo'),
    { tokenId: 'Dedicated123', tokenSecret: 'MachineOnly123' },
    'v26.09.2',
  );
  assert.equal(decode(await machine('connection_status', {}, old)).data.connected, true);
  assert.equal(decode(await machine('machine_list', {}, key)).data.agents.length, 1);
  assert.equal(
    decode(await machine('machine_manage', { subject: 'ceo', action: 'revoke', revision: 0 }, key))
      .code,
    'MACHINE_DENIED',
  );
  assert.equal((await api({ action: 'admin', subject })).status, 400);
  await stage();
  assert.equal(
    decode(await machine('machine_manage', { subject, action: 'bind', revision: 0 }, key)).data
      .agents[0].active,
    true,
  );
  assert.equal((await api({ action: 'revoke', subject: 'ceo', revision: 0 })).status, 200);
  for (const k of [old, key]) assert.equal((await machine('connection_status', {}, k)).status, 401);
});
test('gateway-only migration retains the native binding, rejects shared bearer and denies pending worker content', async (t) => {
  const { machine, old, jwt, managerId, calls, f } = await accessSetup(t, true);
  f.store.save(machineIdentity(config, 'ceo'), bobKey, 'v26.09.2');
  assert.equal((await machine('connection_status', {}, old)).status, 401);
  const key = await jwt(managerId, hash('ceo'));
  assert.equal(decode(await machine('connection_status', {}, key)).data.connected, true);
  assert.equal(decode(await machine('connection_status', {})).data.pending, true);
  assert.equal(decode(await machine('read', { kind: 'pages', id: 1030 })).code, 'MACHINE_UNBOUND');
  assert.deepEqual(calls, []);
});

const writerKey = { tokenId: 'WriterMockId123', tokenSecret: 'MockWriterSecret123' };
const reader = 'agent-leser',
  writer = 'agent-web';
const confirmation = (html: string) => html.match(/name="confirmation" value="([^"]+)"/)?.[1];
test('registry: three independent machines, bulk preview, shared read, immediate removal, rotation and legacy CEO', async (t) => {
  const { api, machine, others, post, jwt, subject, session, f, actors, calls, managerId } =
    await accessSetup(t, true, true);
  const manager = await jwt(managerId, hash('ceo'));
  const second = await jwt(others[0]!.userId, hash('second')),
    third = await jwt(others[1]!.userId, hash('third'));
  const first = await jwt();
  const read = async (key: string, id = 1030) =>
    decode(await machine('read', { kind: 'pages', id }, key));
  const screen = async () =>
    (await f.http().get('/setup/machines').set('Host', f.host).set('Cookie', session)).text;
  f.store.save(machineIdentity(config, 'ceo'), writerKey, 'v26.09.2');
  assert.match(await screen(), /Nøkkelregister/);
  const register = { action: 'key_preview', profile: reader, intent: 'register', revision: 1 };
  assert.equal((await api(register, 'bob')).status, 403);
  const page = await post('machines', register);
  assert.match(page.text, /Registrer token/);
  const save = {
    confirmation: confirmation(page.text),
    account: 'Felles',
    accountId: 10,
    dedicated: 'yes',
    ceiling: '1029#1030',
    ...bobKey,
  };
  assert.equal((await post('profile-token', { ...save, csrf: 'bad' })).status, 403);
  for (const key of [aliceKey, writerKey])
    assert.equal((await post('profile-token', { ...save, ...key })).status, 409);
  assert.equal((await post('profile-token', save)).status, 303);
  assert.throws(() => f.store.save(bob, bobKey, 'v26.09.2'));
  assert.equal(
    (
      await post('machines', {
        action: 'profile',
        profile: reader,
        label: 'Håndbøker',
        enabled: 'yes',
        targets: '1029#1030',
        revision: 2,
      })
    ).status,
    303,
  );
  const assign = {
    action: 'key_preview',
    profile: reader,
    intent: 'assign',
    members: [subject, 'second'],
    revision: 3,
  };
  const preview = await post('machines', assign);
  assert.match(preview.text, /Legges til/);
  assert.match(preview.text, /second/);
  assert.equal((await read(first)).code, 'MACHINE_UNBOUND');
  const apply = { action: 'key_apply', confirmation: confirmation(preview.text) };
  assert.equal(decode(await machine('machine_manage', apply, manager)).code, 'STALE_GRANT');
  assert.equal((await post('machines', apply)).status, 303);
  assert.equal((await api(apply)).status, 409);
  for (const signed of [first, second]) {
    assert.equal((await read(signed)).data.markdown, 'A');
    assert.equal(actors.at(-1), 'Token ' + bobKey.tokenId);
    assert.equal((await read(signed, 1031)).code, 'DOCUMENT_DENIED');
    assert.equal((await machine('update_page', { id: 1030, name: 'no' }, signed)).status, 403);
  }
  const before = calls.length;
  assert.equal((await read(third)).code, 'MACHINE_UNBOUND');
  assert.equal(calls.length, before);
  const rotation = { ...register, revision: 4, intent: 'rotate' };
  const rotate = (await api(rotation)).body.preview;
  assert.deepEqual(rotate.affected, [subject, 'second']);
  const newKey = { tokenId: 'NewSharedId123', tokenSecret: 'OtherMockSecret123' };
  const replace = {
    action: 'key_save',
    confirmation: rotate.confirmation,
    account: 'Felles',
    accountId: 10,
    ceiling: [{ book: 1029, page: 1030 }],
    dedicated: true,
    credential: newKey,
  };
  assert.equal((await api(replace)).status, 200);
  assert.equal((await read(first)).data.markdown, 'A');
  assert.equal(actors.at(-1), 'Token ' + newKey.tokenId);
  const drop = (await api({ ...assign, revision: 5, members: ['second'] })).body.preview;
  assert.deepEqual(drop.removed, [subject]);
  const stale = (await api({ ...rotation, revision: 5, intent: 'remove' })).body.preview;
  assert.equal((await api({ ...apply, confirmation: drop.confirmation })).status, 200);
  assert.equal((await api({ ...apply, confirmation: stale.confirmation })).status, 409);
  assert.equal((await read(first)).code, 'MACHINE_UNBOUND');
  assert.equal((await read(second)).data.markdown, 'A');
  const remove = await post('machines', { ...rotation, revision: 6, intent: 'remove' });
  assert.match(remove.text, /Berørte maskiner/);
  assert.match(remove.text, /second/);
  assert.equal(
    (await post('machines', { ...apply, confirmation: confirmation(remove.text) })).status,
    303,
  );
  assert.equal((await read(second)).code, 'MACHINE_UNBOUND');
  assert.equal(decode(await machine('connection_status', {}, manager)).data.connected, true);
  assert.equal((await read(manager)).code, 'DOCUMENT_DENIED');
  assert.equal((await read(manager, 902)).data.markdown, 'legacy');
  assert.equal(actors.at(-1), 'Token ' + writerKey.tokenId);
  const output = JSON.stringify([
    await screen(),
    f.records,
    (await api({ action: 'list' })).body,
    f.store.db.prepare('SELECT * FROM credentials').all(),
  ]);
  for (const k of [writerKey, bobKey, newKey])
    for (const value of Object.values(k)) assert(!output.includes(value));
});
test('registry: signed CEO and personal admin, exclusive writer, no cross-key fallback, scoped writes and revocation', async (t) => {
  const { api, machine, subject, managerId, jwt, calls, actors, f, refuseWrites } =
    await accessSetup(t, true, true);
  const manager = await jwt(managerId, hash('ceo'));
  const ceo = async (args: any) => decode(await machine('machine_manage', args, manager));
  const add = {
    action: 'profile',
    mode: 'writer',
    profile: writer,
    revision: 0,
    label: 'Web',
    targets: [{ book: 3, chapter: 7 }],
  };
  assert.equal((await ceo(add)).data.profiles[0].mode, 'writer');
  assert.equal(
    (await ceo({ ...add, profile: 'agent-bad', targets: [{ book: 3, page: 22 }] })).code,
    'PROFILE_LIMIT',
  );
  const stage = async (profile: string, credential: any, accountId: number, ceiling: any[]) => {
    const plan = (await api({ action: 'key_preview', intent: 'register', profile, revision: 1 }))
      .body.preview;
    return api({
      action: 'key_save',
      confirmation: plan.confirmation,
      accountId,
      account: 'User' + accountId,
      dedicated: true,
      credential,
      ceiling,
    });
  };
  assert.equal((await stage(writer, writerKey, 20, add.targets)).status, 200);
  assert.equal((await stage(reader, bobKey, 20, [{ book: 1029 }])).status, 409);
  assert.equal((await stage(reader, bobKey, 21, [{ book: 1029 }])).status, 200);
  const update = {
    action: 'profile',
    profile: reader,
    revision: 2,
    targets: [{ book: 1029, page: 1030 }],
  };
  assert.equal(
    decode(await f.call('bookstack_machine_manage', update, await token())).data.profiles[0]
      .revision,
    3,
  );
  assert.equal(
    (await ceo({ ...update, profile: writer, targets: [{ book: 3 }] })).code,
    'PROFILE_LIMIT',
  );
  const plan = {
    action: 'key_preview',
    intent: 'assign',
    profile: writer,
    revision: 2,
    members: [subject],
  };
  assert.equal((await ceo({ ...plan, members: ['ceo'] })).code, 'MACHINE_DENIED');
  assert.equal(
    (await ceo({ ...plan, members: [subject, 'second'] })).code,
    'WRITER_ACCOUNT_REQUIRED',
  );
  const assign = async (args: any) => {
    const preview = (await ceo(args)).data.preview;
    assert.equal(
      (await ceo({ action: 'key_apply', confirmation: preview.confirmation })).data.profiles[0]
        .revision,
      args.revision + 1,
    );
  };
  await assign(plan);
  await assign({ ...plan, profile: reader, revision: 3 });
  assert.equal(
    (await ceo({ ...plan, revision: 3, members: ['second'] })).code,
    'WRITER_ACCOUNT_REQUIRED',
  );
  const read = async (id: number, profile?: string) =>
    decode(await machine('read', { kind: 'pages', id, profile }));
  assert.equal((await read(22)).code, 'PROFILE_REQUIRED');
  assert.equal((await read(22, reader)).code, 'DOCUMENT_DENIED');
  assert.equal(actors.at(-1), 'Token ' + bobKey.tokenId);
  assert.equal((await read(22, writer)).data.markdown, 'draft');
  assert.equal((await read(24, writer)).code, 'DOCUMENT_DENIED');
  const create = {
    parent: { kind: 'chapter', id: 7 },
    format: 'markdown',
    content: 'test',
    name: 'synthetic',
  };
  assert.equal(
    decode(await machine('create_page', { ...create, profile: reader })).code,
    'DOCUMENT_DENIED',
  );
  assert.equal(decode(await machine('create_page', create)).data.id, 22);
  assert.equal(decode(await machine('update_page', { id: 22, name: 'ok' })).data.id, 22);
  for (const id of [23, 24, 1030])
    assert.equal(decode(await machine('update_page', { id, name: 'no' })).code, 'DOCUMENT_DENIED');
  assert.deepEqual(
    calls.flatMap((op, i) => (/^(POST|PUT)/.test(op) ? [actors[i]] : [])),
    ['Token ' + writerKey.tokenId, 'Token ' + writerKey.tokenId],
  );
  for (const res of [
    await machine('search', { query: 'test', profile: reader }),
    await machine('browse', { kind: 'pages', profile: reader }),
  ])
    assert.deepEqual(
      decode(res).data.data.map((r: any) => r.id),
      [1030],
    );
  refuseWrites();
  const before = calls.length;
  assert.equal(
    decode(await machine('update_page', { id: 22, name: 'denied' })).code,
    'BOOKSTACK_PERMISSION_DENIED',
  );
  assert.deepEqual(calls.slice(before), ['GET pages/22', 'PUT pages/22']);
  const signed = await jwt();
  assert.equal(
    (await ceo({ action: 'revoke', subject, revision: 0 })).data.agents[0].active,
    false,
  );
  assert.equal((await machine('connection_status', {}, signed)).status, 401);
  assert(
    f.records.some(
      (r) =>
        r.agent === subject && r.document === 22 && r.result === 'ok' && r.profiles?.[0] === writer,
    ),
  );
});

test('blank reader scope follows BookStack only after interactive approval and explicit assignment', async (t) => {
  const { post, f, session, api, machine, subject, jwt, others, calls } = await accessSetup(
    t,
    true,
    true,
  );
  const screen = async () =>
    (await f.http().get('/setup/machines').set('Host', f.host).set('Cookie', session)).text;
  assert.doesNotMatch(await screen(), /name="targets" required/);
  const plan = await post('machines', {
    action: 'key_preview',
    profile: reader,
    revision: 1,
    intent: 'register',
  });
  assert.match(plan.text, /Bruk lesekontoens rettigheter i BookStack/);
  assert.doesNotMatch(plan.text, /name="nativeRead" value="yes" checked/);
  const save = {
    confirmation: confirmation(plan.text),
    account: 'Manual',
    accountId: 32,
    dedicated: 'yes',
    ceiling: '',
    ...bobKey,
  };
  assert.equal((await post('profile-token', save)).status, 400);
  assert.equal(
    (await post('profile-token', { ...save, nativeRead: 'yes', ceiling: '3' })).status,
    400,
  );
  assert.equal((await post('profile-token', { ...save, nativeRead: 'yes' })).status, 303);
  const read = async (id: number, key?: string) =>
    decode(await machine('read', { kind: 'pages', id }, key));
  assert.equal((await read(22)).code, 'MACHINE_UNBOUND');
  const assign = await post('machines', {
    action: 'key_preview',
    profile: reader,
    intent: 'assign',
    revision: 2,
    members: subject,
  });
  assert.match(assign.text, /Lesekontoens rettigheter i BookStack/);
  assert.equal(
    (await post('machines', { action: 'key_apply', confirmation: confirmation(assign.text) }))
      .status,
    303,
  );
  assert.equal((await read(22)).data.markdown, 'draft');
  assert.equal((await read(1030)).data.markdown, 'A');
  assert.equal((await read(99)).code, 'BOOKSTACK_PERMISSION_DENIED');
  assert.equal(
    (await read(22, await jwt(others[0]!.userId, hash('second')))).code,
    'MACHINE_UNBOUND',
  );
  assert.equal(decode(await machine('connection_status', {})).data.effective.nativeRead, true);
  for (const res of [
    await machine('browse', { kind: 'pages' }),
    await machine('search', { query: 'test' }),
  ])
    assert.deepEqual(
      decode(res).data.data.map((r: any) => r.id),
      [1030, 1031, 22, 23, 24],
    );
  assert.equal((await machine('update_page', { id: 22, name: 'never' })).status, 403);
  assert(!calls.some((c) => /^(PUT|POST)/.test(c)));
  const edit = { action: 'profile', profile: reader, revision: 3, targets: [{ book: 3 }] };
  assert.equal((await api({ ...edit, nativeRead: true })).status, 400);
  assert.equal((await api(edit)).status, 200);
  assert.equal((await read(1030)).code, 'DOCUMENT_DENIED');
  assert.equal((await api({ ...edit, revision: 4, targets: [] })).status, 200);
  assert.equal((await read(1030)).data.markdown, 'A');
  const rotate = (
    await api({ action: 'key_preview', intent: 'rotate', profile: reader, revision: 5 })
  ).body.preview;
  const swap = {
    action: 'key_save',
    confirmation: rotate.confirmation,
    account: 'Manual',
    accountId: 32,
    dedicated: true,
    credential: writerKey,
  };
  assert.equal((await api(swap)).status, 400);
  assert.equal((await api({ ...swap, ceiling: [{ book: 3 }] })).status, 200);
  assert.equal((await read(22)).code, 'MACHINE_UNBOUND');
});
test('writer may be drafted blank but can never inherit native permissions', async (t) => {
  const { post, api } = await accessSetup(t, true);
  assert.equal(
    (
      await post('machines', {
        action: 'profile',
        profile: writer,
        label: 'Web',
        mode: 'writer',
        revision: 0,
        targets: '',
        enabled: 'yes',
      })
    ).status,
    303,
  );
  const preview = await post('machines', {
    action: 'key_preview',
    intent: 'register',
    profile: writer,
    revision: 1,
  });
  assert.doesNotMatch(preview.text, /name="nativeRead"/);
  const save = {
    action: 'key_save',
    confirmation: confirmation(preview.text),
    account: 'Writer',
    accountId: 42,
    dedicated: true,
    credential: writerKey,
  };
  assert.equal((await api({ ...save, nativeRead: true })).status, 400);
  assert.equal((await api({ ...save, ceiling: [] })).status, 400);
  assert.equal((await api({ ...save, ceiling: [{ book: 3 }] })).body.profile.active, false);
});

test('new key form and two-way assignments share one atomic reviewed registry', async (t) => {
  const { api, post, machine, subject, session, f, jwt, managerId, actors } = await accessSetup(
    t,
    true,
    true,
  );
  const screen = async (path = '/setup/machines') =>
    (await f.http().get(path).set('Host', f.host).set('Cookie', session)).text;
  const form = {
    create: 'yes',
    label: 'Drift & web',
    mode: 'reader',
    account: 'Manual',
    accountId: 50,
    ceiling: '1029#1030',
    expiresOn: '2099-06-01',
    dedicated: 'yes',
    ...bobKey,
  };
  const saved = await post('profile-token', form);
  assert.equal(saved.status, 303);
  const page = await screen(saved.headers.location.split('#')[0]);
  assert.match(page, /open><summary>Drift &amp; web/);
  assert.match(page, /2099-06-01/);
  assert(!page.includes(bobKey.tokenId));
  const reg = await post('profile-token', {
    ...form,
    mode: 'writer',
    label: 'Serverdrift',
    account: 'Ops',
    accountId: 51,
    native: 'yes',
    ceiling: '',
    expiresOn: '',
    ...writerKey,
  });
  assert.equal(reg.status, 303);
  const list = async () => (await api({ action: 'list' })).body;
  const initial = await list();
  const find = (v: any, accountId: number) =>
    v.profiles.find((x: any) => x.accountId === accountId);
  const r = find(initial, 50).id,
    w = find(initial, 51).id;
  const fromAgent = async (keys: string[], who = subject) => {
    const a = (await list()).agents.find((v: any) => v.subject === who);
    return {
      action: 'machine_keys_preview',
      subject: who,
      revision: a.revision,
      registryRevision: a.registryRevision,
      keys,
    };
  };
  const review = await post('machines', await fromAgent([r, w]));
  assert.equal(review.status, 200);
  assert.match(review.text, /Kontroller nøkler for maskinen/);
  assert.match(review.text, /Drift &amp; web/);
  assert.match(review.text, /Serverdrift/);
  assert.deepEqual(find(await list(), 50).members, []);
  assert.equal(
    (await post('machines', { action: 'key_apply', confirmation: confirmation(review.text) }))
      .status,
    303,
  );
  assert.deepEqual(find(await list(), 50).members, [subject]);
  assert.deepEqual(find(await list(), 51).members, [subject]);
  assert((await screen()).includes('name="keys" value="' + w + '" checked'));
  assert.equal((await api(await fromAgent([w], 'second'))).status, 403);
  assert.equal((await api(await fromAgent([r], 'ceo'))).status, 403);
  const create = {
    parent: { kind: 'chapter', id: 7 },
    format: 'markdown',
    content: 'test',
    name: 'synthetic',
  };
  assert.equal(decode(await machine('create_page', create)).data.id, 22);
  assert.equal(actors.at(-1), 'Token ' + writerKey.tokenId);
  assert.equal(
    decode(await machine('update_page', { id: 22, name: 'edit', profile: w })).data.id,
    22,
  );
  assert.equal(
    decode(await machine('update_page', { id: 22, name: 'no', profile: r })).code,
    'DOCUMENT_DENIED',
  );
  const stalePlan = (await api(await fromAgent([]))).body.preview;
  const addSecond = (
    await api({
      action: 'key_preview',
      intent: 'assign',
      profile: r,
      revision: 2,
      members: [subject, 'second'],
    })
  ).body.preview;
  assert.equal(
    (await api({ action: 'key_apply', confirmation: addSecond.confirmation })).status,
    200,
  );
  assert.equal(
    (await api({ action: 'key_apply', confirmation: stalePlan.confirmation })).status,
    409,
  );
  const both = await list();
  assert.deepEqual(find(both, 50).members, [subject, 'second']);
  assert.deepEqual(find(both, 51).members, [subject]);
  const key = await jwt(managerId, hash('ceo'));
  const ceo = async (args: any) => decode(await machine('machine_manage', args, key));
  const preview = (await ceo(await fromAgent([w]))).data.preview;
  assert.deepEqual(preview.removed, [r]);
  assert.equal(
    (await ceo({ action: 'key_apply', confirmation: preview.confirmation })).data.profiles[0].id,
    w,
  );
  assert.deepEqual(find(await list(), 50).members, ['second']);
  const removeAll = await post('machines', await fromAgent([]));
  assert.equal(
    (await post('machines', { action: 'key_apply', confirmation: confirmation(removeAll.text) }))
      .status,
    303,
  );
  assert.equal(decode(await machine('connection_status', {})).data.pending, true);
  assert.equal((await api(await fromAgent([w], 'second'))).status, 403);
});
test('expiry and native permissions require human approval, no grant on registration', async (t) => {
  const { api, machine, subject, managerId, jwt, calls } = await accessSetup(t, true);
  const register = {
    action: 'key_save',
    create: { label: 'Drift', mode: 'writer' },
    dedicated: true,
    credential: writerKey,
    account: 'Ops',
    accountId: 44,
  };
  assert.equal((await api(register)).status, 400);
  assert.equal((await api({ ...register, nativeRead: true })).status, 400);
  assert.equal(
    (await api({ ...register, nativeWrite: true, expiresOn: '2026-02-30' })).status,
    400,
  );
  const item = (await api({ ...register, nativeWrite: true })).body.profile;
  assert.deepEqual(item.members, []);
  const plan = (
    await api({
      action: 'key_preview',
      intent: 'assign',
      profile: item.id,
      revision: 1,
      members: [subject],
    })
  ).body.preview;
  assert.equal((await api({ action: 'key_apply', confirmation: plan.confirmation })).status, 200);
  const edit = {
    action: 'profile',
    profile: item.id,
    revision: 2,
    expiresOn: '2000-08-15',
    label: 'Utløpt',
  };
  const ceo = await jwt(managerId, hash('ceo'));
  assert.equal(decode(await machine('machine_manage', edit, ceo)).code, 'MACHINE_DENIED');
  const result = (await api(edit)).body.profiles[0];
  assert.equal(result.expired, true);
  assert.equal(result.active, false);
  const before = calls.length;
  assert.equal(decode(await machine('read', { kind: 'pages', id: 22 })).code, 'MACHINE_UNBOUND');
  assert.equal((await machine('update_page', { id: 22, name: 'no' })).status, 403);
  assert.equal(calls.length, before);
  assert.equal(
    (await api({ ...edit, revision: 3, expiresOn: null, targets: [{ book: 3, chapter: 7 }] }))
      .status,
    200,
  );
  assert.equal(
    decode(await machine('update_page', { id: 23, name: 'outside' })).code,
    'DOCUMENT_DENIED',
  );
});

test('machine console resumes after Keycloak login and opens new key form', async (t) => {
  const { f, session } = await accessSetup(t, true, true);
  const get = async (path: string) => f.http().get(path).set('Host', f.host);
  const entry = await get('/setup/machines');
  assert.equal(entry.headers.location, '/auth/login?next=machines');
  const start = await get(entry.headers.location);
  const state = new URL(start.headers.location).searchParams.get('state');
  const back = await f
    .http()
    .get('/auth/callback?state=' + state + '&code=test')
    .set('Host', f.host)
    .set('Cookie', start.headers['set-cookie'][0].split(';')[0]);
  assert.equal(back.headers.location, '/setup/machines');
  const page = await f.http().get('/setup/machines').set('Host', f.host).set('Cookie', session);
  assert.match(page.text, /id="new-key" open/);
  assert.match(page.text, /Registrer ny nøkkel/);
  assert.match(page.text, /name="expiresOn" type="date"/);
  assert.match(page.text, /option value="writer">Lesing og skriving/);
});

test('optional account fields in new and existing key forms support blank reader and writer registrations', async (t) => {
  const { api, post, f, session, subject } = await accessSetup(t, true, true);
  const html = (await f.http().get('/setup/machines').set('Host', f.host).set('Cookie', session))
    .text;
  const check = (page: string) => {
    for (const field of ['account', 'accountId']) {
      const tag = page.match(new RegExp('<input name="' + field + '"[^>]*>'))?.[0];
      assert(tag && !tag.includes('required'));
    }
  };
  check(html);
  const form = {
    create: 'yes',
    label: 'Reader',
    mode: 'reader',
    dedicated: 'yes',
    ceiling: '3',
    account: '   ',
    accountId: '',
    ...bobKey,
  };
  assert.equal((await post('profile-token', form)).status, 303);
  const plan = await post('machines', {
    action: 'key_preview',
    intent: 'register',
    profile: reader,
    revision: 1,
  });
  check(plan.text);
  const registered = await post('profile-token', {
    confirmation: confirmation(plan.text),
    dedicated: 'yes',
    nativeRead: 'yes',
    tokenId: 'OtherReader123',
    tokenSecret: 'OtherReaderSecret123',
  });
  assert.equal(registered.status, 303);
  const draft = {
    action: 'key_save',
    create: { label: 'Writer', mode: 'writer' },
    credential: writerKey,
    dedicated: true,
    ceiling: [{ book: 3 }],
  };
  const writerResult = await api(draft);
  assert.equal(writerResult.status, 200);
  const p = writerResult.body.profile;
  assert.equal(p.account, undefined);
  assert.equal(p.accountId, undefined);
  assert.equal(p.connection.connected, true);
  assert.equal(
    (
      await api({
        ...draft,
        create: { label: 'More', mode: 'reader' },
        nativeRead: true,
        ceiling: [],
      })
    ).status,
    409,
  );
  assert.equal(
    (
      await api({
        action: 'key_preview',
        intent: 'assign',
        profile: p.id,
        revision: p.revision,
        members: [subject, 'second'],
      })
    ).status,
    403,
  );
  const screen = (await f.http().get('/setup/machines').set('Host', f.host).set('Cookie', session))
    .text;
  assert.match(screen, /Ikke oppgitt/);
  assert(!screen.includes(writerKey.tokenSecret));
});
test('partial account metadata still enforces duplicates and survives rotation without resubmission', async (t) => {
  const { api, post } = await accessSetup(t, true);
  const draft = {
    action: 'key_save',
    create: { label: 'Name', mode: 'reader' },
    credential: bobKey,
    dedicated: true,
    nativeRead: true,
  };
  for (const accountId of [0, -1, 1.5, 'junk'])
    assert.equal((await api({ ...draft, accountId })).status, 400);
  const first = await api({ ...draft, account: 'Test Name' });
  assert.equal(first.status, 200);
  const other = { ...draft, credential: writerKey };
  assert.equal((await api({ ...other, account: ' test NAME ' })).status, 409);
  const second = await api({ ...other, accountId: 93 });
  assert.equal(second.status, 200);
  assert.equal(
    (
      await api({
        ...draft,
        accountId: 93,
        credential: { tokenId: 'ThirdMockId123', tokenSecret: 'ThirdSecret123' },
      })
    ).status,
    409,
  );
  for (const p of [first.body.profile, second.body.profile]) {
    const plan = (
      await api({ action: 'key_preview', intent: 'rotate', profile: p.id, revision: p.revision })
    ).body.preview;
    const swap = {
      confirmation: plan.confirmation,
      account: '',
      accountId: '',
      nativeRead: 'yes',
      dedicated: 'yes',
      tokenId: p.accountId ? 'ReplaceId123' : 'ReplaceName123',
      tokenSecret: 'RotatedMockSecret123',
    };
    if (p.accountId)
      assert.equal((await post('profile-token', { ...swap, accountId: 94 })).status, 409);
    assert.equal((await post('profile-token', swap)).status, 303);
    const updated = (await api({ action: 'list', profile: p.id })).body.profiles[0];
    assert.equal(updated.account, p.account);
    assert.equal(updated.accountId, p.accountId);
  }
});
