import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCounts, previewCounts } from './counts.mjs';
import { replay } from './ledger.mjs';

const state = replay([{
  kind: 'stock', id: '00000000-0000-4000-8000-000000000001',
  at: '2026-12-01T12:00:00.000Z', code: 'A50', change: 6
}]);
const header = ['Belt', 'Available', 'Minimum'];

test('CSV and spreadsheet values respect untouched cells, explicit zeros and column order', () => {
  const changes = parseCounts([[' Minimum ', 'Belt', 'Available'], ['5', 'a-050', ''], [null, 'B24', 3], [], ['', 'C35', 0]], state);
  assert.deepEqual(previewCounts(changes, state), [
    { code: 'A50', minimum: { previous: 0, value: 5 } },
    { code: 'B24', available: { previous: 0, value: 3 } }
  ]);
  const oldCsv = parseCounts([['Belt number', 'Available'], ['A50', '0']], state);
  assert.deepEqual(previewCounts(oldCsv, state), [{ code: 'A50', available: { previous: 6, value: 0 } }]);
  assert.equal(previewCounts(parseCounts([header, ['A50', 6, 0]], state), state).length, 0);
});

test('reject the whole sheet for invalid quantities, unknown codes, duplicates and bad headers', () => {
  for (const value of ['1.5', '1e2', -1, true, '=2+2', '9007199254740993']) {
    assert.throws(() => parseCounts([header, ['B24', '4'], ['A50', value]], state), /row 3.*available/i);
  }
  assert.throws(() => parseCounts([header, ['A50', 4], ['a050', '', 8]], state), /duplicate.*A50/i);
  assert.throws(() => parseCounts([header, ['C34', 4]], state), /row 2.*C34/i);
  assert.throws(() => parseCounts([header, ['', 4]], state), /row 2.*belt/i);
  assert.throws(() => parseCounts([header, ['A50', 4, 2, 1]], state), /row 2/i);
  for (const columns of [['Belt'], ['Belt', 'Belt', 'Minimum'], ['Belt', 'Price'], ['Minimum'], []]) {
    assert.throws(() => parseCounts([columns, ['A50', '4']], state), /header/i);
  }
});
