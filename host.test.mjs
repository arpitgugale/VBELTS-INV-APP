import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, rmdir, truncate } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { json } from 'node:stream/consumers';
import { createHost } from './host.mjs';
import { fromBackup, replay } from './ledger.mjs';
import { privateLink, serveLink } from './link.mjs';

const stock = change => ({
  id: crypto.randomUUID(), at: '2026-01-01T12:00:00.000Z', kind: 'stock', code: 'A50', change
});
const start = { shop: null, cursor: 0, tail: null, pending: [] };

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'beltstock-host-'));
  let server;
  async function stop() {
    if (server?.listening) await new Promise(resolve => server.close(resolve));
  }
  async function restart() {
    await stop();
    server = createHost(dir, {});
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
  }
  await restart();
  t.after(async () => {
    await stop();
    await rm(dir, { recursive: true });
  });
  async function sync(body, status = 200, headers = {}) {
    const origin = `http://127.0.0.1:${server.address().port}`;
    const req = request(`${origin}/sync`, {
      method: 'POST', headers: { origin, 'content-type': 'application/json', ...headers }
    });
    const response = once(req, 'response');
    req.end(JSON.stringify(body));
    const [res] = await response;
    const data = await json(res);
    assert.equal(res.statusCode, status, JSON.stringify(data));
    return data;
  }
  return { dir, sync, restart, stop };
}

