import { expect, test, type Page } from '@playwright/test';
import { openServiceWorkflow } from './serviceNavigation';
import { planDetail } from './purchasingQuantityDetailCases';
import { planningRows } from './purchasingMrpCases';
import './inventoryReviewCases';

export async function stockTimelineExample(page: Page) {
  const part_number = 'FAB-001';
  const demand_id = 'demand:5001:FAB-001:1';
  const supply_id = 'pcmrp-po-line:000516:0001';
  const detail = planDetail(
    {
      ...planningRows(1)[0],
      partno: part_number,
      system_demand: 7,
      to_make: 0,
      planning_eligible_on_hand: 5,
      open_purchase_supply: 2,
      allocated_supply: 7,
    },
    {
      supply: [
        {
          part_number,
          kind: 'inventory_area',
          supply_id: 'supply:area:FAB-001:STORES',
          quantity: 5,
          classification: 'AVAILABLE',
          eligible: true,
        },
        {
          part_number,
          kind: 'inventory_area',
          supply_id: 'supply:area:FAB-001:AREA7',
          quantity: 3,
          classification: 'RESTRICTED',
          eligible: false,
        },
        {
          part_number,
          kind: 'purchase_line',
          supply_id,
          quantity: 2,
          open_commitment: true,
          eligible: true,
          available_date: '2026-10-22',
        },
      ],
      demands: [
        {
          part_number,
          quantity: 7,
          demand_id,
          planning_demand_id: demand_id,
          need_by_date: '2026-10-20',
          coverage: { stock: 5, after_need: 2 },
        },
      ],
      allocations: [
        { part_number, quantity: 5, demand_id, supply_id: 'supply:area:FAB-001:STORES' },
        { part_number, quantity: 2, demand_id, supply_id, timing_bucket: 'after_need' },
      ],
      inventory_deficits: [],
      shortages: [],
    },
  );
  await page.evaluate((data) => {
    window.__purchasingDetails = { 'FAB-001': data };
  }, detail);
}

test('Inventory timeline separates restricted stock from dated coverage and purchase timing @unattended', async ({
  page,
}) => {
  await page.goto('/');
  await stockTimelineExample(page);
  await page.getByRole('button', { name: 'Find FAB-001 in Inventory', exact: true }).click();
  const drawer = page.getByRole('complementary', { name: 'Part details' });
  await drawer.getByText('Stock and demand timeline', { exact: true }).click();
  await expect(drawer).toContainText('8 total on hand · 3 restricted · 5 eligible');
  await expect(drawer).toContainText('5 from stock · 2 due after need');
  await expect(drawer).toContainText('2 from PO 000516 · line 0001 · 2026-10-22');
  await expect(drawer.getByLabel('To Make: 0', { exact: true })).toBeVisible();
});

test('a saved inventory search reruns current criteria in the grid and quote picker @unattended', async ({
  page,
}) => {
  await page.goto('/');
  const advanced = page.getByRole('button', { name: 'Advanced search', exact: true });
  const dialog = page.getByRole('dialog', { name: 'Advanced inventory search' });
  await advanced.click();
  await dialog.getByLabel('Part number or description').fill('Boom');
  await dialog.getByLabel('Part type', { exact: true }).fill('CNC Plasma');
  await dialog.getByLabel('Location code').fill('bench');
  await dialog.getByLabel('Stock status').selectOption('out_of_stock');
  await dialog.getByText('My saved searches', { exact: true }).click();
  await dialog.getByLabel('Search name').fill('Zero stock at bench');
  await dialog.getByRole('button', { name: 'Save search' }).click();
  await page.keyboard.press('Escape');
  await page.reload();
  await page.getByRole('textbox', { name: 'Search inventory' }).fill('not a current part');
  await advanced.click();
  await dialog.getByText('My saved searches', { exact: true }).click();
  await dialog
    .getByRole('combobox', { name: 'Saved search', exact: true })
    .selectOption('Zero stock at bench');
  await dialog.getByRole('button', { name: 'Run search' }).click();
  await expect(page.getByRole('textbox', { name: 'Search inventory' })).toHaveValue('Boom');
  await expect(page.getByText('Boom mounting bracket', { exact: true }).first()).toBeVisible();
  const requests = () =>
    page.evaluate(() =>
      window.__inventoryRequests
        .filter((r) => r.params.path === '/inventory/query')
        .map((r) => JSON.parse(r.params.body))
        .filter(
          (q) =>
            q.search === 'Boom' &&
            q.quick_filter === 'out_of_stock' &&
            q.type_filter === 'CNC Plasma' &&
            q.column_filters?.locate.values[0] === 'BENCH',
        ),
    );
  await expect.poll(async () => (await requests()).length).toBeGreaterThan(0);
  await openServiceWorkflow(page, 'Quotes');
  await page.getByRole('button', { name: 'Search inventory', exact: true }).click();
  const picker = page.getByRole('dialog', { name: 'Search inventory', exact: true });
  await picker.getByText('My saved searches', { exact: true }).click();
  await picker
    .getByRole('combobox', { name: 'Saved search', exact: true })
    .selectOption('Zero stock at bench');
  const before = (await requests()).length;
  await picker.getByRole('button', { name: 'Run search' }).click();
  await expect.poll(async () => (await requests()).length).toBeGreaterThan(before);
  await expect(picker.getByRole('option', { name: /FAB-001/ })).toBeVisible();
});

