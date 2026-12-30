import { expect } from '@playwright/test';
import type { bomreviewTasksCaptions } from '../../src/service/guides/bomreviewTasks';
import { catalog, openEditor } from './engineeringBomCases';
import { button, type GuideStories } from './guideMovie';
import {
  designReviewExample,
  occurrenceReviewExample,
  productionReviewExample,
  supplyReviewExample,
} from './bomReviewExamples';

export const bomreviewTasksStories: GuideStories<typeof bomreviewTasksCaptions> = {
  async 'bomreview-task-design'(film, page) {
    const { calls, commands } = await designReviewExample(page);
    await openEditor(page);
    await catalog(page, 'FAB-001');
    await film.click(button(page, 'Quantities & reports'));
    await film.fill(page.getByRole('spinbutton', { name: 'Build quantity' }), '3');
    await film.click(button(page, 'Compare designs'));
    const right = page.getByRole('group', { name: 'Right design' });
    await film.fill(right.getByRole('textbox', { name: 'Assembly number' }), 'FAB-002');
    await film.click(button(right, 'Load revisions'));
    const revision = right.getByRole('combobox', { name: 'Revision', exact: true });
    await revision.selectOption({ label: 'Revision 1 · B · 2026-12-03' });
    await film.show(revision);
    await film.show(page.getByLabel('Match by'));
    await film.click(button(page, 'Run comparison'));
    const table = page.getByRole('table', { name: 'Design comparison' });
    await film.click(button(table, 'Expand FRAME'));
    await film.fill(
      page.getByRole('searchbox', { name: 'Search compared designs' }),
      'seal & check',
    );
    await expect(table.getByText('Moved', { exact: true })).toHaveCount(1);
    await expect(table.getByText('Removed', { exact: true })).toHaveCount(2);
    await film.click(button(table, 'Show path to SEAL at 1.3'));
    await film.show(
      page
        .getByRole('region', { name: 'Selected occurrence path' })
        .getByText('Check lip', { exact: true }),
    );
    expect(calls.at(-1)).toMatchObject({
      build_quantity: 3,
      match: 'part',
      after: { parent_part_number: 'FAB-002', revision: 1 },
    });
    await film.click(button(page, 'Manage part numbers'));
    const form = page
      .locator('section.bom-workflow-panel')
      .filter({ hasText: 'Part identity requests' });
    const role = form.getByRole('combobox', { name: 'Requested identity' });
    await role.selectOption('parent');
    await film.show(role);
    const number = form.getByLabel('Part number', { exact: true });
    await film.fill(number, 'FAB-002');
    await film.click(button(form, 'Check number'));
    await film.show(form.getByText(/FAB-002 is already in use/));
    await film.click(button(form, 'View numbering policy'));
    await film.click(button(form, 'Reserve a suggestion'));
    await expect(number).toHaveValue('FAB-002');
    await film.click(button(form, 'Use SUGGESTED-2'));
    await expect(number).toHaveValue('SUGGESTED-2');
    await film.show(form.getByText(/reservation expires/));
    expect(commands.map((c) => c.action)).toEqual(['offer_number']);
  },

  async 'bomreview-task-operation'(film, page) {
    const { commands, routes, doc, saves } = await occurrenceReviewExample(page, true);
    await openEditor(page);
    await catalog(page, 'FAB-001');
    await film.click(
      page
        .getByRole('row', { name: 'Line 2, FAB-003', exact: true })
        .getByRole('cell', { name: 'EA', exact: true }),
    );
    const detail = page.getByRole('complementary', { name: 'BOM line details' });
    await film.click(button(detail, 'Production'));
    await film.fill(detail.getByLabel('Check effective date'), '2026-12-24');
    await film.click(button(detail, 'Link instruction'));
    const station = detail.getByLabel('Released operation');
    await station.selectOption({ index: 2 });
    await film.show(station);
    await film.fill(detail.getByLabel('Controlled instruction ID'), 'QA-402');
    await film.fill(detail.getByLabel('Instruction version'), 'B');
    await expect(detail.getByLabel('Readable fallback')).toHaveValue('Keep this cut instruction');
    await film.fill(detail.getByLabel('Readable fallback'), 'Verify left-hole spacing');
    await film.fill(detail.getByLabel('Link reason'), 'Verify spacing at Bench B');
    await film.click(button(detail, 'Save link'));
    await expect(detail.getByText('Inspection · QA-402 · version B')).toBeVisible();
    await film.click(detail.getByText('Propose a substitute', { exact: true }));
    const alternate = detail.getByRole('textbox', { name: 'Substitute part' });
    await film.fill(alternate, 'FAB-007');
    await alternate.press('Enter');
    await film.fill(detail.getByLabel('Substitute stock unit'), 'EA');
    await film.fill(detail.getByLabel('Reviewed quantity per parent'), '5');
    await film.fill(detail.getByLabel('Valid through (inclusive)'), '2027-01-31');
    await film.fill(
      detail.getByLabel('Proposal reason'),
      'Drawing permits this washer on the left bracket.',
    );
    await film.click(button(detail, 'Submit substitute for review'));
    await film.fill(
      detail.getByLabel('Decision reason'),
      'Quantity and fit checked for line 2 only.',
    );
    await film.click(button(detail, 'Approve for this occurrence'));
    await film.show(detail.getByText('Applies on 2026-12-24'));
    await film.click(button(page, 'BOM comments'));
    await film.click(page.getByText('Operation instructions · traveler preview', { exact: true }));
    const step = page.getByLabel('Named operation');
    await step.selectOption({ index: 1 });
    await film.show(step);
    const report = page.getByRole('region', { name: 'Report rows' });
    await film.show(report.getByText('Verify left-hole spacing', { exact: true }));
    expect(commands[0]).toMatchObject({
      scope: { revision: 0, occurrence_path: ['2'] },
      routing: routes[1],
    });
    expect(commands.map((c) => c.action)).toEqual([
      'link_instruction',
      'propose_substitute',
      'approve_substitute',
    ]);
    expect(doc('FAB-001').source_lines[1].reference).toBe('Keep this cut instruction');
    expect(saves).toHaveLength(0);
  },

  async 'bomreview-task-purchasing'(film, page) {
    const { saves } = await supplyReviewExample(page);
    await openEditor(page);
    await catalog(page, 'FAB-001');
    await film.click(button(page, 'Where used'));
    await film.click(page.getByText('Open purchase balance at risk', { exact: true }));
    const balance = page.getByRole('region', { name: 'Purchase balance review' });
    await film.click(balance.getByRole('checkbox', { name: /LEFT/ }));
    await film.click(balance.getByRole('checkbox', { name: /RIGHT/ }));
    await film.click(button(balance, 'Calculate exposure'));
    const remaining = balance.getByRole('table', { name: 'Remaining demand after omissions' });
    await film.show(remaining.getByRole('row').filter({ hasText: 'OTHER' }));
    await film.show(balance.getByText('0 EA → 40 EA', { exact: true }));
    await film.show(balance.getByText('PO B12 · line 17', { exact: true }));
    await film.click(button(page, 'Material impact'));
    await film.fill(page.getByLabel('As of', { exact: true }), '2026-12-17');
    await film.click(
      page.getByText('Supplier packs, cost and first affected need', { exact: true }),
    );
    const packs = page.getByRole('region', { name: 'Supplier pack review' });
    const quote = packs.getByLabel('Proposed quote for SPECIAL');
    await quote.selectOption({ index: 1 });
    await film.show(quote);
    await film.show(packs.getByText('6 EA extra', { exact: true }));
    await film.show(packs.getByText(/5 days after need/).first());
    await film.show(packs.getByText('USD 8.627', { exact: true }));
    await quote.selectOption({ index: 2 });
    await film.show(quote);
    await film.show(packs.getByText(/different currencies/));
    await expect(packs.getByText('USD 8.627', { exact: true })).toHaveCount(0);
    expect(saves).toHaveLength(0);
  },

  async 'bomreview-task-production'(film, page) {
    const { sampleJob, requests, writes } = await productionReviewExample(page, true);
    await openEditor(page);
    await catalog(page, 'FAB-001');
    await film.click(button(page, 'Review'));
    await film.click(page.getByText(/Effective date and serial scope/));
    await film.fill(page.getByLabel('Effective date', { exact: true }), '2026-10-14');
    await film.fill(page.getByLabel('Serial scope (optional)'), 'FAB-001');
    await film.click(page.getByText('Check Production Books and Work Orders', { exact: true }));
    await film.show(page.getByRole('heading', { name: 'Possible overlap (3)' }));
    await film.show(page.getByText(/Revision unconfirmed/));
    await film.click(page.getByText('Production Book', { exact: true }));
    const table = page.getByRole('table', { name: 'Retained instruction comparison' });
    await film.show(table.getByText('Check left edge', { exact: true }));
    await film.click(button(page, 'Revision history'));
    const compare = page.getByRole('combobox', { name: 'Compare to', exact: true });
    await compare.selectOption('0', { timeout: 15000 });
    await film.show(compare);
    await film.click(
      page.getByText('Compare retained jobs with the selected revision', { exact: true }),
    );
    await film.fill(page.getByLabel('Correction effective date'), '2026-10-14');
    await expect(page.getByText('pc/MRP C', { exact: true })).toBeVisible();
    await film.fill(page.getByLabel('Preparation or Work Order ID (optional)'), sampleJob);
    await film.click(button(page, 'Find released job'));
    await expect(page.getByRole('heading', { name: 'Possible overlap (1)' })).toBeVisible();
    await film.click(page.getByText('Released job ' + sampleJob, { exact: true }));
    await film.show(table.getByText('Verify left-hole spacing', { exact: true }));
    const linked = page.getByRole('region', { name: 'Linked job instructions' });
    await expect(linked).toContainText('Inspection · #3 · Bench B');
    await film.show(linked.getByText('QA-402 · version B', { exact: true }));
    expect(requests.at(-1)).toMatchObject({ revision: 0, release_id: sampleJob });
    expect(writes).toHaveLength(0);
  },
};
