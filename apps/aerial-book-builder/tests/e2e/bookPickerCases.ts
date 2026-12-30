import { expect, test, type Page } from '@playwright/test';
import { openServiceWorkflow } from './serviceNavigation';

async function openOrders(page: Page) {
  await page.goto('/');
  await page.evaluate(() => {
    window.__inventoryScenario.orderLines = Array.from({ length: 48 }, (_, i) => ({
      sales_order: 'SO-' + String(i + 1).padStart(2, '0'),
      customer: 'Range fixture',
      part_number: 'UTLN-TEST',
      description: 'Aerial',
    }));
  });
  await openServiceWorkflow(page, 'Book Builder');
}

const order = (page: Page, id: string) =>
  page.getByRole('checkbox', { name: 'Select Sales Order SO-' + id, exact: true });

test('Book deselects the final order in place at the current scroll position @unattended', async ({
  page,
}) => {
  await openOrders(page);
  const search = page.getByRole('searchbox', { name: 'Find by order, customer or part' });
  await search.fill('Range fixture');
  const due = page.getByRole('combobox', { name: 'Due status' });
  await due.selectOption('NO DATE');
  const selected = order(page, '39');
  await selected.check();
  await expect(page.getByRole('region', { name: 'Reviewed units' })).toBeVisible();
  await page.getByLabel('Line items for SO-39').click();
  await selected.focus();
  const results = await page.locator('.book-selection .order-results').elementHandle();
  const scroll = await results!.evaluate((el) => el.scrollTop);
  expect(scroll).toBeGreaterThan(0);
  const searches = () =>
    page.evaluate(
      () =>
        window.__inventoryRequests.filter((req) => req.params.path === '/sales-orders/search')
          .length,
    );
  const before = await searches();
  await selected.uncheck();
  await expect(page.getByLabel('Order or part numbers')).toHaveValue('');
  expect(await results!.evaluate((el) => el.isConnected && el.scrollTop)).toBe(scroll);
  await expect(selected).toBeFocused();
  await expect(search).toHaveValue('Range fixture');
  await expect(due).toHaveValue('NO DATE');
  await expect(page.getByLabel('Line items for SO-39').locator('..')).toHaveAttribute('open', '');
  await expect(page.getByRole('region', { name: 'Reviewed units' })).toHaveCount(0);
  expect(await searches()).toBe(before);
});

test('Book Shift-click selects ranges in either direction and uses the displayed order list @unattended', async ({
  page,
}) => {
  await openOrders(page);
  const selected = page.getByLabel('Order or part numbers');
  await order(page, '01').check();
  await order(page, '04').check();
  await page.getByText('SO-07', { exact: true }).click({ modifiers: ['Shift'] });
  await expect(selected).toHaveValue('SO-01, SO-04, SO-05, SO-06, SO-07');
  await order(page, '13').check();
  await order(page, '10').click({ modifiers: ['Shift'] });
  for (const id of ['01', '04', '05', '06', '07', '10', '11', '12', '13']) {
    await expect(order(page, id)).toBeChecked();
  }
  await expect(order(page, '09')).not.toBeChecked();
  await page.getByRole('searchbox', { name: 'Find by order, customer or part' }).fill('SO-2');
  await order(page, '25').click({ modifiers: ['Shift'] });
  await expect(order(page, '25')).toBeChecked();
  await expect(order(page, '24')).not.toBeChecked();
  await expect(selected).toHaveValue(/^SO-01, .*, SO-25$/);
});

test('Book range-selects aerials and keeps the search after the final deselection @unattended', async ({
  page,
}) => {
  await page.goto('/');
  await openServiceWorkflow(page, 'Book Builder');
  await page.getByRole('combobox', { name: 'Select by', exact: true }).selectOption('aerial');
  await page.getByRole('button', { name: 'Search aerials', exact: true }).click();
  const search = page.getByRole('searchbox', { name: 'Find by aerial part number or description' });
  await search.fill('UJI-RANGE-');
  const aerial = (number: string) =>
    page.getByRole('checkbox', { name: 'Select aerial UJI-RANGE-' + number });
  await aerial('01').check();
  await aerial('03')
    .locator('..')
    .locator('.order-customer')
    .click({ modifiers: ['Shift'] });
  await expect(aerial('02')).toBeChecked();
  await expect(page.getByLabel('Order or part numbers')).toHaveValue(
    'UJI-RANGE-01, UJI-RANGE-02, UJI-RANGE-03',
  );
  for (const number of ['03', '02', '01']) await aerial(number).uncheck();
  await expect(search).toHaveValue('UJI-RANGE-');
  await expect(aerial('01')).toBeFocused();
});

