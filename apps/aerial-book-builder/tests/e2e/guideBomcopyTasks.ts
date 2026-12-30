import { expect, type Page } from '@playwright/test';
import type { bomcopyTasksCaptions } from '../../src/service/guides/bomcopyTasks';
import type { PartDetailResult, WorkspaceQuery } from '../../src/service/generated/types.gen';
import { button, type GuideStories } from './guideMovie';
import { catalog, fixture, openEditor } from './engineeringBomCases';
import { buildDateExample, componentBlockerExample } from './bomReadinessCases';
import { copyFixtureReply, markedDuplicateSource } from './assemblyCopyCases';

async function pairedPanels(page: Page) {
  const source = markedDuplicateSource();
  const [root, panel] = source.assemblies;
  root.lines = root.lines.map((line, i) => ({
    ...line,
    reference: i ? 'Right panel' : 'Left panel',
    effective_from: null,
  }));
  panel.parents = [root.part_number, 'UJI99000002'];
  panel.lines = ['Upper label', 'Lower label', 'Large label'].map((reference, i) => ({
    ...panel.lines[0],
    line_id: 's-' + String(i + 3).repeat(64),
    item_number: String(i + 1),
    quantity: 1,
    reference,
  }));
  source.occurrence_count = root.lines.length * (panel.lines.length + 1);
  const choices: string[] = [];
  const writes: string[] = [];
  const { doc, saves } = await fixture(page, 3, undefined, (path, body) => {
    if (path.endsWith('/command')) {
      writes.push(path);
      return { status: 403, data: { error: 'forbidden' } };
    }
    if (!path.endsWith('/workspace')) return;
    const { query } = JSON.parse(body) as WorkspaceQuery;
    if (query.action === 'copy_source' && query.source_part_number === root.part_number)
      return copyFixtureReply(source);
    if (query.action !== 'part_detail' || !query.for_copy) return;
    const large = query.part_number === 'FAB-007';
    if (!large && query.part_number !== 'FAB-008') return;
    choices.push(query.part_number);
    return copyFixtureReply({
      action: 'part_detail',
      part_number: query.part_number,
      current: {
        description: large ? 'Large Spanish label' : 'Spanish label',
        unit: 'EA',
        part_kind: 'P',
        part_type: 'Purchased',
      },
      has_bom: false,
      source_fingerprint: (large ? 'c' : 'd').repeat(64),
    } satisfies PartDetailResult);
  });
  const bom = doc(root.part_number);
  bom.source_lines = root.lines;
  bom.description = root.description;
  return { choices, writes, saves };
}

