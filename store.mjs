import { affectsInventory, describe, format, fromBackup, legacyKey, message, replay } from './ledger.mjs';

export const shared = location.protocol !== 'file:';
export const canRestore = !shared || ['localhost', '127.0.0.1'].includes(location.hostname);
const channel = new BroadcastChannel(format);
const initial = () => ({ shop: null, events: [], pending: [], conflicts: [], revision: null });
let db;
let localLock = Promise.resolve();

function randomId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  if (!crypto.getRandomValues) throw Error('Secure random IDs are unavailable. Update this browser before recording stock.');
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = [...bytes].map(value => value.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

async function withLock(callback) {
  if (navigator.locks) return navigator.locks.request(format, callback);
  let release;
  const waiting = new Promise(resolve => { release = resolve; });
  const previous = localLock;
  localLock = waiting;
  await previous;
  try { return await callback(); }
  finally { release(); }
}

async function storage(next, expectedRevision) {
  if (!shared) {
    if (next) {
      const saved = localStorage.getItem(format);
      const current = saved === null ? initial() : JSON.parse(saved);
      if (current.revision !== expectedRevision) throw Error('Another tab saved changes. Check stock and retry.');
      return localStorage.setItem(format, JSON.stringify(next));
    }
    const saved = localStorage.getItem(format);
    if (saved !== null) return JSON.parse(saved);
    const old = localStorage.getItem(legacyKey);
    return { ...initial(), events: old === null ? [] : fromBackup({ format: legacyKey, records: JSON.parse(old) }) };
  }
  if (!db) {
    db = await new Promise((resolve, reject) => {
      const request = indexedDB.open(format, 1);
      request.onupgradeneeded = () => request.result.createObjectStore('device');
      request.onerror = () => reject(request.error);
      request.onsuccess = () => resolve(request.result);
    });
  }
  return new Promise((resolve, reject) => {
    const tx = db.transaction('device', next ? 'readwrite' : 'readonly');
    const store = tx.objectStore('device');
    let result, failure;
    const request = store.get('ledger');
    request.onsuccess = () => {
      result = request.result ?? initial();
      if (next) {
        if (result.revision !== expectedRevision) {
          failure = Error('Another tab saved changes. Check stock and retry.');
          tx.abort();
          return;
        }
        store.put(next, 'ledger');
      }
    };
    tx.onerror = () => { failure = tx.error || Error('Device storage write failed.'); };
    tx.onabort = () => reject(failure || tx.error || Error('Device storage write failed.'));
    tx.oncomplete = () => resolve(next ? undefined : result);
  });
}

function action(data) {
  const event = { id: randomId(), at: new Date().toISOString(), ...data };
  if (event.items) event.items = event.items.map(item => ({ ...item, id: randomId() }));
  return event;
}

async function exchange(snapshot, pending) {
  const { shop, events } = snapshot;
  const response = await fetch('/sync', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ shop, cursor: events.length, tail: events.at(-1)?.id ?? null, pending }),
    signal: AbortSignal.timeout(15000)
  });
  if (!response.headers.get('content-type')?.includes('application/json')) {
    throw Error(`Shop PC did not return inventory data (${response.status}). Changes are still queued.`);
  }
  const result = await response.json();
  if (!response.ok) throw Error(result.error || `Sync failed (${response.status}).`);
  const accepted = new Set(result.events.map(event => event.id));
  const held = new Map(result.conflicts.map(item => [item.id, item.reason]));
  if (!result.shop || (shop && shop !== result.shop) || pending.some(e => !accepted.has(e.id) && !held.has(e.id))) {
    throw Error('Incomplete sync response. Changes are still queued.');
  }
  return {
    shop: result.shop, events: events.concat(result.events), pending: [],
    conflicts: snapshot.conflicts.concat(pending.filter(e => held.has(e.id)).map(event => ({ event, reason: held.get(event.id) })))
  };
}

