import { canReceive, message, normalizeCode, validCode } from './ledger.mjs';
import { readQuantity } from './counts.mjs';
import { shared, store } from './store.mjs';
import { $, activity, copyText, countLabel, report, save, workbook } from './ui.mjs';

const dialog = $('#order');
const codeInput = $('#lineCode');
const pieces = $('#lineQty');
const tabs = { draft: $('#draftLines'), order: $('#shortages'), empty: $('#emptySizes') };
const ticket = new Map();
let selling = false, tab = 'draft', writing;

export function showOrderStatus() {
  const { conflicts, pending } = store.data;
  $('#order .notice').textContent = conflicts.length
    ? 'Some changes are held for review. Check stock before proceeding.'
    : (store.issue || pending.length) ? 'Not yet synced. Other devices may have newer stock.' : '';
}

function currentQty(code) {
  if (selling) return ticket.get(code) || 0;
  return store.state.draft.find(row => row.code === code)?.needed || 0;
}

async function setLine(code, value, previous) {
  if (!validCode(code) || (!selling && !canReceive(code))) {
    report('Enter a valid belt number, e.g. A50, B24 or C35.');
    return false;
  }
  report('');
  if (selling) {
    const available = store.state.balances.get(code) || 0;
    if (value > available) {
      report(`Only ${available} available for ${code}.`);
      return false;
    }
    if (value) ticket.set(code, value);
    else ticket.delete(code);
    showOrder();
    return true;
  }
  if (writing) {
    report('Saving the last order change. Try again in a moment.');
    return false;
  }
  writing = save({ kind: 'order', code, previous, value });
  try {
    return await writing;
  } finally {
    writing = null;
  }
}

async function ready() {
  // Clicking a footer button can also be the blur that starts saving a line.
  if (writing && !await writing) return false;
  const invalid = $('#order .lineQty[aria-invalid=true]');
  if (invalid) invalid.focus();
  return !invalid;
}

function lineButton(label, text, onClick, className) {
  const button = document.createElement('button');
  button.setAttribute('aria-label', label);
  button.className = className;
  button.textContent = text;
  button.onclick = onClick;
  return button;
}

function line(row) {
  const { code, available, minimum, needed } = row;
  const tr = document.createElement('tr');
  const previous = store.state.overrides.get(code) ?? null;
  if (!selling && previous !== null) tr.className = 'manual';
  for (const value of [code, available, minimum]) tr.insertCell().textContent = value;
  const qtyCell = tr.insertCell();
  const controls = tr.insertCell();
  if (tab !== 'draft') {
    const quantity = currentQty(code);
    qtyCell.textContent = tab === 'empty' ? quantity : needed;
    if (quantity) controls.textContent = `In order: ${quantity}`;
    else controls.append(lineButton(`Add ${code} to order`, '+ Add', async () => {
      if (await setLine(code, needed || 1, previous)) selectTab('draft');
    }, 'lineAdd'));
    return tr;
  }
  const input = document.createElement('input');
  input.inputMode = 'numeric';
  input.className = 'lineQty';
  input.setAttribute('aria-label', `${selling ? 'Sale' : 'Order'} quantity for ${code}`);
  input.defaultValue = String(needed);
  input.onfocus = () => input.select();
  input.onkeydown = event => {
    if (event.key === 'Escape') {
      event.preventDefault();
      input.value = input.defaultValue;
      input.removeAttribute('aria-invalid');
      report('');
    }
    if (event.key === 'Enter' || event.key === 'Escape') input.blur();
  };
  input.onchange = async () => {
    input.removeAttribute('aria-invalid');
    try {
      const value = readQuantity(input.value, `${code} pieces`);
      if (value === needed) return report('');
      if (await setLine(code, value, previous)) return;
    } catch (error) {
      report(message(error));
    }
    input.setAttribute('aria-invalid', 'true');
  };
  qtyCell.append(input);
  controls.append(lineButton(`Remove ${code}`, 'Remove', () => setLine(code, 0, previous), 'remove'));
  return tr;
}

export function refreshOrder() {
  if (!dialog.open) return;
  const focused = document.activeElement;
  if (!focused?.matches('#order .lineQty')) return showOrder();
  // Replacing a focused input during sync would commit an unfinished edit.
  focused.onblur = () => {
    if (focused.value === focused.defaultValue) showOrder();
  };
}

