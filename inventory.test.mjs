import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import readXlsx from 'read-excel-file/node';
import writeXlsx from 'write-excel-file/node';
import { balance, button, download, find, quantity, setMinimum, tile } from './browser-helpers.mjs';

const app = new URL('./V-Belt Inventory.html', import.meta.url).href;
let browser;
before(async () => { browser = await chromium.launch(); });
after(async () => { await browser?.close(); });

async function open(t, width = 1200) {
  const context = await browser.newContext({ offline: true, viewport: { width, height: 850 } });
  t.after(() => context.close());
  context.setDefaultTimeout(3000);
  const page = await context.newPage();
  page.on('pageerror', error => assert.fail(error.message));
  await page.goto(app);
  return page;
}

const ranges = [['A', 20, 108], ['B', 24, 200], ['C', 35, 170]];
const allCodes = ranges.flatMap(([letter, start, end]) =>
  Array.from({ length: end - start + 1 }, (_, i) => letter + (start + i)));

test('all 402 square tiles, balances and both actions fit in one desktop window', async t => {
  const page = await open(t, 360);
  await button(page, 'All').click();
  assert.equal(await page.locator('[data-code]').count(), 402);
  assert.deepEqual(await page.locator('.code').allTextContents(), allCodes);
  for (const [width, height] of [[1280, 640], [1024, 600], [1024, 768], [1366, 768], [1920, 1080]]) {
    await page.setViewportSize({ width, height });
    const result = await page.evaluate(async () => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const panel = document.querySelector('.panel');
      const badTiles = [...document.querySelectorAll('[data-code]')].filter(item => {
        const box = item.getBoundingClientRect();
        if (box.width < 30 || Math.abs(box.width - box.height) > 1 ||
            box.left < 0 || box.top < 0 || box.right > innerWidth || box.bottom > innerHeight) return true;
        const min = item.querySelector('.tileMin input')?.getBoundingClientRect();
        if (!min || min.height < 8 || min.width < 6 || min.right > box.right + 1) return true;
        return ['.code', '.balance', '[aria-label="Sell"]', '[aria-label="Add stock"]'].some(selector => {
          const child = item.querySelector(selector)?.getBoundingClientRect();
          return !child || child.width < 10 || child.height < 9 || child.bottom > box.bottom + 1;
        });
      }).map(item => item.dataset.code);
      const groups = [...panel.querySelectorAll('[data-series]')].map(el => el.getBoundingClientRect());
      return {
        badTiles,
        scroll: panel.scrollWidth > panel.clientWidth || panel.scrollHeight > panel.clientHeight,
        separated: groups.length === 3 && groups[0].right < groups[1].left && groups[1].right < groups[2].left
      };
    });
    assert.deepEqual(result, { badTiles: [], scroll: false, separated: true }, `${width} x ${height}`);
  }
});

test('series filters show every matching belt and reject both out-of-range neighbors', async t => {
  const page = await open(t);
  for (const [letter, first, last] of ranges) {
    await button(page, `${letter} series`).click();
    assert.deepEqual(await page.locator('.code').allTextContents(), allCodes.filter(code => code.startsWith(letter)));
    for (const code of [letter + (first - 1), `${letter.toLowerCase()}-${last + 1}`]) {
      await find(page, code);
      assert.equal(await page.locator('[data-code]').count(), 0);
      assert.match(await page.locator('#empty').innerText(), new RegExp(`${letter}${first}.*${letter}${last}`));
    }
  }
});

test('previously saved sizes outside each range can be sold without losing history', async t => {
  const page = await open(t);
  const oldCodes = ['A19', 'B23', 'C171'];
  await page.evaluate(codes => {
    const entries = codes.map(code => ({ code, change: 1, at: '2026-12-01T12:00:00.000Z' }));
    localStorage.setItem('beltstock.inventory.v1', JSON.stringify(entries));
  }, oldCodes);
  await page.reload();
  for (const code of oldCodes) {
    await find(page, code);
    await balance(page, code, 1);
    assert.ok(await button(page, 'Add stock').isDisabled());
    await button(page, 'Sell').click();
    await tile(page, code).waitFor({ state: 'detached' });
  }
  await button(page, 'History').click();
  for (const code of oldCodes) {
    assert.equal(await page.getByRole('dialog').getByText(code, { exact: true }).count(), 2);
  }
});

