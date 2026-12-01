import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { MACHINE_PATH, machineIdentity } from '../src/machine.js';
import { hash } from '../src/store.js';
import { alice, aliceKey, bobKey, config, fixture, token } from './helpers.js';

void test('machine grants are separate from human OAuth and enforce write, expiry and revocation', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bookstack-machine-'));
  const machineGrantsFile = join(dir, 'grants.json');
  const machineKey = 'bs_agent_' + randomBytes(32).toString('base64url');
  const subject = 'paperclip-ceo';
  const seen: string[] = [];
  const f = fixture(
    async (_url, init) => {
      seen.push(new Headers(init?.headers).get('authorization')!);
      return Response.json({ id: 7 });
    },
    { ...config, machineGrantsFile },
  );
  function grant(allowWrite: boolean, expiresAt = new Date(Date.now() + 60_000).toISOString()) {
    writeFileSync(
      machineGrantsFile,
      JSON.stringify([{ subject, tokenSha256: hash(machineKey), expiresAt, allowWrite }]),
      { mode: 0o600 },
    );
  }
  function call(name: string, args: unknown, accessToken = machineKey, path = MACHINE_PATH) {
    return f
      .http()
      .post(path)
      .set('Host', new URL(config.publicOrigin).host)
      .set('Accept', 'application/json, text/event-stream')
      .set('MCP-Protocol-Version', '2025-11-25')
      .set('Authorization', 'Bearer ' + accessToken)
      .send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
  }
  try {
    f.store.save(alice, aliceKey, 'v26.09.2');
    f.store.save(machineIdentity(config, subject), bobKey, 'v26.09.2');
    grant(false);
    const read = { kind: 'pages', id: 7 };
    const write = { id: 7, name: 'Kontroll' };
    assert.equal(
      (await call('bookstack_read', read, await token(), MACHINE_PATH + '/')).status,
      401,
    );
    assert.equal((await call('bookstack_read', read, machineKey, '/mcp')).status, 401);
    assert.equal((await call('bookstack_read', read)).status, 200);
    assert.equal((await call('bookstack_update_page', write)).status, 403);
    grant(true);
    assert.equal((await call('bookstack_update_page', write)).status, 200);
    assert.deepEqual(seen, Array(2).fill('Token ' + bobKey.tokenId + ':' + bobKey.tokenSecret));
    grant(true, new Date(Date.now() - 1).toISOString());
    assert.equal((await call('bookstack_read', read)).status, 401);
    writeFileSync(machineGrantsFile, '[]');
    assert.equal((await call('bookstack_read', read)).status, 401);
    assert.equal(seen.length, 2);
    assert(!JSON.stringify(f.records).includes(machineKey));
  } finally {
    await f.close();
    rmSync(dir, { recursive: true });
  }
});
