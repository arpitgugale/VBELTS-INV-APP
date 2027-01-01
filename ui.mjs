import writeXlsx from 'write-excel-file';
import { message } from './ledger.mjs';
import { store } from './store.mjs';

export const $ = selector => document.querySelector(selector);
export const countLabel = (count, unit) => `${count} ${unit}${count === 1 ? '' : 's'}`;
export const android = !!window.BeltStockAndroid;
export const androidHost = !!window.BeltStockAndroidHost?.active();

export function report(text) {
  const dialog = $('dialog[open]');
  (dialog ? dialog.querySelector('.error') : $('#problem')).textContent = text;
}

let toastTimer;
export function notify(text) {
  clearTimeout(toastTimer);
  $('#toast').textContent = text;
  toastTimer = setTimeout(() => { $('#toast').textContent = ''; }, 3500);
}

export async function save(data, success) {
  try {
    if (data.kind === 'restore') await store.restore(data);
    else await store.save(data);
  } catch (error) {
    report(`Not saved. ${message(error)}`);
    return false;
  }
  report('');
  if (success) notify(success);
  return true;
}

export const activity = action => save({ kind: 'activity', action });

export function copyText(text) {
  if (android) return window.BeltStockAndroid.copy(text);
  return navigator.clipboard.writeText(text);
}

export async function download(extension, data, prefix = 'BeltStock') {
  const content = data instanceof Blob ? data : new Blob([data], { type: extension === 'csv' ? 'text/csv' : 'application/json' });
  const name = `${prefix}-${new Date().toISOString().slice(0, 10)}.${extension}`;
  if (android) {
    const reader = new FileReader();
    const encoded = await new Promise((resolve, reject) => {
      reader.onerror = () => reject(reader.error);
      reader.onload = () => resolve(reader.result.split(',')[1]);
      reader.readAsDataURL(content);
    });
    window.BeltStockAndroid.download(name, encoded);
    return;
  }
  const link = document.createElement('a');
  link.href = URL.createObjectURL(content);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60000);
}

export async function workbook(prefix, columns, sheets) {
  const widths = columns.map(() => ({ width: 18 }));
  const header = columns.map(value => ({
    value, type: String, fontWeight: 'bold', color: '#FFFFFF', backgroundColor: '#0A403A'
  }));
  const data = Object.values(sheets).map(rows => [
    header,
    ...rows.map(row => row.map(value => value === null ? null : { value, type: typeof value === 'string' ? String : Number }))
  ]);
  const blob = await writeXlsx(data, {
    sheets: Object.keys(sheets), columns: data.map(() => widths), stickyRowsCount: 1
  });
  await download('xlsx', blob, prefix);
}
