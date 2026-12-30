import { expect, test } from '@playwright/test';
import { openServiceWorkflow } from './serviceNavigation';

test('Report explains six across orders, four material starts and the incoming line before printing @unattended', async ({
  page,
}) => {
  await page.goto('/');
  await openServiceWorkflow(page, 'Production Reports');
  await page.evaluate(() => {
    window.__reportScenario.allocation = true;
  });
  await page.getByRole('textbox', { name: 'Sales Orders', exact: true }).fill('SO1, SO2');
  await page.getByRole('textbox', { name: 'Search rows' }).fill('PART-002');
  await page.getByRole('button', { name: 'View components of PART-002' }).click();
  const orders = page.getByRole('table', { name: 'Order contributions' });
  await expect(orders.getByRole('row', { name: 'SO1 4 4' })).toBeVisible();
  await expect(orders.getByRole('row', { name: 'SO2 2 2' })).toBeVisible();
  await expect(orders.getByRole('row', { name: 'Report row 6 6' })).toBeVisible();
  const materials = page.getByRole('table', { name: 'Assigned materials' });
  await expect(materials.getByText('Limits starts')).toBeVisible();
  await expect(materials.getByText(/PO PO7 · line 2 · 4 · 2026-12-30 · after need/)).toBeVisible();
  await expect(page.getByText('4 of 6', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'View components of ARM' }).click();
  await expect(page.getByText('Pivot bearing')).toBeVisible();
  await page.getByRole('button', { name: 'Up one level' }).click();
  await expect(orders.getByRole('row', { name: 'Report row 6 6' })).toBeVisible();
  await page.getByRole('button', { name: 'Generate PDF' }).click();
  await expect(page.getByRole('button', { name: 'Save PDF' })).toBeEnabled();
  const payload = await page.evaluate(() =>
    JSON.parse(
      window.__inventoryRequests.findLast((call) => call.params.path === '/reports/prepare')!.params
        .body,
    ),
  );
  expect(payload.visible_parts).toEqual(['PART-002']);
  expect(payload).not.toHaveProperty('explanation');
});

test('Compare saved PDFs flags a changed search without replacing the selected original @unattended', async ({
  page,
}) => {
  await page.goto('/');
  await openServiceWorkflow(page, 'Production Reports');
  await page.getByRole('textbox', { name: 'Sales Orders', exact: true }).fill('SO1, SO2');
  await page.getByRole('textbox', { name: 'Search rows' }).fill('PART-002');
  await page.getByRole('button', { name: 'Generate PDF' }).click();
  const save = page.getByRole('button', { name: 'Save PDF' });
  await expect(save).toBeEnabled();
  const history = page.getByRole('complementary', { name: 'Report history' });
  await history.getByText('Previous calculations').click();
  await history
    .getByRole('button', { name: /Table · completed/ })
    .first()
    .click();
  await page.getByRole('textbox', { name: 'Search rows' }).fill('PART-003');
  await page.getByRole('button', { name: 'Generate PDF' }).click();
  await expect(save).toBeEnabled();
  const jobs = await page.evaluate(() =>
    window.__reportFixture('fixture.stats', {}, window.__reportScenario),
  );
  const compare = page.getByText('Compare saved reports', { exact: true });
  await expect(compare).toHaveCount(1);
  await compare.click();
  const select = page.getByRole('combobox', { name: 'Baseline report' });
  const prior = await select
    .locator('option')
    .filter({ hasText: /^PDF/ })
    .first()
    .getAttribute('value');
  await select.selectOption(prior!);
  await page.getByRole('button', { name: 'Compare rows' }).click();
  await expect(page.getByText(/Check filters first · Search text/)).toBeVisible();
  const diff = page.getByRole('table', { name: 'Saved Report differences' });
  await expect(diff.getByRole('row', { name: /Added .*PART-003/ })).toBeVisible();
  await expect(diff.getByRole('row', { name: /Removed .*PART-002/ })).toBeVisible();
  await expect(save).toBeEnabled();
  expect(
    await page.evaluate(() => window.__reportFixture('fixture.stats', {}, window.__reportScenario)),
  ).toEqual(jobs);
});

