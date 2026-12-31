import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { BinaryBitmap, HybridBinarizer, QRCodeReader, RGBLuminanceSource } from '@zxing/library';
import { fromBackup, replay } from './ledger.mjs';
import { balance, button, download, find, quantity, setMinimum, tile } from './browser-helpers.mjs';

const windows = { skip: process.platform !== 'win32', timeout: 90000 };

async function synced(page) {
  try {
    await page.locator('#sync').filter({ hasText: /^Synced$/ }).waitFor();
  } catch (error) {
    const status = await page.locator('#sync, #problem, #syncProblem').allTextContents();
    throw Error(`Not synced: ${status.join(' ')}`, { cause: error });
  }
}

async function runShop(t) {
  const browser = await chromium.launch();
  const dir = await mkdtemp(join(tmpdir(), 'beltstock-exe-'));
  let child, url;
  async function stop() {
    if (!child?.pid || child.exitCode !== null) return;
    const closed = once(child, 'close');
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `Stop-Process -Id ${child.pid}`]);
    await closed;
  }
  async function restart() {
    await stop();
    child = spawn(join(import.meta.dirname, 'BeltStock.exe'), ['--no-open'], {
      env: { ...process.env, BELTSTOCK_DATA: dir, BELTSTOCK_PORT: '0' }, windowsHide: true
    });
    url = await new Promise((resolve, reject) => {
      let log = '';
      child.on('error', reject);
      child.stderr.on('data', chunk => { log += chunk; });
      child.stdout.on('data', chunk => {
        log += chunk;
        const match = log.match(/BeltStock: (http:\/\/127\.0\.0\.1:\d+)/);
        if (match) resolve(match[1]);
      });
      child.once('exit', () => reject(Error(log)));
    });
  }
  t.after(async () => {
    await browser.close();
    await stop();
    await rm(dir, { recursive: true });
  });
  await restart();
  async function device(width = 1280) {
    const page = await browser.newPage({ viewport: { width, height: 800 } });
    page.setDefaultTimeout(12000);
    page.on('pageerror', error => assert.fail(error.message));
    await page.goto(url);
    await synced(page);
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    return page;
  }
  async function files() {
    const backup = await readFile(join(dir, 'BeltStock-backup.json'));
    const events = fromBackup(JSON.parse(backup));
    const log = await readFile(join(dir, 'actions.jsonl'), 'utf8');
    const lines = log === '' ? [] : log.trimEnd().split('\n');
    assert.deepEqual(lines.map(line => JSON.parse(line).event), events);
    return { backup, events, state: replay(events) };
  }
  return { device, files, restart };
}

async function disconnect(page) {
  // Chromium can deliver a loopback POST even after a route abort on reload.
  // Fail the fetch before it reaches the network; the real worker still handles offline navigation.
  const isolate = () => {
    const fetch = window.fetch.bind(window);
    window.fetch = (url, options) => !navigator.onLine && url === '/sync'
      ? Promise.reject(new TypeError('Offline')) : fetch(url, options);
  };
  await page.addInitScript(isolate);
  await page.evaluate(isolate);
  await page.context().setOffline(true);
}

async function reconnectForReview(page) {
  await page.context().setOffline(false);
  await page.locator('#sync').filter({ hasText: 'Review (1)' }).waitFor();
}

async function change(page, code, name, expected) {
  await button(tile(page, code), name).click();
  await balance(page, code, expected);
}

test('the Windows EXE serves offline clients, reconciles sales and retains conflicts across reloads',
  windows, async t => {
    const { device, files } = await runShop(t);
    const pc = await device();
    await change(pc, 'A50', 'Add stock', 1);
    await synced(pc);
    const phone = await device(390);
    await balance(phone, 'A50', 1);
    await disconnect(phone);
    await change(phone, 'A50', 'Sell', 0);
    await change(phone, 'A51', 'Add stock', 1);
    await phone.reload();
    await phone.locator('#sync').filter({ hasText: '2 queued' }).waitFor();
    await phone.locator('#syncProblem').filter({ hasText: 'unreachable' }).waitFor();
    await balance(phone, 'A51', 1);
    assert.equal((await files()).events.length, 1);
    await change(pc, 'A50', 'Sell', 0);
    await synced(pc);
    await reconnectForReview(phone);
    await phone.reload();
    await phone.locator('#sync').filter({ hasText: 'Review (1)' }).click();
    assert.match(await phone.locator('#conflicts').innerText(), /Insufficient stock for A50/);
    await balance(pc, 'A51', 1);
    await change(pc, 'A50', 'Add stock', 1);
    await synced(pc);
    await button(phone, 'Sync now').click();
    await balance(phone, 'A50', 1);
    await button(phone, 'Retry').click();
    await synced(phone);
    await balance(pc, 'A50', 0);
    const { state } = await files();
    assert.equal(state.total, 1);
    assert.equal(state.records.length, 5);
    assert.equal(state.balances.get('A51'), 1);
  });

