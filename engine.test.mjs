import test from 'node:test';
import assert from 'node:assert/strict';
import { createEngine } from './engine.mjs';

const at = '2026-12-01T12:00:00.000Z';
const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const stock = (n, code, change) => ({ id: id(n), at, kind: 'stock', code, change });
const request = (shop, events, pending) => ({
  shop, cursor: events.length, tail: events.at(-1)?.id ?? null, pending
});

test('engine accepts a new shop, appends stock and returns its updated cursor', () => {
  const engine = createEngine(id(99), []);
  const receipt = stock(1, 'A50', 3);
  const { added, result } = engine.sync(request(null, [], []), false);
  assert.equal(result.shop, id(99));
  assert.deepEqual(result.events, []);
  const accepted = engine.sync(request(id(99), [], [receipt]), false);
  assert.equal(accepted.added.length, 1);
  assert.equal(accepted.added[0].id, receipt.id);
  assert.deepEqual(JSON.parse(accepted.added[0].text), receipt);
  assert.deepEqual(accepted.result.events, [receipt]);
  assert.equal(engine.count(), 1);
});

test('engine deduplicates identical retries and rejects reused IDs with different data', () => {
  const engine = createEngine(id(99), []);
  const receipt = stock(1, 'A50', 3);
  engine.sync(request(id(99), [], [receipt]), true);
  assert.deepEqual(engine.sync(request(id(99), [], [receipt]), true).added, []);
  assert.throws(() => engine.sync(request(id(99), [], [{ ...receipt, change: 4 }]), true), /already used/i);
});

test('engine holds overselling, stale batch counts and stale order edits without partial commits', () => {
  const engine = createEngine(id(99), [stock(1, 'A50', 1)]);
  const staleSale = stock(2, 'A50', -2);
  const batch = { id: id(3), at, kind: 'count', items: [
    { id: id(4), code: 'B24', available: { previous: 0, value: 8 } },
    { id: id(5), code: 'A50', available: { previous: 0, value: 9 } }
  ] };
  const staleOrder = { id: id(6), at, kind: 'order', code: 'C35', previous: null, value: 3 };
  const response = engine.sync(request(id(99), [stock(1, 'A50', 1)], [staleSale, batch, staleOrder]), true);
  assert.equal(response.result.conflicts.length, 2);
  assert.deepEqual(response.result.conflicts.map(row => row.id), [staleSale.id, batch.id]);
  assert.equal(engine.count(), 2);
  assert.deepEqual(engine.ledger().events.map(row => row.id), [id(1), staleOrder.id]);
});

test('engine rejects remote restores and malformed sync envelopes', () => {
  const engine = createEngine(id(99), []);
  const restore = { id: id(1), at, kind: 'restore', records: [], minimums: {} };
  assert.throws(() => engine.sync(request(id(99), [], [restore]), true), /Only the shop/i);
  assert.throws(() => engine.sync({ ...request(null, [], []), cursor: -1 }, false));
  assert.equal(engine.count(), 0);
});
