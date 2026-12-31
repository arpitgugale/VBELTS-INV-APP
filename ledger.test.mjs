import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fromBackup, replay, restoreData, shortageAlert } from './ledger.mjs';

const at = '2026-12-01T12:00:00.000Z';
const event = (n, data) => ({ id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, at, ...data });
const stock = (n, change, code = 'A50') => event(n, { kind: 'stock', code, change });
const minimum = (n, value, code = 'A50') => event(n, { kind: 'minimum', code, value, previous: 0 });

test('only positive shortages count towards the order; the alert starts at 101 pieces', () => {
  const entries = [minimum(1, 5), stock(2, 6)];
  assert.deepEqual(replay(entries).order, []);
  entries.push(stock(3, -1));
  assert.deepEqual(replay(entries).order, []);
  entries.push(stock(4, -2));
  assert.deepEqual(replay(entries).order, [{ code: 'A50', available: 3, minimum: 5, needed: 2 }]);
  entries.push(minimum(5, 98, 'B200'));
  const state = replay(entries);
  assert.equal(state.needed, 100);
  assert.equal(shortageAlert(state), false);
  assert.equal(state.empty.length, 401);
  assert.ok(state.empty.some(item => item.code === 'C35' && item.needed === 0));
  entries.push(minimum(6, 1, 'C35'));
  assert.equal(shortageAlert(replay(entries)), true);
  entries.push(stock(7, 5, 'B200'));
  assert.equal(shortageAlert(replay(entries)), false);
});

test('bulk reversals hide only selected history, preserve the audit and cannot invalidate sales', () => {
  const entries = [stock(1, 6), stock(2, 5, 'B24'), stock(3, -2), stock(4, 1, 'C45')];
  const reverse = (kind, ...indices) => event(5, { kind, targets: indices.map(i => entries[i].id) });
  assert.throws(() => replay([...entries, reverse('delete', 0, 1)]), /A50/);
  assert.throws(() => replay([...entries, reverse('delete', 2)]), /addition/i);
  assert.throws(() => replay([...entries, reverse('undo', 2, 2)]), /duplicate/i);
  entries.push(reverse('undo', 0, 2));
  const state = replay(entries);
  assert.equal(state.total, 6);
  assert.deepEqual(state.records, [entries[1], entries[3]]);
  assert.throws(() => replay([...entries, event(6, { kind: 'undo', targets: [entries[0].id] })]), /active/);
  entries.push(event(7, { kind: 'delete', targets: state.records.map(item => item.id) }));
  assert.equal(replay(entries).records.length, 0);
  assert.equal(entries.length, 6);
});

test('old and new backups restore active transactions and minimums, not reversed stock', () => {
  const events = fromBackup({ format: 'beltstock.inventory.v1', records: [{ at, code: 'A50', change: 6 }] });
  events.push(minimum(2, 9), stock(3, -2));
  events.push(event(4, { kind: 'undo', targets: [events[2].id] }));
  const imported = fromBackup({ format: 'beltstock.inventory.v2', events });
  const restored = replay([stock(5, 1), event(6, restoreData(imported))]);
  assert.equal(restored.total, 6);
  assert.equal(restored.needed, 3);
  assert.equal(restored.records.length, 1);
  assert.throws(() => fromBackup({ format: 'beltstock.inventory.v2', events: [stock(1, -1)] }), /A50/);
  assert.throws(() => fromBackup({ format: 'unknown' }), /format/i);
});

test('reject duplicate, stale and malformed entries', () => {
  assert.throws(() => replay([stock(1, 2), stock(1, 2)]), /duplicate/i);
  assert.throws(() => replay([minimum(1, 5), minimum(2, 6)]), /changed/);
  for (const entry of [stock(1, 0), stock(1, 0.5), minimum(1, -1), minimum(1, 1.5), stock(1, 2, 'A0')]) {
    assert.throws(() => replay([entry]));
  }
});