test('private device setup shows a decodable QR, the installable manifest and the signed APK download',
  windows, async t => {
    const { device } = await runShop(t);
    const page = await device();
    const manifest = await page.evaluate(async () => (await fetch(document.querySelector('link[rel=manifest]').href)).json());
    assert.equal(manifest.display, 'standalone');
    assert.deepEqual(manifest.icons.map(icon => icon.sizes), ['192x192', '512x512']);
    await button(page, 'Install and share').click();
    await page.locator('#deviceHint').filter({ hasText: /Tailscale|Private shop link detected/ }).waitFor();
    assert.match(await page.locator('#serveCommand').textContent(), new RegExp(`:${new URL(page.url()).port}$`));
    const input = page.getByLabel('Private shop link');
    await input.fill('https://example.com/');
    await button(page, 'Show QR').click();
    await page.locator('#devices .error').filter({ hasText: /ts.net/ }).waitFor();
    const url = 'https://shop.example.ts.net:8443/';
    await input.fill(url);
    await button(page, 'Show QR').click();
    const { width, data } = await page.locator('#qr').evaluate(canvas => {
      const { width, height } = canvas;
      const pixels = canvas.getContext('2d').getImageData(0, 0, width, height).data;
      return { width, data: Array.from(pixels.filter((_, i) => i % 4 === 0)) };
    });
    const image = new RGBLuminanceSource(Uint8ClampedArray.from(data), width, width);
    assert.equal(new QRCodeReader().decode(new BinaryBitmap(new HybridBinarizer(image))).getText(), url);
    const downloaded = page.waitForEvent('download');
    await page.getByRole('link', { name: 'Download Android APK' }).click();
    const apk = await readFile(await (await downloaded).path());
    assert.ok(apk.equals(await readFile(join(import.meta.dirname, 'BeltStock.apk'))));
  });

test('offline counts and purchase drafts sync without changing actual sales or overwriting live stock',
  windows, async t => {
    const { device, files } = await runShop(t);
    const pc = await device();
    const phone = await device(390);
    await disconnect(phone);
    await button(phone, 'Bulk edit').click();
    await phone.getByLabel('Available for A50').fill('3');
    await phone.getByLabel('Count minimum for A50').fill('5');
    await button(phone, 'Preview changes').click();
    await button(phone, 'Confirm changes').click();
    await balance(phone, 'A50', 3);
    await button(phone, 'Generate order').click();
    await phone.getByLabel('Belt to add').fill('B24');
    await button(phone, 'Add item').click();
    await phone.getByLabel('Order quantity for B24').waitFor();
    await phone.reload();
    await balance(phone, 'A50', 3);
    await phone.locator('#sync').filter({ hasText: '3 queued' }).waitFor();
    assert.equal((await files()).events.length, 0);
    await phone.context().setOffline(false);
    await synced(phone);
    assert.deepEqual((await files()).events.map(event => event.kind), ['count', 'activity', 'order']);
    await balance(pc, 'A50', 3);
    await button(pc, 'Generate order').click();
    assert.equal(await pc.getByLabel('Order quantity for A50').inputValue(), '2');
    const editing = pc.getByLabel('Order quantity for B24');
    assert.equal(await editing.inputValue(), '1');
    await editing.fill('6');
    await change(phone, 'A51', 'Add stock', 1);
    await synced(phone);
    await balance(pc, 'A51', 1);
    assert.equal(await editing.inputValue(), '6');
    await editing.press('Escape');
    assert.equal(await editing.inputValue(), '1');
    await button(pc, 'Close order').click();
    await button(phone, 'Bulk edit').click();
    await phone.getByLabel('Available for A50').fill('8');
    await button(phone, 'Preview changes').click();
    await change(pc, 'A50', 'Sell', 2);
    await synced(pc);
    await balance(phone, 'A50', 2);
    await button(phone, 'Confirm changes').click();
    await phone.locator('#bulk .error').filter({ hasText: /A50 changed/ }).waitFor();
    const { state } = await files();
    assert.equal(state.balances.get('A50'), 2);
    assert.equal(state.draftTotal, 4);
  });

