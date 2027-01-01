import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const root = import.meta.dirname;
const tools = join(root, '..', '.tools', 'beltstock-build');
const version = '3.1.0';
const versionCode = '30100';

export function buildAndroid(dir, page, icon) {
  const src = join(root, 'android');
  const home = process.env.JAVA_HOME || join(tools, 'java-21');
  const sdk = process.env.ANDROID_HOME;
  const bin = sdk ? join(sdk, 'build-tools', '36.0.0') : join(tools, 'android-tools-36', 'android-16');
  const api = join(sdk ? join(sdk, 'platforms') : join(tools, 'android-platform-36'), 'android-36', 'android.jar');
  const java = tool => join(home, 'bin', `${tool}.exe`);
  const run = (tool, ...args) => execFileSync(tool, args, { cwd: dir, stdio: 'inherit' });
  const output = join(root, 'BeltStock.apk');
  mkdirSync(join(dir, 'classes'));
  mkdirSync(join(dir, 'assets'));
  mkdirSync(join(dir, 'res', 'drawable-nodpi'), { recursive: true });
  copyFileSync(icon, join(dir, 'res', 'drawable-nodpi', 'beltstock.png'));
  copyFileSync(page, join(dir, 'assets', 'index.html'));
  run(java('javac'), '-encoding', 'UTF-8', '--release', '11', '-classpath', api,
    '-d', 'classes', join(src, 'MainActivity.java'), join(src, 'AndroidShopService.java'),
    join(src, 'AndroidShopStore.java'));
  run(java('jar'), 'cf', 'code.jar', '-C', 'classes', '.');
  run(java('java'), '-cp', join(bin, 'lib', 'd8.jar'), 'com.android.tools.r8.D8',
    '--release', '--lib', api, '--min-api', '29', '--output', dir, 'code.jar');
  const aapt = join(bin, 'aapt2.exe');
  run(aapt, 'compile', '--dir', 'res', '-o', 'res.zip');
  run(aapt, 'link', '-I', api, '--manifest', join(src, 'AndroidManifest.xml'), '--version-code', versionCode,
    '--version-name', version, '-A', 'assets', '-o', 'app.apk', 'res.zip');
  run(java('jar'), 'uf', 'app.apk', 'classes.dex');
  run(join(bin, 'zipalign.exe'), '-f', '4', 'app.apk', 'aligned.apk');
  run('powershell.exe', '-NoProfile', '-NonInteractive', '-File', join(src, 'sign.ps1'),
    '-JavaHome', home, '-Signer', join(bin, 'lib', 'apksigner.jar'), '-Unsigned', join(dir, 'aligned.apk'),
    '-OutputFile', output);
  console.log(`Built ${output}`);
  return output;
}

export function buildInstaller(dir, host, icon) {
  const wix = process.env.BELTSTOCK_WIX || join(tools, 'wix', 'wix.exe');
  const output = join(root, 'BeltStock-Setup.msi');
  // Windows ICO directory for a single 192px RGBA PNG.
  const png = readFileSync(icon);
  const header = Buffer.alloc(22);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(1, 4);
  header[6] = header[7] = 192;
  header.writeUInt16LE(1, 10);
  header.writeUInt16LE(32, 12);
  header.writeUInt32LE(png.length, 14);
  header.writeUInt32LE(header.length, 18);
  const ico = join(dir, 'BeltStock.ico');
  writeFileSync(ico, Buffer.concat([header, png]));
  execFileSync(wix, ['build', join(root, 'setup.wxs'), '-arch', 'x64', '-d', `Version=${version}`,
    '-d', `Host=${host}`, '-d', `Icon=${ico}`, '-pdbtype', 'none', '-o', output], {
    cwd: dir, stdio: 'inherit', env: { ...process.env, DOTNET_ROLL_FORWARD: 'Major' }
  });
  console.log(`Built ${output}`);
}
