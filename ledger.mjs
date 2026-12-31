import { z } from 'zod';

export const ranges = { A: [20, 108], B: [24, 200], C: [35, 170] };
export const orderThreshold = 100;
export const legacyKey = 'beltstock.inventory.v1';
export const format = 'beltstock.inventory.v2';
export const codePattern = /^[A-Z][1-9]\d*$/;
export const shortageAlert = state => state.needed > orderThreshold;
export const affectsInventory = event => event.kind !== 'activity' && event.kind !== 'discard';
const baseStock = new Map();
for (const [letter, [first, last]] of Object.entries(ranges)) {
  for (let n = first; n <= last; n++) baseStock.set(letter + n, 0);
}
export const canReceive = code => !ranges[code[0]] || baseStock.has(code);
export const normalizeCode = text => text.trim().toUpperCase()
  .replace(/^([A-Z])[\s-]*(?=\d)/, '$1').replace(/^([A-Z]?)0+(?=\d)/, '$1');
export const validCode = text => codePattern.test(text) && Number.isSafeInteger(Number(text.slice(1)));
const bySize = (a, b) => a[0].localeCompare(b[0]) || Number(a.slice(1)) - Number(b.slice(1));

const code = z.string().refine(validCode, 'Invalid belt code.');
const id = z.union([z.uuid(), z.string().regex(/^legacy-\d+$/)]);
const at = z.iso.datetime();
const quantity = z.int().nonnegative();
const movement = { code, at, change: z.int().refine(n => n !== 0) };
const stock = z.strictObject({ ...movement, id, kind: z.literal('stock'), counted: z.literal(true).optional() });
const base = { id: z.uuid(), at };
const correction = z.strictObject({ previous: quantity, value: quantity }).refine(pair => pair.previous !== pair.value);
const countItem = z.strictObject({
  id: z.uuid(), code, available: correction.optional(), minimum: correction.optional()
}).refine(item => item.available || item.minimum);
const saleItem = z.strictObject({ id: z.uuid(), code, quantity: z.int().positive() });
export const actionSchema = z.discriminatedUnion('kind', [
  stock,
  z.strictObject({ ...base, kind: z.literal('minimum'), code, value: quantity, previous: quantity }),
  z.strictObject({ ...base, kind: z.literal('count'), items: z.array(countItem).min(1) }),
  z.strictObject({ ...base, kind: z.literal('sale'), items: z.array(saleItem).min(1) }),
  z.strictObject({ ...base, kind: z.literal('order'), code, previous: quantity.nullable(), value: quantity }),
  z.strictObject({ ...base, kind: z.literal('resetOrder'), previous: z.uuid() }),
  z.strictObject({ ...base, kind: z.enum(['undo', 'delete']), targets: z.array(id).min(1) }),
  z.strictObject({
    ...base, kind: z.literal('restore'), records: z.array(stock), minimums: z.record(code, quantity),
    overrides: z.record(code, quantity).optional()
  }),
  z.strictObject({ ...base, kind: z.literal('activity'), action: z.enum([
    'Generate order', 'Export order', 'Copy order', 'Export stock', 'Download template', 'Download backup', 'Download log'
  ]) }),
  z.strictObject({ ...base, kind: z.literal('discard'), target: id, description: z.string().max(200) })
]);

export function describe(entry) {
  switch (entry.kind) {
    case 'stock': return entry.counted ? `Stock count ${entry.change > 0 ? '+' : ''}${entry.change}` :
      `${entry.change > 0 ? 'Added' : 'Sold'} ${Math.abs(entry.change)}`;
    case 'minimum': return `Minimum ${entry.previous} to ${entry.value}`;
    case 'count': return `Stock count for ${entry.items.length} sizes`;
    case 'sale': return `Counter sale of ${entry.items.length} sizes`;
    case 'order': return entry.value ? `Order quantity ${entry.value}` : 'Removed from order';
    case 'resetOrder': return 'Reset order to suggestions';
    case 'restore': return `Restored ${entry.records.length} entries`;
    case 'activity': return entry.action;
    case 'discard': return `Discarded ${entry.description}`;
    case 'delete': return `Deleted ${entry.targets.length} additions`;
    case 'undo': return `Undid ${entry.targets.length} entries`;
  }
}

export class Conflict extends Error {}

function addMovement(active, balances, entry) {
  if (active.has(entry.id)) throw new Conflict('Duplicate stock entry.');
  const next = (balances.get(entry.code) || 0) + entry.change;
  if (next < 0) throw new Conflict(`Insufficient stock for ${entry.code}. Check related sales.`);
  if (!Number.isSafeInteger(next)) throw new Conflict('Quantity too large.');
  active.set(entry.id, entry);
  balances.set(entry.code, next);
}

// Build replacement balances separately: a failed selection must never undo just part of a batch.
function rebuild(records) {
  const active = new Map(), balances = new Map(baseStock);
  for (const entry of records) addMovement(active, balances, entry);
  return { active, balances };
}

