import { expect, test, type Page } from '@playwright/test';
import { catalog, fixture, openEditor } from './engineeringBomCases';
import type {
  BomBuildDate,
  BomComponentTrace,
  DatedBomVersion,
  WorkspaceQuery,
} from '../../src/service/generated/types.gen';

const context = {
  instance_id: '11111111-1111-4111-8111-111111111111',
  actor_sid: 'S-1-5-21-1-2-3-1001',
};
const reply = (result: BomBuildDate | BomComponentTrace) => ({
  status: 200,
  data: { contract: 'companion-v1', context, result },
});

export async function buildDateExample(page: Page) {
  const requested: string[] = [];
  const writes: string[] = [];
  const { saves } = await fixture(page, 3, undefined, (path, body) => {
    if (path.endsWith('/command')) writes.push(path);
    if (!path.endsWith('/workspace')) return;
    const { query } = JSON.parse(body) as WorkspaceQuery;
    if (query.action !== 'build_date') return;
    requested.push(query.as_of);
    const captured: DatedBomVersion = {
      status: 'source',
      revision: 0,
      revision_label: 'A',
      serial_scope: '',
      effective_date: null,
      source_changed: false,
      lines: [
        {
          line_id: 'left',
          item_number: '4',
          part_number: 'HINGE',
          description: 'Original hinge',
          quantity: -0.25,
          unit: 'FT',
          reference: 'Left mount',
          effective_from: null,
          effective_to: '2026-12-25',
          effect: 'included',
        },
      ],
    };
    return reply({
      ...query,
      captured,
      effective: 'captured',
      approval: null,
      pending: {
        ...captured,
        status: 'submitted',
        revision: 1,
        revision_label: '0.1',
        effective_date: '2026-12-24',
        lines: [{ ...captured.lines[0], part_number: 'HINGE-B', description: 'Proposed hinge' }],
      },
      warnings: query.as_of >= '2026-12-24' ? ['pending_due'] : [],
    });
  });
  return { requested, writes, saves };
}

test('BOM register checks a build date against captured and submitted versions without opening or releasing either @unattended', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 700 });
  const { requested, writes, saves } = await buildDateExample(page);
  await openEditor(page);
  await page.getByRole('searchbox', { name: 'Find a BOM' }).fill('FAB-001');
  await page.getByRole('button', { name: 'Check build date for FAB-001' }).click();
  const dialog = page.getByRole('dialog', { name: 'Build date · FAB-001' });
  const day = dialog.getByLabel('Build date', { exact: true });
  await day.fill('2026-12-25');
  await dialog.getByRole('button', { name: 'Check date' }).click();
  await expect(dialog.getByText(/still needs approval/)).toBeVisible();
  await expect(dialog.getByText('Proposed for 2026-12-24')).toBeVisible();
  const source = dialog.getByRole('region', { name: 'Captured pc/MRP' });
  await source.getByText('1 of 1 direct placements in date').click();
  await expect(source).toContainText('-0.25 FT');
  await expect(source).not.toContainText('HINGE-B');
  await day.fill('2026-12-23');
  await expect(dialog.getByText(/still needs approval/)).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Check date' }).click();
  await expect(dialog.getByText('2026-12-23 · Captured pc/MRP structure')).toBeVisible();
  expect(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
  await dialog.getByRole('button', { name: 'Close build date' }).click();
  expect(requested).toEqual(['2026-12-25', '2026-12-23']);
  expect(saves).toEqual([]);
  expect(writes).toEqual([]);
});

export async function componentBlockerExample(page: Page) {
  const writes: string[] = [];
  let calls = 0;
  const { doc, saves } = await fixture(page, 3, undefined, (path, body) => {
    if (path.endsWith('/command')) writes.push(path);
    if (!path.endsWith('/workspace')) return;
    const { query } = JSON.parse(body) as WorkspaceQuery;
    if (query.action !== 'component_blockers') return;
    calls++;
    expect(query.expected_revision).toBe(2);
    const paths = ['left', 'right'].map((id, i) => ({
      line_ids: [id, 'hinge'],
      positions: [i + 1, 1],
      numbers: ['FAB-001', 'FRAME', 'HINGE'],
    }));
    return reply({
      ...query,
      complete: true,
      rows: [
        {
          part_number: 'HINGE',
          stage: calls === 1 ? 'submitted' : 'capture',
          next_step: calls === 1 ? 'review' : 'capture',
          request: { kind: 'part', proposal_id: '11111111-1111-4111-8111-111111111111' },
          paths,
        },
        {
          part_number: 'FRAME',
          stage: 'preliminary',
          next_step: 'dependencies',
          request: { kind: 'bom' },
          paths: paths.map((p) => ({
            line_ids: p.line_ids.slice(0, 1),
            positions: p.positions.slice(0, 1),
            numbers: p.numbers.slice(0, 2),
          })),
        },
      ],
    });
  });
  const root = doc('FAB-001');
  root.draft = {
    revision: 2,
    revision_label: '0.2',
    saved_at: '2026-12-21T15:00:00Z',
    actor_sid: context.actor_sid,
    source_fingerprint: root.source_fingerprint,
    header_comment: '',
    lines: ['left', 'right'].map((id) => ({
      ...root.source_lines[0],
      part_number: 'FRAME',
      line_id: id,
      reference: id,
      component_requirement: 'approval' as const,
      component_request: { kind: 'bom' as const },
    })),
  };
  return { writes, saves, calls: () => calls };
}

