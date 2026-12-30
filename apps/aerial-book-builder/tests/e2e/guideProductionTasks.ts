import { expect, type Page } from '@playwright/test';
import type { productionTasksCaptions } from '../../src/service/guides/productionTasks';
import { printQueue } from '../../src/service/reportPrintTestFixtures';
import { button, home, nav, type GuideStories } from './guideMovie';

async function openReports(page: Page) {
  await home(page);
  await nav(page, 'Production Reports').click();
  return page.getByRole('textbox', { name: 'Sales Orders', exact: true });
}

function reportPrintStats(page: Page) {
  return page.evaluate(() =>
    window.__reportFixture('fixture.print-stats', {}, window.__reportScenario),
  );
}

// Prepare two earlier submissions entirely through the synthetic IPC fixture.
// The walkthrough itself only reads the saved versions and their receipts.
async function printedRevision(page: Page, part: string) {
  await page.getByRole('textbox', { name: 'Search rows' }).fill(part);
  await expect(button(page, 'View components of ' + part)).toBeVisible();
  await button(page, 'Print report').click();
  const panel = page.getByRole('region', { name: 'Print verified Report' });
  const printer = panel.getByRole('combobox', { name: 'Report printer' });
  await expect(printer).toContainText(printQueue);
  await printer.selectOption(printQueue);
  await panel.getByRole('checkbox', { name: /This queue accepts direct PDF/ }).check();
  await button(panel, 'Send to printer').click();
  await expect(panel.getByRole('list', { name: 'Windows print receipts' })).toContainText(
    'Submitted to Windows',
  );
}

async function workSelection(page: Page, example: 'book' | 'dispatch') {
  await home(page);
  await nav(page, 'Work Orders').click();
  await page.evaluate((example) => {
    window.__individualScenario.retainedBook = example === 'book';
    window.__individualScenario.verifiedDispatch = example === 'dispatch';
    window.__individualScenario.observedAt = Date.now();
    window.__individualScenario.warning = false;
  }, example);
  await button(page, 'Search assemblies').click();
  await page.getByRole('option', { name: /UTLN-TEST/ }).click();
  const quantity = page.getByRole('spinbutton', { name: 'Manual quantity', exact: true });
  await quantity.fill(example === 'book' ? '3' : '8');
  await button(page, 'Add').click();
}

