import type { productionCaptions } from '../../src/service/guides/productionCaptions';
import { expect, type Page } from '@playwright/test';
import { button, home, nav, type GuideStories } from './guideMovie';
import { planningRows } from './purchasingMrpCases';

export async function shortageExample(page: Page) {
  await home(page);
  const rows = planningRows(3).map((row, index) => ({
    ...row,
    partno: 'FAB-00' + (index + 1),
    parttype: index ? 'CNC Plasma' : 'FAB',
  }));
  await page.evaluate((rows) => {
    window.__purchasingFixture = { rows };
    Object.assign(window.__inventoryScenario, {
      revision: '2',
      boardPartTypes: { FAB: { shortage_destination: 'work-orders' } },
    });
  }, rows);
  await button(page, 'Refresh').click();
  await expect(page.getByRole('status')).toHaveText('Connected');
}

export async function reviewedBook(page: Page) {
  await home(page);
  await nav(page, 'Book Builder').click();
  await page.getByLabel('Select Sales Order SO1', { exact: true }).check();
  const components = page.getByRole('region', { name: 'Book components' });
  await expect(components).toContainText('Cut bracket');
  return components;
}

export const productionStories: GuideStories<typeof productionCaptions> = {
  async 'book-components'(film, page) {
    const components = await reviewedBook(page);
    const units = page.getByRole('region', { name: 'Reviewed units' });
    const branch = units.getByRole('button', { name: /components of ASSY-FRAME/ });
    if ((await branch.getAttribute('aria-expanded')) === 'true') await branch.click();
    await expect(branch).toHaveAttribute('aria-expanded', 'false');
    await film.show(components.getByText(/Sales Order SO1 · One of each/).first());
    await film.click(branch);
    await film.show(units.getByText('Cut bracket', { exact: true }).first());
    const force = page.getByLabel('Force WO for ASSY-FRAME', { exact: true });
    await film.click(force);
    await expect(force).toBeChecked();
    const parts = page.getByLabel('Force WO for part numbers', { exact: true });
    await expect(parts).toHaveValue('ASSY-FRAME');
    await film.show(force);
  },
  async 'book-print'(film, page) {
    await reviewedBook(page);
    await film.show(page.getByText('Missing drawings: ASSY-FRAME'));
    await film.click(page.getByLabel('I accept these warnings'));
    await film.show(button(page, 'Print'));
    await film.click(button(page, 'Build PDF'));
    const pdf = page.getByRole('region', { name: 'Generated Book PDF' });
    await film.show(button(pdf, 'Open PDF'));
    await film.show(button(pdf, 'Save PDF'));
  },
  async 'report-history'(film, page) {
    await home(page);
    await nav(page, 'Production Reports').click();
    await page.getByRole('textbox', { name: 'Sales Orders', exact: true }).fill('SO1');
    await button(page, 'Generate PDF').click();
    const history = page.getByRole('complementary', { name: 'Report history' });
    await film.show(history.getByRole('button', { name: /PDF · completed/ }));
    await film.show(button(page, 'View PDF'));
    await film.click(button(page, 'Remove from history'));
    await film.click(history.getByText('Removed reports (1)'));
    await film.click(button(history, 'Restore'));
    await expect(button(page, 'View PDF')).toBeEnabled();
    await film.show(button(page, 'View PDF'));
  },
  async 'route-shortage'(film, page) {
    await shortageExample(page);
    await film.click(nav(page, 'Shortages'));
    await film.click(button(page.getByRole('group', { name: 'Part types' }), 'FAB'));
    const row = page
      .getByRole('region', { name: 'Shortage list' })
      .getByRole('row', { name: /FAB-001/ });
    await film.show(button(row, 'Find FAB-001 in Inventory'));
    await film.click(button(row, 'Open Work Orders for FAB-001'));
    const assembly = page.getByRole('textbox', { name: 'Assembly part number' });
    await expect(assembly).toHaveValue('FAB-001');
    await film.show(assembly);
    await film.click(nav(page, 'Back'));
    await expect(row).toBeVisible();
  },
};
