import Papa from 'papaparse';
import readXlsx from 'read-excel-file';
import { canReceive, message, normalizeCode } from './ledger.mjs';
import { parseCounts, previewCounts, readQuantity } from './counts.mjs';
import { store } from './store.mjs';
import { $, activity, countLabel, report, save, workbook } from './ui.mjs';

const dialog = $('#bulk');
const selected = new Set();
const checkAll = $('#selectCounts');
let snapshot, updates, preview, visible;

function updateSelection() {
  $('#selectedCount').textContent = `${selected.size} selected`;
  $('#fillSelected').disabled = !selected.size;
  const checked = visible.filter(code => selected.has(code)).length;
  checkAll.checked = checked > 0 && checked === visible.length;
  checkAll.indeterminate = checked > 0 && checked < visible.length;
}

function showRows() {
  const prefix = $('#countSeries').value;
  const query = normalizeCode($('#countFilter').value);
  visible = snapshot.codes.filter(code => canReceive(code) && code.startsWith(prefix) && code.includes(query));
  $('#countRows').replaceChildren(...visible.map(code => {
    const tr = document.createElement('tr');
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.setAttribute('aria-label', `Select ${code}`);
    checkbox.checked = selected.has(code);
    checkbox.onchange = () => {
      if (checkbox.checked) selected.add(code);
      else selected.delete(code);
      updateSelection();
    };
    tr.insertCell().append(checkbox);
    tr.insertCell().textContent = code;
    for (const field of ['available', 'minimum']) {
      const input = document.createElement('input');
      input.inputMode = 'numeric';
      input.setAttribute('aria-label', `${field === 'available' ? 'Available' : 'Count minimum'} for ${code}`);
      input.placeholder = String((field === 'available' ? snapshot.balances : snapshot.minimums).get(code) || 0);
      input.value = updates.get(code)?.[field] ?? '';
      input.classList.toggle('edited', !!input.value);
      input.oninput = () => {
        updates.set(code, { ...updates.get(code), [field]: input.value });
        input.classList.toggle('edited', !!input.value);
      };
      input.onfocus = () => input.select();
      input.onkeydown = event => {
        if (event.key === 'Enter') tr.nextElementSibling?.cells[field === 'available' ? 2 : 3].firstChild.focus();
      };
      tr.insertCell().append(input);
    }
    return tr;
  }));
  updateSelection();
  $('#countStatus').textContent = `${countLabel(visible.length, 'size')} shown`;
}

function mode(reviewing) {
  $('#countTable').hidden = $('#countTools').hidden = $('#previewCounts').hidden = reviewing;
  $('#countPreview').hidden = $('#reviseCounts').hidden = $('#applyCounts').hidden = !reviewing;
  $('#bulkTitle').textContent = reviewing ? 'Review stock count' : 'Bulk edit';
  $('#countGuide').textContent = reviewing
    ? 'These are exact counts, not deliveries or sales. Check the old and new values. A dash means no change.'
    : 'Type over the current counts. Leave blanks unchanged. Enter 0 to clear. Select rows to fill them together.';
  $('#bulk .sheetBody').scrollTop = 0;
  if (!reviewing) showRows();
}

function review(changes) {
  const items = previewCounts(changes, snapshot);
  if (!items.length) throw Error('No changes found. Enter a new count or minimum, then preview again.');
  preview = items;
  updates = changes;
  $('#countPreview tbody').replaceChildren(...items.map(item => {
    const tr = document.createElement('tr');
    tr.insertCell().textContent = item.code;
    for (const field of [item.available, item.minimum]) {
      const cell = tr.insertCell();
      if (!field) cell.textContent = '-';
      else {
        const value = document.createElement('strong');
        value.textContent = field.value;
        cell.append(`${field.previous} \u2192 `, value);
      }
    }
    return tr;
  }));
  report('');
  mode(true);
  $('#countStatus').textContent = `${countLabel(items.length, 'size')} to change`;
}

$('#openBulk').onclick = () => {
  // Keep the original values until confirmation so a concurrent sale cannot be overwritten.
  snapshot = store.state;
  selected.clear();
  updates = new Map();
  for (const id of ['countFilter', 'countSeries', 'fillMinimum', 'fillAvailable']) $(`#${id}`).value = '';
  $('#applyCounts').disabled = false;
  mode(false);
  dialog.showModal();
  report('');
};
$('#countSeries').onchange = $('#countFilter').oninput = showRows;
checkAll.onchange = () => {
  for (const code of visible) {
    if (checkAll.checked) selected.add(code);
    else selected.delete(code);
  }
  showRows();
};
$('#fillSelected').onclick = () => {
  const available = $('#fillAvailable').value.trim(), minimum = $('#fillMinimum').value.trim();
  if (!available && !minimum) return report('Enter stock, a minimum, or both before filling the selected rows.');
  try {
    const fields = {};
    if (available) fields.available = readQuantity(available, 'Available');
    if (minimum) fields.minimum = readQuantity(minimum, 'Minimum');
    for (const code of selected) updates.set(code, { ...updates.get(code), ...fields });
    showRows();
    report('');
  } catch (error) {
    report(message(error));
  }
};
$('#previewCounts').onclick = () => {
  try {
    review(updates);
  } catch (error) {
    report(message(error));
  }
};
$('#reviseCounts').onclick = () => { mode(false); report(''); };
$('#applyCounts').onclick = async () => {
  $('#applyCounts').disabled = true;
  if (await save({ kind: 'count', items: preview }, `Updated ${countLabel(preview.length, 'size')}.`)) dialog.close();
  else $('#applyCounts').disabled = false;
};
$('#template').onclick = async () => {
  const codes = snapshot.codes.filter(canReceive);
  try {
    await workbook('BeltStock-Counts', ['Belt', 'Available', 'Minimum'], {
      Counts: codes.map(code => [code, null, null]),
      Reference: codes.map(code => [code, snapshot.balances.get(code), snapshot.minimums.get(code) || 0])
    });
    await activity('Download template');
  } catch (error) {
    report(`Could not create the template. ${message(error)}`);
  }
};

async function readSheet(file) {
  if (file.size > 2 * 1024 * 1024) throw Error('Use a count sheet smaller than 2 MB.');
  if (/\.xlsx$/i.test(file.name)) return readXlsx(file);
  if (!/\.csv$/i.test(file.name)) throw Error('Choose a .csv or .xlsx count sheet.');
  const parsed = Papa.parse(await file.text(), { delimiter: ',' });
  if (parsed.errors.length) throw Error(`CSV: ${parsed.errors[0].message}`);
  return parsed.data;
}

$('#importCounts').onclick = () => $('#uploadCounts').click();
$('#uploadCounts').onchange = async event => {
  const file = event.target.files[0];
  if (!file) return;
  event.target.value = '';
  if (updates.size && !confirm('Replace your unsaved entries with this file for review?')) return;
  const original = updates;
  try {
    const rows = await readSheet(file);
    if (dialog.open && original === updates) review(parseCounts(rows, snapshot));
  } catch (error) {
    report(`Nothing imported. ${message(error)}`);
  }
};
