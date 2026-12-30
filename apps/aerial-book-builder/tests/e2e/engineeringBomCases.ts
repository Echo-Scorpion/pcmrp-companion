import { expect, test, type Page } from '@playwright/test';
import type {
  EngineeringBom,
  EngineeringBomDisplayLine,
  RoutingEdit,
  WorkspaceQuery,
  BomAnalysisQuery,
  BomAnalysis,
  SaveEngineeringBom,
} from '../../src/service/generated/types.gen';
import { openServiceWorkflow } from './serviceNavigation';

declare global {
  interface Window {
    __bomService?: (
      path: string,
      body: string,
      commandId: string,
    ) => Promise<{ status: number; data: unknown }>;
  }
}

const owner = {
  instance_id: '11111111-1111-4111-8111-111111111111',
  actor_sid: 'S-1-5-21-1-2-3-1001',
};
function occurrence(
  id: string,
  part: string,
  qty: number,
  child = false,
): EngineeringBomDisplayLine {
  return {
    line_id: id,
    part_number: part,
    item_number: id,
    quantity: qty,
    reference: 'Keep this cut instruction',
    effective_from: '2026-01-01',
    effective_to: null,
    description: part,
    unit: 'EA',
    part_category: 'Shop fixture category',
    part_kind: child ? 'A' : 'P',
    has_children: child,
  };
}

export async function fixture(
  page: Page,
  size = 3,
  analysisResponder?: (body: BomAnalysisQuery) => BomAnalysis | Promise<BomAnalysis>,
  workflowResponder?: (
    path: string,
    body: string,
    commandId: string,
  ) =>
    | ({ status: number; data: unknown } | undefined)
    | Promise<{ status: number; data: unknown } | undefined>,
) {
  const calls: string[] = [];
  const saves: SaveEngineeringBom[] = [];
  const parts = new Map<string, EngineeringBom>();
  function doc(part: string) {
    let bom = parts.get(part);
    if (!bom) {
      const lines =
        part === 'FAB-001'
          ? [
              occurrence('1', 'FAB-002', 1, true),
              occurrence('2', 'FAB-003', 5),
              occurrence('3', 'FAB-003', -2),
              ...Array.from({ length: size - 3 }, (_, i) =>
                occurrence(String(i + 4), 'FAB-004', 1),
              ),
            ]
          : part === 'FAB-002'
            ? [occurrence('4', 'FAB-005', 0.5)]
            : [];
      bom = {
        parent_part_number: part,
        description: 'Test engineering parent',
        unit: part === 'FAB-009' ? 'FT' : 'EA',
        part_category: 'Custom assembly',
        part_kind: lines.length ? 'A' : 'P',
        source_comment: 'Source notes',
        source_revision: 'A',
        review_queue_available: true,
        source_fingerprint: 'a'.repeat(64),
        source_lines: lines,
        draft: null,
      };
      parts.set(part, bom);
    }
    return bom;
  }
  await page.exposeFunction(
    '__bomService',
    async (path: string, body: string, commandId: string) => {
      const workflow = await workflowResponder?.(path, body, commandId);
      if (workflow) return workflow;
      if (path.endsWith('/analysis') && analysisResponder)
        return {
          status: 200,
          data: {
            contract: 'companion-v1',
            context: owner,
            analysis: await analysisResponder(JSON.parse(body)),
          },
        };
      if (path.endsWith('/workspace')) {
        const query = (JSON.parse(body) as WorkspaceQuery).query;
        if (query.action === 'part_review')
          return {
            status: 200,
            data: {
              contract: 'companion-v1',
              context: owner,
              result: {
                action: query.action,
                part_number: query.part_number,
                documents: {},
                reference_available: false,
                review: {
                  digest: 'c'.repeat(64),
                  matches: [],
                  total_matches: 0,
                  impacts: [],
                  complete: true,
                },
              },
            },
          };
        if (query.action !== 'discover')
          return {
            status: 200,
            data: {
              contract: 'companion-v1',
              context: owner,
              result: { action: query.action, total: 0, rows: [] },
            },
          };
        let rows = Array.from({ length: 350 }, (_, i) => 'FAB-' + String(i + 1).padStart(3, '0'))
          .map((part) => {
            const bom = doc(part);
            return {
              part_number: part,
              description: bom.description,
              part_category: bom.part_category,
              part_kind: bom.part_kind,
              has_source: Boolean(bom.source_lines.length),
              source_revision: bom.source_revision,
              draft_revision: bom.draft?.revision ?? 0,
              revision_label: bom.draft?.revision_label,
              status: bom.draft ? 'preliminary' : 'source',
            };
          })
          .filter(
            (row) =>
              row.part_number.includes((query.query ?? '').toUpperCase()) ||
              row.description.toLowerCase().includes((query.query ?? '').toLowerCase()),
          );
        if (query.filter === 'drafts') rows = rows.filter((row) => row.draft_revision > 0);
        else if (query.filter === 'assemblies')
          rows = rows.filter((row) => row.part_kind === 'A' || row.draft_revision > 0);
        else if (query.filter !== 'inventory')
          rows = rows.filter(
            (row) =>
              doc(row.part_number).source_lines.length ||
              (query.filter !== 'source' && row.draft_revision > 0),
          );
        if (query.category) rows = rows.filter((r) => r.part_category === query.category);
        if (query.status) rows = rows.filter((r) => r.status === query.status);
        if (query.descending) rows.reverse();
        const offset = query.offset ?? 0;
        return {
          status: 200,
          data: {
            contract: 'companion-v1',
            context: owner,
            result: {
              action: 'discover',
              total: rows.length,
              rows: rows.slice(offset, offset + (query.limit ?? 50)),
            },
          },
        };
      }
      const command = JSON.parse(body) as SaveEngineeringBom;
      const bom = doc(command.parent_part_number);
      calls.push(path + '/' + command.parent_part_number);
      if (path.endsWith('/save')) {
        saves.push(command);
        expect(command.expected_context).toEqual(owner);
        expect(command.expected_revision).toBe(bom.draft?.revision ?? 0);
        expect(command.source_fingerprint).toBe(bom.source_fingerprint);
        expect(commandId).toMatch(/^[0-9a-f-]{36}$/);
        bom.draft = {
          revision: command.expected_revision + 1,
          revision_label: bom.review_queue_available
            ? '0.' + String(command.expected_revision + 1)
            : undefined,
          source_fingerprint: bom.source_fingerprint,
          saved_at: '2026-12-07T15:00:00Z',
          actor_sid: owner.actor_sid,
          header_comment: command.header_comment ?? '',
          routing_edit: 'routing_edit' in command ? command.routing_edit : bom.draft?.routing_edit,
          lines: command.lines.map((line) => ({
            ...occurrence(
              line.line_id,
              line.part_number,
              line.quantity,
              line.part_number === 'FAB-002',
            ),
            ...line,
            ...(command.component_requests?.[line.part_number] && {
              component_request: command.component_requests[line.part_number],
              component_requirement: 'approval' as const,
            }),
          })),
        };
      }
      return { status: 200, data: { contract: 'companion-v1', context: owner, bom } };
    },
  );
  return { calls, doc, saves };
}