test('Book restores its aerial lookup, selection and keyboard focus after visiting Inventory @unattended', async ({
  page,
}) => {
  await page.goto('/');
  await openServiceWorkflow(page, 'Book Builder');
  await page.getByRole('combobox', { name: 'Select by', exact: true }).selectOption('aerial');
  await page.getByRole('button', { name: 'Search aerials', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Find aerials for this Book' });
  const search = dialog.getByRole('searchbox');
  await search.fill('UJI-RANGE-');
  const selected = dialog.getByRole('checkbox', { name: 'Select aerial UJI-RANGE-01' });
  await selected.check();
  const link = dialog.getByRole('button', { name: 'Find UJI-RANGE-02 in Inventory' });
  await link.press('Enter');
  await expect(dialog).toBeHidden();
  await expect(page.getByLabel('Part details', { exact: true })).toContainText('UJI-RANGE-02');
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(dialog).toBeVisible();
  await expect(search).toHaveValue('UJI-RANGE-');
  await expect(selected).toBeChecked();
  await expect(link).toBeFocused();
});

test('Book reviews checked orders across searches and keeps removal focus in the selection @unattended', async ({
  page,
}) => {
  await openOrders(page);
  await page.getByRole('button', { name: 'Find an order', exact: true }).click();
  const search = page.getByRole('searchbox', { name: 'Find by order, customer or part' });
  await expect(search).toBeFocused();
  await order(page, '01').check();
  await order(page, '03').click({ modifiers: ['Shift'] });
  await search.fill('SO-4');
  await expect(order(page, '40')).toBeVisible();
  await page.getByRole('button', { name: '3 selected', exact: true }).click();
  await page.getByLabel('Find a selected order').fill('SO-0');
  const remove = (id: string) =>
    page.getByRole('button', { name: 'Remove SO-' + id + ' from this Book' });
  await remove('02').click();
  await expect(remove('03')).toBeFocused();
  await expect(page.getByLabel('Order or part numbers')).toHaveValue('SO-01, SO-03');
  await remove('03').press('Enter');
  await expect(remove('01')).toBeFocused();
  await remove('01').press('Enter');
  await expect(page.getByLabel('Order or part numbers')).toBeFocused();
  await expect(search).toHaveValue('SO-4');
  await expect(order(page, '40')).not.toBeChecked();
  await expect(page.getByRole('region', { name: 'Reviewed units' })).toHaveCount(0);
});

test('Book keeps a spreadsheet paste separate and never prepares an unfinished quoted selection @unattended', async ({
  page,
}) => {
  await openOrders(page);
  await page.getByRole('button', { name: 'Paste numbers', exact: true }).click();
  const field = page.getByLabel('Order or part numbers');
  await expect(field).toBeFocused();
  await field.fill('SO-01, "SO-02');
  await field.press('Enter');
  await expect(field).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByText(/Close the quotation marks/)).toBeVisible();
  await field.selectText();
  await field.evaluate((input) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', 'SO-03\r\nSO-04\nSO-03');
    input.dispatchEvent(
      new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }),
    );
  });
  await expect(field).toHaveAttribute('aria-invalid', 'false');
  await field.press('Enter');
  await expect(page.getByRole('region', { name: 'Reviewed units' })).toBeVisible();
  expect(
    await page.evaluate(() =>
      window.__inventoryRequests
        .filter((r) => r.params.path === '/books/prepare')
        .map((r) => JSON.parse(r.params.body).sales_order),
    ),
  ).toEqual([['SO-03', 'SO-04']]);
});

test('Book Force WO keeps one component with spaces and commas on subsequent reviews @unattended', async ({
  page,
}) => {
  await page.goto('/');
  await page.evaluate(() => {
    window.__bookComponentFixture = () => ({
      total: 1,
      component_count: 1,
      rows: [
        {
          part_number: 'FRAME 2, A',
          description: 'Upper frame',
          has_children: false,
          ticket_type: 'FAB',
          qty_per: 1,
          qty_required: 1,
          on_hand: 1,
          net_needed: 0,
          lead_days: 0,
          can_force_work_order: true,
        },
      ],
    });
  });
  await openServiceWorkflow(page, 'Book Builder');
  await page.getByRole('checkbox', { name: 'Select Sales Order SO1', exact: true }).check();
  const part = page.getByRole('checkbox', { name: 'Force WO for FRAME 2, A', exact: true });
  await part.check();
  const forces = () =>
    page.evaluate(() =>
      window.__inventoryRequests
        .filter((r) => r.params.path === '/books/prepare')
        .map((r) => JSON.parse(r.params.body).forced_work_order_part_numbers),
    );
  await expect.poll(forces).toEqual([[], ['FRAME 2, A']]);
  await expect(part).toBeChecked();
  await page.getByRole('button', { name: 'Book options', exact: true }).click();
  await expect(page.getByLabel('Force WO for part numbers', { exact: true })).toHaveValue(
    '"FRAME 2, A"',
  );
  await part.uncheck();
  await expect.poll(forces).toEqual([[], ['FRAME 2, A'], []]);
});
