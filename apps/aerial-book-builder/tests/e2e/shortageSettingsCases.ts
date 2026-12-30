import { expect, test } from '@playwright/test';
import { openPlan, planningRows, renderedPages } from './purchasingMrpCases';
import { openServiceWorkflow } from './serviceNavigation';
import { planDetail, purchasedEvidence } from './purchasingQuantityDetailCases';

test('shared screen settings route the same shortage to Work Orders and Purchasing with its part selected @unattended', async ({
  page,
}) => {
  const row = {
    ...planningRows(1)[0],
    partno: 'FAB-001',
    parttype: 'FAB',
    order_demand: 9,
    shelf_demand: 3,
  };
  const near = ['FAB-0010', 'FAB-0011', 'PRE-FAB-001'].map((partno) => ({
    ...row,
    partno,
    parttype: 'PURCHASED',
  }));
  const mrp = await openPlan(page, [near[0], row, ...near.slice(1)], undefined, true);
  await expect(mrp).toHaveAttribute('aria-rowcount', String(near.length + 2));
  const route = page.getByLabel('Shortages action destination');
  async function configure(destination: string) {
    await openServiceWorkflow(page, 'Settings');
    await page.getByRole('button', { name: 'Edit FAB', exact: true }).click();
    await expect(route.getByRole('option')).toHaveText([
      'Automatic',
      'Inventory',
      'Book Builder',
      'Production Reports',
      'Work Orders',
      'Shortages',
      'Purchasing MRP',
      'Drawings',
      'Settings',
    ]);
    await page.getByLabel('Show on Purchasing MRP', { exact: true }).uncheck();
    await route.selectOption(destination);
    await page.getByRole('button', { name: 'Save Part Type', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Edit FAB', exact: true })).toBeVisible();
    await openServiceWorkflow(page, 'Shortages');
  }
  await configure('work-orders');
  await page.getByRole('button', { name: 'Open Work Orders for FAB-001', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Assembly part number' })).toHaveValue('FAB-001');
  const draft = page.getByRole('region', { name: 'Selected assemblies' });
  await expect(draft).not.toContainText('FAB-001');
  const back = page.getByRole('button', { name: 'Back', exact: true });
  await back.click();
  await configure('mrp');
  await page.evaluate(
    ({ part, detail }) => {
      detail.snapshot_id = 'fixture-revision-' + window.__inventoryScenario.revision;
      (window.__purchasingDetails ??= {})[part] = detail;
    },
    { part: row.partno, detail: planDetail(row, purchasedEvidence(row.partno)) },
  );
  await page.getByRole('button', { name: 'Open Purchasing MRP for FAB-001', exact: true }).click();
  const detail = page.getByRole('dialog', { name: 'Why this quantity?' });
  await expect(detail).toHaveCount(0);
  await expect(mrp.getByRole('rowheader')).toHaveText(['FAB-001']);
  await expect(page.getByRole('heading', { name: '1 shortage', exact: true })).toBeVisible();
  const search = page.getByRole('search', { name: 'Find in Purchasing' });
  await search.getByRole('searchbox').fill('FAB-0010');
  await expect(search.getByRole('status')).toHaveText('No matches');
  await search.getByRole('button', { name: 'Clear search' }).click();
  const printed = (await renderedPages(await page.pdf({ preferCSSPageSize: true }))).join(' ');
  expect(printed).toContain('FAB-001');
  for (const other of near) expect(printed).not.toContain(other.partno);
  await mrp.getByRole('button', { name: /Why this quantity for FAB-001/ }).click();
  await expect(detail).toContainText('FAB-001');
  await expect(detail.getByRole('table', { name: 'Order demand' })).toContainText('005201');
  await detail.getByRole('button', { name: 'Close quantity breakdown' }).click();
  await expect(mrp.getByRole('rowheader')).toHaveText(['FAB-001']);
  await page.getByRole('button', { name: 'Clear part filter' }).click();
  await expect(mrp.getByRole('rowheader')).toHaveText(near.map(({ partno }) => partno));
  await back.click();
  await expect(
    page.getByRole('button', { name: 'Find FAB-001 in Inventory', exact: true }),
  ).toBeVisible();
});

test('an older shared service shows the default screen settings read-only @unattended', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.getByRole('status')).toHaveText('Connected');
  await page.evaluate(() => {
    Object.assign(window.__inventoryScenario, { role: 'Administrator', workflowSettings: false });
  });
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await openServiceWorkflow(page, 'Settings');
  await page.getByRole('button', { name: 'Edit FAB', exact: true }).click();
  await expect(page.getByLabel('Show on Purchasing MRP')).toBeChecked();
  await expect(page.getByLabel('Show on Production Shortages')).toBeDisabled();
  await expect(page.getByLabel('Shortages action destination')).toBeDisabled();
  await expect(page.getByLabel('Part Type description')).toBeEnabled();
});

test('Open in MRP keeps a single part through Back and an updated plan until its filter is cleared @unattended', async ({
  page,
}) => {
  const rows = planningRows(3);
  const [target, , weld] = rows;
  const mrp = await openPlan(page, rows, undefined, true);
  const weldFilter = page.getByRole('button', { name: 'WELD', exact: true });
  await weldFilter.click();
  await expect(mrp.getByRole('rowheader')).toHaveText([weld.partno]);
  await openServiceWorkflow(page, 'Shortages');
  await page.getByRole('button', { name: `Open Purchasing MRP for ${target.partno}` }).click();
  await expect(mrp.getByRole('rowheader')).toHaveText([target.partno]);
  await openServiceWorkflow(page, 'Inventory');
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(mrp.getByRole('rowheader')).toHaveText([target.partno]);
  await page.evaluate((part) => {
    const covered = window.__purchasingFixture!.rows.find((row) => row.partno === part)!;
    covered.to_make = 0;
    window.__inventoryScenario.revision = '2';
    window.__inventoryNotice();
  }, target.partno);
  await expect(
    page.getByText(`No shortage for part ${target.partno} in this planning run.`),
  ).toBeVisible();
  await expect(mrp.getByRole('rowheader')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'View quantity details' })).toBeEnabled();
  await page.getByRole('button', { name: 'Clear part filter' }).click();
  await expect(weldFilter).toHaveAttribute('aria-pressed', 'true');
  await expect(mrp.getByRole('rowheader')).toHaveText([weld.partno]);
});
