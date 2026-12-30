import { expect, test } from '@playwright/test';
import { openServiceWorkflow } from './serviceNavigation';

test('Work Order lookup preserves the exact entry on cancel and commits the chosen assembly @unattended', async ({
  page,
}) => {
  await page.goto('/');
  await openServiceWorkflow(page, 'Work Orders');
  const exact = page.getByRole('textbox', { name: 'Assembly part number' });
  const browse = page.getByRole('button', { name: 'Search assemblies', exact: true });
  const dialog = page.getByRole('dialog', { name: 'Search assemblies' });
  const search = dialog.getByRole('textbox', { name: 'Search assemblies' });
  for (const initial of ['', 'UTLN-TEST']) {
    await exact.fill(initial);
    await browse.click();
    await expect(search).toHaveValue(initial);
    await search.fill('*UTLI46* & *LWR* & *CIS*');
    await search.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(exact).toHaveValue(initial);
  }
  await browse.click();
  await search.fill('FAB-001');
  await dialog.getByRole('option', { name: /FAB-001/ }).click();
  await expect(exact).toHaveValue('FAB-001');
  await expect(page.getByRole('button', { name: 'Add', exact: true })).toBeVisible();
});

test('Work Order lookup fits each description inside its row and counts a single result @unattended', async ({
  page,
}) => {
  await page.goto('/');
  await openServiceWorkflow(page, 'Work Orders');
  await page.getByRole('button', { name: 'Search assemblies', exact: true }).click();
  const lookup = page.getByRole('dialog', { name: 'Search assemblies' });
  await lookup.getByRole('textbox', { name: 'Search assemblies' }).fill('FAB-001');
  const row = lookup.getByRole('option', { name: /FAB-001/ });
  const description = row.getByText('Boom mounting bracket', { exact: true });
  await expect(description).toBeVisible();
  for (const width of [960, 1024, 1366]) {
    await page.setViewportSize({ width, height: 768 });
    const [entry, text] = await Promise.all([row.boundingBox(), description.boundingBox()]);
    expect(text!.y + text!.height, `Description at ${width}px`).toBeLessThan(
      entry!.y + entry!.height - 3,
    );
  }
  await expect(lookup.getByText('1 assembly', { exact: true })).toBeVisible();
});

test('Work Order bulk Shift-click follows expanded roots and their components @unattended', async ({
  page,
}) => {
  await page.goto('/');
  await page.evaluate(() => {
    window.__inventoryScenario.role = 'Administrator';
  });
  await openServiceWorkflow(page, 'Inventory');
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await openServiceWorkflow(page, 'Work Orders');
  for (const number of ['UTLN-TEST', 'FAB-001']) {
    await page.getByRole('button', { name: 'Search assemblies', exact: true }).click();
    const search = page.getByRole('dialog', { name: 'Search assemblies' });
    await search.getByRole('option', { name: new RegExp(number) }).click();
    await page.getByRole('button', { name: 'Add', exact: true }).click();
  }
  const draft = page.getByRole('region', { name: 'Selected assemblies' });
  const box = (part: string) =>
    draft.getByRole('checkbox', { name: `Select ${part} for part type change` });
  await draft.getByRole('button', { name: 'Components for UTLN-TEST' }).click();
  await expect(box('COMP-TEST')).toBeVisible();
  await box('FAB-001').check();
  await box('UTLN-TEST').click({ modifiers: ['Shift'] });
  await expect(box('COMP-TEST')).toBeChecked();
  await expect(draft.getByText('3 parts selected')).toBeVisible();
  await box('UTLN-TEST').uncheck();
  await box('FAB-001').click({ modifiers: ['Shift'] });
  await expect(draft.getByRole('form', { name: 'Assign selected part types' })).toHaveCount(0);
});

test('Work Orders can select an assembly and search a rare type with later pages still loading @unattended', async ({
  page,
}) => {
  await page.goto('/');
  await page.evaluate(() => {
    window.__individualScenario.holdAssemblyPage = true;
  });
  await openServiceWorkflow(page, 'Work Orders');
  const browse = page.getByRole('button', { name: 'Search assemblies', exact: true });
  await browse.click();
  const assemblies = page.getByRole('dialog', { name: 'Search assemblies' });
  await expect(assemblies.getByRole('option', { name: /ASSEMBLY-000/ })).toBeVisible();
  await expect(assemblies.getByText(/500 of 501 assemblies loaded/)).toBeVisible();
  const types = assemblies.getByRole('combobox', { name: 'Assembly type' });
  await types.selectOption('FAB');
  await expect(assemblies.getByText('Finding assemblies…')).toBeVisible();
  await types.selectOption('CNC Plasma');
  await assemblies.getByRole('textbox', { name: 'Search assemblies' }).fill('RARE-501');
  await assemblies.getByRole('option', { name: /RARE-501/ }).click();
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  const selected = page.getByRole('region', { name: 'Selected assemblies' });
  await expect(selected.getByRole('spinbutton', { name: 'Quantity for RARE-501' })).toBeVisible();
  await page.evaluate(async () => {
    await window.__individualFixture(
      'fixture.release-assembly-page',
      {},
      window.__individualScenario,
      window.__inventoryScenario,
    );
  });
  await browse.click();
  await assemblies.getByRole('textbox', { name: 'Search assemblies' }).fill('');
  await types.selectOption('FAB');
  await expect(assemblies.getByText('No matching assemblies.')).toBeVisible();
  await types.selectOption('');
  await expect(assemblies.getByText('501 assemblies')).toBeVisible();
});

test('Work Orders preserve exact edited units and return focus for another part @unattended', async ({
  page,
}) => {
  await page.goto('/');
  await openServiceWorkflow(page, 'Work Orders');
  const direct = page.getByRole('textbox', { name: 'Assembly part number' });
  await direct.fill('UTLN-TEST');
  await direct.press('Enter');
  const initial = page.getByRole('spinbutton', { name: 'Manual quantity' });
  const add = page.getByRole('button', { name: 'Add', exact: true });
  await initial.fill('1.0000000000000001');
  await expect(initial).toHaveAttribute('aria-invalid', 'true');
  await expect(add).toBeDisabled();
  await initial.fill('3');
  await initial.press('Enter');
  await expect(direct).toBeFocused();
  const qty = page.getByRole('spinbutton', { name: 'Quantity for UTLN-TEST' });
  const generate = page.getByRole('button', { name: 'Generate retained PDFs' });
  await expect(generate).toBeEnabled();
  for (const invalid of ['0', '-1', '2.5', '9007199254740992']) {
    await qty.fill(invalid);
    await qty.press('Tab');
    await expect(qty).toHaveAttribute('aria-invalid', 'true');
    await expect(page.getByText(/Preview paused. Saved quantity 3/)).toBeVisible();
    await expect(generate).toBeDisabled();
    await qty.press('Escape');
    await expect(qty).toHaveValue('3');
    await expect(generate).toBeEnabled();
  }
  await qty.fill('5');
  await qty.press('Enter');
  await expect(qty).toHaveValue('5');
  await expect(generate).toBeEnabled();
  const requests = await page.evaluate(() =>
    window.__inventoryRequests
      .filter((call) => call.params.path === '/work-orders/prepare')
      .map((call) => JSON.parse(call.params.body).items),
  );
  expect(requests).toEqual([3, 5].map((qty) => [{ part_number: 'UTLN-TEST', qty }]));
});