test('Work Orders keeps three requested when two are in the earlier Book and explains the repeat @unattended', async ({
  page,
}) => {
  await page.goto('/');
  await openServiceWorkflow(page, 'Work Orders');
  await page.evaluate(() => {
    window.__individualScenario.retainedBook = true;
    window.__individualScenario.warning = false;
  });
  await page.getByRole('button', { name: 'Search assemblies', exact: true }).click();
  await page.getByRole('textbox', { name: 'Search assemblies' }).fill('UTLN');
  const list = page.getByRole('listbox', { name: 'Assemblies', exact: true });
  await expect(list.getByRole('option')).toHaveCount(1);
  await list.focus();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await page.getByRole('spinbutton', { name: 'Manual quantity', exact: true }).fill('3');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  const check = page.getByRole('region', { name: 'Book overlap check' });
  await check.getByRole('textbox', { name: 'Book preparation or PDF job ID' }).fill('6'.repeat(32));
  await check.getByRole('button', { name: 'Check Book' }).click();
  await expect(check.getByText(/Confirm the build · matching revision/)).toBeVisible();
  await check.getByRole('combobox', { name: 'Build for this manual request' }).selectOption('1');
  await expect(
    check.getByRole('row', { name: /UTLN-TEST.*2 · R1 3 · R1 Same build and revision/ }),
  ).toBeVisible();
  await check.getByRole('checkbox', { name: 'Mark this run as a separate request' }).check();
  const generate = page.getByRole('button', { name: 'Generate retained PDFs' });
  await expect(generate).toBeDisabled();
  await check.getByRole('textbox', { name: /Reason for separate request/ }).fill('Separate repair');
  await generate.click();
  const generated = page.getByRole('region', { name: 'Generated Work Order PDFs' });
  await expect(generated.getByText(/packet 1 · Separate repair/)).toBeVisible();
  await expect(generated.getByRole('button', { name: 'Print packet group' })).toBeEnabled();
  await expect(generated).toContainText('quantity 3');
  await expect(generated.getByText(/dispatch is not connected/)).toBeVisible();
});

test('Work Order sheet lookup rechecks routing, output and linked movements without submitting work @unattended', async ({
  page,
}) => {
  await page.goto('/');
  await openServiceWorkflow(page, 'Work Orders');
  await page.evaluate(() => {
    window.__individualScenario.verifiedDispatch = true;
    window.__individualScenario.warning = false;
  });
  await page.getByRole('button', { name: 'Search assemblies', exact: true }).click();
  await page.getByRole('textbox', { name: 'Search assemblies' }).fill('UTLN');
  const list = page.getByRole('listbox', { name: 'Assemblies', exact: true });
  await expect(list.getByRole('option')).toHaveCount(1);
  await list.focus();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await page.getByRole('spinbutton', { name: 'Manual quantity', exact: true }).fill('8');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await page.getByRole('button', { name: 'Generate retained PDFs' }).click();
  const generated = page.getByRole('region', { name: 'Generated Work Order PDFs' });
  await expect(generated.getByText(/JOB-87 · in progress/)).toBeVisible();
  await generated.getByText(/Released routing · 2 operations/).click();
  await expect(generated.getByText('10 Cut', { exact: true })).toBeVisible();
  await expect(generated.getByText(/Last confirmed · 20 Weld/)).toBeVisible();
  await expect(generated.getByText(/Replacement · 1 · pending/)).toBeVisible();
  await expect(generated.getByText('Good still needed').locator('..')).toContainText('3');
  const table = generated.getByRole('table', { name: 'Job component balances' });
  await expect(table.getByRole('row', { name: /CLIP.*16 10 6 1 5 Movements/ })).toBeVisible();
  await table.getByRole('button', { name: 'Movements · 2' }).click();
  await table.getByRole('button', { name: 'Go to ISSUE-5' }).click();
  await expect(table.getByRole('rowheader', { name: 'ISSUE-5' })).toBeFocused();
  const code = await generated.getByText(/^WO-[A-F0-9-]+-001$/).innerText();
  const stats = () =>
    page.evaluate(() =>
      window.__individualFixture(
        'fixture.stats',
        {},
        window.__individualScenario,
        window.__inventoryScenario,
      ),
    );
  const before = await stats();
  await page.getByText('Verify a printed Work Order', { exact: true }).click();
  await page.getByRole('textbox', { name: 'Work Order sheet ID' }).fill(code);
  await page.getByRole('button', { name: 'Verify sheet' }).click();
  await expect(page.getByText(/JOB-87 · in progress/)).toHaveCount(2);
  await page.evaluate(() => {
    window.__individualScenario.verifiedDispatch = false;
  });
  await generated.getByRole('button', { name: 'Refresh verification' }).click();
  await expect(generated.getByText(/dispatch is not connected/)).toBeVisible();
  await expect(generated.getByText(/JOB-87/)).toHaveCount(0);
  await expect(generated.getByRole('button', { name: 'Print packet group' })).toBeEnabled();
  expect(await stats()).toEqual(before);
});

