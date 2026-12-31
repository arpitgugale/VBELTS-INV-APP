import { build } from 'esbuild';
import { Resvg } from '@resvg/resvg-js';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildAndroid, buildInstaller } from './packages.mjs';

const root = import.meta.dirname;
const page = join(root, 'V-Belt Inventory.html');
const template = readFileSync(join(root, 'app.html'), 'utf8');
const script = /<script type="module">([\s\S]+?)<\/script>/;
const [, source] = template.match(script);
const browser = await build({
  stdin: { contents:source, resolveDir:root, sourcefile:'app.html' },
  bundle:true, write:false, minify:true, target:'es2022', format:'iife', legalComments:'inline'
});
writeFileSync(page, template.replace(script, () => `<script>${browser.outputFiles[0].text}</script>`));
console.log(`Built ${page}`);

if (!process.argv.includes('--html-only')) {
  const local = join(root, '..', '.tools', 'beltstock-build', 'node_modules', 'node-win-x64', 'bin', 'node.exe');
  const node = process.env.BELTSTOCK_NODE || (existsSync(local) ? local : process.execPath);
  const dir = mkdtempSync(join(tmpdir(), 'beltstock-build-'));
  try {
    const main = join(dir, 'server.cjs');
    const output = join(root, 'BeltStock.exe');
    await build({
      entryPoints:[join(root, 'windows.mjs')], bundle:true, platform:'node', format:'cjs',
      target:'node26', outfile:main, legalComments:'inline'
    });
    const assets = {page, worker:join(root, 'sw.js')};
    const mark = template.match(/<h1 class="brand">\s*<svg[^>]*>([\s\S]*?)<\/svg>/)[1];
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="#0a403a"/>${mark}</svg>`;
    for (const width of [192, 512]) {
      const icon = join(dir, `icon-${width}.png`);
      writeFileSync(icon, new Resvg(svg, {fitTo:{mode:'width', value:width}}).render().asPng());
      assets[`/icon-${width}.png`] = icon;
    }
    assets.apk = buildAndroid(dir, page, assets['/icon-192.png']);
    const config = join(dir, 'sea.json');
    writeFileSync(config, JSON.stringify({main, output, assets, disableExperimentalSEAWarning:true}));
    execFileSync(node, ['--build-sea', config], {stdio:'inherit'});
    console.log(`Built ${output}`);
    buildInstaller(dir, output, assets['/icon-192.png']);
  } finally {
    rmSync(dir, {recursive:true});
  }
}