test('an edited order follows live shortages only for untouched sizes and survives backup', () => {
  const events = [stock(1, 3), minimum(2, 5), minimum(3, 99, 'B24')];
  const edit = (n, code, value, previous = null) => event(n, { kind: 'order', code, value, previous });
  events.push(edit(4, 'A50', 0), edit(5, 'C35', 4), edit(6, 'C35', 9, 4));
  const state = replay(events);
  assert.equal(state.needed, 101);
  assert.equal(shortageAlert(state), true);
  assert.equal(state.total, 3);
  assert.deepEqual(state.records, events.slice(0, 1));
  assert.deepEqual(state.draft.map(row => [row.code, row.needed]), [['B24', 99], ['C35', 9]]);
  assert.equal(state.draftTotal, 108);
  assert.throws(() => replay([...events, edit(7, 'C35', 7, 4)]), /order.*changed/i);
  assert.throws(() => replay([...events, event(7, { kind: 'resetOrder', previous: events[3].id })]), /order.*changed/i);
  assert.throws(() => replay([...events, edit(7, 'A109', 10)]), /belt|invalid/i);
  assert.throws(() => replay([...events, edit(7, 'A20', -1)]));
  const restored = replay([event(7, restoreData(events))]);
  assert.deepEqual(restored.draft, state.draft);
  events.push(stock(8, 90, 'B24'));
  assert.equal(replay(events).draftTotal, 18);
  events.push(event(9, { kind: 'resetOrder', previous: events[5].id }));
  assert.deepEqual(replay(events).draft, replay(events).order);
});

test('absolute stock counts create reversible adjustments, not sales, and protect stale values', () => {
  const base = [stock(1, 6), minimum(2, 10)];
  const items = [
    { id: event(4).id, code: 'A50', available: { previous: 6, value: 0 }, minimum: { previous: 10, value: 2 } },
    { id: event(5).id, code: 'B24', available: { previous: 0, value: 4 } }
  ];
  const batch = event(3, { kind: 'count', items });
  const next = replay([...base, batch]);
  assert.equal(next.total, 4);
  assert.equal(next.needed, 2);
  assert.equal(next.balances.get('A50'), 0);
  assert.deepEqual(next.records.slice(1).map(e => [e.counted, e.change]), [[true, -6], [true, 4]]);
  const restored = replay([event(6, restoreData([...base, batch]))]);
  assert.deepEqual(restored.records, next.records);
  const undo = event(6, { kind: 'undo', targets: [items[0].id] });
  assert.equal(replay([...base, batch, undo]).total, 10);
  assert.throws(() => replay([...base, stock(7, 1, 'B24'), batch]), /B24.*changed/);
  assert.throws(() => replay([stock(1, 6), batch]), /Minimum for A50 changed/);
  assert.throws(() => replay([...base, { ...batch, items: [items[0], items[0]] }]), /Duplicate/);
  assert.throws(() => replay([...base, { ...batch, items: [{ ...items[1], code: 'C171' }] }]), /belt|invalid/i);
  assert.throws(() => replay([...base, { ...batch, items: [{ ...items[1], available: { previous: 0, value: -1 } }] }]));
});

test('a counter sale records several sizes as one operation and rejects an unavailable line', () => {
  const items = [
    { id: event(4).id, code: 'A50', quantity: 2 },
    { id: event(5).id, code: 'C35', quantity: 1 }
  ];
  const sale = event(3, { kind: 'sale', items });
  const entries = [stock(1, 3), stock(2, 1, 'C35')];
  const state = replay([...entries, sale]);
  assert.equal(state.total, 1);
  assert.deepEqual(state.records.slice(2).map(e => [e.code, e.change]), [['A50', -2], ['C35', -1]]);
  assert.throws(() => replay([entries[0], sale]), /Insufficient stock for C35/);
  assert.throws(() => replay([...entries, { ...sale, items: [{ ...items[0], quantity: 0 }] }]));
});