export async function openEditor(page: Page) {
  await page.goto('/');
  await expect(page.getByText('Connected', { exact: true }).first()).toBeVisible({
    timeout: 30000,
  });
  await page.evaluate(() => {
    window.__inventoryScenario.role = 'Administrator';
  });
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await openServiceWorkflow(page, 'BOM Editor');
}

export async function catalog(page: Page, part: string) {
  await page.getByRole('searchbox', { name: 'Find a BOM' }).fill(part);
  await page
    .getByRole('table', { name: 'BOM search results' })
    .getByRole('button', { name: part, exact: true })
    .click();
}
export async function pick(page: Page, label: string, part: string) {
  const field = page.getByRole('textbox', { name: label, exact: true });
  await field.fill(part);
  await field.press('Enter');
}

test('BOM part types update duplicate rows and details without losing unsaved usage @unattended', async ({
  page,
}) => {
  const source = await fixture(page);
  await openEditor(page);
  await catalog(page, 'FAB-001');
  const usage = page.getByRole('textbox', { name: 'Quantity for FAB-003 (line 2)' });
  await usage.fill('0.095');
  const rows = page.getByRole('button', { name: 'Change type for FAB-003', exact: true });
  await expect(rows).toHaveCount(2);
  await rows.first().click();
  const editor = page.getByRole('dialog', { name: 'Edit part FAB-003' });
  await editor.getByLabel('Part classification', { exact: true }).selectOption('FAB');
  await editor.getByRole('button', { name: 'Apply change' }).click();
  await expect(editor).toBeHidden();
  await expect(rows.first()).toHaveText('FAB');
  await expect(rows.nth(1)).toHaveText('FAB');
  await expect(usage).toHaveValue('0.095');
  await page.getByRole('row', { name: 'Line 2, FAB-003', exact: true }).click();
  await expect(
    page.getByLabel('BOM line details').getByRole('button', { name: 'Change type for FAB-003' }),
  ).toHaveText('FAB');
  await expect(page.getByRole('button', { name: 'Change type for FAB-001' })).toBeEnabled();
  expect(source.saves).toHaveLength(0);
  await rows.first().click();
  await editor.getByLabel('Part classification', { exact: true }).selectOption('');
  await editor.getByRole('button', { name: 'Apply change' }).click();
  await expect(editor).toBeHidden();
  await expect(rows.first()).toHaveText('CNC Plasma');
  await expect(usage).toHaveValue('0.095');
});

test(
  'An employee with part type permission can classify BOM components without editing the BOM @unattended',
  {
    annotation: {
      type: 'assign-part-types',
      description: 'Operator can assign existing classifications',
    },
  },
  async ({ page }) => {
    await fixture(page);
    await page.goto('/');
    await expect(page.getByText('Connected', { exact: true }).first()).toBeVisible();
    await openServiceWorkflow(page, 'BOM Editor');
    await catalog(page, 'FAB-001');
    await page.getByRole('button', { name: 'Change type for FAB-002', exact: true }).click();
    const editor = page.getByRole('dialog', { name: 'Edit part FAB-002' });
    await editor.getByLabel('Part classification', { exact: true }).selectOption('FAB');
    await editor.getByRole('button', { name: 'Apply change' }).click();
    await expect(
      page.getByRole('button', { name: 'Change type for FAB-002', exact: true }),
    ).toHaveText('FAB');
    await expect(page.getByRole('textbox', { name: 'Quantity for FAB-002 (line 1)' })).toHaveCount(
      0,
    );
  },
);

test('BOM part type badges are read-only without assignment permission @unattended', async ({
  page,
}) => {
  await fixture(page);
  await page.goto('/');
  await expect(page.getByText('Connected', { exact: true }).first()).toBeVisible();
  await openServiceWorkflow(page, 'BOM Editor');
  await catalog(page, 'FAB-001');
  await expect(page.getByRole('row', { name: 'Line 2, FAB-003', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /Change type for/ })).toHaveCount(0);
});

test('Engineering BOM saves numbered native comments separately from a Companion revision note @unattended', async ({
  page,
}) => {
  const { doc, saves } = await fixture(page);
  const bom = doc('FAB-001');
  const slots = Array<string>(20).fill('');
  slots[0] = 'Set the base';
  slots[6] = 'Check alignment';
  bom.source_routing = { state: 'available', fingerprint: 'd'.repeat(64), records: [slots] };
  await openEditor(page);
  await catalog(page, 'FAB-001');
  await page.getByRole('button', { name: 'BOM comments', exact: true }).click();
  const comment = page.getByRole('textbox', { name: 'pc/MRP BOM comments', exact: true });
  await expect(comment).toHaveValue(slots.slice(0, 7).join('\n'));
  await comment.fill(Array(21).fill('overflow').join('\n'));
  await expect(page.getByRole('alert')).toContainText('20 lines');
  await expect(page.getByRole('button', { name: 'Save Preliminary', exact: true })).toBeDisabled();
  const expected = [...slots];
  expected[1] = 'Torque 10–12';
  expected[6] = '';
  expected[19] = '  Final torque';
  await comment.fill(expected.join('\n'));
  await page.getByRole('textbox', { name: 'Companion revision note' }).fill('Shop review only');
  await page.getByRole('button', { name: 'Save Preliminary', exact: true }).click();
  await expect.poll(() => saves.length).toBe(1);
  expect(saves[0].routing_edit).toEqual({ expected_fingerprint: 'd'.repeat(64), slots: expected });
  expect(saves[0].header_comment).toBe('Shop review only');
  expect(bom.source_routing.records[0]).toEqual(slots);
  await expect(page.getByText('Preliminary saved.', { exact: true })).toBeVisible();
  await openEditor(page);
  await catalog(page, 'FAB-001');
  await page.getByRole('button', { name: 'BOM comments', exact: true }).click();
  await expect(comment).toHaveValue(expected.join('\n'));
  await expect(page.getByRole('textbox', { name: 'Companion revision note' })).toHaveValue(
    'Shop review only',
  );
  await page.getByRole('button', { name: 'Discard proposed native comments' }).click();
  await page.getByRole('button', { name: 'Save Preliminary', exact: true }).click();
  await expect.poll(() => saves.length).toBe(2);
  expect(saves[1].routing_edit).toBeNull();
  expect(bom.draft?.header_comment).toBe('Shop review only');
});

