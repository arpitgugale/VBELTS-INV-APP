import { getAsset } from 'node:sea';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { createHost } from './host.mjs';
import { serveLink } from './link.mjs';

const folder = resolve(process.env.BELTSTOCK_DATA || join(process.env.LOCALAPPDATA, 'BeltStock'));
const port = Number(process.env.BELTSTOCK_PORT || 4891);
const page = getAsset('page', 'utf8').replace('</head>', '<link rel="manifest" href="/manifest.webmanifest"></head>');
const worker = getAsset('worker', 'utf8');
const version = createHash('sha256').update(page).update(worker).digest('hex').slice(0, 16);
const icons = [192, 512].map(size => ({ src:`/icon-${size}.png`, sizes:`${size}x${size}`, type:'image/png' }));
const manifest = {
  id: '/', name: 'BeltStock - V-belt inventory', short_name: 'BeltStock', start_url: '/', scope: '/', display: 'standalone',
  theme_color: '#0a403a', background_color: '#edf1ef', icons
};
const assets = {
  '/': { type:'text/html; charset=utf-8', data:page },
  '/sw.js': { type:'text/javascript', data:worker.replace('__VERSION__', version) },
  '/manifest.webmanifest': { type:'application/manifest+json', data:JSON.stringify(manifest) },
  '/BeltStock.apk': { type:'application/vnd.android.package-archive', data:Buffer.from(getAsset('apk')), download:'BeltStock.apk' }
};
for (const { src, type } of icons) assets[src] = { type, data:Buffer.from(getAsset(src)) };

async function connection(port) {
  const cli = join(process.env.ProgramFiles, 'Tailscale', 'tailscale.exe');
  try {
    const { stdout } = await promisify(execFile)(cli, ['serve', 'status', '--json'], { windowsHide: true, timeout: 4000 });
    const url = serveLink(JSON.parse(stdout), port);
    return { url, note: url ? 'Private shop link detected.' : 'No private Tailscale Serve rule found for this shop.' };
  } catch (error) {
    if (error.code === 'ENOENT') return { note: 'Tailscale not found in Program Files. Install it first or enter the private link manually.' };
    console.error('Cannot read private sharing settings:', error.code || error.name);
    return { note: 'Could not read Tailscale status. Check your connection or paste the private link below.' };
  }
}

const server = createHost(folder, assets, connection);
server.on('error', error => {
  console.error(error.code === 'EADDRINUSE' ? `Port ${port} is busy. Check whether BeltStock is already running.` : error.message);
  process.exitCode = 1;
});
server.listen(port, '127.0.0.1', () => {
  const url = `http://127.0.0.1:${server.address().port}`;
  console.log(`BeltStock: ${url}`);
  console.log(`Stock, backup and action log: ${folder}`);
  console.log('Keep this window open for sync. Press Ctrl+C to stop.');
  if (!process.argv.includes('--no-open')) {
    execFile('explorer.exe', [url], error => {
      if (error) console.error(`Open ${url} in Chrome or Edge.`);
    });
  }
});
process.on('SIGINT', () => server.close());
