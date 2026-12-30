import { expect, test, type Page } from '@playwright/test';

export function inventoryRangeCases(openAdministratorInventory: (page: Page) => Promise<void>) {
  test('Inventory clears keyboard focus on a new search and keeps checked parts @unattended', async ({
    page,
  }) => {
    await openAdministratorInventory(page);
    const search = page.getByRole('textbox', { name: 'Search inventory' });
    const grid = page.getByRole('grid', { name: 'Inventory parts' }).last();
    const check = (number: string) =>
      grid.getByRole('checkbox', { name: 'Select FAB-' + number, exact: true });
    const form = page.getByRole('form', { name: 'Assign selected part types' });
    const summary = form.locator('summary');

    await search.fill('FAB-0');
    await expect(page.getByText('Totals (99 parts)', { exact: true })).toBeVisible();
    await grid.press('End');
    await expect(check('099')).toBeInViewport();
    await grid.press('Space');
    await expect(check('099')).toBeChecked();
    await expect(summary).toHaveText('1 part selected');

    // The old focus was index 98. In this list it would silently check FAB-198.
    await search.fill('FAB-1');
    await expect(check('100')).toBeInViewport();
    await grid.press('Space');
    await expect(summary).toHaveText('1 part selected');
    await grid.press('ArrowDown');
    await grid.press('Space');
    await expect(check('100')).toBeChecked();
    await expect(summary).toHaveText('2 parts selected');
    await summary.click();
    await expect(form.getByRole('listitem')).toHaveText(['FAB-099', 'FAB-100']);
  });

  test('Inventory extends a checked or unchecked range beyond its sorted, filtered window @unattended', async ({
    page,
  }) => {
    await openAdministratorInventory(page);
    const check = (number: string) =>
      page.getByRole('checkbox', { name: 'Select FAB-' + number, exact: true });
    const form = page.getByRole('form', { name: 'Assign selected part types' });
    const search = page.getByLabel('Search inventory');
    await search.fill('FAB-003');
    await check('003').check();
    await expect(form.locator('summary')).toHaveText('1 part selected');
    await search.fill('bracket');
    await page.getByRole('button', { name: 'Part Number', exact: true }).click();
    await page.getByRole('button', { name: /Z.*A/i }).click();
    await page.getByRole('button', { name: 'Part Number', exact: true }).click();
    await check('902').check();

    const grid = page.locator('[role="grid"][tabindex="0"]');
    await grid.evaluate((el) => {
      el.scrollTop = 407 * 36;
    });
    await check('494').click({ modifiers: ['Shift'] });
    const expected = ['FAB-003', ...Array.from({ length: 409 }, (_, i) => 'FAB-' + (902 - i))];
    await expect(form.locator('summary')).toHaveText('410 parts selected');
    await form.locator('summary').click();
    expect(await form.getByRole('listitem').allTextContents()).toEqual(expected);
    await form.locator('summary').click();
    // A plain uncheck starts a reverse, subtractive range. The earlier filtered selection survives.
    await check('494').uncheck();
    await grid.evaluate((el) => {
      el.scrollTop = 0;
    });
    await check('902').click({ modifiers: ['Shift'] });
    await expect(form.locator('summary')).toHaveText('1 part selected');
    await form.locator('summary').click();
    await expect(form.getByRole('listitem')).toHaveText(['FAB-003']);
  });

  test('Inventory grows from a single search to the entire shared scroll range @unattended', async ({
    page,
  }) => {
    await openAdministratorInventory(page);
    const search = page.getByRole('textbox', { name: 'Search inventory' });
    const grid = page.getByRole('grid', { name: 'Inventory parts' }).last();
    const check = (number: string) =>
      grid.getByRole('checkbox', { name: 'Select FAB-' + number, exact: true });
    await search.fill('FAB-205');
    await expect(page.getByText('Totals (1 part)', { exact: true })).toBeVisible();
    await expect(check('205')).toBeInViewport();
    await check('205').check();
    const original = await grid.elementHandle();
    await search.fill('');
    await expect(page.getByText('Totals (205 parts)', { exact: true })).toBeVisible();
    await expect(check('001')).toBeInViewport();
    expect(await grid.evaluate((node, before) => node === before, original)).toBe(true);
    await grid.evaluate((node) => {
      node.scrollTop = node.scrollHeight;
    });
    await expect(check('205')).toBeInViewport();
    await expect(check('205')).toBeChecked();
    await grid.evaluate((node) => {
      node.scrollTop = 0;
    });
    await expect(check('001')).toBeInViewport();
    await expect(check('001')).not.toBeChecked();
  });
}