test('look up exact codes, receive stock, sell, and retain dated history across reloads', async t => {
  const page = await open(t);
  await find(page, 'a-042');
  await balance(page, 'A42', 0);
  assert.equal(await page.locator('[data-code]').count(), 1);
  assert.ok(await button(page, 'Sell').isDisabled());
  await quantity(page).fill('10');
  await button(page, 'Add stock').click();
  await balance(page, 'A42', 10);
  await button(page, 'Increase quantity').click();
  await button(page, 'Sell').click();
  await balance(page, 'A42', 8);
  await page.reload();
  await find(page, '42');
  await balance(page, 'A42', 8);
  await balance(page, 'B42', 0);
  await balance(page, 'C42', 0);
  await button(page, 'History').click();
  assert.equal(await page.locator('time').count(), 2);
  assert.match(await page.getByRole('dialog').innerText(), /Sold/);
  await button(page, 'Undo last entry').click();
  await button(page, 'Confirm undo').click();
  await button(page, 'Close history').click();
  await balance(page, 'A42', 10);
});

test('entering quantities for several sizes keeps each pending quantity independent', async t => {
  const page = await open(t);
  await find(page, '42');
  const a = tile(page, 'A42');
  const b = tile(page, 'B42');
  await quantity(a).fill('6');
  await quantity(b).fill('5');
  await button(a, 'Add stock').click();
  await balance(page, 'A42', 6);
  assert.equal(await quantity(a).inputValue(), '1');
  assert.equal(await quantity(b).inputValue(), '5');
  await button(b, 'Add stock').click();
  await balance(page, 'B42', 5);
  assert.equal(await page.locator('#total').innerText(), '11');
  assert.equal(await page.locator('#sizes').innerText(), '2');
  await page.keyboard.press('/');
  await page.keyboard.type('B42');
  await page.keyboard.press('Enter');
  await page.keyboard.type('3');
  await button(page, 'Decrease quantity').click();
  await button(page, 'Sell').click();
  await balance(page, 'B42', 3);
});

test('tile controls make single changes and selecting the number allows a bulk change', async t => {
  const page = await open(t);
  await button(page, 'All').click();
  const belt = tile(page, 'B200');
  assert.ok(await button(belt, 'Sell').isDisabled());
  await button(belt, 'Add stock').click();
  await balance(page, 'B200', 1);
  await button(belt, 'Sell').click();
  await balance(page, 'B200', 0);
  assert.ok(await button(belt, 'Sell').isDisabled());
  assert.equal(await page.locator('[data-code]').count(), 402);
  await tile(page, 'C170').locator('.code').click();
  await quantity(page).fill('12');
  await button(page, 'Add stock').click();
  await balance(page, 'C170', 12);
  await button(page, 'All').click();
  await balance(page, 'C170', 12);
  await balance(page, 'B200', 0);
});

test('two quick taps are two entries even if the first write is still pending', async t => {
  const page = await open(t);
  await button(tile(page, 'A50'), 'Add stock').evaluate(add => { add.click(); add.click(); });
  await balance(page, 'A50', 2);
  assert.equal(await page.locator('#problem').innerText(), '');
  assert.match(await page.locator('#toast').innerText(), /2 available/);
  await page.reload();
  await balance(page, 'A50', 2);
  await button(page, 'History').click();
  assert.equal(await page.locator('.entry').count(), 2);
});

