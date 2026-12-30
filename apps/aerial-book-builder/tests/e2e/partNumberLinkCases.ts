import { expect, test, type Page } from '@playwright/test';
import { planningRows } from './purchasingMrpCases';
import { openServiceWorkflow } from './serviceNavigation';

const back = (page: Page) => page.getByRole('button', { name: 'Back', exact: true });
const details = (page: Page) => page.getByLabel('Part details', { exact: true });

test('Purchasing part links return to the same deep filtered list and checks @unattended', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.getByRole('status')).toHaveText('Connected');
  const rows = planningRows(160).map((row, index) => ({
    ...row,
    partno: 'FAB-' + String(index + 1).padStart(3, '0'),
  }));
  await page.evaluate((rows) => {
    window.__purchasingFixture = { rows };
    window.__inventoryScenario.role = 'Administrator';
  }, rows);
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await openServiceWorkflow(page, 'MRP');
  await page.getByRole('button', { name: 'PURCHASED', exact: true }).click();
  const list = page.getByRole('region', { name: 'Shortage list' });
  await list.evaluate((el) => el.scrollTo(0, 2000));
  const row = list.getByRole('row', { name: /FAB-081/ });
  await row.getByRole('checkbox').check();
  const part = row.getByRole('button', { name: 'Find FAB-081 in Inventory' });
  await part.scrollIntoViewIfNeeded();
  const y = (await part.boundingBox())!.y;
  await part.click();
  await expect(details(page).getByRole('heading', { name: 'FAB-081', exact: true })).toBeVisible();
  await back(page).click();
  await expect(page.getByRole('button', { name: 'PURCHASED', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(row.getByRole('checkbox')).toBeChecked();
  await expect
    .poll(async () => Math.abs(((await part.boundingBox())?.y ?? -10000) - y))
    .toBeLessThan(4);
});

test('Work Order component part links open the exact part and Back keeps the assembly expanded @unattended', async ({
  page,
}) => {
  await page.goto('/');
  await openServiceWorkflow(page, 'Work Orders');
  await page.getByRole('button', { name: 'Search assemblies', exact: true }).click();
  const assemblyLink = page
    .getByRole('option', { name: /FAB-001/ })
    .getByRole('button', { name: 'Find FAB-001 in Inventory' });
  await assemblyLink.press('Enter');
  await expect(details(page).getByRole('heading', { name: 'FAB-001', exact: true })).toBeVisible();
  await back(page).click();
  await page
    .getByRole('option', { name: /FAB-001/ })
    .getByText('Boom mounting bracket')
    .click();
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  const draft = page.getByRole('region', { name: 'Selected assemblies' });
  const arrow = draft.getByRole('button', { name: 'Components for FAB-001' });
  await arrow.click();
  const child = draft.getByRole('button', { name: 'Find FAB-002 in Inventory' });
  await child.click();
  await expect(details(page).getByRole('heading', { name: 'FAB-002', exact: true })).toBeVisible();
  await back(page).click();
  await expect(arrow).toHaveAttribute('aria-expanded', 'true');
  await expect(child).toBeVisible();
});

test('a historical Report part missing from Inventory returns to the inspected report @unattended', async ({
  page,
}) => {
  await page.goto('/');
  await openServiceWorkflow(page, 'Production Reports');
  await page.getByRole('checkbox', { name: 'Select Sales Order SO1', exact: true }).check();
  await page.getByRole('textbox', { name: 'Search rows' }).fill('PART-002');
  await page.getByRole('button', { name: 'View components of PART-002' }).click();
  const panel = page.getByRole('region', { name: 'Report components' });
  await expect(panel.getByText('Arm assembly')).toBeVisible();
  await panel.getByRole('button', { name: 'Find ARM in Inventory', exact: true }).click();
  await expect(page.getByText(/ARM was not found in Inventory/i)).toBeVisible();
  await expect(details(page)).toHaveCount(0);
  await back(page).click();
  await expect(panel.getByText('Arm assembly')).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Search rows' })).toHaveValue('PART-002');
});
