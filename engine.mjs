import { z } from 'zod';
import { actionSchema, affectsInventory, canReceive, Conflict, format, message, replay } from './ledger.mjs';

// The shop's sync rules, independent of storage. The Windows host (SQLite via Node) and the
// Android host (SQLite via Java, this file running in a hidden WebView) both use it.
const requestSchema = z.strictObject({
  shop: z.uuid().nullable(), cursor: z.int().nonnegative(), tail: z.uuid().nullable(),
  pending: z.array(actionSchema)
});

export class RequestError extends Error {
  constructor(status, text) {
    super(text);
    this.status = status;
  }
}

export const statusOf = error => error instanceof RequestError ? error.status : error instanceof z.ZodError ? 400 : 500;

// `added` must be saved by the caller, in order, before the response is sent.
export function createEngine(shop, saved) {
  let events = [...saved];
  replay(events);
  const encoded = new Map(events.map(event => [event.id, JSON.stringify(event)]));

  function sync(input, remote) {
    const { shop: expected, cursor, tail, pending } = requestSchema.parse(input);
    if ((expected !== shop && (expected !== null || cursor || pending.length)) ||
        (cursor ? events[cursor - 1]?.id !== tail : tail !== null)) {
      throw new RequestError(409, 'Different shop or history. Back up this device before connecting to the correct shop.');
    }
    const conflicts = [], added = [], next = [...events], seen = new Map(encoded);
    if (pending.length) {
      const restored = next.slice(cursor).some(event => event.kind === 'restore');
      for (const event of pending) {
        const text = JSON.stringify(event);
        const previous = seen.get(event.id);
        if (previous !== undefined) {
          if (previous !== text) throw new RequestError(409, 'An action ID was already used with different data.');
          continue;
        }
        if (event.kind === 'restore') {
          if (remote) throw new RequestError(403, 'Only the shop device can restore backups.');
          if (pending.length !== 1 || cursor !== next.length) throw new RequestError(409, 'Stock changed. Sync before restoring.');
        }
        if ('code' in event && !canReceive(event.code) && (event.kind !== 'stock' || event.change > 0)) {
          throw new RequestError(400, 'Belt number outside the allowed range.');
        }
        try {
          if (restored && affectsInventory(event)) throw new Conflict('Shop data was restored. Review before retrying.');
          replay([...next, event]);
        } catch (error) {
          if (!(error instanceof Conflict)) throw error;
          conflicts.push({ id: event.id, reason: error.message });
          continue;
        }
        next.push(event);
        seen.set(event.id, text);
        added.push({ id: event.id, text });
      }
    }
    // Committing in memory happens only after every pending action was checked.
    events = next;
    for (const { id, text } of added) encoded.set(id, text);
    return { added, result: { shop, events: events.slice(cursor), conflicts } };
  }

  return { sync, count: () => events.length, ledger: () => ({ format, events }) };
}

// One call for runtimes that cannot throw across a native boundary.
export function respond(engine, body, remote) {
  try {
    const { added, result } = engine.sync(JSON.parse(body), remote);
    return { status: 200, added, body: result };
  } catch (error) {
    const status = error instanceof SyntaxError ? 400 : statusOf(error);
    return { status, added: [], body: { error: status === 500 ? 'Shop error. Keep changes queued.' : message(error) } };
  }
}
