import { readFile } from 'node:fs/promises';

export const button = (page, name) => page.getByRole('button', { name, exact: true });
export const find = (page, code) => page.getByRole('searchbox').fill(code);
export const tile = (page, code) => page.locator(`[data-code="${code}"]`);
export const quantity = page => page.getByRole('spinbutton', { name: 'Quantity', exact: true });
export const balance = (page, code, qty) =>
  tile(page, code).locator('.balance').getByText(String(qty), { exact: true }).waitFor();

export async function download(page, name) {
  const pending = page.waitForEvent('download');
  await button(page, name).click();
  return readFile(await (await pending).path());
}

export async function setMinimum(page, code, value) {
  const item = tile(page, code);
  await item.getByLabel('Minimum stock', { exact: true }).fill(String(value));
  await button(item, 'Save minimum').click();
  await page.getByText(`Minimum saved for ${code}: ${value}`, { exact: true }).waitFor();
}
