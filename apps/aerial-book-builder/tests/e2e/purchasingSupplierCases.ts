import { expect, test } from '@playwright/test';
import type { SupplierTerms } from '../../src/service/purchasingSupplierLookup';
import { openPlan, planningRows } from './purchasingMrpCases';
import { catalog, firstSupplier, loadCatalog } from './supplierTermsFixture';

test('Purchasing fits the plan, shelf targets and supplier actions beside the expanded menu @unattended', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  const rows = planningRows(20);
  rows[0].stock_targets = {
    minimum: 10,
    maximum: 30,
    shortage_to_minimum: 7,
    replenishment_quantity: 7,
  };
  const table = await openPlan(page, rows, undefined, true);
  await expect(page.getByRole('button', { name: 'Collapse side menu' })).toBeVisible();
  const list = page.getByRole('region', { name: 'Shortage list' });
  const supplier = table.getByRole('button', { name: 'Suppliers for MRP-0001' });
  const print = page.getByRole('button', { name: 'Print', exact: true });
  const excel = page.getByRole('button', { name: 'Export Excel' });
  await expect(table.getByRole('columnheader', { name: 'Shelf min / max' })).toBeVisible();
  for (const width of [1280, 1366, 1440, 1600]) {
    await page.setViewportSize({ width, height: 720 });
    await expect(supplier).toBeInViewport({ ratio: 1 });
    const description = table.getByText('Bracket 0001', { exact: true });
    await expect(description).toBeInViewport({ ratio: 1 });
    expect(await description.evaluate((el) => el.clientWidth)).toBeGreaterThan(60);
    expect(
      await table
        .locator('.service-part-type')
        .first()
        .evaluate((el) => el.scrollWidth - el.clientWidth),
    ).toBeLessThanOrEqual(1);
    expect(await list.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    const top = (el: HTMLElement | SVGElement) => el.getBoundingClientRect().top;
    expect(Math.abs((await print.evaluate(top)) - (await excel.evaluate(top)))).toBeLessThan(6);
    expect(
      await table
        .locator('thead th')
        .evaluateAll((cells) =>
          cells
            .filter((cell) => cell.scrollWidth > cell.clientWidth + 1)
            .map((cell) => cell.textContent),
        ),
    ).toEqual([]);
  }
});

test('Purchasing shows supplier terms and saves the reviewed choice without moving the shortage row @unattended', async ({
  page,
}) => {
  const rows = planningRows(160);
  const { partno } = rows[80];
  const table = await openPlan(page, rows, undefined, true);
  const terms = catalog(partno);
  await loadCatalog(page, terms);
  await page.getByRole('searchbox', { name: 'Search shortages' }).fill(partno);
  const list = page.getByRole('region', { name: 'Shortage list' });
  const row = table.getByRole('row', { name: new RegExp(partno) });
  const button = row.getByRole('button', { name: 'Suppliers for ' + partno });
  await expect(button).toBeInViewport();
  const offset = await list.evaluate((element) => element.scrollTop);
  await button.click();
  const dialog = page.getByRole('dialog', { name: 'Supplier terms' });
  await expect(dialog).toContainText('8 days');
  await expect(dialog).toContainText('12 EA per BOX');
  await expect(dialog).toContainText('Net 30');
  await expect(dialog).toContainText('Approved in pc/MRP');
  const price = dialog.getByRole('table', { name: 'Supplier price breaks' });
  await expect(price.getByRole('cell')).toHaveText(['USD 1.2345', 'USD 1.05']);
  await expect(price.getByRole('rowheader')).toHaveText(['0 EA', '24 EA']);
  const pick = dialog.getByRole('combobox', { name: 'Supplier for this part' });
  await pick.selectOption('V2');
  await expect(dialog).toContainText('Conflicting supplier records');
  await expect(dialog).toContainText('No verified price is available');
  await expect(dialog.getByRole('button', { name: 'Use this supplier' })).toBeDisabled();
  await pick.selectOption('V3');
  await expect(price.getByRole('cell')).toHaveText(['0.875']);
  await expect(dialog).toContainText('pc/MRP base currency');
  await expect(dialog).toContainText('Listed in pc/MRP');
  await expect(dialog).toContainText('1 day');
  await dialog.getByRole('button', { name: 'Use this supplier' }).click();
  await expect(dialog.getByRole('status')).toContainText('Third Supply');
  await page.keyboard.press('Escape');
  await button.click();
  await expect(pick).toHaveValue('V3');
  await expect(dialog.getByRole('button', { name: 'Supplier selected' })).toBeDisabled();
  await pick.selectOption('V1');
  await dialog.getByRole('button', { name: 'Use this supplier' }).click();
  await expect(dialog.getByRole('status')).toContainText('First Supply');
  const choice = await page.evaluate(() =>
    Object.keys(localStorage)
      .filter((key) => key.includes(':supplier-choice:'))
      .map((key) => JSON.parse(localStorage.getItem(key)!)),
  );
  expect(choice).toEqual([{ id: 'V1', fingerprint: expect.stringMatching(/^[0-9a-f]{64}$/) }]);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(button).toBeFocused();
  await expect(row.getByRole('checkbox')).not.toBeChecked();
  expect(await list.evaluate((element) => element.scrollTop)).toBe(offset);

  const updated = { ...terms, options: [{ ...firstSupplier, lead_time_days: '9' }] };
  await loadCatalog(page, updated);
  await button.click();
  await expect(dialog).toContainText('Terms changed for First Supply');
  await expect(dialog).toContainText('9 days');
  await dialog.getByRole('button', { name: 'Confirm updated terms' }).click();
  await expect(dialog.getByRole('button', { name: 'Supplier selected' })).toBeDisabled();
  await dialog.getByRole('button', { name: 'Clear choice' }).click();
  await expect(dialog.getByRole('button', { name: 'Use this supplier' })).toBeEnabled();
});

