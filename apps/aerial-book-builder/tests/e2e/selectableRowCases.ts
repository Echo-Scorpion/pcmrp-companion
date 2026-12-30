import { expect, test, type Page } from '@playwright/test';
import { planningRows } from './purchasingMrpCases';
import { openServiceWorkflow } from './serviceNavigation';

export function selectableRowCases(openAdmin: (page: Page) => Promise<void>) {
  test('Inventory rows toggle the checkbox basket and subtract Shift ranges without opening details @unattended', async ({
    page,
  }) => {
    await openAdmin(page);
    const box = (n: string) => page.getByRole('checkbox', { name: 'Select FAB-' + n, exact: true });
    const row = (n: string) => page.getByRole('row').filter({ has: box(n) });
    const cell = (n: string) => row(n).getByRole('gridcell').nth(2);
    await cell('001').click();
    await cell('003').click();
    await expect(box('001')).toBeChecked();
    await expect(box('003')).toBeChecked();
    await expect(page.getByLabel('Part details', { exact: true })).toHaveCount(0);
    await cell('001').click({ modifiers: ['Shift'] });
    await expect(box('002')).toBeChecked();
    await cell('003').click();
    await cell('002').click({ modifiers: ['Shift'] });
    await expect(box('001')).toBeChecked();
    await expect(box('002')).not.toBeChecked();
    await expect(box('003')).not.toBeChecked();
    await row('001').getByRole('button', { name: 'Change type for FAB-001' }).click();
    await expect(
      page.getByRole('complementary', { name: 'Policy editor', exact: true }),
    ).toBeVisible();
    await expect(box('001')).toBeChecked();
  });

  test('Purchasing row clicks share the checkbox range and leave text drags and the type editor independent @unattended', async ({
    page,
  }) => {
    await openAdmin(page);
    await page.evaluate((rows) => {
      window.__purchasingFixture = { rows };
    }, planningRows(8));
    await openServiceWorkflow(page, 'MRP');
    const table = page.getByRole('table', { name: 'Material requirements' });
    const box = (n: string) =>
      table.getByRole('checkbox', { name: 'Select MRP-000' + n + ' for part type change' });
    const description = (n: string) =>
      table.getByRole('cell', { name: 'Bracket 000' + n, exact: true });
    const bounds = await description('1').boundingBox();
    expect(bounds).toBeTruthy();
    const x = bounds!.x + 12,
      y = bounds!.y + bounds!.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 50, y, { steps: 8 });
    await page.mouse.up();
    expect(await page.evaluate(() => window.getSelection()?.toString())).toMatch(/racket/);
    await expect(box('1')).not.toBeChecked();
    const secondRow = table.locator('tr.mrp-row').filter({ hasText: 'MRP-0002' });
    const initialColor = await secondRow.evaluate((el) => getComputedStyle(el).backgroundColor);
    await description('2').click();
    await description('4').click({ modifiers: ['Shift'] });
    for (const n of ['2', '3', '4']) await expect(box(n)).toBeChecked();
    await expect(secondRow).toHaveAttribute('data-row-checked', 'true');
    await expect(secondRow).not.toHaveCSS('background-color', initialColor);
    await page.emulateMedia({ media: 'print' });
    await expect(secondRow).toHaveCSS('background-color', 'rgb(255, 255, 255)');
    await page.emulateMedia({ media: 'screen' });
    await table.getByRole('button', { name: 'Change type for MRP-0003' }).click();
    await expect(box('3')).toBeChecked();
    await page.getByRole('button', { name: 'Close policy editor' }).click();
    await description('4').click();
    await box('2').click({ modifiers: ['Shift'] });
    for (const n of ['2', '3', '4']) await expect(box(n)).not.toBeChecked();
    await page.getByRole('heading', { name: 'Purchasing MRP' }).hover();
    await expect(secondRow).toHaveCSS('background-color', initialColor);
  });

  test('Book component rows and the Reports order picker keep selection separate from disclosure controls @unattended', async ({
    page,
  }) => {
    await openAdmin(page);
    await openServiceWorkflow(page, 'Book Builder');
    const pick = (n: string) =>
      page.getByRole('checkbox', { name: 'Select Sales Order ' + n, exact: true });
    const choice = (n: string) => page.locator('.order-choice').filter({ has: pick(n) });
    const disclosure = page.getByLabel('Line items for SO1');
    await disclosure.focus();
    await disclosure.press('Space');
    await expect(disclosure.locator('..')).toHaveAttribute('open', '');
    await expect(pick('SO1')).not.toBeChecked();
    await choice('SO1').locator('.order-description').click();
    await expect(disclosure.locator('..')).toHaveAttribute('open', '');
    const tree = page.getByRole('region', { name: 'Book components' });
    const frame = tree.getByRole('row').filter({ hasText: 'Welded frame' });
    const bracket = tree.getByRole('row').filter({ hasText: 'Cut bracket' });
    const selected = (number: string) =>
      tree.getByRole('checkbox', { name: 'Select ' + number + ' for part type change' });
    await bracket.getByRole('cell', { name: 'Cut bracket' }).click();
    await expect(bracket).toHaveAttribute('data-row-checked', 'true');
    await expect(frame).not.toHaveAttribute('data-row-checked', 'true');
    await bracket.getByRole('cell', { name: 'Cut bracket' }).click();
    await frame.getByRole('cell', { name: 'Welded frame' }).click();
    await bracket.getByRole('cell', { name: 'Cut bracket' }).click({ modifiers: ['Shift'] });
    await expect(selected('ASSY-FRAME')).toBeChecked();
    await expect(selected('FAB-001')).toBeChecked();
    await frame.getByRole('button', { name: 'Hide components of ASSY-FRAME' }).click();
    await expect(selected('ASSY-FRAME')).toBeChecked();
    await expect(selected('FAB-001')).toHaveCount(0);
    await openServiceWorkflow(page, 'Production Reports');
    await page.getByLabel('Report scope').selectOption('sales');
    await choice('SO1').locator('.order-customer').click();
    await choice('SO2')
      .locator('.order-customer')
      .click({ modifiers: ['Shift'] });
    await expect(pick('SO1')).toBeChecked();
    await expect(pick('SO2')).toBeChecked();
    await choice('SO2').getByLabel('Line items for SO2').click();
    await expect(pick('SO2')).toBeChecked();
  });
}
