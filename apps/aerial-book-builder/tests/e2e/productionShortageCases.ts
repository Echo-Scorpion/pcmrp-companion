import { expect, test, type Page } from '@playwright/test';
import { planningRows, renderedPages } from './purchasingMrpCases';
import { openServiceWorkflow } from './serviceNavigation';

async function openBoards(page: Page, count: number) {
  await page.goto('/');
  await expect(page.getByRole('status')).toHaveText('Connected');
  const rows = planningRows(count).map((row, index) => ({
    ...row,
    partno: `FAB-${String(index + 1).padStart(3, '0')}`,
    parttype: ['FAB', 'CNC Plasma', 'WELD'][index % 3],
    descript: `Bracket ${index + 1}`,
  }));
  await page.evaluate((rows) => {
    window.__purchasingFixture = { rows };
    Object.assign(window.__inventoryScenario, {
      role: 'Administrator',
      revision: '2',
      boardPartTypes: {
        FAB: { show_in_mrp: false, shortage_destination: 'settings' },
        'CNC Plasma': { show_in_shortages: false },
      },
    });
  }, rows);
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
}

test('Production Shortages and Purchasing apply their own type visibility to filters, search and printed rows @unattended', async ({
  page,
}) => {
  await openBoards(page, 6);
  const filter = (name: string) =>
    page.getByRole('group', { name: 'Part types' }).getByRole('button', { name, exact: true });
  await openServiceWorkflow(page, 'MRP');
  const mrp = page.getByRole('table', { name: 'Material requirements' });
  await expect(mrp).toHaveAttribute('aria-rowcount', '5');
  await expect(filter('FAB')).toHaveCount(0);
  await filter('CNC Plasma').click();
  await expect(mrp).toHaveAttribute('aria-rowcount', '3');
  const readCount = () =>
    page.evaluate(
      () =>
        window.__inventoryRequests.filter(
          ({ params }) =>
            params.path === '/inventory/query' && JSON.parse(params.body).include_purchase_sizing,
        ).length,
    );
  const mrpReads = await readCount();
  expect(mrpReads).toBeGreaterThan(0);
  await openServiceWorkflow(page, 'Shortages');
  const shortages = page.getByRole('table', { name: 'Production shortages' });
  await expect(shortages).toHaveAttribute('aria-rowcount', '5');
  expect(await readCount()).toBe(mrpReads);
  await expect(filter('CNC Plasma')).toHaveCount(0);
  await expect(filter('WELD')).toBeVisible();
  await page.keyboard.press('Control+f');
  const search = page.getByRole('search', { name: 'Find in Shortages' });
  const input = search.getByRole('searchbox');
  await expect(input).toBeFocused();
  await input.fill('Bracket');
  await expect(search.getByRole('status')).toHaveText('1 of 4');
  await filter('FAB').click();
  await expect(search.getByRole('status')).toHaveText('1 of 2');
  const row = shortages.getByRole('row', { name: /FAB-001/ });
  await expect(row.getByRole('button', { name: 'Suppliers for FAB-001' })).toBeEnabled();
  await expect(row.getByRole('button', { name: /Why this quantity for FAB-001/ })).toBeEnabled();
  const printed = (await renderedPages(await page.pdf({ preferCSSPageSize: true }))).join(' ');
  expect(printed).toMatch(/Shortages.*2 shortages/);
  expect(printed).toContain('FAB-001');
  expect(printed).toContain('FAB-004');
  expect(printed).not.toMatch(/FAB-002|FAB-003|FAB-005|FAB-006|Suppliers|Open in|Purchasing MRP/);
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(filter('CNC Plasma')).toHaveAttribute('aria-pressed', 'true');
  await expect(mrp).toHaveAttribute('aria-rowcount', '3');
  await page.keyboard.press('Control+f');
  await expect(
    page.getByRole('search', { name: 'Find in Purchasing' }).getByRole('searchbox'),
  ).toBeFocused();
  const mrpPrint = (await renderedPages(await page.pdf({ preferCSSPageSize: true }))).join(' ');
  expect(mrpPrint).toMatch(/Purchasing MRP.*2 shortages/);
  expect(mrpPrint).toContain('FAB-002');
  expect(mrpPrint).not.toMatch(/FAB-001|FAB-004/);
});

test('Production Shortages opens Inventory and the configured destination separately and Back retains the filtered row selection and scroll @unattended', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 720 });
  await openBoards(page, 120);
  await openServiceWorkflow(page, 'Shortages');
  const fab = page
    .getByRole('group', { name: 'Part types' })
    .getByRole('button', { name: 'FAB', exact: true });
  await fab.click();
  const list = page.getByRole('region', { name: 'Shortage list' });
  const row = list.getByRole('row', { name: /FAB-091/ });
  await page.getByRole('searchbox', { name: 'Search shortages' }).fill('FAB-091');
  await expect(row).toBeInViewport();
  const checkbox = row.getByRole('checkbox');
  await checkbox.check();
  const back = page.getByRole('button', { name: 'Back', exact: true });
  for (const [action, heading] of [
    ['Find FAB-091 in Inventory', 'FAB-091'],
    ['Open Settings for FAB-091', 'Settings'],
  ]) {
    const button = row.getByRole('button', { name: action });
    await button.click({ trial: true });
    const top = await list.evaluate((element) => element.scrollTop);
    expect(top).toBeGreaterThan(500);
    await button.click();
    await expect(page.getByRole('heading', { name: heading, exact: true })).toBeVisible();
    await back.click();
    await expect(fab).toHaveAttribute('aria-pressed', 'true');
    await expect(checkbox).toBeChecked();
    await expect.poll(() => list.evaluate((element) => element.scrollTop)).toBe(top);
  }
});