test('saving the quantity or the minimum does not clear the other unfinished input', async t => {
  const page = await open(t);
  await find(page, 'A50');
  const minimum = page.getByLabel('Minimum stock', { exact: true });
  await minimum.fill('5');
  await quantity(page).fill('6');
  await button(page, 'Add stock').click();
  await balance(page, 'A50', 6);
  assert.equal(await minimum.inputValue(), '5');
  await quantity(page).fill('3');
  await button(page, 'Save minimum').click();
  await page.getByText('Minimum saved for A50: 5', { exact: true }).waitFor();
  assert.equal(await quantity(page).inputValue(), '3');
  await button(page, 'Sell').click();
  await balance(page, 'A50', 3);
  assert.equal(await quantity(page).inputValue(), '1');
  assert.equal(await page.locator('#needCount').innerText(), '2');
});

test('a failed write reports the error without changing stock or history', async t => {
  const page = await open(t);
  await find(page, 'C70');
  await page.evaluate(() => {
    Storage.prototype.setItem = () => { throw new Error('No space left'); };
  });
  await button(page, 'Add stock').click();
  await page.getByRole('alert').filter({ hasText: 'Not saved. No space left' }).waitFor();
  await balance(page, 'C70', 0);
  await button(page, 'History').click();
  assert.match(await page.getByRole('dialog').innerText(), /No stock changes/);
});

test('two tabs cannot both sell the last piece', async t => {
  const page = await open(t);
  await find(page, 'B100');
  await button(page, 'Add stock').click();
  await balance(page, 'B100', 1);
  const other = await page.context().newPage();
  await other.goto(app);
  await find(other, 'B100');
  await balance(other, 'B100', 1);
  await Promise.all([page, other].map(tab => button(tab, 'Sell').evaluate(el => el.click())));
  await balance(page, 'B100', 0);
  await balance(other, 'B100', 0);
  await page.reload();
  await button(page, 'History').click();
  assert.equal(await page.locator('time').count(), 2);
});

test('whole quantities, no overselling, custom sizes and mobile filtering', async t => {
  const page = await open(t, 360);
  assert.equal(await page.locator('[data-code]').count(), 89);
  assert.ok((await tile(page, 'A50').boundingBox()).width >= 78);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await find(page, 'C100');
  await balance(page, 'C100', 0);
  await find(page, 'D15');
  await balance(page, 'D15', 0);
  await find(page, 'B126');
  for (const invalid of ['-2', '0', '1.5', '']) {
    await quantity(page).fill(invalid);
    assert.ok(await button(page, 'Add stock').isDisabled());
  }
  await quantity(page).fill('3');
  await button(page, 'Add stock').click();
  await balance(page, 'B126', 3);
  await quantity(page).fill('4');
  assert.ok(await button(page, 'Sell').isDisabled());
  await button(page, 'B series').click();
  await page.getByLabel('In stock only').check();
  await balance(page, 'B126', 3);
  assert.equal(await page.locator('[data-code]').count(), 1);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await find(page, 'A0');
  assert.equal(await page.locator('[data-code]').count(), 0);
});

test('restore validates the entire backup before replacing stock, and CSV reflects it', async t => {
  const page = await open(t);
  await find(page, 'A20');
  await button(page, 'Add stock').click();
  await balance(page, 'A20', 1);
  await button(page, 'Backup').click();
  const backup = (await download(page, 'Download backup')).toString();
  const file = page.locator('#backup input[type=file]');
  const upload = text => file.setInputFiles({ name: 'stock.json', mimeType: 'application/json', buffer: Buffer.from(text) });
  await upload(backup.replace('"change":1', '"change":-1'));
  await page.getByRole('alert').filter({ hasText: /invalid/i }).waitFor();
  await button(page, 'Close backup').click();
  await balance(page, 'A20', 1);
  await button(page, 'Sell').click();
  await balance(page, 'A20', 0);
  await button(page, 'Backup').click();
  await upload(backup);
  await button(page, 'Replace inventory').click();
  await balance(page, 'A20', 1);
  await button(page, 'Backup').click();
  const csv = (await download(page, 'Export stock CSV')).toString();
  assert.match(csv, /A20,1\r\n/);
  const sizes = csv.trim().split('\r\n').slice(1).map(row => row.split(',')[0]);
  assert.deepEqual(sizes, allCodes);
});

