import type { engineeringCaptions } from '../../src/service/guides/engineeringCaptions';
import { expect, type Page } from '@playwright/test';
import { button, home, nav, type GuideStories } from './guideMovie';
import { catalog, duplicateExample, fixture, openEditor } from './engineeringBomCases';
import { emptyBomExample, partExample } from './engineeringPartCases';
import { report } from './engineeringAnalysisCases';
import { bulkExample } from './engineeringWorkflowCases';
import { queue, lostReleaseReply } from './engineeringReviewQueueCases';
import { practiceVault } from './vaultCases';

export async function openAnalysis(page: Page) {
  await fixture(page, 3, report);
  await openEditor(page);
  await catalog(page, 'FAB-001');
  return {
    tasks: page.getByRole('navigation', { name: 'BOM tasks' }),
    panel: page.getByRole('region', { name: 'BOM analysis' }),
  };
}

export async function bulkParent(page: Page) {
  await bulkExample(page);
  await openEditor(page);
  await catalog(page, 'FAB-001');
  await page.getByRole('row', { name: 'Line 2, FAB-003', exact: true }).press('Enter');
  await expect(page.getByRole('complementary', { name: 'BOM line details' })).toBeVisible();
}

export async function connectedVault(page: Page) {
  await practiceVault(page);
  await home(page);
  await nav(page, 'Vault').click();
  const view = page.getByRole('region', { name: 'Vault files' });
  await button(view, 'Use open Vault').click();
  return view;
}