test('duplicate deliveries are idempotent, stale sales are held, both files survive restart', async t => {
  const { dir, sync, restart } = await fixture(t);
  const { shop } = await sync(start);
  const receipt = stock(1);
  const request = { ...start, shop, pending: [receipt] };
  const first = await sync(request);
  assert.deepEqual((await sync(request)).events, first.events);
  const known = { shop, cursor: 1, tail: receipt.id };
  const sold = stock(-1), late = stock(-1);
  await sync({ ...known, pending: [sold] });
  const response = await sync({ ...known, pending: [late] });
  assert.equal(response.conflicts[0].id, late.id);
  assert.deepEqual(response.events, [sold]);
  const undo = { kind: 'undo', id: crypto.randomUUID(), at: sold.at, targets: [sold.id] };
  await sync({ ...known, pending: [undo] });
  const snapshot = JSON.parse(await readFile(join(dir, 'BeltStock-backup.json'), 'utf8'));
  assert.deepEqual(replay(fromBackup(snapshot)).records, [receipt]);
  const lines = (await readFile(join(dir, 'actions.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(lines.map(item => item.event), [receipt, sold, undo]);
  await restart();
  assert.deepEqual((await sync(start)).events, [receipt, sold, undo]);
  assert.equal((await sync({ ...known, pending: [late] })).conflicts.length, 0);
});

test('bad inputs, mismatched shops, stale edits after restore and untrusted origins do not modify shared stock', async t => {
  const { sync } = await fixture(t);
  const { shop } = await sync(start);
  const request = { ...start, shop, pending: [stock(4)] };
  await sync(request, 403, { origin: 'https://example.invalid' });
  await sync({ ...request, shop: crypto.randomUUID() }, 409);
  await sync({ ...request, pending: [stock(5), stock(0)] }, 400);
  assert.deepEqual((await sync(start)).events, []);
  const restore = { kind: 'restore', id: crypto.randomUUID(), at: stock(1).at, records: [stock(5)], minimums: { A50: 7 } };
  await sync({ ...request, pending: [restore] });
  const activity = { kind: 'activity', id: crypto.randomUUID(), at: restore.at, action: 'Generate order' };
  const response = await sync({ ...request, pending: [...request.pending, activity] });
  assert.equal(response.conflicts.length, 1);
  assert.match(response.conflicts[0].reason, /restor/i);
  assert.deepEqual(response.events, [restore, activity]);
  await sync({ ...request, pending: [{ ...restore, records: [] }] }, 409);
});

test('a missing or empty database cannot overwrite the last good backup and log', async t => {
  const { dir, sync, stop, restart } = await fixture(t);
  const { shop } = await sync(start);
  const received = stock(6);
  await sync({ ...start, shop, pending: [received] });
  await stop();
  const database = join(dir, 'inventory.sqlite');
  await truncate(database, 0);
  await assert.rejects(restart(), /database/i);
  await rm(database);
  await assert.rejects(restart(), /database/i);
  assert.deepEqual(JSON.parse(await readFile(join(dir, 'BeltStock-backup.json'), 'utf8')).events, [received]);
  assert.deepEqual(JSON.parse(await readFile(join(dir, 'actions.jsonl'), 'utf8')).event, received);
});

test('an authenticated Serve client can sync but only the shop PC can restore', async t => {
  const { sync, dir } = await fixture(t);
  const host = 'shop.example.ts.net:8443';
  const headers = { host, origin: `https://${host}`, 'tailscale-user-login': 'staff@example.invalid' };
  const { shop } = await sync(start, 200, headers);
  const receipt = stock(3);
  const restore = { kind: 'restore', id: crypto.randomUUID(), at: receipt.at, records: [], minimums: {} };
  await sync({ ...start, shop, pending: [restore] }, 403, headers);
  await sync({ ...start, shop, pending: [receipt] }, 200, headers);
  assert.deepEqual((await sync(start)).events, [receipt]);
  assert.equal(JSON.parse(await readFile(join(dir, 'actions.jsonl'), 'utf8')).source, 'Tailnet');
});

test('a failed audit write is reported and retry republishes both copies without reselling', async t => {
  const { dir, sync } = await fixture(t);
  const { shop } = await sync(start);
  const pending = [stock(6), stock(-3)];
  const body = { ...start, shop, pending };
  const blocked = join(dir, 'actions.jsonl.tmp');
  await mkdir(blocked);
  const errors = t.mock.method(console, 'error', () => {});
  assert.match((await sync(body, 503)).error, /backup failed/i);
  assert.match(errors.mock.calls[0].arguments[0], /write failed/i);
  await rmdir(blocked);
  assert.deepEqual((await sync(body)).events, pending);
  const backup = JSON.parse(await readFile(join(dir, 'BeltStock-backup.json'), 'utf8'));
  assert.equal(replay(fromBackup(backup)).total, 3);
  const log = await readFile(join(dir, 'actions.jsonl'), 'utf8');
  assert.deepEqual(log.trim().split('\n').map(line => JSON.parse(line).event), pending);
});

test('only the matching private Tailscale HTTPS root can be offered for phone pairing', () => {
  const host = 'shop.example.ts.net:8443';
  const config = {
    TCP: { 8443: { HTTPS: true } },
    Web: { [host]: { Handlers: { '/': { Proxy: 'http://127.0.0.1:4891' } } } }
  };
  assert.equal(serveLink(config, 4891), `https://${host}/`);
  assert.equal(serveLink(config, 4892), null);
  assert.equal(serveLink({ ...config, AllowFunnel: { [host]: true } }, 4891), null);
  assert.equal(serveLink({ ...config, TCP: {} }, 4891), null);
  assert.equal(privateLink('https://shop.example.ts.net'), 'https://shop.example.ts.net/');
  assert.equal(privateLink('http://100.64.0.1:4891'), 'http://100.64.0.1:4891/');
  assert.equal(privateLink('http://100.127.255.255:4891/'), 'http://100.127.255.255:4891/');
  for (const value of ['http://127.0.0.1', 'http://100.63.1.1:4891', 'http://100.128.1.1:4891',
    'http://100.64.256.1:4891', `http://${host}/`, `https://${host}/extra`, `https://user@${host}`,
    'https://shop.ts.net.invalid', `https://${host}/?data=1`]) {
    assert.equal(privateLink(value), null);
  }
});

test('a conflicting count holds every row; another device can still edit independent order lines', async t => {
  const { sync } = await fixture(t);
  const { shop } = await sync(start);
  const receipt = stock(4);
  const order = { kind: 'order', id: crypto.randomUUID(), code: 'A50', at: receipt.at, value: 2, previous: null };
  await sync({ ...start, shop, pending: [receipt, order] });
  const batch = { kind: 'count', id: crypto.randomUUID(), at: receipt.at, items: [
    { code: 'C35', id: crypto.randomUUID(), minimum: { previous: 0, value: 5 } },
    { code: 'A50', id: crypto.randomUUID(), available: { previous: 0, value: 9 } }
  ] };
  const stale = { ...order, id: crypto.randomUUID(), value: 8 };
  const other = { ...order, id: crypto.randomUUID(), code: 'B24', value: 3 };
  const result = await sync({ ...start, shop, pending: [batch, stale, other] });
  assert.deepEqual(result.conflicts.map(item => item.id), [batch.id, stale.id]);
  const latest = replay((await sync(start)).events);
  assert.equal(latest.minimums.has('C35'), false);
  assert.equal(latest.total, 4);
  assert.equal(latest.draftTotal, 5);
});