test('BOM component approvals show one submitted hinge on both paths and refresh after a dependency changes @unattended', async ({
  page,
}) => {
  const { writes, saves, calls } = await componentBlockerExample(page);
  await openEditor(page);
  await catalog(page, 'FAB-001');
  await page.getByRole('button', { name: 'Trace blockers' }).click();
  const dialog = page.getByRole('dialog', { name: 'Component approvals · FAB-001' });
  await expect(dialog.getByRole('status')).toContainText('Ready for review · HINGE');
  const group = dialog.getByRole('region', { name: 'Paths to HINGE' });
  await expect(group).toHaveCount(1);
  await expect(group.getByText('FAB-001 › FRAME › HINGE')).toHaveCount(2);
  await expect(group.getByText('Position 1.1')).toBeVisible();
  await expect(group.getByText('Position 2.1')).toBeVisible();
  await dialog.getByRole('button', { name: 'Check again' }).click();
  await expect(group.getByText('Verified · awaiting capture')).toBeVisible();
  await expect(group.getByRole('button', { name: 'Open HINGE' })).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Close dependency trace' }).click();
  await page.getByRole('textbox', { name: 'Quantity for FRAME (line 2)' }).fill('2');
  await expect(page.getByRole('button', { name: 'Trace blockers' })).toHaveCount(0);
  await expect(page.getByText(/Save to trace every affected path/)).toBeVisible();
  expect(calls()).toBe(2);
  expect(saves).toEqual([]);
  expect(writes).toEqual([]);
});

test('BOM usage shows the inclusive overlap, opens the exact line and saves an explanation @unattended', async ({
  page,
}) => {
  const { doc, saves } = await fixture(page);
  const [before, after, other] = doc('FAB-001').source_lines;
  before.reference = 'Top mount';
  before.effective_to = '2026-12-25';
  after.reference = 'Top mount';
  after.effective_from = '2026-12-26';
  other.reference = 'Side mount';
  await openEditor(page);
  await catalog(page, 'FAB-001');
  const review = page.getByRole('region', { name: 'Overlapping usage' });
  await expect(review).toHaveCount(0);
  // The row center can be its part-type edit button at laptop widths.
  await page
    .getByRole('row', { name: 'Line 2, FAB-003', exact: true })
    .getByRole('cell', { name: 'Top mount', exact: true })
    .click();
  await page.getByLabel('BOM line details').getByLabel('Effective from').fill('2026-12-25');
  await review.getByText('1 overlapping use').click();
  await expect(review).toContainText('1 day · 2026-12-25');
  await expect(review).toContainText('Top mount');
  await expect(review).not.toContainText('Side mount');
  await review.getByRole('button', { name: 'Inspect line 1, FAB-002' }).click();
  await expect(page.getByLabel('BOM line details').getByLabel('Effective through')).toHaveValue(
    '2026-12-25',
  );
  await review.getByRole('button', { name: 'Explain in Save description' }).click();
  const explanation = page.getByLabel('Save description (optional)');
  await expect(explanation).toBeFocused();
  await explanation.fill('One-day trial uses both mounting patterns');
  await page.getByRole('button', { name: 'Save Preliminary', exact: true }).click();
  await expect.poll(() => saves.length).toBe(1);
  expect(saves[0].save_description).toBe('One-day trial uses both mounting patterns');
  expect(saves[0].lines.map(({ quantity, reference }) => [quantity, reference])).toEqual([
    [1, 'Top mount'],
    [5, 'Top mount'],
    [-2, 'Side mount'],
  ]);
});