test('Engineering BOM waits for capture then edits the physical occurrence and native comments @unattended', async ({
  page,
}) => {
  const { doc, saves } = await fixture(page);
  const bom = doc('FAB-001');
  const approved = [...bom.source_lines];
  const oldSlots: RoutingEdit['slots'] = ['', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', ''],
    capturedSlots = [...oldSlots];
  oldSlots[1] = 'Approved cutting note';
  capturedSlots[1] = 'Captured shop note';
  bom.draft = {
    revision: 4,
    saved_at: '2026-12-07T19:00:00Z',
    actor_sid: owner.actor_sid,
    source_fingerprint: 'd'.repeat(64),
    lines: approved,
    routing_edit: { expected_fingerprint: 'd'.repeat(64), slots: oldSlots },
  };
  bom.native_release = {
    operation_id: '0bd007ca-c753-477d-99b4-bb95d09c8d5a',
    revision: 4,
    state: 'awaiting_capture',
  };
  await openEditor(page);
  await catalog(page, 'FAB-001');
  await expect(page.getByText(/Waiting for the next pc\/MRP capture before editing/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add multiple' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Save Preliminary', exact: true })).toBeDisabled();
  expect(saves.length).toBe(0);
  bom.native_release.state = 'changed_after_release';
  bom.source_lines = [{ ...approved[0], line_id: 'native-42', quantity: 11 }];
  bom.source_routing = {
    state: 'available',
    fingerprint: 'e'.repeat(64),
    records: [capturedSlots],
  };
  await page.getByRole('button', { name: 'Check capture' }).click();
  const qty = page.getByRole('textbox', { name: 'Quantity for FAB-002 (line 1)', exact: true });
  await expect(qty).toHaveValue('11');
  await page.getByRole('button', { name: 'BOM comments', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'pc/MRP BOM comments', exact: true })).toHaveValue(
    '\nCaptured shop note',
  );
  await page.getByRole('button', { name: 'Components', exact: true }).click();
  await qty.fill('12');
  await page.getByRole('button', { name: 'Save Preliminary', exact: true }).click();
  await expect(page.getByText('Preliminary saved.', { exact: true })).toBeVisible();
  expect(saves[0].expected_revision).toBe(4);
  expect(saves[0].lines).toHaveLength(1);
  expect(saves[0].lines[0]).toMatchObject({ line_id: 'native-42', quantity: 12 });
  expect(saves[0].routing_edit).toBeNull();
});

test('Engineering BOM keeps ambiguous native header records read-only @unattended', async ({
  page,
}) => {
  const { doc, saves } = await fixture(page);
  const first = Array<string>(20).fill(''),
    second = Array<string>(20).fill('');
  first[5] = 'First native record';
  second[8] = 'Second native record';
  doc('FAB-001').source_routing = {
    state: 'ambiguous',
    fingerprint: null,
    records: [first, second],
  };
  await openEditor(page);
  await catalog(page, 'FAB-001');
  await page.getByRole('button', { name: 'BOM comments', exact: true }).click();
  await expect(page.getByText('First native record')).toBeVisible();
  await expect(page.getByText('Second native record')).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'pc/MRP BOM comments' })).toHaveCount(0);
  await page.getByRole('textbox', { name: 'Companion revision note' }).fill('Independent review');
  await page.getByRole('button', { name: 'Save Preliminary', exact: true }).click();
  await expect.poll(() => saves.length).toBe(1);
  expect(saves[0].routing_edit).toBeUndefined();
});