test('a lost confirmation and another tap in flight sync exactly once', windows, async t => {
  const { device, files } = await runShop(t);
  const page = await device();
  const release = Promise.withResolvers();
  await page.route('**/sync', async route => {
    if (!route.request().postDataJSON().pending.length) return route.continue();
    await route.fetch();
    await release.promise;
    await route.abort('connectionfailed');
  });
  try {
    await change(page, 'A50', 'Add stock', 1);
    await change(page, 'A51', 'Add stock', 1);
    await page.locator('#sync').filter({ hasText: '2 queued' }).waitFor();
  } finally {
    release.resolve();
  }
  await page.locator('#syncProblem').filter({ hasText: 'unreachable' }).waitFor();
  assert.equal((await files()).events.length, 1);
  await page.unroute('**/sync');
  await page.locator('#sync').click();
  await button(page, 'Sync now').click();
  await synced(page);
  const { events, state } = await files();
  assert.deepEqual(events.map(event => event.code), ['A50', 'A51']);
  assert.equal(state.total, 2);
});

test('bulk reversals sync, restore holds stale work and a fresh EXE keeps the stock, minimum and audit', windows, async t => {
  const { device, files, restart } = await runShop(t);
  const pc = await device();
  await find(pc, 'A50');
  await quantity(pc).fill('6');
  await change(pc, 'A50', 'Add stock', 6);
  await synced(pc);
  await setMinimum(pc, 'A50', 5);
  await synced(pc);
  await quantity(pc).fill('3');
  await change(pc, 'A50', 'Sell', 3);
  await synced(pc);
  await button(pc, 'Generate order').click();
  await download(pc, 'Download Excel');
  await button(pc, 'Close order').click();
  await button(pc, 'A series').click();
  for (const code of ['A20', 'A21']) {
    await change(pc, code, 'Add stock', 1);
    await synced(pc);
  }
  const { backup } = await files();
  const phone = await device(390);
  await balance(phone, 'A50', 3);
  await balance(phone, 'A21', 1);
  await button(pc, 'History').click();
  const entries = pc.locator('.entry input');
  await entries.nth(0).check();
  await entries.nth(1).check();
  await button(pc, 'Delete additions').click();
  await button(pc, 'Confirm delete').click();
  await entries.nth(2).waitFor({ state: 'detached' });
  await synced(pc);
  await pc.getByLabel('Select shown').check();
  await button(pc, 'Undo selected').click();
  await button(pc, 'Confirm undo').click();
  await entries.first().waitFor({ state: 'detached' });
  await synced(pc);
  await button(pc, 'Close history').click();
  await balance(phone, 'A50', 0);
  await balance(phone, 'A21', 0);
  await disconnect(phone);
  await change(phone, 'A52', 'Add stock', 1);
  await phone.locator('#syncProblem').filter({ hasText: 'unreachable' }).waitFor();
  await button(pc, 'Backup').click();
  await pc.locator('#upload').setInputFiles({ name: 'copy.json', mimeType: 'application/json', buffer: backup });
  await button(pc, 'Replace inventory').click();
  await balance(pc, 'A50', 3);
  await reconnectForReview(phone);
  await phone.locator('#sync').click();
  assert.match(await phone.locator('#conflicts').innerText(), /Shop data was restored/);
  await balance(phone, 'A52', 0);
  phone.once('dialog', dialog => dialog.accept());
  await button(phone, 'Discard').click();
  await synced(phone);
  const { events } = await files();
  assert.deepEqual(events.map(event => event.action || event.kind), [
    'stock', 'minimum', 'stock', 'Generate order', 'Export order', 'stock', 'stock', 'delete', 'undo', 'restore', 'discard'
  ]);
  assert.match(events.at(-1).description, /A52 Added 1/);
  await pc.close();
  await phone.close();
  await restart();
  const reopened = await device();
  await balance(reopened, 'A50', 3);
  await balance(reopened, 'A52', 0);
  assert.equal(await reopened.locator('#needCount').innerText(), '2');
  assert.deepEqual((await files()).events, events);
});
