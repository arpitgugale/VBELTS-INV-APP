import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import JSZip from 'jszip';

const root = import.meta.dirname;
const windows = { skip: process.platform !== 'win32' };

test('APK has the phone host and ships the same offline POS as the browser', windows, async () => {
  const apk = await JSZip.loadAsync(await readFile(join(root, 'BeltStock.apk')), { checkCRC32: true });
  const dex = await apk.file('classes.dex').async('nodebuffer');
  assert.ok(dex.includes(Buffer.from('Lcom/beltstock/inventory/MainActivity;')));
  assert.ok(dex.includes(Buffer.from('Lcom/beltstock/inventory/AndroidShopService;')));
  assert.ok(dex.includes(Buffer.from('Lcom/beltstock/inventory/AndroidShopStore;')));
  const page = await apk.file('assets/index.html').async('nodebuffer');
  assert.ok(page.equals(await readFile(join(root, 'V-Belt Inventory.html'))));
});

test('the per-user MSI contains the current Windows host and does not ship inventory data', windows, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'beltstock-msi-'));
  t.after(() => rm(dir, { recursive: true }));
  const wix = process.env.BELTSTOCK_WIX || join(root, '..', '.tools', 'beltstock-build', 'wix', 'wix.exe');
  const msi = join(root, 'BeltStock-Setup.msi');
  const content = join(dir, 'content');
  const run = (...args) => execFileSync(wix, ['msi', ...args], {
    cwd: dir, stdio: 'inherit', env: { ...process.env, DOTNET_ROLL_FORWARD: 'Major' }
  });
  run('decompile', msi, '-x', content, '-o', join(dir, 'check.wxs'));
  const files = await readdir(join(content, 'File'));
  assert.deepEqual(files, ['ShopHost']);
  const installed = await readFile(join(content, 'File', files[0]));
  assert.ok(installed.equals(await readFile(join(root, 'BeltStock.exe'))));
  const source = await readFile(join(dir, 'check.wxs'), 'utf8');
  assert.match(source, /Scope="perUser"/);
  assert.match(source, /Id="LocalAppDataFolder">\s*<Directory [^>]*Name="Programs">\s*<Directory [^>]*Name="BeltStock">/);
  for (const folder of ['DesktopFolder', 'ProgramMenuFolder']) {
    assert.match(source, new RegExp(`<Shortcut [^>]*Directory="${folder}"[^>]*Target="\\[#ShopHost\\]"`));
  }
  run('validate', msi);
});