function showOrder() {
  const state = store.state;
  const draft = selling ? [...ticket].map(([code, needed]) => ({
    code, needed, available: state.balances.get(code) || 0, minimum: state.minimums.get(code) || 0
  })) : state.draft;
  const total = selling ? draft.reduce((sum, row) => sum + row.needed, 0) : state.draftTotal;
  $('#orderSummary').textContent = `${countLabel(total, 'piece')} ${selling ? 'to sell' : 'to order'} across ${countLabel(draft.length, 'size')}`;
  tabs.draft.textContent = `My order (${draft.length})`;
  tabs.order.textContent = `Below minimum (${state.order.length})`;
  tabs.empty.textContent = `Out of stock (${state.empty.length})`;
  for (const [key, button] of Object.entries(tabs)) button.setAttribute('aria-pressed', String(tab === key));
  $('#orderHelp').textContent = selling
    ? 'Enter a belt and press Enter to add it. Stock changes only when you record the sale.'
    : tab === 'empty' ? 'All zero-stock belts, including sizes with no minimum. Add any missing line.'
    : tab === 'order' ? 'Live shortages before order edits. Only positive gaps count towards the stock alert.'
    : `Suggested: ${countLabel(state.needed, 'piece')}. ${shared ? 'Shared edits' : 'Edits'} stay until reset. Orders do not change stock.`;
  $('#lineHeading').textContent = selling ? 'Sell' : tab === 'order' ? 'Short' : 'Order qty';
  $('#resetOrder').disabled = !state.overrides.size;
  $('#copyOrder').disabled = !draft.length;
  $('#completeSale').disabled = !draft.length || draft.some(row => row.available < row.needed);
  const rows = tab === 'draft' ? draft : state[tab];
  $('#order table').hidden = !rows.length;
  $('#orderEmpty').hidden = !!rows.length;
  $('#orderEmpty').textContent = selling ? 'Start a sale with a belt number above.'
    : tab === 'draft' ? 'No items in this order. Add a belt or choose from Out of stock.'
    : tab === 'order' ? 'All minimums are covered.' : 'Every size is in stock.';
  $('#order tbody').replaceChildren(...rows.map(line));
  showOrderStatus();
}

function selectTab(key) {
  tab = key;
  $('#order .sheetBody').scrollTop = 0;
  showOrder();
}

function open(sale) {
  selling = sale;
  ticket.clear();
  $('#orderTitle').textContent = sale ? 'Counter sale' : 'Purchase order';
  $('#order .plain').setAttribute('aria-label', sale ? 'Cancel sale' : 'Close order');
  for (const control of ['#orderTabs', '#resetOrder', '#copyOrder', '#excel']) $(control).hidden = sale;
  $('#completeSale').hidden = !sale;
  $('#itemForm').reset();
  $('#beltChoices').replaceChildren(...store.state.codes
    .filter(code => sale ? store.state.balances.get(code) : canReceive(code))
    .map(code => new Option(`${store.state.balances.get(code)} in stock`, code)));
  selectTab('draft');
  dialog.showModal();
  report('');
  if (sale || matchMedia('(pointer:fine)').matches) codeInput.focus();
  if (!sale) activity('Generate order');
}

export const openSale = () => open(true);
$('#openSale').onclick = openSale;
$('#openOrder').onclick = $('#reorderAlert button').onclick = () => open(false);
for (const [key, button] of Object.entries(tabs)) button.onclick = () => selectTab(key);

$('#itemForm').onsubmit = async event => {
  event.preventDefault();
  if (!await ready()) return;
  const code = normalizeCode(codeInput.value);
  const quantity = pieces.valueAsNumber + currentQty(code);
  if (!Number.isSafeInteger(quantity) || quantity <= 0) return report('Enter a positive whole quantity.');
  if (!await setLine(code, quantity, store.state.overrides.get(code) ?? null)) return;
  if (tab !== 'draft') selectTab('draft');
  $('#itemForm').reset();
  codeInput.focus();
};
$('#resetOrder').onclick = async () => {
  if (!await ready()) return;
  if (!confirm('Remove manual edits and use the current shortages for the entire order?')) return;
  if (await save({ kind: 'resetOrder', previous: store.state.orderRevision })) selectTab('draft');
};
$('#completeSale').onclick = async () => {
  if (!await ready()) return;
  const items = [...ticket].map(([code, quantity]) => ({ code, quantity }));
  const total = items.reduce((sum, item) => sum + item.quantity, 0);
  $('#completeSale').disabled = true;
  if (await save({ kind: 'sale', items }, `Sold ${countLabel(total, 'belt')} across ${countLabel(items.length, 'size')}.`)) {
    dialog.close();
  } else showOrder();
};
$('#copyOrder').onclick = async () => {
  if (!await ready()) return;
  try {
    const { draft, draftTotal } = store.state;
    await copyText([`V-belt order (${countLabel(draftTotal, 'piece')})`, ...draft.map(row => `${row.code}: ${row.needed}`)].join('\n'));
    if (await activity('Copy order')) $('#orderHelp').textContent = 'Order copied. Paste it into a message to your supplier.';
  } catch (error) {
    report(`Could not copy the order. ${message(error)}`);
  }
};
$('#excel').onclick = async () => {
  if (!await ready()) return;
  const { draft, empty, overrides } = store.state;
  const values = row => [row.code, row.available, row.minimum, overrides.get(row.code) ?? row.needed];
  try {
    await workbook('BeltStock-Order', ['Belt', 'In stock', 'Minimum', 'Order qty'], {
      Order: draft.map(values), 'Out of stock': empty.map(values)
    });
    await activity('Export order');
  } catch (error) {
    report(`Excel export failed. ${message(error)}`);
  }
};