test('Purchasing verifies current supplier eligibility, freshness and exact prices when confirming a choice @unattended', async ({
  page,
}) => {
  const [row] = planningRows(1);
  const table = await openPlan(page, [row]);
  const terms: SupplierTerms = {
    ...catalog(row.partno),
    purchase_unit: null,
    stock_per_purchase_unit: null,
    pack_size_stock: null,
    options: [
      {
        ...firstSupplier,
        price_breaks: [
          { minimum_purchase: '0', minimum_stock: '0', price_per_stock_unit: '1.125' },
          { minimum_purchase: '5', minimum_stock: null, price_per_stock_unit: '0.8125' },
        ],
      },
    ],
  };
  await loadCatalog(page, terms);
  const open = table.getByRole('button', { name: 'Suppliers for ' + row.partno });
  await open.click();
  const dialog = page.getByRole('dialog', { name: 'Supplier terms' });
  const price = dialog.getByRole('table', { name: 'Supplier price breaks' });
  await expect(price.getByRole('columnheader')).toHaveText([
    'From purchase quantity',
    'Price per EA',
  ]);
  await expect(price.getByRole('rowheader')).toHaveText(['0 purchase units', '5 purchase units']);
  const changed: SupplierTerms = {
    ...terms,
    options: [
      {
        ...terms.options[0],
        price_breaks: [
          ...terms.options[0].price_breaks.slice(0, 1),
          { minimum_purchase: '6', minimum_stock: null, price_per_stock_unit: '0.9375' },
        ],
      },
    ],
  };
  await loadCatalog(page, changed);
  await dialog.getByRole('button', { name: 'Use this supplier' }).click();
  await expect(dialog).toContainText('changed before your choice could be saved');
  await expect(price.getByRole('cell')).toHaveText(['USD 1.125', 'USD 0.9375']);
  await expect(price.getByRole('rowheader')).toHaveText(['0 purchase units', '6 purchase units']);
  const confirm = dialog.getByRole('button', { name: 'Confirm updated terms' });
  await loadCatalog(page, { ...changed, stale: true });
  await confirm.click();
  await expect(dialog).toContainText('Supplier data is out of date');
  await expect(confirm).toBeDisabled();
  await page.keyboard.press('Escape');
  await loadCatalog(page, changed);
  await open.click();
  await expect(dialog.getByRole('button', { name: 'Use this supplier' })).toBeEnabled();
  await loadCatalog(page, {
    ...changed,
    options: [
      { ...changed.options[0], selectable: false, review_reason: 'Supplier discontinued.' },
    ],
  });
  await dialog.getByRole('button', { name: 'Use this supplier' }).click();
  await expect(dialog).toContainText('Supplier discontinued.');
  await expect(confirm).toBeDisabled();
  expect(
    await page.evaluate(() =>
      Object.keys(localStorage).filter((key) => key.includes(':supplier-choice:')),
    ),
  ).toHaveLength(0);
});

test('Purchasing distinguishes stale, unrecorded and missing supplier terms for an exact part @unattended', async ({
  page,
}) => {
  const [row, noShortage] = planningRows(2);
  row.partno = noShortage.partno + '-KIT';
  noShortage.to_make = 0;
  const table = await openPlan(page, [row, noShortage]);
  const search = page.getByRole('search', { name: 'Find in Purchasing' });
  const part = noShortage.partno;
  await search.getByRole('searchbox').fill(part);
  await expect(search.getByRole('status')).toHaveText('1 of 1');
  const open = search.getByRole('button', { name: 'Find suppliers' });
  const terms = { ...catalog(part), stale: true, pack_size_stock: null };
  await loadCatalog(page, terms);
  await open.click();
  const dialog = page.getByRole('dialog', { name: 'Supplier terms' });
  await expect(dialog).toContainText('Supplier data is out of date');
  await expect(dialog.locator('dt', { hasText: 'Pack size' }).locator('..')).toContainText(
    'Not recorded',
  );
  await expect(dialog.getByRole('button', { name: 'Use this supplier' })).toBeDisabled();
  await page.keyboard.press('Escape');
  await loadCatalog(page, { ...terms, stale: false, status: 'no_match', options: [] });
  await open.click();
  await expect(dialog).toContainText('No supplier is listed for this part');
  await page.keyboard.press('Escape');
  await search.getByRole('searchbox').fill('MISSING-PART');
  await open.click();
  await expect(dialog).toContainText('No inventory part matches MISSING-PART');
  await page.keyboard.press('Escape');
  await expect(table.getByRole('rowheader')).toHaveText(row.partno);
});