export function replay(events) {
  let { active, balances } = rebuild([]);
  let minimums = new Map(), overrides = new Map(), orderRevision = null;
  const seen = new Set();
  function remember(id) {
    if (seen.has(id)) throw new Conflict('Duplicate action ID.');
    seen.add(id);
  }
  function setMinimum(code, { previous, value }) {
    if ((minimums.get(code) || 0) !== previous) {
      throw new Conflict(`Minimum for ${code} changed on another device. Check it before setting a new one.`);
    }
    minimums.set(code, value);
  }
  for (const raw of events) {
    const entry = actionSchema.parse(raw);
    remember(entry.id);
    switch (entry.kind) {
      case 'stock':
        addMovement(active, balances, entry);
        break;
      case 'minimum':
        setMinimum(entry.code, entry);
        break;
      case 'count':
      case 'sale': {
        const codes = new Set();
        for (const item of entry.items) {
          const { code, id, available, minimum } = item;
          if (codes.has(code)) throw new Conflict(`Duplicate belt ${code}.`);
          codes.add(code);
          remember(id);
          const record = { kind: 'stock', code, id, at: entry.at };
          if (entry.kind === 'sale') {
            addMovement(active, balances, { ...record, change: -item.quantity });
            continue;
          }
          if (!canReceive(code)) throw new Conflict(`Invalid belt ${code} for stock counts.`);
          if (minimum) setMinimum(code, minimum);
          if (available) {
            if ((balances.get(code) || 0) !== available.previous) {
              throw new Conflict(`Stock for ${code} changed. Review the full count before applying it again.`);
            }
            addMovement(active, balances, { ...record, change: available.value - available.previous, counted: true });
          }
        }
        break;
      }
      case 'order':
        if (!canReceive(entry.code)) throw new Conflict(`Invalid belt ${entry.code} for this order.`);
        if ((overrides.get(entry.code) ?? null) !== entry.previous) {
          throw new Conflict(`Order for ${entry.code} changed on another device. Check the shared order.`);
        }
        overrides.set(entry.code, entry.value);
        orderRevision = entry.id;
        break;
      case 'resetOrder':
        if (orderRevision !== entry.previous) throw new Conflict('Order changed. Review it before resetting.');
        overrides.clear();
        orderRevision = null;
        break;
      case 'undo':
      case 'delete': {
        const removed = new Set(entry.targets);
        if (removed.size !== entry.targets.length) throw new Conflict('Duplicate entry selected.');
        for (const target of removed) {
          const item = active.get(target);
          if (!item) throw new Conflict('An entry is no longer active. Check History.');
          if (entry.kind === 'delete' && (item.change < 0 || item.counted)) {
            throw new Conflict('Only additions can be deleted. Use Undo for sales or stock counts.');
          }
        }
        ({ active, balances } = rebuild([...active.values()].filter(item => !removed.has(item.id))));
        break;
      }
      case 'restore':
        ({ active, balances } = rebuild(entry.records));
        minimums = new Map(Object.entries(entry.minimums));
        overrides = new Map(Object.entries(entry.overrides || {}));
        orderRevision = overrides.size ? entry.id : null;
        break;
    }
  }
  for (const key of minimums.keys()) if (!balances.has(key)) balances.set(key, 0);
  const codes = [...balances.keys()]
    .filter(key => balances.get(key) || canReceive(key))
    .sort(bySize);
  const order = [], empty = [];
  let total = 0, needed = 0;
  for (const code of codes) {
    const available = balances.get(code);
    const minimum = minimums.get(code) || 0;
    const row = { code, available, minimum, needed: Math.max(0, minimum - available) };
    if (row.needed > 0 && canReceive(code)) order.push(row);
    if (!available) empty.push(row);
    total += available;
    if (canReceive(code)) needed += row.needed;
  }
  // An explicit zero removes a line from the purchase draft, not from the stock shortage report.
  const lines = new Map(order.map(row => [row.code, row]));
  for (const [code, value] of overrides) {
    if (!value || !canReceive(code)) lines.delete(code);
    else lines.set(code, { code, available: balances.get(code) || 0, minimum: minimums.get(code) || 0, needed: value });
  }
  const draft = [...lines.values()].sort((a, b) => bySize(a.code, b.code));
  const draftTotal = draft.reduce((sum, row) => sum + row.needed, 0);
  if (![total, needed, draftTotal].every(Number.isSafeInteger)) throw new Conflict('Quantity too large.');
  return {
    records: [...active.values()], balances, minimums, codes, total, needed, order, empty,
    overrides, orderRevision, draft, draftTotal
  };
}

export function fromBackup(backup) {
  let events;
  if (backup?.format === legacyKey) {
    events = z.array(z.strictObject(movement)).parse(backup.records)
      .map((record, i) => ({ ...record, kind: 'stock', id: `legacy-${i}` }));
  } else if (backup?.format === format && Array.isArray(backup.events)) {
    events = backup.events;
  } else {
    throw Error('Unknown backup format.');
  }
  replay(events);
  return events;
}

export function restoreData(events) {
  const { records, minimums, overrides } = replay(events);
  return { kind: 'restore', records, minimums: Object.fromEntries(minimums), overrides: Object.fromEntries(overrides) };
}

export function message(error) {
  return error instanceof z.ZodError ? 'Invalid entry. Check the belt number, date and whole quantities.' : error.message;
}