export const store = {
  data: initial(), state: null, issue: '', syncing: false,

  async open(render, status, report) {
    this.render = render;
    this.status = status;
    this.data = await storage();
    if (!shared || this.data.shop) {
      this.state = replay(this.events());
      render();
    }
    channel.onmessage = async () => {
      try {
        const latest = await storage();
        if (latest.revision === this.data.revision) return;
        this.state = replay(latest.events.concat(latest.pending));
        this.data = latest;
        render();
        status();
      } catch (error) {
        report(`Cannot read device changes. ${message(error)}`);
      }
    };
    if (shared) {
      window.addEventListener('online', () => this.sync());
      window.addEventListener('focus', () => this.sync());
      setInterval(() => { if (!document.hidden) this.sync(); }, 5000);
      await this.sync();
    }
    status();
  },

  events() {
    return this.data.events.concat(this.data.pending);
  },

  async commit(update, change, redraw = true) {
    await withLock(async () => {
      // Read the latest revision inside the lock so quick taps build on one another.
      const snapshot = this.data;
      const next = update(snapshot);
      if (next === snapshot) return;
      const state = replay(next.events.concat(next.pending));
      next.revision = randomId();
      await storage(next, snapshot.revision);
      this.data = next;
      this.state = state;
      channel.postMessage(next.revision);
      if (redraw) this.render(change);
      this.status();
    });
  },

  async save(data, reviewId) {
    const event = reviewId && data.kind !== 'discard' ? data : action(data);
    const list = shared ? 'pending' : 'events';
    await this.commit(snapshot => {
      if (shared && !snapshot.shop) throw Error('Connect to the shop PC at least once before working offline.');
      const conflicts = snapshot.conflicts.filter(c => c.event.id !== reviewId);
      if (reviewId && conflicts.length === snapshot.conflicts.length) throw Error('This change was already reviewed.');
      return { ...snapshot, conflicts, [list]: snapshot[list].concat(event) };
    }, event, affectsInventory(event));
    if (shared) this.sync();
  },

  async sync() {
    if (!shared || this.syncing) return;
    this.syncing = true;
    try {
      do {
        const snapshot = this.data;
        const next = await exchange(snapshot, snapshot.pending);
        this.issue = '';
        if (!snapshot.shop || next.events.length !== snapshot.events.length || snapshot.pending.length) {
          const accepted = next.events.slice(snapshot.events.length).filter(affectsInventory);
          const pending = snapshot.pending.filter(affectsInventory);
          const redraw = !snapshot.shop || accepted.length !== pending.length ||
            accepted.some((e, i) => e.id !== pending[i].id);
          // Never overwrite changes made during a request. The PC deduplicates a resubmitted queue by ID.
          await this.commit(current => current === snapshot ? next : current, undefined, redraw);
        }
      } while (this.data.pending.length);
    } catch (error) {
      this.issue = error instanceof TypeError || error.name === 'TimeoutError'
        ? 'Shop PC unreachable. Keep this device’s data until sync completes.' : message(error);
    } finally {
      this.syncing = false;
      this.status();
    }
  },

  async resolve(conflict, discard) {
    const { event } = conflict;
    const choice = discard ? {
      kind: 'discard', target: event.id, description: `${event.code || ''} ${describe(event)}`.trim()
    } : event;
    await this.save(choice, event.id);
  },

  async restore(data) {
    if (!shared) return this.save(data);
    if (!canRestore) throw Error('Restore backups on the shop PC.');
    const snapshot = this.data;
    if (this.syncing || snapshot.pending.length || snapshot.conflicts.length) throw Error('Finish syncing and reviewing changes before restoring.');
    this.syncing = true;
    try {
      const next = await exchange(snapshot, [action(data)]);
      if (next.conflicts.length) throw Error(next.conflicts[0].reason);
      this.issue = '';
      await this.commit(current => {
        if (current !== snapshot) throw Error('Device data changed during restore. Sync and check stock before continuing.');
        return next;
      }, data);
    } finally {
      this.syncing = false;
    }
  }
};