test('advanced inventory search combines criteria, retains them on reopen and supports clearing @unattended', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.getByRole('status')).toHaveText('Connected');
  await page.getByRole('button', { name: 'Advanced search', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Advanced inventory search' });
  await dialog.getByLabel('Part number or description').fill('*UPR* & *CIS*');
  await dialog.getByLabel('Location code').fill('stores');
  await dialog.getByLabel('Part type', { exact: true }).fill('CNC Plasma');
  const stock = dialog.getByRole('group', { name: 'On hand', exact: true });
  await stock.getByLabel('Minimum').fill('5');
  await stock.getByLabel('Maximum').fill('2');
  await expect(dialog.getByRole('alert')).toContainText('minimum');
  await expect(dialog.getByRole('button', { name: 'Show matching parts' })).toBeDisabled();
  await stock.getByLabel('Minimum').fill('-2');
  await dialog.getByRole('button', { name: 'Show matching parts' }).click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.__inventoryRequests
          .filter((q) => q.params.path === '/inventory/query')
          .map((q) => JSON.parse(q.params.body))
          .some(
            (q) =>
              q.search === '*UPR* & *CIS*' &&
              q.type_filter === 'CNC Plasma' &&
              q.column_filters?.locate.values[0] === 'STORES' &&
              q.column_filters?.onhand.min === -2 &&
              q.column_filters?.onhand.max === 2,
          ),
      ),
    )
    .toBe(true);
  await page.getByRole('button', { name: 'Advanced search', exact: true }).click();
  const search = dialog.getByLabel('Part number or description');
  await expect(search).toHaveValue('*UPR* & *CIS*');
  await search.fill('Discard this draft');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: 'Search inventory' })).toHaveValue(
    '*UPR* & *CIS*',
  );
  await page.getByRole('button', { name: 'Clear filters', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Search inventory' })).toHaveValue('');
});

test('a buyer can scroll past 100 parts, pick a part and enter the next exact number @unattended', async ({
  page,
}) => {
  await page.goto('/');
  await openServiceWorkflow(page, 'Quotes');
  const entry = page.getByRole('textbox', { name: 'Find a part', exact: true });
  await expect(entry).toBeVisible();
  await page.getByRole('button', { name: 'Search inventory', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Search inventory', exact: true });
  const list = dialog.getByRole('listbox', { name: 'Inventory search results' });
  await expect(list.getByRole('option').first()).toContainText('FAB-001');
  await expect(list.getByRole('option').first().locator('.service-part-type')).toBeVisible();
  const headerTop = (await list.locator('.lookup-columns').boundingBox())!.y;
  await list.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.__inventoryRequests
          .filter((r) => r.params.path === '/inventory/query')
          .some((r) => JSON.parse(r.params.body).offset === 100),
      ),
    )
    .toBe(true);
  await list.evaluate((el) => {
    el.scrollTop = 103 * 42;
  });
  const row = list.getByRole('option', { name: /FAB-106/ });
  await expect(row).toBeVisible();
  expect((await list.locator('.lookup-columns').boundingBox())!.y).toBe(headerTop);
  await row.click();
  await expect(dialog).toBeHidden();
  await expect(page.getByLabel('Requested quantity for FAB-106')).toBeVisible();
  await entry.fill('fab-003');
  await entry.press('Enter');
  await expect(page.getByLabel('Requested quantity for FAB-003')).toBeVisible();
  await expect(dialog).toHaveCount(0);
});