test('Engineering BOM switches child versions without changing the parent or its source @unattended', async ({
  page,
}) => {
  const requests: BomAnalysisQuery[] = [];
  const { doc } = await fixture(page, 3, (query) => {
    requests.push(query);
    return {
      mode: query.mode,
      parent_part_number: query.parent_part_number,
      as_of: '2026-12-07',
      build_quantity: 1,
    };
  });
  const child = doc('FAB-002');
  child.draft = {
    revision: 2,
    saved_at: '2026-12-07T17:00:00Z',
    actor_sid: owner.actor_sid,
    source_fingerprint: child.source_fingerprint,
    lines: [{ ...child.source_lines[0], quantity: 6 }],
  };
  await openEditor(page);
  await catalog(page, 'FAB-001');
  await page.getByRole('button', { name: 'Expand FAB-002', exact: true }).click();
  const choice = page.getByRole('combobox', {
    name: 'Child BOM version for FAB-002 (line 1)',
    exact: true,
  });
  const leaf = page.getByRole('row', { name: 'Line 1, FAB-005', exact: true });
  await expect(leaf).toContainText('0.5');
  await choice.selectOption('draft');
  await expect(leaf.getByRole('cell', { name: '6', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Quantities & reports', exact: true }).click();
  await expect
    .poll(() => requests.at(-1)?.branch_choices)
    .toEqual([{ occurrence_path: ['1'], part_number: 'FAB-002', revision: 2 }]);
  await page.getByRole('button', { name: 'Components', exact: true }).click();
  await choice.selectOption('source');
  await page.getByRole('button', { name: 'Quantities & reports', exact: true }).click();
  await expect
    .poll(() => requests.at(-1)?.branch_choices)
    .toEqual([{ occurrence_path: ['1'], part_number: 'FAB-002', revision: 0 }]);
  await page.getByRole('button', { name: 'Components', exact: true }).click();
  await expect(leaf).toContainText('0.5');
  expect(child.source_lines[0].quantity).toBe(0.5);
  expect(doc('FAB-001').draft).toBeNull();
});

test('Engineering BOM opens a large tree one level at a time and retains individual signed occurrences @unattended', async ({
  page,
}, info) => {
  const { calls, doc } = await fixture(page, 400);
  await openEditor(page);
  await catalog(page, 'FAB-001');
  const first = page.getByRole('textbox', { name: 'Quantity for FAB-002 (line 1)' });
  await expect(first).toHaveValue('1');
  expect(calls).toEqual(['/engineering/bom/open/FAB-001']);
  expect(await page.getByRole('row').count()).toBeLessThan(100);
  await page.getByRole('button', { name: 'Expand FAB-002', exact: true }).click();
  await expect(page.getByRole('row').filter({ hasText: 'FAB-005' })).toContainText('0.5');
  await page
    .getByRole('textbox', { name: 'Quantity for FAB-003 (line 2)', exact: true })
    .fill('6.25');
  await expect(
    page.getByRole('textbox', { name: 'Quantity for FAB-003 (line 3)', exact: true }),
  ).toHaveValue('-2');
  await openServiceWorkflow(page, 'Drawings');
  await openServiceWorkflow(page, 'BOM Editor');
  await expect(
    page.getByRole('textbox', { name: 'Quantity for FAB-003 (line 2)', exact: true }),
  ).toHaveValue('6.25');
  await page.getByRole('button', { name: 'Save Preliminary', exact: true }).click();
  await expect.poll(() => doc('FAB-001').draft?.revision).toBe(1);
  const saved = doc('FAB-001').draft!.lines;
  expect(saved.slice(1, 3).map((x) => x.quantity)).toEqual([6.25, -2]);
  expect(saved[1].reference).toBe('Keep this cut instruction');
  expect(doc('FAB-001').source_lines[1].quantity).toBe(5);
  await page.screenshot({ path: info.outputPath('engineering-bom-tree.png') });
});

test('Engineering BOM builds an empty parent from a copied BOM and protects unsaved work @unattended', async ({
  page,
}) => {
  const { doc, saves } = await fixture(page);
  await openEditor(page);
  await page.getByRole('combobox', { name: 'Show', exact: true }).selectOption('inventory');
  await catalog(page, 'FAB-007');
  await page.getByRole('button', { name: 'Copy from BOM', exact: true }).click();
  await pick(page, 'Copy component lines from', 'FAB-001');
  const preview = page.getByRole('region', { name: 'Shared components' });
  await preview.getByText('2 shared parts in 3 placements').click();
  await preview.getByRole('button', { name: 'Leave out FAB-002 at position 1' }).click();
  await expect(preview.getByText('1 shared part in 2 placements')).toBeVisible();
  await page.getByRole('checkbox', { name: /1\. FAB-002/ }).check();
  await expect(preview.getByText('2 shared parts in 3 placements')).toBeVisible();
  await page.getByRole('button', { name: 'Copy lines to draft', exact: true }).click();
  await page.getByRole('button', { name: 'Remove FAB-003 (line 2)', exact: true }).click();
  await pick(page, 'Add a component', 'FAB-009');
  await page.getByRole('button', { name: 'Find BOMs', exact: true }).click();
  await catalog(page, 'FAB-002');
  await page.getByRole('button', { name: 'Keep editing', exact: true }).click();
  await page.getByRole('button', { name: 'Save Preliminary', exact: true }).click();
  await expect.poll(() => doc('FAB-007').draft?.revision).toBe(1);
  expect(saves[0].copy_origins).toEqual([
    {
      source_part_number: 'FAB-001',
      source_revision: 'A',
      source_fingerprint: doc('FAB-001').source_fingerprint,
      preliminary_revision: 0,
      mode: 'append',
      selected_line_ids: ['1', '3'],
      target_line_ids: doc('FAB-007')
        .draft!.lines.slice(0, 2)
        .map((r) => r.line_id),
    },
  ]);
  expect(doc('FAB-007').source_lines).toHaveLength(0);
  expect(doc('FAB-007').draft!.lines.map((x) => [x.part_number, x.quantity])).toEqual([
    ['FAB-002', 1],
    ['FAB-003', -2],
    ['FAB-009', 1],
  ]);
  await openEditor(page);
  await catalog(page, 'FAB-007');
  await expect(page.getByText(/Preliminary 0\.1/)).toBeVisible();
  await page.getByRole('button', { name: 'BOM comments', exact: true }).click();
  await page
    .getByRole('textbox', { name: 'Companion revision note', exact: true })
    .fill('Independent serial edit');
  await page.getByLabel('Save description (optional)').fill('Keep this serial fixture separate');
  await page.getByRole('button', { name: 'Save Preliminary', exact: true }).click();
  await expect.poll(() => doc('FAB-007').draft?.revision).toBe(2);
  expect(saves[1].copy_origins).toBeUndefined();
  expect(saves[1].save_description).toBe('Keep this serial fixture separate');
});

test('Engineering BOM catalog, top Back and side drawer retain occurrences and display the part drawing @unattended', async ({
  page,
}, info) => {
  await fixture(page, 400);
  await openEditor(page);
  const search = page.getByRole('searchbox', { name: 'Find a BOM' });
  await expect(page.getByRole('dialog', { name: 'Browse BOMs' })).toHaveCount(0);
  await expect(page.getByRole('combobox', { name: 'Show', exact: true })).toHaveValue('assemblies');
  await expect(page.getByRole('table', { name: 'BOM search results' })).toBeVisible();
  await page.getByRole('combobox', { name: 'Show', exact: true }).selectOption('inventory');
  await expect(page.getByRole('button', { name: 'Next', exact: true })).toHaveCount(0);
  const scroller = page.locator('.bom-catalog-grid');
  await expect(page.getByText('350 matching BOMs')).toBeVisible();
  await scroller.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect(page.getByRole('table', { name: 'BOM search results' })).toContainText('FAB-350');
  await scroller.evaluate((el) => {
    el.scrollTop = 0;
  });
  await catalog(page, 'FAB-001');
  await page.getByRole('button', { name: 'Expand FAB-002', exact: true }).click();
  const row = page.getByRole('row', { name: 'Line 1, FAB-002', exact: true });
  await row.getByRole('cell', { name: 'EA', exact: true }).click();
  const detail = page.getByRole('complementary', { name: 'BOM line details' });
  await expect(detail).toContainText('FAB-001 › FAB-002');
  await page.getByRole('button', { name: 'Open BOM for FAB-002', exact: true }).click();
  await expect(page.locator('.bom-head h2')).toContainText('FAB-002');
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(page.locator('.bom-head h2')).toContainText('FAB-001');
  await expect(detail).toContainText('FAB-001 › FAB-002');
  await expect(page.getByRole('button', { name: 'Collapse FAB-002', exact: true })).toBeVisible();
  await page.evaluate(() => {
    window.__libraryScenario.configured = true;
    window.__libraryScenario.filenames = ['FAB-0021 Drawing.pdf', 'FAB-002 Drawing.pdf'];
  });
  await detail.getByRole('button', { name: 'Drawing', exact: true }).click();
  await expect(
    detail.getByRole('heading', { name: 'FAB-002 Drawing.pdf', exact: true }),
  ).toBeVisible();
  await expect(detail.locator('canvas').first()).toBeVisible();
  await page.screenshot({ path: info.outputPath('bom-drawing-details.png') });
  await row.getByRole('cell', { name: 'EA', exact: true }).click();
  await expect(detail).toHaveCount(0);
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(search).toHaveValue('FAB-001');
});

test('Engineering BOM edits usage, duplicates and inserts exact occurrences before saving @unattended', async ({
  page,
}) => {
  const { doc } = await fixture(page);
  await openEditor(page);
  await catalog(page, 'FAB-001');
  const row = page.getByRole('row', { name: 'Line 2, FAB-003', exact: true });
  await row.getByRole('cell', { name: 'EA', exact: true }).click();
  const detail = page.getByRole('complementary', { name: 'BOM line details' });
  await page.getByRole('button', { name: 'BOM comments', exact: true }).click();
  await page
    .getByRole('textbox', { name: 'Companion revision note', exact: true })
    .fill('Complete frame per drawing B.');
  await page.getByRole('button', { name: 'Components', exact: true }).click();
  await detail
    .getByRole('textbox', { name: 'Line instructions', exact: true })
    .fill('Cut only the second occurrence.');
  await detail.getByRole('textbox', { name: 'Item number', exact: true }).fill('0020');
  await detail.getByLabel('Effective through').fill('2028-01-03');
  await detail.getByRole('button', { name: 'Replace component' }).click();
  await pick(page, 'Replacement part', 'FAB-009');
  await expect(detail.getByRole('button', { name: 'Apply replacement' })).toBeDisabled();
  await expect(detail.getByRole('textbox', { name: /Conversion factor/ })).toHaveCount(0);
  const usage = detail.getByRole('textbox', { name: 'Usage per parent (FT)', exact: true });
  await expect(usage).toHaveValue('');
  await usage.fill('0.095');
  await detail.getByRole('button', { name: 'Apply replacement' }).click();
  await expect(
    page.getByRole('textbox', { name: 'Quantity for FAB-009 (line 2)', exact: true }),
  ).toHaveValue('0.095');
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(row).toBeVisible();
  await expect(detail.getByRole('textbox', { name: 'Line instructions', exact: true })).toHaveValue(
    'Cut only the second occurrence.',
  );
  await detail.getByRole('button', { name: 'Duplicate', exact: true }).click();
  await detail.getByRole('button', { name: 'Move up', exact: true }).click();
  await detail.getByRole('button', { name: 'Insert below', exact: true }).click();
  const group = page.getByRole('dialog', { name: 'Select inventory parts' });
  await group.getByRole('searchbox', { name: 'Part number or description' }).fill('FAB-00');
  const seventh = group.getByRole('option', { name: /FAB-007/ });
  await seventh.click();
  await expect(seventh).toHaveAttribute('aria-selected', 'true');
  await expect(seventh.locator('.lookup-selection-box svg')).toBeVisible();
  await expect(seventh.locator('.service-part-type')).toBeVisible();
  const selectionColors = await seventh.evaluate((row) => ({
    checkbox: getComputedStyle(row.querySelector('.lookup-selection-box')!).color,
    part: getComputedStyle(row.querySelector('strong')!).color,
  }));
  expect(selectionColors.checkbox).not.toBe(selectionColors.part);
  const headings = await group
    .locator('.lookup-columns > span')
    .evaluateAll((cells) => cells.map((cell) => cell.getBoundingClientRect().left));
  const positions = await seventh
    .locator(':scope > *')
    .evaluateAll((cells) => cells.map((cell) => cell.getBoundingClientRect().left));
  expect(positions).toEqual(headings);
  await group.screenshot({ path: test.info().outputPath('bulk-inventory.png') });
  await group.getByRole('option', { name: /FAB-008/ }).click();
  await group.getByRole('button', { name: 'Add selected parts' }).click();
  await page.getByRole('button', { name: 'Renumber items', exact: true }).click();
  const numbering = page.getByRole('region', { name: 'Preview item numbering' });
  await numbering.getByRole('checkbox', { name: 'Keep existing item groups together' }).uncheck();
  await expect(numbering.getByRole('row').nth(1).getByRole('cell').last()).toHaveText('10');
  await numbering.getByRole('button', { name: 'Apply item numbers' }).click();
  await page.getByRole('button', { name: 'Save Preliminary', exact: true }).click();
  await expect
    .poll(() => doc('FAB-001').draft?.header_comment)
    .toBe('Complete frame per drawing B.');
  const rows = doc('FAB-001').draft!.lines;
  expect(rows.map((r) => [r.part_number, r.item_number])).toEqual([
    ['FAB-003', '10'],
    ['FAB-007', '20'],
    ['FAB-008', '30'],
    ['FAB-002', '40'],
    ['FAB-003', '50'],
    ['FAB-003', '60'],
  ]);
  expect(new Set(rows.map((r) => r.line_id)).size).toBe(6);
  expect(rows[0]).toMatchObject({
    line_id: '2',
    reference: 'Cut only the second occurrence.',
    effective_to: '2028-01-03',
  });
  expect(rows.at(-1)).toMatchObject({
    line_id: '3',
    quantity: -2,
    reference: 'Keep this cut instruction',
  });
});

test('Engineering keeps a pending replacement when the preliminary is stale @unattended', async ({
  page,
}) => {
  const { doc, saves } = await fixture(page, 3, undefined, (path, body) => {
    if (path.endsWith('/command') && JSON.parse(body).command.action === 'request_part')
      return {
        status: 200,
        data: {
          contract: 'companion-v1',
          context: owner,
          result: { action: 'request_part', status: 'requested', parents: [] },
        },
      };
  });
  const bom = doc('FAB-001');
  bom.draft = {
    revision: 1,
    source_fingerprint: bom.source_fingerprint,
    lines: structuredClone(bom.source_lines),
    actor_sid: owner.actor_sid,
    saved_at: '2026-12-07T15:00:00Z',
  };
  await openEditor(page);
  await catalog(page, 'FAB-001');
  await page.getByRole('row', { name: 'Line 2, FAB-003', exact: true }).press('Enter');
  const identities = page.getByRole('button', { name: 'Manage part numbers' });
  await identities.click();
  await page.getByLabel('Part number', { exact: true }).fill('FAB-007');
  await page.getByLabel('Description', { exact: true }).fill('Plate');
  await page.getByLabel('Reason', { exact: true }).fill('Use plate');
  await page.getByRole('button', { name: 'Submit part request' }).click();
  const resume = page.getByRole('button', { name: 'Check Inventory and resume' });
  await expect(resume).toBeEnabled();
  bom.source_fingerprint = 'b'.repeat(64);
  await page.getByRole('button', { name: 'Reload', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Start from current pc/MRP BOM' })).toBeEnabled();
  await identities.click();
  await expect(resume).toBeDisabled();
  await page.getByRole('button', { name: 'Components', exact: true }).click();
  await identities.click();
  await expect(resume).toBeDisabled();
  await expect(page.getByText('Resume FAB-007 in FAB-001')).toBeVisible();
  expect(saves).toHaveLength(0);
});

test('Engineering BOM replacement names a missing stock unit and accepts explicit usage when both are unspecified @unattended', async ({
  page,
}) => {
  const { doc, saves } = await fixture(page);
  const parent = doc('FAB-001');
  parent.source_lines[1].unit = '';
  doc('FAB-003').unit = '';
  doc('FAB-007').unit = '';
  await openEditor(page);
  await catalog(page, 'FAB-001');
  const row = page.getByRole('row', { name: 'Line 2, FAB-003', exact: true });
  await row.getByRole('button', { name: /Replace part number/ }).click();
  await pick(page, 'Replacement part', 'FAB-001');
  await expect(row.getByRole('alert')).toHaveText('Choose a component outside this parent path.');
  await pick(page, 'Replacement part', 'FAB-009');
  await expect(row.getByRole('alert')).toContainText('FAB-003 has no stock unit');
  await expect(row.getByRole('button', { name: 'Apply replacement' })).toHaveCount(0);
  await pick(page, 'Replacement part', 'FAB-007');
  const usage = row.getByRole('textbox', { name: 'Usage per parent (unit unspecified)' });
  await expect(usage).toHaveValue('');
  await usage.fill('0');
  await usage.press('Enter');
  await page.getByRole('button', { name: 'Save Preliminary', exact: true }).click();
  await expect.poll(() => saves.length).toBe(1);
  expect(saves[0].lines[1]).toMatchObject({ line_id: '2', part_number: 'FAB-007', quantity: 0 });
  expect(saves[0].unit_confirmations).toEqual({});
});

for (const [width, height] of [
  [1366, 768],
  [1024, 690],
]) {
  test(`Engineering BOM keeps inline replacement visible after reordering at ${width}px @unattended`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await fixture(page, 155);
    await openEditor(page);
    await catalog(page, 'FAB-001');
    const row = page.getByRole('row', { name: 'Line 2, FAB-003', exact: true });
    const source = page.getByRole('button', { name: 'Move FAB-003 (line 3)', exact: true });
    await source.press('Alt+ArrowUp');
    await expect(row.getByRole('textbox')).toHaveValue('-2');
    const part = row.getByRole('button', { name: 'Find FAB-003 in Inventory' });
    expect(
      await part.evaluate((element) => {
        const range = document.createRange();
        range.selectNodeContents(element);
        return range.getClientRects().length;
      }),
    ).toBe(1);
    const trigger = row.getByRole('button', { name: /Replace part number/ });
    // Keep the trigger just below the sticky heading, with the row partially scrolled.
    await trigger.evaluate((button) => {
      const grid = button.closest('.bom-grid')!;
      const heading = grid.querySelector('thead th')!.getBoundingClientRect();
      grid.scrollTop += button.getBoundingClientRect().top - heading.bottom - 2;
    });
    await trigger.click();
    const field = row.getByRole('textbox', { name: 'Replacement part', exact: true });
    await expect(field).toBeFocused();
    await expect
      .poll(() =>
        field.evaluate(async (element) => {
          await new Promise<void>((done) =>
            requestAnimationFrame(() => requestAnimationFrame(() => done())),
          );
          const bounds = element.getBoundingClientRect();
          const x = bounds.left + bounds.width / 2;
          return [bounds.top + 2, bounds.bottom - 2].every(
            (y) => document.elementFromPoint(x, y) === element,
          );
        }),
      )
      .toBe(true);
    await page.keyboard.type('FAB-004');
    await page.keyboard.press('Enter');
    const usage = row.getByRole('textbox', { name: 'Usage per parent (EA)', exact: true });
    await expect(usage).toBeFocused();
    await expect(usage).toHaveValue('');
    await usage.fill('-0.75');
    await usage.press('Enter');
    const updated = page.getByRole('row', { name: 'Line 2, FAB-004', exact: true });
    await expect(updated.getByRole('textbox')).toHaveValue('-0.75');
    await expect(updated.getByRole('button', { name: /Replace part number/ })).toBeFocused();
  });
}

test('Engineering BOM restores a scrolled parent after opening a child and Inventory @unattended', async ({
  page,
}) => {
  await fixture(page, 400);
  await openEditor(page);
  await catalog(page, 'FAB-001');
  const grid = page.getByLabel('BOM components', { exact: true });
  await grid.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  const headerOffset = await grid.evaluate(
    (el) =>
      el.querySelector('thead th')!.getBoundingClientRect().top - el.getBoundingClientRect().top,
  );
  expect(Math.abs(headerOffset)).toBeLessThan(4);
  const last = page.getByRole('row', { name: 'Line 400, FAB-004', exact: true });
  await last.getByRole('cell', { name: 'EA', exact: true }).click();
  const before = await grid.evaluate((element) => element.scrollTop);
  expect(before).toBeGreaterThan(1000);
  await last.getByRole('button', { name: 'Open BOM for FAB-004', exact: true }).click();
  await expect(page.locator('.bom-head h2')).toContainText('FAB-004');
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(last).toBeVisible();
  await expect
    .poll(() => grid.evaluate((element) => element.scrollTop))
    .toBeGreaterThan(before - 160);
  await last.getByRole('button', { name: 'Find FAB-004 in Inventory', exact: true }).click();
  const inventory = page.getByRole('complementary', { name: 'Part details', exact: true });
  await expect(inventory).toBeVisible();
  await inventory.getByRole('tab', { name: 'Pricing', exact: true }).click();
  await inventory.getByRole('button', { name: 'Open BOM for FAB-004', exact: true }).click();
  await expect(page.locator('.bom-head h2')).toContainText('FAB-004');
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(inventory.getByRole('tab', { name: 'Pricing', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(last).toBeVisible();
});

test('Engineering reorders BOM occurrences in either direction with a single pointer move @unattended', async ({
  page,
}) => {
  const { saves } = await fixture(page, 77);
  await openEditor(page);
  await catalog(page, 'FAB-001');
  // Windows can consume HTML drag events before they reach the webview.
  await page.evaluate(() =>
    document.addEventListener('dragstart', (e) => e.preventDefault(), true),
  );
  const row = (line: number, part: string) =>
    page.getByRole('row', { name: `Line ${line}, ${part}`, exact: true });
  async function moveSecond(part: string, target: number, targetPart: string, after: boolean) {
    const grip = row(2, part).getByRole('button', { name: `Move ${part} (line 2)`, exact: true });
    const start = (await grip.boundingBox())!;
    const end = (await row(target, targetPart).boundingBox())!;
    await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
    await page.mouse.down();
    await page.mouse.move(end.x + 400, end.y + (after ? end.height - 8 : 8));
    await page.mouse.up();
  }
  await moveSecond('FAB-003', 1, 'FAB-002', false);
  await expect(row(1, 'FAB-003').getByRole('textbox')).toHaveValue('5');
  await moveSecond('FAB-002', 3, 'FAB-003', true);
  await expect(row(2, 'FAB-003').getByRole('textbox')).toHaveValue('-2');
  await expect(row(3, 'FAB-002').getByRole('textbox')).toHaveValue('1');
  await expect(page.getByRole('complementary', { name: 'BOM line details' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Save Preliminary', exact: true }).click();
  await expect
    .poll(() => saves[0]?.lines.slice(0, 3).map((line) => line.line_id))
    .toEqual(['2', '3', '1']);
});

test('Engineering cancels pointer reorders and ignores grips clicked or dropped on child occurrences @unattended', async ({
  page,
}) => {
  await fixture(page);
  await openEditor(page);
  await catalog(page, 'FAB-001');
  await page.getByRole('button', { name: 'Expand FAB-002', exact: true }).click();
  const grip = page.getByRole('button', { name: 'Move FAB-003 (line 2)', exact: true });
  const grid = page.getByLabel('BOM components', { exact: true });
  const undo = page.getByRole('button', { name: 'Undo', exact: true });
  const target = (await page
    .getByRole('row', { name: 'Line 1, FAB-002', exact: true })
    .boundingBox())!;
  const child = (await grid.locator('tr[data-level="child"]').first().boundingBox())!;
  await grip.click();
  await expect(undo).toBeDisabled();
  await expect(page.getByRole('complementary', { name: 'BOM line details' })).toHaveCount(0);
  for (const command of ['Escape', 'pointercancel', 'child']) {
    await grip.hover();
    await page.mouse.down();
    const bounds = command === 'child' ? child : target;
    await page.mouse.move(bounds.x + 150, bounds.y + 8);
    if (command !== 'child') {
      await expect(grid.locator('tr[data-drop="before"]')).toHaveCount(1);
      if (command === 'Escape') await page.keyboard.press('Escape');
      else
        await grid.dispatchEvent('pointercancel', {
          pointerId: 1,
          pointerType: 'mouse',
          isPrimary: true,
        });
    }
    await page.mouse.up();
    await expect(grid.locator('tr[data-drop]')).toHaveCount(0);
    await expect(undo).toBeDisabled();
  }
});

test('Engineering keeps pointer capture while auto-scrolling past recycled BOM rows @unattended', async ({
  page,
}) => {
  const { saves } = await fixture(page, 155);
  await openEditor(page);
  await catalog(page, 'FAB-001');
  const grid = page.getByLabel('BOM components', { exact: true });
  const grip = page.getByRole('button', { name: 'Move FAB-002 (line 1)', exact: true });
  await grip.hover();
  await page.mouse.down();
  const b = (await grid.boundingBox())!;
  const bottom = Math.min(b.y + b.height, page.viewportSize()!.height);
  await page.mouse.move(b.x + 150, bottom - 10);
  await expect.poll(() => grid.evaluate((el) => el.scrollTop)).toBeGreaterThan(1300);
  await expect(grip).toHaveCount(0);
  await page.mouse.up();
  await page.getByRole('button', { name: 'Save Preliminary', exact: true }).click();
  await expect
    .poll(() => saves[0]?.lines.findIndex((line) => line.line_id === '1'))
    .toBeGreaterThan(15);
  expect(saves[0].lines).toHaveLength(155);
});

test('Engineering uses part entry and keyboard flyouts, scrolls filtered results and preserves native line edits @unattended', async ({
  page,
}) => {
  await page.addInitScript(() => localStorage.setItem('companion.navigation.v1', 'top'));
  const { doc, saves } = await fixture(page);
  await openEditor(page);
  const nav = page.getByRole('navigation', { name: 'Workflows' });
  await nav.getByRole('button', { name: 'Engineering', exact: true }).focus();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await expect(nav.getByRole('button', { name: 'Parts', exact: true })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(nav.getByRole('button', { name: 'BOMs', exact: true })).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(nav.getByRole('button', { name: 'BOM Editor', exact: true })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(nav.getByRole('button', { name: 'Bulk Changes', exact: true })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'BOM Bulk Changes' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Find affected occurrences' })).toBeDisabled();
  await page.getByRole('button', { name: 'Review change sets', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Change sets for all BOMs' })).toBeVisible();
  await openServiceWorkflow(page, 'BOM Editor');
  const finder = page.getByRole('region', { name: 'Browse BOMs' });
  await finder.getByRole('button', { name: 'Advanced filters' }).click();
  await finder.getByLabel('Revision status').selectOption('retired');
  await expect(finder.getByText('0 matching BOMs')).toBeVisible();
  await page.getByLabel('BOM part number', { exact: true }).fill('FAB-001');
  await page.getByRole('button', { name: 'Open BOM', exact: true }).click();
  const original = doc('FAB-001').source_lines;
  const handle = page.getByRole('button', { name: 'Move FAB-003 (line 3)', exact: true });
  await handle.focus();
  await handle.press('Alt+ArrowUp');
  await expect(
    page.getByRole('row', { name: 'Line 2, FAB-003', exact: true }).getByRole('textbox'),
  ).toHaveValue('-2');
  const source = page.getByRole('button', { name: 'Move FAB-002 (line 1)', exact: true });
  const target = page.getByRole('row', { name: 'Line 3, FAB-003', exact: true });
  const bounds = (await target.boundingBox())!;
  await source.dragTo(target, { targetPosition: { x: 50, y: bounds.height - 2 } });
  await expect(page.getByRole('row', { name: 'Line 3, FAB-002', exact: true })).toBeVisible();
  const row = page.getByRole('row', { name: 'Line 1, FAB-003', exact: true });
  await row
    .getByRole('button', { name: 'Replace part number FAB-003 (line 1)', exact: true })
    .click();
  await pick(page, 'Replacement part', 'FAB-004');
  await row.getByRole('textbox', { name: 'Usage per parent (EA)' }).fill('1.25');
  await pick(page, 'Replacement part', 'FAB-009');
  const plateUsage = row.getByRole('textbox', { name: 'Usage per parent (FT)' });
  await expect(plateUsage).toHaveValue('');
  await plateUsage.fill('0.095');
  await row.getByRole('button', { name: 'Apply replacement' }).click();
  await expect(
    page.getByRole('row', { name: 'Line 1, FAB-009', exact: true }).getByRole('textbox'),
  ).toHaveValue('0.095');
  await page.getByRole('button', { name: 'Save Preliminary', exact: true }).click();
  await expect.poll(() => saves.length).toBe(1);
  expect(saves[0].lines.map((r) => r.line_id)).toEqual(['3', '2', '1']);
  expect(saves[0].lines[0]).toMatchObject({
    part_number: 'FAB-009',
    quantity: 0.095,
    item_number: '1',
    reference: original[2].reference,
    effective_from: original[2].effective_from,
  });
  expect(saves[0].unit_confirmations).toEqual({
    '3': { from_unit: 'EA', to_unit: 'FT', quantity: 0.095 },
  });
});

export async function duplicateExample(page: Page) {
  const dest = 'FAB-011';
  const commands: string[] = [];
  const state = await fixture(page, 3, undefined, (path, raw) => {
    if (!path.endsWith('/command')) return;
    const { command } = JSON.parse(raw);
    commands.push(command.action);
    const copy = state.doc(dest);
    if (command.action === 'duplicate') {
      expect(command.new_part_number).toBe(dest);
      expect(command.parent_part_number).toBe('FAB-001');
      expect(command.expected_revision).toBe(0);
      expect(command.description).toBe('Spanish aerial');
      copy.new_design = true;
      copy.source_revision = '';
      copy.part_kind = 'A';
      copy.description = command.description;
      copy.draft = {
        revision: 1,
        source_fingerprint: copy.source_fingerprint,
        saved_at: '2026-12-07T15:00:00Z',
        actor_sid: owner.actor_sid,
        header_comment: 'Source notes',
        lines: structuredClone(state.doc('FAB-001').source_lines),
      };
    } else {
      expect(command.action).toBe('describe_design');
      expect(command.parent_part_number).toBe(dest);
      expect(command.expected_revision).toBe(1);
      copy.description = command.description;
      copy.draft!.revision = 2;
    }
    return {
      status: 200,
      data: {
        contract: 'companion-v1',
        context: owner,
        result: {
          action: command.action,
          status: 'preliminary',
          parents: [dest],
          revision: copy.draft!.revision,
        },
      },
    };
  });
  return { dest, commands, state };
}

test('Find BOMs duplicates a reusable assembly and edits its new description @unattended', async ({
  page,
}) => {
  const { dest, commands, state } = await duplicateExample(page);
  await openEditor(page);
  await page.getByRole('button', { name: 'Duplicate BOM FAB-001', exact: true }).click();
  const create = page.getByRole('dialog', { name: 'Duplicate BOM', exact: true });
  await expect(create.getByLabel('Assembly description')).toHaveValue('Test engineering parent');
  await create.getByLabel('New assembly part number').fill(dest.toLowerCase());
  await create.getByLabel('Assembly description').fill('Spanish aerial');
  await create.getByRole('button', { name: 'Create duplicate' }).click();
  const heading = page.getByRole('heading', { name: /FAB-011 Spanish aerial/ });
  await expect(heading).toBeVisible();
  await heading.getByRole('button', { name: 'Edit description' }).click();
  const edit = page.getByRole('dialog', { name: 'Edit assembly description' });
  await edit.getByLabel('Assembly description').fill('Spanish aerial revised');
  await edit.getByRole('button', { name: 'Save description' }).click();
  await expect(page.getByRole('heading', { name: /FAB-011 Spanish aerial revised/ })).toBeVisible();
  expect(state.doc('FAB-001').description).toBe('Test engineering parent');
  expect(commands).toEqual(['duplicate', 'describe_design']);
});

test('Components search visits duplicate, expanded and virtual rows without editing the BOM @unattended', async ({
  page,
}) => {
  const source = await fixture(page, 155);
  source.doc('FAB-001').source_lines[154].description = 'Left-hand spindle';
  await openEditor(page);
  await catalog(page, 'FAB-001');
  const usage = page.getByRole('textbox', { name: 'Quantity for FAB-003 (line 2)' });
  await usage.fill('2.25');
  await page.getByRole('button', { name: 'Expand FAB-002', exact: true }).click();
  await expect(page.getByRole('row', { name: 'Line 1, FAB-005' })).toBeVisible();
  const find = page.getByRole('searchbox', { name: 'Find in components' });
  await find.fill('fab-003');
  await expect(page.getByText('1 of 2 matches')).toBeVisible();
  await find.press('Enter');
  await expect(page.getByText('2 of 2 matches')).toBeVisible();
  await expect(find).toBeFocused();
  await find.fill('fab-005');
  await expect(page.getByText('1 of 1 match', { exact: true })).toBeVisible();
  await find.fill('spindle');
  await expect(page.getByRole('row', { name: 'Line 155, FAB-004' })).toBeInViewport();
  await page.screenshot({ path: test.info().outputPath('component-search.png') });
  await find.fill('no-such-part');
  await expect(page.getByText('No matching components')).toBeVisible();
  await find.fill('fab-003');
  await find.press('Escape');
  await expect(find).toHaveValue('');
  await expect(usage).toHaveValue('2.25');
  expect(source.saves).toHaveLength(0);
});