test('A opens with readable squares; minimums drive the order, Excel and the 101-piece prompt', async t => {
  const page = await open(t);
  assert.equal(await button(page, 'A series').getAttribute('aria-pressed'), 'true');
  assert.ok((await tile(page, 'A50').boundingBox()).width >= 94);
  await find(page, 'A50');
  await quantity(page).fill('6');
  await button(page, 'Add stock').click();
  await balance(page, 'A50', 6);
  await setMinimum(page, 'A50', 5);
  await button(page, 'Generate order').click();
  assert.equal(await page.getByRole('dialog').getByText('A50', { exact: true }).count(), 0);
  await button(page, 'Close order').click();
  await quantity(page).fill('3');
  await button(page, 'Sell').click();
  await balance(page, 'A50', 3);
  await button(page, 'Generate order').click();
  const xlsx = await download(page, 'Download Excel');
  const rows = await readXlsx(xlsx, { sheet: 'Order' });
  const header = ['Belt', 'In stock', 'Minimum', 'Order qty'];
  assert.deepEqual(rows, [header, ['A50', 3, 5, 2]]);
  const empty = await readXlsx(xlsx, { sheet: 'Out of stock' });
  assert.deepEqual(empty, [header, ...allCodes.filter(code => code !== 'A50').map(code => [code, 0, 0, 0])]);
  await page.locator('#emptySizes').click();
  assert.equal(await page.locator('#order tbody tr').count(), 401);
  await button(page, 'Close order').click();
  await setMinimum(page, 'A50', 103);
  assert.equal(await page.locator('#reorderAlert').isVisible(), false);
  await button(page, 'Sell').click();
  await page.locator('#reorderAlert').filter({ hasText: '101' }).waitFor();
  await page.reload();
  await page.locator('#reorderAlert').filter({ hasText: '101' }).waitFor();
  await button(tile(page, 'A50'), 'Add stock').click();
  await page.locator('#reorderAlert').waitFor({ state: 'hidden' });
});

test('multiple additions and sales can be reversed without deleting audit records', async t => {
  const page = await open(t);
  for (const code of ['A20', 'A21', 'A22']) {
    await button(tile(page, code), 'Add stock').click();
    await balance(page, code, 1);
  }
  await button(tile(page, 'A22'), 'Sell').click();
  await balance(page, 'A22', 0);
  await button(page, 'History').click();
  const entries = page.locator('#entries input[type=checkbox]');
  await entries.nth(2).check();
  await entries.nth(3).check();
  await button(page, 'Delete additions').click();
  await button(page, 'Confirm delete').click();
  await entries.nth(2).waitFor({ state: 'detached' });
  assert.equal(await entries.count(), 2);
  await entries.first().check();
  await entries.last().check();
  await button(page, 'Undo selected').click();
  await button(page, 'Confirm undo').click();
  await page.getByText('No stock changes yet.', { exact: true }).waitFor();
  await button(page, 'Close history').click();
  await button(page, 'Backup').click();
  const log = (await download(page, 'Download log')).toString().trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(log.slice(0, 6).map(e => e.kind), ['stock','stock','stock','stock','delete','undo']);
  await page.reload();
  assert.equal(await page.locator('#total').innerText(), '0');
});