export const engineeringStories: GuideStories<typeof engineeringCaptions> = {
  async parts(film, page) {
    await partExample(page);
    await home(page);
    await nav(page, 'Parts').click();
    await film.fill(page.getByRole('searchbox', { name: 'Search inventory' }), 'FAB-001');
    await film.click(page.getByRole('option', { name: /FAB-001/ }).first());
    const original = page.getByRole('dialog', { name: 'FAB-001' });
    await film.click(button(original, 'Duplicate part'));
    const copy = page.getByRole('dialog', { name: 'Duplicate part' });
    await film.fill(copy.getByLabel('New part number'), '00060-ES');
    await film.fill(copy.getByLabel('Description'), 'Bracket with Spanish label');
    await film.click(button(copy, 'Save preliminary'));
    await expect(copy).toBeHidden();
    await film.show(button(page, 'Preliminary parts'));
  },
  async 'new-bom'(film, page) {
    await emptyBomExample(page);
    await openEditor(page);
    await film.click(button(page, 'New BOM'));
    const dialog = page.getByRole('dialog', { name: 'New BOM', exact: true });
    await film.fill(dialog.getByLabel('New assembly part number'), '00019-B');
    await film.fill(dialog.getByLabel('Assembly description'), 'New plate assembly');
    const type = dialog.getByLabel('Part type');
    await type.selectOption('CNC Plasma');
    await film.show(type);
    await film.click(button(dialog, 'Create preliminary BOM'));
    await film.show(page.getByText('New plate assembly', { exact: true }).first());
  },
  async 'duplicate-bom'(film, page) {
    const { dest } = await duplicateExample(page);
    await openEditor(page);
    await film.click(button(page, 'Duplicate BOM FAB-001'));
    const dialog = page.getByRole('dialog', { name: 'Duplicate BOM', exact: true });
    await film.fill(dialog.getByLabel('New assembly part number'), dest);
    await film.fill(dialog.getByLabel('Assembly description'), 'Spanish aerial');
    await film.click(button(dialog, 'Create duplicate'));
    await film.show(page.getByRole('heading', { name: /FAB-011 Spanish aerial/ }));
  },
  async 'copy-branch'(film, page) {
    await openAnalysis(page);
    await film.click(button(page, 'Copy a BOM branch'));
    const branch = page.getByRole('region', { name: 'Copy a BOM branch' });
    const occurrence = branch.getByLabel('Assembly occurrence in FAB-001');
    await occurrence.selectOption('1');
    await film.show(occurrence);
    await film.show(page.getByText('FAB-001 → FAB-002', { exact: true }));
    const part = branch.getByRole('textbox', { name: 'Destination part number', exact: true });
    await film.fill(part, 'FAB-004');
    await part.press('Enter');
    await film.fill(
      branch.getByLabel('Reason for copying'),
      'Change one frame for the new bracket.',
    );
    await film.show(button(page, 'Copy branch and update parent'));
  },
  async 'where-used'(film, page) {
    const { tasks, panel } = await openAnalysis(page);
    await film.click(button(tasks, 'Find in entire BOM'));
    await film.fill(panel.getByRole('searchbox'), 'S/O');
    await expect(panel.getByText(/1 matching occurrence/)).toBeVisible();
    await film.click(button(tasks, 'Where used'));
    await film.show(panel.getByRole('table', { name: 'Immediate parent occurrences' }));
    await film.click(panel.getByRole('button', { name: /^Assembly paths/ }));
    await film.click(panel.getByRole('button', { name: /^Open sales orders/ }));
    await expect(panel.getByText('S/O 016366')).toBeVisible();
  },
  async 'bom-report'(film, page) {
    const { tasks, panel } = await openAnalysis(page);
    await film.click(button(tasks, 'Quantities & reports'));
    await film.fill(panel.getByLabel('Build quantity'), '2');
    const report = panel.getByRole('combobox', { name: 'Report', exact: true });
    await report.selectOption('exploded');
    await film.show(report);
    await film.show(panel.getByRole('table').getByText('Stripe'));
    await film.show(button(panel, 'Save PDF'));
  },
  async 'review-bom'(film, page) {
    await openAnalysis(page);
    await film.fill(page.getByRole('textbox', { name: 'Quantity for FAB-002 (line 1)' }), '2');
    await film.click(button(page, 'Save Preliminary'));
    await film.click(button(page, 'Review & submit…'));
    const review = page.getByRole('region', { name: 'Review BOM' });
    await film.fill(
      review.getByLabel('Reason for change'),
      'Use a bracket on each side of the frame.',
    );
    await film.click(
      review.locator('summary').filter({ hasText: 'Effective date and serial scope' }),
    );
    await film.show(button(review, 'Submit for review'));
  },
  async 'release-status'(film, page) {
    const delivery = lostReleaseReply('pending');
    await queue(page, {
      destination: 'pc/MRP practice copy',
      examplePart: 'FAB-010',
      droppedReply: delivery,
    });
    await home(page);
    await film.click(nav(page, 'ECNs'));
    const panel = page.getByRole('article', { name: 'Selected proposal' });
    await film.show(panel.getByRole('table', { name: 'Component changes' }));
    await film.click(button(panel, 'Approve and send to pc/MRP'));
    const check = button(page, 'Check release again');
    // The service checks the original write first. Match the release regression case.
    await expect.poll(() => delivery.reads).toBeGreaterThan(0);
    await expect(check).toBeVisible({ timeout: 30_000 });
    await film.show(panel.getByRole('alert').first());
    await film.show(check);
    expect(delivery.writes).toBe(1);
  },
  async 'bulk-replace'(film, page) {
    await bulkParent(page);
    await film.click(nav(page, 'Bulk Changes'));
    const replacement = page.getByRole('textbox', { name: 'Replacement component', exact: true });
    await film.fill(replacement, 'FAB-004');
    await replacement.press('Enter');
    await film.click(button(page, 'Find affected occurrences'));
    await film.click(page.getByRole('checkbox', { name: 'Replace FAB-001 item 2' }));
    await film.fill(page.getByLabel('Replacement usage for FAB-001 item 2'), '0.095');
    await film.fill(
      page.getByLabel('Reason for change'),
      'Replace the positive usage on this line only.',
    );
    await film.click(button(page, 'Stage selected replacements'));
    await film.show(page.getByText('Replacement staged · change-1'));
  },
  async 'import-bom'(film, page) {
    await bulkParent(page);
    await nav(page, 'Bulk Changes').click();
    await film.click(button(page, 'Import a spreadsheet'));
    await film.fill(
      page.getByLabel('Paste cells from Excel'),
      'Part Number\tQuantity\tReference\nFAB-002\t-0.25\tSecond pass\nFAB-002\t1\tFinish',
    );
    await film.click(button(page, 'Preview import'));
    await film.show(page.getByText(/Repeated component/).first());
    await film.fill(page.getByLabel('Reason for change'), 'Include both finishing operations.');
    await film.click(page.getByRole('checkbox', { name: /flagged occurrences/ }));
    await film.click(button(page, 'Stage import for approval'));
    await expect(page.getByText('Import staged · change-1')).toBeVisible();
  },
  async 'vault-details'(film, page) {
    const view = await connectedVault(page);
    await film.click(button(view.getByRole('group', { name: 'Search type' }), 'Items'));
    await film.fill(view.getByRole('searchbox', { name: 'Search Vault items' }), 'DEMO-010');
    await film.click(button(view, 'DEMO-010'));
    const panel = view.getByRole('complementary', { name: 'Item details' });
    await film.click(panel.getByRole('tab', { name: 'Where used' }));
    await expect(panel.getByText('Qty 3 ea')).toBeVisible();
    await film.click(panel.getByRole('button', { name: /DEMO-500/ }));
    await film.click(panel.getByRole('tab', { name: 'Uses (BOM)' }));
    await film.show(panel.getByRole('group', { name: 'Vault BOM view' }));
  },
  async 'vault-access'(film, page) {
    await practiceVault(page);
    await home(page);
    await film.click(nav(page, 'Vault'));
    const view = page.getByRole('region', { name: 'Vault files' });
    await film.show(button(view, 'Sign in with Autodesk'));
    await film.click(button(view, 'Use open Vault'));
    await film.click(button(view.getByRole('group', { name: 'Search type' }), 'Items'));
    await film.fill(view.getByRole('searchbox', { name: 'Search Vault items' }), 'limited');
    await film.show(view.getByText('Item search is unavailable'));
    await film.click(button(view, 'Help with item search'));
    await expect(page.getByRole('heading', { name: 'Check item search access' })).toBeFocused();
  },
};