test('Production Reports edit the saved scope and include all filtered pages @unattended', async ({
  page,
}) => {
  await page.setViewportSize({ width: 733, height: 532 });
  await page.goto('/');
  await openServiceWorkflow(page, 'Production Reports');
  const orders = page.getByRole('textbox', { name: 'Sales Orders', exact: true });
  await page.getByRole('checkbox', { name: 'Kits', exact: true }).check();
  await orders.fill('"SO,012", 003');
  const selected = page.getByRole('region', { name: 'Selected Report' });
  const search = selected.getByRole('textbox', { name: 'Search rows' });
  await expect(search).toBeVisible();
  await page.getByRole('button', { name: 'Hide selection' }).click();
  await page.getByRole('button', { name: 'Edit selection' }).click();
  await expect(orders).toBeFocused();
  await expect(orders).toHaveValue('"SO,012", 003');
  await expect(page.getByRole('checkbox', { name: 'Kits', exact: true })).toBeChecked();
  await orders.fill('"SO,012", 003\nSO4');
  await expect(search).toBeVisible();
  await search.fill('no matching part');
  await expect(selected.getByText(/No rows match/)).toBeVisible();
  await selected.getByRole('button', { name: 'Clear row filters' }).click();
  await expect(search).toHaveValue('');
  await expect(
    selected.getByRole('checkbox', { name: 'Needs manufacturing only' }),
  ).not.toBeChecked();
  await selected.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(selected.getByText(/Rows 201–400/)).toBeVisible();
  const rows = selected.getByRole('region', { name: 'Report rows' });
  await rows.focus();
  await expect(rows).toBeFocused();
  await expect(rows.getByRole('button', { name: 'View components of PART-201' })).toBeVisible();
  await selected.getByRole('button', { name: 'Generate PDF' }).click();
  await expect(page.getByRole('button', { name: 'Save PDF' })).toBeEnabled();
  const sent = await page.evaluate(() =>
    window.__inventoryRequests
      .filter((call) => ['/reports/table', '/reports/prepare'].includes(call.params.path))
      .map((call) => JSON.parse(call.params.body)),
  );
  expect(sent.map((row) => row.sales_order)).toEqual([
    ['SO,012', '003'],
    ['SO,012', '003', 'SO4'],
    ['SO,012', '003', 'SO4'],
  ]);
  expect(sent.every((row) => row.unit_types.join(',') === 'kit')).toBe(true);
  expect(sent[2].visible_parts).toEqual(
    Array.from({ length: 451 }, (_, i) => 'PART-' + String(i + 1).padStart(3, '0')),
  );
});