export const productionTasksStories: GuideStories<typeof productionTasksCaptions> = {
  async 'production-task-trace-demand'(film, page) {
    const orders = await openReports(page);
    await page.evaluate(() => {
      window.__reportScenario.allocation = true;
    });
    await film.fill(orders, 'SO1, SO2');
    await film.fill(page.getByRole('textbox', { name: 'Search rows' }), 'PART-002');
    await film.click(button(page, 'View components of PART-002'));
    const detail = page.getByRole('region', { name: 'Captured Report allocations' });
    const contributions = detail.getByRole('table', { name: 'Order contributions' });
    await expect(contributions.getByRole('row', { name: 'SO1 4 4' })).toBeVisible();
    await expect(contributions.getByRole('row', { name: 'SO2 2 2' })).toBeVisible();
    await expect(contributions.getByRole('row', { name: 'Report row 6 6' })).toBeVisible();
    await film.show(contributions);
    await film.show(detail.getByText(/Supply allocated outside this selection was 1/));
    await film.show(detail.getByText('4 of 6', { exact: true }));
    const materials = detail.getByRole('table', { name: 'Assigned materials' });
    await expect(materials.getByRole('row', { name: /CLIP.*Limits starts.*12 8 4/ })).toBeVisible();
    await film.show(materials);
    await film.show(materials.getByText(/PO PO7 · line 2 · 4 · 2026-12-30 · after need/));
  },

  async 'production-task-compare-reports'(film, page) {
    const orders = await openReports(page);
    expect(await reportPrintStats(page)).toEqual({ submissions: 0, observations: 0, receipts: 0 });
    await orders.fill('SO1, SO2');
    await printedRevision(page, 'PART-002');
    const history = page.getByRole('complementary', { name: 'Report history' });
    await history.getByText('Previous calculations').click();
    await history
      .getByRole('button', { name: /Table · completed/ })
      .first()
      .click();
    await printedRevision(page, 'PART-003');
    const before = await reportPrintStats(page);
    expect(before).toEqual({ submissions: 2, observations: 0, receipts: 2 });
    const versions = history.getByRole('button', { name: /PDF · completed/ });
    await expect(versions).toHaveCount(2);
    const selected = versions.and(history.locator('[aria-current="true"]'));
    await film.show(selected);
    await film.click(page.getByText('Compare saved reports', { exact: true }));
    const baseline = page.getByRole('combobox', { name: 'Baseline report' });
    const earlier = baseline.locator('option').filter({ hasText: /^PDF/ });
    await expect(earlier).toHaveCount(1);
    await baseline.selectOption((await earlier.getAttribute('value'))!);
    await film.show(baseline);
    await film.click(button(page, 'Compare rows'));
    await film.show(page.getByText(/Check filters first · Search text/));
    const filters = page.getByRole('heading', { name: /^Baseline · PDF/ }).locator('../..');
    await expect(filters).toContainText('Search “PART-002”');
    await expect(filters).toContainText('Search “PART-003”');
    await film.show(filters);
    const diff = page.getByRole('table', { name: 'Saved Report differences' });
    await expect(diff.getByRole('row', { name: /Added .*PART-003/ })).toBeVisible();
    await expect(diff.getByRole('row', { name: /Removed .*PART-002/ })).toBeVisible();
    await film.show(diff);
    const panel = page.getByRole('region', { name: 'Print verified Report' });
    const check = button(panel, 'Check print history');
    await film.click(check);
    await expect(check).toBeEnabled();
    const receipt = panel.getByRole('list', { name: 'Windows print receipts' });
    await expect(receipt).toContainText('Physical output is unconfirmed');
    await film.show(receipt);
    await expect(selected).toBeVisible();
    expect(await reportPrintStats(page)).toEqual(before);
  },

  async 'production-task-check-book'(film, page) {
    await workSelection(page, 'book');
    const check = page.getByRole('region', { name: 'Book overlap check' });
    await expect(check).toBeVisible();
    const id = check.getByRole('textbox', { name: 'Book preparation or PDF job ID' });
    if (!(await id.isVisible())) await check.getByText('Look up a Book by ID').click();
    await film.fill(id, '6'.repeat(32));
    await film.click(button(check, 'Check Book'));
    await film.show(check.getByText(/Confirm the build · matching revision/));
    const build = check.getByRole('combobox', { name: 'Build for this manual request' });
    await build.selectOption('1');
    await expect(check.getByText('Packet 1 · SO1 · ROOT', { exact: true })).toBeVisible();
    await film.show(build);
    const packet = check.getByRole('table', { name: 'Earlier Book packet' });
    await expect(
      packet.getByRole('row', { name: /UTLN-TEST.*2 · R1 3 · R1 Same build and revision/ }),
    ).toBeVisible();
    await film.show(packet);
    await film.click(check.getByRole('checkbox', { name: 'Mark this run as a separate request' }));
    const generate = button(page, 'Generate retained PDFs');
    await expect(generate).toBeDisabled();
    await film.fill(
      check.getByRole('textbox', { name: /Reason for separate request/ }),
      'Three additional assemblies for a separate repair',
    );
    await film.click(generate);
    const generated = page.getByRole('region', { name: 'Generated Work Order PDFs' });
    await expect(generated).toContainText('quantity 3');
    await film.show(
      generated.getByText(/packet 1 · Three additional assemblies for a separate repair/),
    );
    await film.show(generated.getByText(/dispatch is not connected/));
  },

  async 'production-task-verify-sheet'(film, page) {
    await workSelection(page, 'dispatch');
    await button(page, 'Generate retained PDFs').click();
    const generated = page.getByRole('region', { name: 'Generated Work Order PDFs' });
    await expect(generated.getByText(/JOB-87 · in progress/)).toBeVisible();
    const code = generated.getByText(/^WO-[A-F0-9-]+-001$/);
    await film.show(code);
    const summary = page.getByText('Verify a printed Work Order', { exact: true });
    await film.click(summary);
    const lookup = summary.locator('..');
    await film.fill(
      lookup.getByRole('textbox', { name: 'Work Order sheet ID' }),
      await code.innerText(),
    );
    await film.click(button(lookup, 'Verify sheet'));
    const status = lookup.getByRole('region', { name: 'Work Order verification' });
    await film.show(status.getByText(/Rev R1 · packet quantity 8/));
    const release = status.getByRole('status');
    await expect(release).toContainText('JOB-87 · in progress');
    await expect(release).toContainText('Release REL-3 · routing ROUTE-42 · target 8');
    await film.show(release);
    await film.click(status.getByText(/Released routing · 2 operations/));
    await expect(status.getByText('10 Cut', { exact: true })).toBeVisible();
    await film.show(status.getByText(/Last confirmed · 20 Weld · CELL-2/));
    const counts = status.locator('dl');
    await expect(counts.locator('dd')).toHaveText(['5', '1', '2', '3']);
    await film.show(counts);
    await film.show(status.getByText(/Replacement · 1 · pending/));
    const components = status.getByRole('table', { name: 'Job component balances' });
    await expect(
      components.getByRole('row', { name: /CLIP.*16 10 6 1 5 Movements/ }),
    ).toBeVisible();
    await film.show(components);
    await film.click(button(components, 'Movements · 2'));
    await film.click(button(components, 'Go to ISSUE-5'));
    const movements = components.getByRole('table', { name: 'Original job movements' });
    await expect(movements.getByRole('rowheader', { name: 'ISSUE-5' })).toBeFocused();
    await expect(movements.getByRole('row', { name: /RETURN-6 return 1/ })).toBeVisible();
    await film.show(movements);
    await film.show(button(lookup, 'Refresh verification'));
  },
};
