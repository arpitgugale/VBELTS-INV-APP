import { BarcodeFormat, QRCodeWriter } from '@zxing/library';
import { privateLink } from './link.mjs';
import { canRestore, shared, store } from './store.mjs';
import { $, android, androidHost, copyText, report } from './ui.mjs';

const dialog = $('#devices');
const address = $('#shopAddress');
const install = $('#installApp');
const status = $('#deviceStatus');
let prompt;

function installOptions() {
  const installed = matchMedia('(display-mode: standalone)').matches;
  install.hidden = androidHost || (!android && (!prompt || installed));
  install.textContent = android ? 'Change shop' : 'Install app';
  $('#installHelp').textContent = androidHost ? 'This phone is hosting the shared shop. Keep BeltStock open in the background, Tailscale connected and the phone charged.'
    : android ? 'BeltStock for Android is installed. Finish syncing before changing shops.'
    : installed ? 'BeltStock is installed on this device.'
    : prompt ? 'Install for quick access from the home screen or taskbar.'
    : 'Android: use Chrome > Add to Home screen > Install. On a computer, use Install in the Chrome or Edge menu.';
  $('#apk').hidden = android;
  $('#openAndroid').hidden = android || canRestore || !/Android/i.test(navigator.userAgent);
  if (!canRestore) $('#openAndroid').href = `beltstock://connect?url=${encodeURIComponent(location.origin)}`;
}

window.addEventListener('beforeinstallprompt', event => {
  event.preventDefault();
  prompt = event;
  installOptions();
});
window.addEventListener('appinstalled', () => {
  prompt = undefined;
  installOptions();
  status.textContent = 'BeltStock installed.';
});

install.onclick = async () => {
  if (android) {
    if (store.data.pending.length || store.data.conflicts.length) return report('Sync and review changes before changing shops.');
    return window.BeltStockAndroid.connect();
  }
  try {
    const result = await prompt.prompt();
    if (result.outcome === 'dismissed') status.textContent = 'Installation cancelled. You can still use this browser.';
  } catch (error) {
    report(`Could not install: ${error.message}`);
  } finally {
    prompt = undefined;
    installOptions();
  }
};

function showQR() {
  const link = privateLink(address.value);
  $('#pair').hidden = true;
  if (!link) return report(androidHost
    ? 'Use the phone host’s private Tailscale address, e.g. http://100.x.x.x:4891/. Do not add a path.'
    : 'Use the private HTTPS shop address ending in .ts.net, including its port. Do not add a path.');
  address.value = link;
  report('');
  const qr = new QRCodeWriter().encode(link, BarcodeFormat.QR_CODE, 228, 228, new Map());
  const canvas = $('#qr');
  canvas.width = canvas.height = qr.getWidth();
  const context = canvas.getContext('2d');
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = '#0a403a';
  for (let y = 0; y < canvas.height; y++) {
    for (let x = 0; x < canvas.width; x++) {
      if (qr.get(x, y)) context.fillRect(x, y, 1, 1);
    }
  }
  $('#pair').hidden = false;
}

async function detect() {
  $('#detectShop').disabled = true;
  $('#deviceHint').textContent = androidHost ? 'Checking the phone’s Tailscale address...' : 'Checking private sharing on the shop PC...';
  const saved = address.value;
  try {
    const response = await fetch('/connection', { signal: AbortSignal.timeout(6000) });
    if (!response.ok) throw Error('Unable to check the shop PC. Paste your private link below.');
    const { url, note } = await response.json();
    $('#deviceHint').textContent = note;
    if (androidHost) $('#deviceStatus').textContent = note;
    $('#setupSteps').open = !url && !androidHost;
    if (url && dialog.open && address.value === saved) {
      address.value = url;
      showQR();
    }
  } catch (error) {
    $('#deviceHint').textContent = `Sharing check failed: ${error.message}`;
    if (androidHost) $('#deviceStatus').textContent = `Phone shop is running. Connect Tailscale and enter its 100.x address below.`;
    $('#setupSteps').open = true;
  } finally {
    $('#detectShop').disabled = false;
  }
}

$('#openDevices').onclick = () => {
  dialog.showModal();
  status.textContent = '';
  report('');
  $('#localHelp').hidden = shared;
  $('#deviceSetup').hidden = !shared;
  if (!shared) return;
  installOptions();
  $('#hostSetup').hidden = !canRestore || androidHost;
  address.readOnly = !canRestore && !androidHost;
  $('#showLink').hidden = !canRestore && !androidHost;
  if (canRestore) {
    $('#serveCommand').textContent = `tailscale serve --bg --https=8443 http://127.0.0.1:${location.port}`;
    detect();
  } else {
    address.value = location.origin;
    showQR();
  }
};

async function copy(value, name) {
  try {
    await copyText(value);
    status.textContent = `${name} copied.`;
  } catch (error) {
    report(`Could not copy. Select the text manually. ${error.message}`);
  }
}

address.oninput = () => { $('#pair').hidden = true; status.textContent = ''; };
$('#showLink').onclick = showQR;
$('#detectShop').onclick = detect;
$('#copyCommand').onclick = () => copy($('#serveCommand').textContent, 'PowerShell command');
$('#copyLink').onclick = () => copy(address.value, 'Private link');
$('#stopPhoneHost').hidden = true;
if (androidHost) $('#stopPhoneHost').hidden = false;
$('#stopPhoneHost').onclick = () => {
  if (store.data.pending.length || store.data.conflicts.length) return report('Sync and review changes before stopping the phone host.');
  if (confirm('Stop hosting? Connected devices will not sync until the host is started again.')) window.BeltStockAndroidHost.stop();
};
$('#openTransfer').onclick = () => { dialog.close(); $('#openBackup').click(); };
