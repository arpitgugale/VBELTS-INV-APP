import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { actionSchema, affectsInventory, canReceive, Conflict, format, message, replay } from './ledger.mjs';

const requestSchema = z.strictObject({
  shop: z.uuid().nullable(), cursor: z.int().nonnegative(), tail: z.uuid().nullable(),
  pending: z.array(actionSchema)
});
class RequestError extends Error {
  constructor(status, text) {
    super(text);
    this.status = status;
  }
}

function replaceFile(path, text) {
  writeFileSync(`${path}.tmp`, text, { flush: true });
  renameSync(`${path}.tmp`, path);
}

function openShop(folder) {
  mkdirSync(folder, { recursive: true });
  const file = join(folder, 'inventory.sqlite');
  const backup = join(folder, 'BeltStock-backup.json');
  const log = join(folder, 'actions.jsonl');
  if (!statSync(file, { throwIfNoEntry: false })?.size && (existsSync(backup) || existsSync(log))) {
    throw Error('Database missing or empty. Keep the backup and log safe. Start in an empty data folder and restore the backup.');
  }
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS shop (id TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS actions (seq INTEGER PRIMARY KEY, id TEXT UNIQUE, event TEXT NOT NULL,
      received TEXT NOT NULL, source TEXT NOT NULL);
  `);
  if (!db.prepare('SELECT id FROM shop').get()) db.prepare('INSERT INTO shop VALUES (?)').run(randomUUID());
  const shop = db.prepare('SELECT id FROM shop').get().id;
  const after = db.prepare('SELECT event FROM actions WHERE seq > ? ORDER BY seq');
  const existing = db.prepare('SELECT event FROM actions WHERE id = ?');
  const insert = db.prepare('INSERT INTO actions(id,event,received,source) VALUES (?,?,?,?)');
  const read = cursor => after.all(cursor).map(row => JSON.parse(row.event));
  let dirty = true;

  // SQLite is authoritative. Refresh both readable copies after commit and on restart.
  function publish() {
    const rows = db.prepare('SELECT seq,received,source,event FROM actions ORDER BY seq').all()
      .map(row => ({ ...row, event: JSON.parse(row.event) }));
    replaceFile(backup, JSON.stringify({ format, events: rows.map(row => row.event) }));
    replaceFile(log, rows.map(row => JSON.stringify(row) + '\n').join(''));
    dirty = false;
  }
  try {
    replay(read(0));
    publish();
  } catch (error) {
    db.close();
    throw error;
  }

  function sync(input, remote) {
    const { shop: expected, cursor, tail, pending } = requestSchema.parse(input);
    if ((expected !== shop && (expected !== null || cursor || pending.length)) ||
        (cursor ? db.prepare('SELECT id FROM actions WHERE seq=?').get(cursor)?.id !== tail : tail !== null)) {
      throw new RequestError(409, 'Different shop or history. Back up this device before connecting to the correct shop.');
    }
    const conflicts = [];
    if (pending.length) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const events = read(0);
        const restored = events.slice(cursor).some(event => event.kind === 'restore');
        for (const event of pending) {
          const encoded = JSON.stringify(event);
          const previous = existing.get(event.id);
          if (previous) {
            if (previous.event !== encoded) throw new RequestError(409, 'An action ID was already used with different data.');
            continue;
          }
          if (event.kind === 'restore') {
            if (remote) throw new RequestError(403, 'Only the shop PC can restore backups.');
            if (pending.length !== 1 || cursor !== events.length) throw new RequestError(409, 'Stock changed. Sync before restoring.');
          }
          if ('code' in event && !canReceive(event.code) && (event.kind !== 'stock' || event.change > 0)) {
            throw new RequestError(400, 'Belt number outside the allowed range.');
          }
          try {
            if (restored && affectsInventory(event)) throw new Conflict('Shop data was restored. Review before retrying.');
            replay([...events, event]);
          } catch (error) {
            if (!(error instanceof Conflict)) throw error;
            conflicts.push({ id: event.id, reason: error.message });
            continue;
          }
          insert.run(event.id, encoded, new Date().toISOString(), remote ? 'Tailnet' : 'Shop PC');
          events.push(event);
          dirty = true;
        }
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    }
    if (dirty) {
      try {
        publish();
      } catch (error) {
        console.error('Backup or action log write failed:', error.message);
        throw new RequestError(503, 'PC file backup failed. Check free space and permissions. Keep queued changes for automatic retry.');
      }
    }
    return { shop, events: read(cursor), conflicts };
  }
  return { sync, close: () => db.close() };
}

async function readJson(req) {
  if (req.headers['content-type'] !== 'application/json') throw new RequestError(400, 'Expected JSON.');
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 32 * 1024 * 1024) throw new RequestError(413, 'Sync request exceeds 32 MB.');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString());
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw new RequestError(400, 'Invalid JSON.');
  }
}

export function createHost(folder, assets, connection) {
  const shop = openShop(folder);
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
    try {
      const host = req.headers.host || '';
      const remote = !/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host) || !!req.headers['x-forwarded-for'] || !!req.headers['tailscale-user-login'];
      if (remote && (!req.headers['tailscale-user-login'] || !/^[a-z0-9.-]+\.ts\.net(:\d+)?$/i.test(host))) {
        throw new RequestError(403, 'Use localhost or private Tailscale Serve.');
      }
      if (req.method === 'POST' && req.url === '/sync') {
        if (req.headers.origin !== `${remote ? 'https' : 'http'}://${host}`) throw new RequestError(403, 'Invalid origin.');
        const result = shop.sync(await readJson(req), remote);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(result));
        return;
      }
      if (req.method === 'GET' && req.url === '/connection' && !remote && connection) {
        const details = await connection(server.address().port);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(details));
        return;
      }
      if (req.method !== 'GET' || !Object.hasOwn(assets, req.url)) throw new RequestError(404, 'Not found.');
      const { type, data, download } = assets[req.url];
      if (download) res.setHeader('Content-Disposition', `attachment; filename="${download}"`);
      res.writeHead(200, { 'Content-Type': type });
      res.end(data);
    } catch (error) {
      const status = error instanceof RequestError ? error.status : error instanceof z.ZodError ? 400 : 500;
      if (status === 500) console.error('Host error:', error.message);
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: status === 500 ? 'Shop PC error. Keep changes queued and check the PC.' : message(error) }));
    }
  });
  server.on('close', shop.close);
  return server;
}