test('edit a minimum on a square; adjust, remove, export and reset a persistent purchase order', async t => {
  const page = await open(t, 390);
  const min = page.getByLabel('Minimum for A50', { exact: true });
  await min.fill('5');
  await min.press('Enter');
  await page.getByText('Minimum saved for A50: 5').waitFor();
  await min.fill('99');
  await min.press('Escape');
  assert.equal(await min.inputValue(), '5');
  await button(page, 'Generate order').click();
  await button(page, 'Remove A50').click();
  await page.locator('#orderSummary').filter({ hasText: '0 pieces' }).waitFor();
  await button(page, 'Out of stock (402)').click();
  await button(page, 'Add B24 to order').click();
  const qty = page.getByLabel('Order quantity for B24');
  await qty.fill('7');
  await qty.press('Enter');
  await page.locator('#orderSummary').filter({ hasText: '7 pieces' }).waitFor();
  await page.getByLabel('Belt to add').fill('c35');
  await page.getByLabel('Pieces to add').fill('2');
  await button(page, 'Add item').click();
  await page.locator('#orderSummary').filter({ hasText: '9 pieces' }).waitFor();
  const excel = await download(page, 'Download Excel');
  assert.deepEqual((await readXlsx(excel)).slice(1), [['B24', 0, 0, 7], ['C35', 0, 0, 2]]);
  await page.reload();
  assert.equal(await min.inputValue(), '5');
  assert.equal(await page.locator('#needCount').innerText(), '5');
  await button(page, 'Generate order').click();
  assert.equal(await qty.inputValue(), '7');
  assert.ok(await page.locator('#order').evaluate(el => el.scrollWidth <= el.clientWidth));
  page.once('dialog', dialog => dialog.accept());
  await button(page, 'Reset to suggested').click();
  await page.locator('#orderSummary').filter({ hasText: '5 pieces' }).waitFor();
  assert.equal(await page.getByLabel('Order quantity for A50').inputValue(), '5');
  assert.equal(await page.locator('#total').innerText(), '0');
});

test('bulk editor previews exact counts, fills a selection and cancels without changing stock', async t => {
  const page = await open(t);
  await button(page, 'Bulk edit').click();
  await page.getByLabel('Select A50', { exact: true }).check();
  await page.getByLabel('Select B24', { exact: true }).check();
  await page.getByLabel('Set minimum').fill('6');
  await button(page, 'Fill selected').click();
  await page.getByLabel('Available for A50').fill('4');
  await button(page, 'Preview changes').click();
  await page.locator('#countPreview').filter({ hasText: 'B24' }).waitFor();
  await button(page, 'Close bulk edit').click();
  assert.equal(await page.locator('#total').innerText(), '0');
  await button(page, 'Bulk edit').click();
  await page.getByLabel('Available for A50').fill('4');
  await page.getByLabel('Count minimum for B24').fill('6');
  await button(page, 'Preview changes').click();
  await button(page, 'Confirm changes').click();
  await balance(page, 'A50', 4);
  assert.equal(await page.locator('#needCount').innerText(), '6');
  await button(page, 'History').click();
  assert.match(await page.locator('#entries').innerText(), /Stock count \+4/);
  await page.locator('.entry input').check();
  assert.equal(await button(page, 'Delete additions').isDisabled(), true);
});

test('validated Excel and CSV uploads preview together, preserve blanks and reject whole invalid files', async t => {
  const page = await open(t, 360);
  await button(page, 'Bulk edit').click();
  const workbook = await download(page, 'Download template');
  const template = await readXlsx(workbook);
  assert.deepEqual(template[0], ['Belt', 'Available', 'Minimum']);
  assert.deepEqual(template.slice(1).map(row => row[0]), allCodes);
  const upload = (name, buffer) => page.locator('#uploadCounts').setInputFiles({
    name, buffer, mimeType: name.endsWith('.csv') ? 'text/csv' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  });
  await upload('invalid.csv', Buffer.from('Belt,Available,Minimum\nA50,7,5\nB24,-2,1'));
  await page.locator('#bulk .error').filter({ hasText: /row 3/i }).waitFor();
  assert.equal(await button(page, 'Confirm changes').isVisible(), false);
  const cells = [template[0], ['A50', 3, 5], ['C35', 8, null]].map(row => row.map(value =>
    value === null ? null : { value, type: typeof value === 'number' ? Number : String }));
  const stream = await writeXlsx(cells);
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  await upload('shelf.xlsx', Buffer.concat(chunks));
  await button(page, 'Confirm changes').waitFor();
  assert.equal(await page.locator('#total').innerText(), '0');
  assert.ok(await page.locator('#bulk').evaluate(el => el.scrollWidth <= el.clientWidth));
  await button(page, 'Confirm changes').click();
  await balance(page, 'A50', 3);
  await button(page, 'Bulk edit').click();
  await upload('count.csv', Buffer.from('Belt,Available,Minimum\r\nA50,0,\r\nC35,,10'));
  await button(page, 'Confirm changes').click();
  await balance(page, 'A50', 0);
  await page.reload();
  assert.equal(await page.locator('#total').innerText(), '8');
  assert.equal(await page.locator('#needCount').innerText(), '7');
});

