import type { engineeringTasksCaptions } from '../../src/service/guides/engineeringTasks';
import { expect } from '@playwright/test';
import { button, nav, type GuideStories } from './guideMovie';
import { catalog, openEditor } from './engineeringBomCases';
import {
  checkParts,
  correctionQueue,
  repeatedWorksheet,
  replacementHistory,
} from './guideEngineeringTaskFixtures';

export const engineeringTasksStories: GuideStories<typeof engineeringTasksCaptions> = {
  async 'engineering-task-repeat-import'(film, page) {
    const { cells, commands } = await repeatedWorksheet(page);
    await openEditor(page);
    await catalog(page, 'FAB-001');
    await expect(page.getByRole('row', { name: 'Line 2, FAB-003', exact: true })).toBeVisible();
    await nav(page, 'Bulk Changes').click();
    await film.click(button(page, 'Import a spreadsheet'));
    await film.fill(page.getByLabel('Paste cells from Excel'), cells);
    await expect(page.getByLabel('Import into this Preliminary')).toHaveValue('append');
    await film.click(button(page, 'Preview import'));
    await film.show(page.getByText(/4 incoming · 1 to append · 3 skipped/));
    const existing = page.getByLabel('Append row 2 as a distinct position');
    const repeat = page.getByRole('row').filter({ has: existing });
    await expect(existing).not.toBeChecked();
    await expect(repeat).toContainText('Exact match');
    await film.show(repeat);
    const wrongUnit = page.getByRole('row').filter({ hasText: 'Unit changed' });
    await expect(wrongUnit).toContainText('2 BOX');
    await expect(wrongUnit).toContainText('stock unit EA');
    await film.show(wrongUnit);
    await film.click(page.getByLabel('Append row 3 as a distinct position'));
    await film.show(page.getByText(/4 incoming · 2 to append · 2 skipped/));
    await film.click(page.getByRole('checkbox', { name: /flagged occurrences/ }));
    await film.fill(
      page.getByLabel('Reason for change'),
      'Second support and new gusset per drawing B.',
    );
    await film.click(button(page, 'Stage import for approval'));
    await film.show(page.getByText(/Import staged ·/));
    expect(commands).toHaveLength(1);
    const [command] = commands;
    if (command.action !== 'stage' || command.kind !== 'import')
      throw new Error('Expected one staged import.');
    expect(command.parents[0].parent_part_number).toBe('FAB-001');
    const [frame, support, clips] = command.parents[0].lines;
    expect(command.import_review?.choices).toEqual({
      [frame.line_id]: 'skip',
      [support.line_id]: 'distinct',
      [clips.line_id]: 'skip',
    });
  },
  async 'engineering-task-track-replacements'(film, page) {
    const { commands, confirmPlan } = await replacementHistory(page);
    await openEditor(page);
    await nav(page, 'Bulk Changes').click();
    await film.click(button(page, 'Review change sets'));
    await film.click(page.locator('summary').filter({ hasText: 'Applied to Preliminary' }));
    await film.show(
      page.locator('summary').filter({ hasText: '12 found · 9 staged · 2 skipped · 1 stale' }),
    );
    const decisions = page.getByRole('region', { name: 'Replacement decisions' });
    await expect(
      decisions.getByRole('row').filter({ hasText: 'Keep the original clip' }),
    ).toHaveCount(2);
    await film.show(
      decisions.getByRole('row').filter({ hasText: 'Keep the original clip' }).first(),
    );
    await film.show(decisions.getByRole('row').filter({ hasText: 'Parent source changed' }));
    await film.click(page.locator('summary').filter({ hasText: 'decision history' }));
    await film.show(
      page.getByRole('listitem').filter({ hasText: 'Checked guard positions against drawing B.' }),
    );
    await film.show(
      page.getByText('3 confirmed in planning · 1 awaiting capture · 1 returned for correction'),
    );
    const progress = page.getByRole('region', { name: 'Release progress by parent' });
    await film.show(progress.getByText('Differs from this set.'));
    await film.click(progress.locator('summary').filter({ hasText: 'Returned for correction' }));
    await film.show(progress.getByText('Confirm left guard clip count.'));
    await film.click(progress.getByRole('button', { name: /Open ECN for FAB-004/ }));
    const planning = page.getByRole('region', { name: 'Planning visibility' });
    await expect(
      page
        .getByRole('article', { name: 'Selected proposal' })
        .getByRole('heading', { name: 'FAB-004' }),
    ).toBeVisible();
    await film.show(planning.getByText(/No matching planning capture/));
    confirmPlan();
    await film.click(button(page, 'Refresh queue'));
    await expect(planning.locator('time')).toHaveAttribute('datetime', '2026-12-07T16:30:00Z');
    await film.show(planning.locator('time'));
    await film.click(planning.locator('summary').filter({ hasText: 'First plan · 2026-12-07' }));
    await film.show(planning.locator('dl'));
    await expect(planning.getByText('Publication cursor')).toBeVisible();
    expect(commands).toEqual([]);
  },
  async 'engineering-task-check-parts'(film, page) {
    const { commands, receiveOrder } = await checkParts(page);
    await openEditor(page);
    await nav(page, 'Parts').click();
    await film.click(button(page, 'New part'));
    const create = page.getByRole('dialog', { name: 'New part' });
    await film.fill(create.getByLabel('New part number'), 'BRK-NEW');
    await film.fill(create.getByLabel('Description'), 'Boom mounting bracket');
    await film.fill(create.getByLabel(/Supplier reference for matching/), 'MT-410');
    const candidates = create.getByRole('list', { name: 'Matching parts' });
    await expect(candidates).toContainText('BRK-PACK');
    await expect(candidates).toContainText('FAB-001');
    await expect(button(create, 'Save preliminary')).toBeDisabled();
    await film.show(candidates);
    await film.click(button(create, 'Cancel'));
    await film.click(page.getByRole('option', { name: /FAB-001/ }).first());
    const edit = page.getByRole('dialog', { name: 'FAB-001' });
    await film.fill(edit.getByLabel('Stock unit'), 'BOX');
    const impacts = edit.getByRole('list', { name: 'Affected quantities' });
    const rows = impacts.getByRole('listitem');
    await film.show(rows.filter({ hasText: 'Stores on hand' }));
    await expect(rows.filter({ hasText: 'Supply line' })).toHaveCount(2);
    await film.show(rows.filter({ hasText: 'Supply line 1' }));
    await film.show(rows.filter({ hasText: 'LIFT-100' }));
    await expect(button(edit, 'Submit for review')).toBeDisabled();
    await film.click(button(edit, 'Save preliminary'));
    const notice = page.getByRole('status').filter({ hasText: 'Saved preliminary part' });
    await film.show(notice);
    receiveOrder();
    await film.click(button(notice, 'FAB-001'));
    const master = edit.getByRole('region', { name: 'Master comparison' });
    await film.show(master.getByRole('row', { name: /Location A1 A1 B2/ }));
    await film.click(button(master, 'Review current master'));
    await expect(edit.getByLabel('Location', { exact: true })).toHaveValue('B2');
    await expect(edit.getByLabel('Stock unit', { exact: true })).toHaveValue('BOX');
    await expect(rows.filter({ hasText: 'Supply line' })).toHaveCount(1);
    await expect(rows.filter({ hasText: 'Stores on hand' })).toContainText('1 EA');
    await film.show(impacts);
    expect(commands).toMatchObject([
      { action: 'save_part', mode: 'edit', part_number: 'FAB-001', decision: { confirmed: [] } },
    ]);
  },
  async 'engineering-task-resolve-corrections'(film, page) {
    const { commands, correction, proposal } = await correctionQueue(page);
    await openEditor(page);
    await nav(page, 'ECNs').click();
    const order = page.getByRole('combobox', { name: 'ECN queue order' });
    const list = page.getByLabel('Proposals', { exact: true });
    const selected = page.getByRole('article', { name: 'Selected proposal' });
    await expect(list.getByRole('button').first()).toContainText(
      '3 days · Next · Engineering approver',
    );
    await expect(order).toHaveValue('actionable');
    await film.show(order);
    await film.click(list.getByRole('button', { name: /Waiting on PUMP-BRACKET/ }));
    await film.show(selected.getByText('Approved · awaiting release'));
    await film.click(button(selected, 'Open BOM PUMP-BRACKET'));
    await expect(
      selected.getByRole('heading', { name: 'PUMP-BRACKET', exact: true }),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: /Awaiting pc\/MRP/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await film.show(list.getByText(/Next · Release operator/));
    await film.fill(page.getByRole('searchbox', { name: 'Search proposed changes' }), '');
    await film.click(page.getByRole('button', { name: /Awaiting approval/ }));
    await film.click(list.getByRole('button', { name: /LIFT-100/ }));
    const history = selected.getByRole('region', { name: 'Correction history' });
    await expect(history.getByRole('heading', { name: 'Corrections · 1 open' })).toBeVisible();
    await film.show(history.getByText('Stock unit · Resolved'));
    await film.show(history.getByText(/Original · BRACKET · position 2 · item 020/));
    await film.show(history.getByText(/Current · BRACKET · position 1 · item 020 · 2 · moved/));
    const reason = 'Drawing B shows two right brackets at item 020.';
    await film.fill(history.getByLabel('Resolution for Quantity at original position 2'), reason);
    await film.click(button(history, 'Resolve correction'));
    await film.show(history.getByRole('heading', { name: 'Corrections · 0 open' }));
    await expect(history.getByText(/Drawing B shows two right brackets/)).toBeVisible();
    expect(commands).toMatchObject([
      {
        action: 'resolve_correction',
        kind: 'bom',
        proposal_id: proposal,
        correction_id: correction,
        reason,
      },
    ]);
  },
};