export const bomcopyTasksStories: GuideStories<typeof bomcopyTasksCaptions> = {
  async 'bomcopy-task-build-date'(film, page) {
    const { requested, saves, writes } = await buildDateExample(page);
    await openEditor(page);
    await film.fill(page.getByRole('searchbox', { name: 'Find a BOM' }), 'FAB-001');
    await film.click(button(page, 'Check build date for FAB-001'));
    const dialog = page.getByRole('dialog', { name: 'Build date · FAB-001' });
    await film.fill(dialog.getByLabel('Build date', { exact: true }), '2026-12-25');
    await film.click(button(dialog, 'Check date'));
    await film.show(dialog.getByText('2026-12-25 · Captured pc/MRP structure', { exact: true }));
    const captured = dialog.getByRole('region', { name: 'Captured pc/MRP' });
    const proposed = dialog.getByRole('region', { name: 'Submitted for approval' });
    await film.click(captured.getByText('1 of 1 direct placements in date'));
    await expect(captured).toContainText('1 · HINGE');
    await expect(captured).toContainText('-0.25 FT');
    await expect(captured).toContainText('Included');
    await film.show(captured.getByText('Through 2026-12-25'));
    await film.click(proposed.getByText('1 of 1 direct placements in date'));
    await expect(proposed).toContainText('Proposed for 2026-12-24');
    await film.show(proposed.getByText('1 · HINGE-B', { exact: true }));
    await film.show(dialog.getByText(/still needs approval/));
    expect(requested).toEqual(['2026-12-25']);
    expect([...saves, ...writes]).toEqual([]);
  },
  async 'bomcopy-task-shared-positions'(film, page) {
    const { choices, writes, saves } = await pairedPanels(page);
    await openEditor(page);
    await film.click(button(page, 'Duplicate BOM FAB-001'));
    const duplicate = page.getByRole('dialog', { name: 'Duplicate BOM', exact: true });
    await film.fill(duplicate.getByLabel('New assembly part number'), 'FRAME-ES');
    await film.fill(duplicate.getByLabel('Assembly description'), 'Frame with Spanish right panel');
    await film.click(duplicate.getByText('1 shared part in 2 placements'));
    await film.click(button(duplicate, 'Separate SUB at position 2'));
    await expect(button(duplicate, 'Create duplicate')).toBeDisabled();
    await film.click(button(duplicate, 'Continue in Copy assembly'));
    const editor = page.getByRole('dialog', { name: 'Copy assembly' });
    await film.show(editor.getByText('Reusable design · No serial link', { exact: true }));
    await expect(button(editor, 'Edit position 2.1 LABEL')).toHaveAttribute('aria-pressed', 'true');
    const replacement = editor.getByRole('textbox', { name: 'Replacement part', exact: true });
    const reference = editor.getByRole('textbox', { name: 'Component reference' });
    await expect(reference).toHaveValue('Upper label');
    await film.fill(replacement, 'FAB-008');
    await replacement.press('Enter');
    await expect(editor.getByText('Spanish label', { exact: true })).toBeVisible();
    await film.click(button(editor, 'Edit position 2.2 LABEL'));
    await expect(reference).toHaveValue('Lower label');
    await film.fill(replacement, 'FAB-008');
    await replacement.press('Enter');
    await expect(button(editor, 'Edit position 2.2 LABEL')).toContainText('FAB-008');
    await film.click(button(editor, 'Edit position 2.3 LABEL'));
    await expect(reference).toHaveValue('Large label');
    await film.fill(replacement, 'FAB-007');
    await replacement.press('Enter');
    await expect(editor.getByText('Large Spanish label', { exact: true })).toBeVisible();
    await film.show(
      editor.getByText('2 new BOMs · 4 shared parts in 7 placements', { exact: true }),
    );
    await film.click(button(editor, 'Number assemblies'));
    await expect(editor.getByLabel('New root number')).toHaveValue('FRAME-ES');
    await expect(editor.getByLabel('New number for SUB at 1')).toHaveCount(0);
    await film.fill(editor.getByLabel('New number for SUB at 2'), 'PANEL-ES');
    await film.fill(editor.getByLabel('Description for SUB at 2'), 'Panel with Spanish decals');
    await film.click(button(editor, 'Review copy'));
    const plan = editor.getByRole('region', { name: 'Copy plan' });
    await film.show(plan.getByText('Other parents keeping SUB · UJI99000002', { exact: true }));
    await film.show(plan.getByRole('heading', { name: 'Selected substitutions (3)' }));
    await expect(plan.getByText('FAB-001 › SUB › LABEL', { exact: true })).toHaveCount(3);
    await expect(plan.getByText('FRAME-ES › PANEL-ES › FAB-008', { exact: true })).toHaveCount(2);
    await expect(plan.getByText('FRAME-ES › PANEL-ES › FAB-007', { exact: true })).toBeVisible();
    await film.click(plan.getByText('3 placements still use the original part'));
    await expect(plan.getByText(/1\.[1-3] · FRAME-ES › SUB › LABEL/)).toHaveCount(3);
    await film.show(plan.getByText('1.3 · FRAME-ES › SUB › LABEL', { exact: true }));
    expect(choices).toEqual(['FAB-008', 'FAB-008', 'FAB-007']);
    expect([...saves, ...writes]).toEqual([]);
  },
  async 'bomcopy-task-overlap'(film, page) {
    const { doc, saves } = await fixture(page);
    const [before, after, other] = doc('FAB-001').source_lines;
    before.reference = 'Top mount';
    before.effective_to = '2026-12-25';
    after.reference = 'Top mount';
    after.effective_from = '2026-12-26';
    other.reference = 'Side mount';
    await openEditor(page);
    await catalog(page, 'FAB-001');
    const row = page.getByRole('row', { name: 'Line 2, FAB-003', exact: true });
    await film.click(row.getByRole('cell', { name: 'Top mount', exact: true }));
    const details = page.getByLabel('BOM line details');
    await film.fill(details.getByLabel('Effective from'), '2026-12-25');
    const review = page.getByRole('region', { name: 'Overlapping usage' });
    await film.click(review.getByText('1 overlapping use', { exact: true }));
    await expect(review).toContainText('1 day · 2026-12-25');
    await expect(review).not.toContainText('Side mount');
    await film.show(review.getByText('Top mount', { exact: true }));
    await film.click(button(review, 'Inspect line 1, FAB-002'));
    await expect(details.getByLabel('Effective through')).toHaveValue('2026-12-25');
    await film.show(details.getByLabel('Effective through'));
    await film.click(button(review, 'Explain in Save description'));
    const note = 'Top mount uses both patterns for the December 25 trial';
    const explanation = page.getByLabel('Save description (optional)');
    await expect(explanation).toBeFocused();
    await film.fill(explanation, note);
    await film.click(button(page, 'Save Preliminary'));
    await film.show(page.getByText('Preliminary saved.', { exact: true }));
    expect(saves).toHaveLength(1);
    expect(saves[0].save_description).toBe(note);
    expect(saves[0].lines.map((line) => line.quantity)).toEqual([1, 5, -2]);
  },
  async 'bomcopy-task-blockers'(film, page) {
    const { writes, saves, calls } = await componentBlockerExample(page);
    await openEditor(page);
    await film.fill(page.getByRole('searchbox', { name: 'Find a BOM' }), 'FAB-001');
    const results = page.getByRole('table', { name: 'BOM search results' });
    await film.click(button(results, 'FAB-001'));
    await film.click(button(page, 'Trace blockers'));
    const dialog = page.getByRole('dialog', { name: 'Component approvals · FAB-001' });
    await film.show(dialog.getByText('Ready for review · HINGE', { exact: true }));
    const hinge = dialog.getByRole('region', { name: 'Paths to HINGE' });
    await expect(hinge).toHaveCount(1);
    await expect(hinge.getByText('FAB-001 › FRAME › HINGE')).toHaveCount(2);
    await film.show(hinge.getByText('Position 1.1', { exact: true }));
    await film.show(hinge.getByText('Position 2.1', { exact: true }));
    const frame = dialog.getByRole('region', { name: 'Paths to FRAME' });
    await film.show(frame.getByText('Waiting on components', { exact: true }));
    await film.click(button(dialog, 'Check again'));
    await film.show(hinge.getByText('Verified · awaiting capture', { exact: true }));
    await expect(button(hinge, 'Open HINGE')).toHaveCount(0);
    expect(calls()).toBe(2);
    expect([...saves, ...writes]).toEqual([]);
  },
};