test('F2 counter sale validates the whole ticket and saves it only on checkout', async t => {
  const page = await open(t);
  for (const code of ['A20', 'A21']) {
    await button(tile(page, code), 'Add stock').click();
    await balance(page, code, 1);
  }
  await page.keyboard.press('F2');
  const entry = page.getByLabel('Belt to add');
  await entry.fill('A20');
  await entry.press('Enter');
  await entry.fill('A21');
  await page.getByLabel('Pieces to add').fill('2');
  await button(page, 'Add item').click();
  await page.locator('#order .error').filter({ hasText: /only 1/i }).waitFor();
  await page.getByLabel('Pieces to add').fill('1');
  await button(page, 'Add item').click();
  assert.equal(await page.locator('#total').innerText(), '2');
  await button(page, 'Record sale').click();
  await balance(page, 'A20', 0);
  await balance(page, 'A21', 0);
  await button(page, 'History').click();
  assert.equal(await page.locator('.entry .sold').count(), 2);
});

test('checkout cannot submit a previous quantity when an edited sale line is invalid', async t => {
  const page = await open(t);
  await button(tile(page, 'A20'), 'Add stock').click();
  await balance(page, 'A20', 1);
  await button(page, 'New sale').click();
  await page.getByLabel('Belt to add').fill('A20');
  await button(page, 'Add item').click();
  const line = page.getByLabel('Sale quantity for A20');
  await line.fill('2');
  await button(page, 'Record sale').click();
  await page.locator('#order[open] .error').filter({ hasText: /only 1/i }).waitFor();
  await balance(page, 'A20', 1);
  await line.fill('1');
  await button(page, 'Record sale').click();
  await balance(page, 'A20', 0);
});

test('order export waits for a quantity edit even when another tab holds the write lock', async t => {
  const page = await open(t);
  await button(page, 'Generate order').click();
  await page.getByLabel('Belt to add').fill('B24');
  await button(page, 'Add item').click();
  const qty = page.getByLabel('Order quantity for B24');
  await qty.fill('12');
  await page.evaluate(() => new Promise(ready => {
    navigator.locks.request('beltstock.inventory.v2', () => new Promise(release => {
      window.releaseLock = release;
      ready();
    }));
  }));
  const pending = page.waitForEvent('download');
  try {
    await button(page, 'Download Excel').click();
  } finally {
    await page.evaluate(() => window.releaseLock());
  }
  assert.deepEqual((await readXlsx(await (await pending).path())).slice(1), [['B24', 0, 0, 12]]);
});

test('Android bridge receives the Excel workbook and a supplier-ready order', async t => {
  const page = await open(t);
  await page.addInitScript(() => {
    window.BeltStockAndroid = {
      download(name, data) { window.nativeSave = { name, data }; },
      copy(text) { window.nativeCopy = text; }
    };
  });
  await page.reload();
  await button(page, 'Bulk edit').click();
  await button(page, 'Download template').click();
  await page.waitForFunction(() => !!window.nativeSave);
  const { name, data } = await page.evaluate(() => window.nativeSave);
  assert.match(name, /^BeltStock-Counts-.*\.xlsx$/);
  const reference = await readXlsx(Buffer.from(data, 'base64'), { sheet: 'Reference' });
  assert.equal(reference.length, 403);
  assert.deepEqual(reference.at(-1), ['C170', 0, 0]);
  await button(page, 'Close bulk edit').click();
  await button(page, 'Generate order').click();
  await page.getByLabel('Belt to add').fill('B24');
  await button(page, 'Add item').click();
  await page.getByLabel('Order quantity for B24').fill('4');
  await button(page, 'Copy order').click();
  await page.waitForFunction(() => !!window.nativeCopy);
  assert.equal(await page.evaluate(() => window.nativeCopy), 'V-belt order (4 pieces)\nB24: 4');
});
