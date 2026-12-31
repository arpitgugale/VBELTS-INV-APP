import { canReceive, normalizeCode } from './ledger.mjs';

const fields = ['available', 'minimum'];
const blank = value => value == null || (typeof value === 'string' && !value.trim());

export function readQuantity(raw, label) {
  const text = String(raw).trim();
  if (!/^\d+$/.test(text) || !Number.isSafeInteger(Number(text))) {
    throw Error(`${label}: enter a whole number of 0 or more.`);
  }
  return Number(text);
}

export function parseCounts(rows, state) {
  const headers = (rows[0] || []).map(cell => String(cell ?? '').trim().toLowerCase().replace(/^belt number$/, 'belt'));
  if (!headers.includes('belt') || !fields.some(field => headers.includes(field)) ||
      headers.some(name => name !== 'belt' && !fields.includes(name)) || new Set(headers).size !== headers.length) {
    throw Error('Use the headers Belt, Available, Minimum. Include Belt and at least one quantity column.');
  }
  const updates = new Map();
  for (let i = 1; i < rows.length; i++) {
    const row = rows[i];
    if (row.every(blank)) continue;
    const code = normalizeCode(String(row[headers.indexOf('belt')] ?? ''));
    const label = `Row ${i + 1}`;
    if (!state.balances.has(code) || !canReceive(code)) throw Error(`${label}: unknown belt ${code || '(blank)'}.`);
    if (updates.has(code)) throw Error(`${label}: duplicate belt ${code}.`);
    if (!row.slice(headers.length).every(blank)) throw Error(`${label}: unexpected extra columns.`);
    const update = {};
    for (const field of fields) {
      const raw = row[headers.indexOf(field)];
      if (!blank(raw)) update[field] = readQuantity(raw, `${label}, ${code} ${field}`);
    }
    updates.set(code, update);
  }
  return updates;
}

export function previewCounts(updates, state) {
  const changes = [];
  for (const [code, update] of updates) {
    const item = { code };
    for (const field of fields) {
      if (blank(update[field])) continue;
      const value = readQuantity(update[field], `${code} ${field}`);
      const previous = (field === 'available' ? state.balances : state.minimums).get(code) || 0;
      if (value !== previous) item[field] = { previous, value };
    }
    if (item.available || item.minimum) changes.push(item);
  }
  return changes;
}
