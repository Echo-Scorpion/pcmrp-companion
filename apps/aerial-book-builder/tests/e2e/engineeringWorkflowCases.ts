import { expect, test, type Page } from '@playwright/test';
import { catalog, fixture, openEditor, pick } from './engineeringBomCases';
import { openServiceWorkflow } from './serviceNavigation';
import { isNativeCommentSlots } from '../../src/service/nativeBomComments';
import type {
  BomAnalysisQuery,
  PreviewBomImport,
  WorkspaceCommand,
} from '../../src/service/generated/types.gen';

const context = {
  instance_id: '11111111-1111-4111-8111-111111111111',
  actor_sid: 'S-1-5-21-1-2-3-1001',
};
const reply = (result: unknown) => ({
  status: 200,
  data: { contract: 'companion-v1', context, result },
});
const today = '2026-12-07';
const approval = {
  revision: 1,
  source_revision: 'A',
  source_fingerprint: 'a'.repeat(64),
  part_kind: 'A',
  line_count: 3,
  status: 'approved',
  effective_date: today,
  serial_scope: 'SERIAL-1',
};
const where = (q: BomAnalysisQuery) => ({
  comparison: 'c'.repeat(64),
  mode: q.mode,
  parent_part_number: q.parent_part_number,
  build_quantity: 1,
  as_of: today,
  parents: [
    {
      part_number: 'FAB-001',
      line_id: '2',
      item_number: '2',
      quantity: 5,
      unit: 'EA',
      reference: 'Keep this cut instruction',
    },
  ],
  paths: [{ path: ['FAB-001', q.parent_part_number], sales_orders: ['SO-86'], aerial: true }],
});

test('Engineering workflow preserves occurrence scope when cloning a branch and requesting a new identity @unattended', async ({
  page,
}) => {
  const commands: WorkspaceCommand['command'][] = [];
  await fixture(page, 3, where, (path, body, commandId) => {
    if (!path.endsWith('/command')) return;
    const envelope = JSON.parse(body) as WorkspaceCommand;
    expect(envelope.expected_context).toEqual(context);
    expect(commandId).toMatch(/^[0-9a-f-]{36}$/);
    commands.push(envelope.command);
    return reply({
      action: envelope.command.action,
      status: envelope.command.action === 'clone' ? 'preliminary' : 'requested',
      parents: [],
    });
  });
  await openEditor(page);
  const actions = page.getByRole('group', { name: 'BOM catalog actions' });
  const register = actions.getByRole('button', { name: 'Engineering revision register' });
  const request = actions.getByRole('button', { name: 'Track an external part request' });
  for (const width of [1280, 800]) {
    await page.setViewportSize({ width, height: 720 });
    const browseBox = await register.boundingBox();
    const requestBox = await request.boundingBox();
    expect(browseBox).not.toBeNull();
    expect(requestBox).not.toBeNull();
    expect(Math.abs(requestBox!.y - browseBox!.y)).toBeLessThan(55);
    expect(
      await request.evaluate((el) => parseFloat(getComputedStyle(el).borderTopWidth)),
    ).toBeGreaterThan(0);
    const duplicate = page.getByRole('button', { name: 'Duplicate BOM FAB-001', exact: true });
    await expect(duplicate).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: test.info().outputPath(`bom-catalog-actions-${width}.png`) });
  }
  await request.click();
  const newParent = page.getByRole('region', { name: 'New parent part request' });
  await expect(newParent.getByText(/Use New BOM to create an assembly through ECNs/)).toBeVisible();
  await newParent.getByLabel('New parent part number').fill('PROPOSED-01');
  await newParent.getByLabel('Description').fill('Requested boom');
  await newParent.getByLabel('Reason').fill('First article');
  await newParent.getByRole('button', { name: 'Track part number' }).click();
  await expect(
    newParent.getByRole('button', { name: 'Open requested parent PROPOSED-01' }),
  ).toBeVisible();
  expect(commands[0]).toMatchObject({
    action: 'request_part',
    part_number: 'PROPOSED-01',
    origin_role: 'parent',
  });
  await catalog(page, 'FAB-001');
  await page.getByRole('button', { name: 'Copy a BOM branch', exact: true }).click();
  const branch = page.getByRole('region', { name: 'Copy a BOM branch' });
  await expect(branch.getByText(/existing, unused inventory part/)).toBeVisible();
  await expect(branch.getByRole('textbox', { name: 'Destination part number' })).toHaveCount(0);
  await branch.getByLabel('Assembly occurrence in FAB-001').selectOption('1');
  await expect(branch.getByText(/has no BOM or Preliminary/)).toBeVisible();
  await expect(page.getByText('FAB-001 → FAB-002', { exact: true })).toBeVisible();
  const use = branch.locator('details.ea-disclosure').filter({ hasText: 'Where FAB-002 is used' });
  await expect(use).not.toHaveAttribute('open', '');
  await use.locator('summary').first().click();
  await use.getByRole('button', { name: /Open sales orders/ }).click();
  await expect(use.getByText('S/O SO-86')).toBeVisible();
  await use.locator('summary').first().click();
  await pick(page, 'Destination part number', 'FAB-004');
  await page.getByLabel('Reason for copying').fill('Shop change');
  await page.getByRole('button', { name: 'Copy branch and update parent' }).click();
  await expect.poll(() => commands.length).toBe(2);
  expect(commands[1]).toMatchObject({
    action: 'clone',
    parent_part_number: 'FAB-001',
    line_id: '1',
    variant_part_number: 'FAB-004',
    component_revision: 0,
    selected_line_ids: ['4'],
  });

  await page.getByRole('button', { name: 'Manage part numbers' }).click();
  const identity = page.getByLabel('Requested identity');
  await identity.selectOption({ label: 'Branch-copy destination' });
  await expect(identity).toHaveValue('variant');
});

export async function partRequestExample(page: Page) {
  return fixture(page, 9, undefined, (path, body) => {
    if (path.endsWith('/command') && JSON.parse(body).command.action === 'request_part')
      return reply({ action: 'request_part', status: 'requested', parents: [] });
  });
}

test('Engineering assigns a native item number when a requested component becomes available @unattended', async ({
  page,
}) => {
  const { saves } = await partRequestExample(page);
  await openEditor(page);
  await catalog(page, 'FAB-001');
  await page.getByRole('button', { name: 'Manage part numbers' }).click();
  const form = page
    .locator('section')
    .filter({ has: page.getByRole('heading', { name: 'Part identity requests', exact: true }) })
    .last();
  await form.getByLabel('Part number', { exact: true }).fill('FAB-007');
  await form.getByLabel('Description').fill('Replacement handle');
  await form.getByLabel('Reason').fill('Add to this assembly');
  await form.getByRole('button', { name: 'Submit part request' }).click();
  await form.getByRole('button', { name: 'Check Inventory and resume' }).click();
  await page.getByRole('button', { name: 'Save Preliminary', exact: true }).click();
  await expect.poll(() => saves.length).toBe(1);
  const saved = saves[0].lines;
  expect(saved.slice(0, 9).map((r) => r.item_number)).toEqual([
    '1',
    '2',
    '3',
    '4',
    '5',
    '6',
    '7',
    '8',
    '9',
  ]);
  expect(saved[9].part_number).toBe('FAB-007');
  expect(saved[9].item_number).toBe('10');
});

test('Resuming a component request stages only the usage entered for its original occurrence @unattended', async ({
  page,
}) => {
  const { doc, saves } = await fixture(page, 3, undefined, (path, body) => {
    if (path.endsWith('/command') && JSON.parse(body).command.action === 'request_part')
      return reply({ action: 'request_part', status: 'requested', parents: [] });
  });
  doc('FAB-001').source_lines[1].unit = 'FT';
  doc('FAB-007').unit = 'SQFT';
  await openEditor(page);
  await catalog(page, 'FAB-001');
  await page.getByRole('row', { name: 'Line 2, FAB-003', exact: true }).press('Enter');
  await page.getByRole('button', { name: 'Manage part numbers' }).click();
  await page.getByLabel('Part number', { exact: true }).fill('FAB-007');
  await page.getByLabel('Description', { exact: true }).fill('Plate');
  await page.getByLabel('Reason', { exact: true }).fill('Replace the flat stock');
  await page.getByRole('button', { name: 'Submit part request' }).click();
  await page.getByRole('button', { name: 'Check Inventory and resume' }).click();
  const usage = page.getByRole('textbox', { name: 'Usage per parent (SQFT)' });
  await expect(usage).toHaveValue('');
  await usage.fill('0.095');
  await page.getByRole('button', { name: 'Apply replacement' }).click();
  await page.getByRole('button', { name: 'Save Preliminary', exact: true }).click();
  await expect.poll(() => saves.length).toBe(1);
  expect(saves[0].lines[1]).toMatchObject({
    line_id: '2',
    item_number: '2',
    part_number: 'FAB-007',
    quantity: 0.095,
    reference: 'Keep this cut instruction',
  });
  expect(saves[0].lines[2]).toMatchObject({ line_id: '3', part_number: 'FAB-003', quantity: -2 });
  expect(saves[0].unit_confirmations?.['2']).toEqual({
    from_unit: 'FT',
    to_unit: 'SQFT',
    quantity: 0.095,
  });
});

test('Engineering branch copy explains an empty BOM branch list even when a leaf row was selected @unattended', async ({
  page,
}) => {
  await fixture(page, 3);
  await openEditor(page);
  await catalog(page, 'FAB-002');
  await page.getByRole('row', { name: 'Line 1, FAB-005' }).press('Enter');
  await page.getByRole('button', { name: 'Copy a BOM branch' }).click();
  const branch = page.getByRole('region', { name: 'Copy a BOM branch' });
  await expect(branch.getByText(/FAB-002 has no subassemblies to copy/)).toBeVisible();
  await expect(branch.getByRole('combobox')).toHaveCount(0);
  await expect(branch.getByRole('button', { name: 'Copy branch and update parent' })).toHaveCount(
    0,
  );
});

test('Engineering on an older service preserves ordinary saves and never submits into an unavailable queue @unattended', async ({
  page,
}) => {
  let submissions = 0;
  const { doc, saves } = await fixture(page, 3, where, (path) => {
    if (path.endsWith('/command')) submissions++;
    return undefined;
  });
  const bom = doc('FAB-001');
  delete bom.review_queue_available;
  await openEditor(page);
  await catalog(page, 'FAB-001');
  await expect(page.getByLabel('Save description (optional)')).toHaveCount(0);
  await page.getByRole('button', { name: 'Save Preliminary', exact: true }).click();
  await expect.poll(() => saves.length).toBe(1);
  expect(saves[0].save_description).toBeUndefined();
  await openEditor(page);
  await catalog(page, 'FAB-001');
  await expect(page.getByText('Saved Preliminary', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Review & submit…' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Review', exact: true }).click();
  const panel = page.getByRole('region', { name: 'Review BOM' });
  await expect(panel.getByText(/Open Companion.*UTEM-Practice/)).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Submit for review' })).toHaveCount(0);
  expect(submissions).toBe(0);
});

for (const scenario of [
  'new BOM with change summary',
  'new BOM with default reason',
  'empty new BOM',
  'empty first BOM for an inventory part',
  'removal of the final source component',
]) {
  test(`Saved BOM opens submission from the header for ${scenario} @unattended`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 530, height: 760 });
    const existingBom = scenario === 'removal of the final source component';
    const needsComponent = scenario.startsWith('empty');
    const changeSummary =
      scenario === 'new BOM with change summary' ? 'Added FAB-005 at quantity 1.' : '';
    const expectedReason =
      changeSummary || (existingBom ? 'Updated assembly BOM' : 'New assembly BOM');
    const submitted: WorkspaceCommand['command'][] = [];
    let historyReads = 0;
    const { doc } = await fixture(page, 3, where, (path, body) => {
      const { query, command } = JSON.parse(body);
      if (path.endsWith('/workspace') && query.action === 'history') {
        historyReads++;
        const save = {
          action: 'save',
          revision: 2,
          source_revision: '',
          revision_label: '0.2',
          status: 'preliminary',
          actor_name: 'Engineer',
          actor_sid: context.actor_sid,
          saved_at: today + 'T18:00:00Z',
          change_summary: changeSummary,
        };
        const rows = submitted.length
          ? [{ ...save, action: 'submit', status: 'submitted', reason: expectedReason }, save]
          : [save];
        return reply({ action: 'history', rows, total: rows.length });
      }
      if (path.endsWith('/command')) {
        submitted.push(command);
        return reply({ action: 'submit', status: 'submitted', revision: 2, parents: ['FAB-002'] });
      }
    });
    const bom = doc('FAB-002');
    const component = bom.source_lines[0];
    Object.assign(bom, {
      new_design: !existingBom && scenario !== 'empty first BOM for an inventory part',
      source_revision: '',
      source_lines: existingBom ? [component] : [],
      draft: {
        revision: 2,
        revision_label: '0.2',
        source_fingerprint: bom.source_fingerprint,
        actor_sid: context.actor_sid,
        saved_at: today + 'T18:00:00Z',
        lines: needsComponent || existingBom ? [] : [component],
      },
    });
    await openEditor(page);
    await catalog(page, 'FAB-002');
    const next = page.getByRole('button', { name: 'Review & submit…' });
    await expect(next).toBeInViewport({ ratio: 1 });
    expect(historyReads).toBe(0);
    await next.click();
    const review = page.getByRole('region', { name: 'Review BOM' });
    const submit = review.getByRole('button', { name: 'Submit for review' });
    if (needsComponent) {
      await expect(submit).toBeDisabled();
      await expect(
        review.getByText('Add a component and save the Preliminary before submitting it.'),
      ).toBeVisible();
      expect(submitted).toHaveLength(0);
      return;
    }
    const reason = review.getByLabel('Reason for change (optional)');
    await expect(reason).toBeFocused();
    await expect(reason).toHaveValue('');
    await expect(reason).toHaveAttribute('placeholder', expectedReason);
    expect(submitted).toHaveLength(0);
    await submit.click();
    await expect(review.getByRole('button', { name: 'Open ECNs' })).toBeVisible();
    expect(submitted).toEqual([
      expect.objectContaining({
        action: 'submit',
        parent_part_number: 'FAB-002',
        source_revision: '',
        expected_revision: 2,
        reason: expectedReason,
      }),
    ]);
    await page.getByRole('button', { name: 'Components', exact: true }).click();
    await next.click();
    await expect(review.getByRole('button', { name: 'Open ECNs' })).toBeVisible();
    await expect(review.getByRole('button', { name: 'Submit for review' })).toHaveCount(0);
    expect(submitted).toHaveLength(1);
  });
}

test('Engineering editor submits a saved Preliminary with its reason and shows named revision history @unattended', async ({
  page,
}, info) => {
  const commands: WorkspaceCommand['command'][] = [];
  const { doc } = await fixture(page, 3, where, (path, body) => {
    const { command, query } = JSON.parse(body);
    if (path.endsWith('/workspace') && query.action === 'history') {
      const saved = {
        action: 'save',
        revision: 6,
        revision_label: '2.3',
        status: 'preliminary',
        actor_name: 'Morgan Reed',
        actor_sid: context.actor_sid,
        saved_at: today + 'T18:00:00Z',
        change_summary: 'Quantity changed on one component.',
        change_details: ['FAB-002 · Quantity 1 → 3'],
        reason: 'Use the stock brackets',
      };
      const older = { ...saved, revision: 5, revision_label: '2.2', actor_name: context.actor_sid };
      return reply({
        action: 'history',
        total: commands.length + 2,
        rows: [
          ...(commands.length
            ? [
                {
                  ...saved,
                  action: 'submit',
                  status: 'submitted',
                  reason: 'Fit the revised bracket',
                },
              ]
            : []),
          saved,
          older,
        ],
      });
    }
    if (path.endsWith('/command')) {
      commands.push(command);
      return reply({
        action: command.action,
        status: 'submitted',
        parents: ['FAB-001'],
        revision: 6,
      });
    }
  });
  const bom = doc('FAB-001');
  bom.draft = {
    revision: 6,
    revision_label: '2.3',
    source_fingerprint: bom.source_fingerprint,
    actor_sid: context.actor_sid,
    saved_at: today + 'T18:00:00Z',
    lines: bom.source_lines,
  };
  await openEditor(page);
  await catalog(page, 'FAB-001');
  await expect(page.getByText(/Preliminary 2\.3 ·/)).toBeVisible();
  await page.getByRole('button', { name: 'Review', exact: true }).click();
  const review = page.getByRole('region', { name: 'Review BOM' });
  await expect(review.getByRole('button', { name: 'Submit for review' })).toBeEnabled();
  await review.getByLabel('Reason for change').fill('Fit the revised bracket');
  await review.locator('summary').filter({ hasText: 'Effective date and serial scope' }).click();
  await review.getByLabel('Effective date', { exact: true }).fill(today);
  await review.getByLabel('Serial scope (optional)').fill('SERIAL-1');
  await page.screenshot({ path: info.outputPath('propose-bom.png') });
  await review.getByRole('button', { name: 'Submit for review' }).click();
  await expect(review.getByText('Awaiting approval', { exact: true })).toBeVisible();
  await expect(review.getByRole('button', { name: 'Open ECNs' })).toBeVisible();
  await expect(review.getByRole('button', { name: /Approve|Release to pc/ })).toHaveCount(0);
  expect(commands).toEqual([
    expect.objectContaining({
      action: 'submit',
      expected_revision: 6,
      reason: 'Fit the revised bracket',
      effective_date: today,
      serial_scope: 'SERIAL-1',
    }),
  ]);
  await page.getByRole('button', { name: 'Revision history', exact: true }).click();
  const history = page.getByRole('table', { name: 'BOM revision history' });
  const row = history
    .getByRole('row')
    .filter({ hasText: 'Saved Preliminary' })
    .filter({ hasText: '2.3' });
  await expect(row).toContainText('Morgan Reed');
  await expect(row).toContainText('Use the stock brackets');
  await expect(row).toContainText('Quantity changed on one component.');
  await row.getByText('Change details (1)').click();
  await expect(row).toContainText('FAB-002 · Quantity 1 → 3');
  await expect(history).toContainText('Account name unavailable');
  await expect(history).not.toContainText(context.actor_sid);
  await expect(page.getByLabel('Compare to').locator('option:checked')).toHaveText(
    'Preliminary 2.3',
  );
  await page.screenshot({ path: info.outputPath('bom-named-history.png') });
  await page.setViewportSize({ width: 1024, height: 768 });
  await expect(history.getByRole('columnheader', { name: 'Changed by' })).toBeInViewport();
  await expect(row.getByText('Morgan Reed')).toBeInViewport();
  await page.screenshot({ path: info.outputPath('bom-named-history-compact.png') });
});

test('Engineering history exports the approved revision while a newer Preliminary is open @unattended', async ({
  page,
}) => {
  const sent: Record<string, unknown>[] = [];
  const approvedSlots = Array<string>(20).fill('');
  approvedSlots[19] = 'Last operation on revision one';
  const { doc } = await fixture(page, 3, where, (path, body) => {
    const req = JSON.parse(body);
    if (path.endsWith('/workspace') && req.query.action === 'history')
      return reply({
        action: 'history',
        total: 120,
        direct_release_available: true,
        direct_release_target: 'pc/MRP practice copy',
        active_approval: {
          ...approval,
          routing_edit: { expected_fingerprint: 'd'.repeat(64), slots: approvedSlots },
        },
        rows: [
          {
            revision: 2,
            status: 'preliminary',
            actor_sid: context.actor_sid,
            saved_at: today + 'T19:00:00Z',
            reason: 'Second design',
          },
        ],
      });
    if (path.endsWith('/workspace') && req.query.action === 'release_file') {
      sent.push(req.query);
      return { status: 409, data: { error: 'stale_bom' } };
    }
    if (path.endsWith('/command')) {
      sent.push(req.command);
      return { status: 409, data: { error: 'stale_bom' } };
    }
  });
  const bom = doc('FAB-001');
  bom.source_fingerprint = 'b'.repeat(64);
  bom.draft = {
    revision: 2,
    source_fingerprint: bom.source_fingerprint,
    actor_sid: context.actor_sid,
    saved_at: today + 'T19:00:00Z',
    lines: bom.source_lines.slice(1),
  };
  await openEditor(page);
  await catalog(page, 'FAB-001');
  await page.getByRole('button', { name: 'Revision history', exact: true }).click();
  const saved = page.getByRole('group', { name: 'Approved revision', exact: true });
  await saved.locator('summary').first().click();
  await saved.getByText('Approved pc/MRP BOM comments', { exact: true }).click();
  const approvalRows = saved
    .getByRole('table', { name: 'Approved pc/MRP BOM comment positions' })
    .getByRole('row');
  await expect(approvalRows).toHaveCount(21);
  await expect(approvalRows.nth(20)).toContainText('Last operation on revision one');
  await expect(approvalRows.nth(19)).toContainText('Empty');
  await saved.getByText('Approved component file', { exact: true }).click();
  await saved.getByRole('button', { name: 'Download approved component file' }).click();
  await expect.poll(() => sent.length).toBe(1);
  expect(sent[0]).toMatchObject({
    action: 'release_file',
    expected_revision: 1,
    source_fingerprint: approval.source_fingerprint,
  });
  await expect(saved.getByRole('button', { name: 'Release to pc/MRP' })).toHaveCount(0);
  expect(sent).toHaveLength(1);
});

test('Engineering workflow compares numbered BOM comments and resolves a slot conflict separately from the revision note @unattended', async ({
  page,
}) => {
  const source = Array<string>(20).fill('');
  source[0] = 'Cut';
  source[6] = 'Tack';
  source[19] = 'Check last';
  const saved = source.slice();
  if (!isNativeCommentSlots(saved)) throw new Error('Invalid test comment slots');
  saved[6] = 'Tack inside';
  saved[19] = '';
  const checked = source.slice();
  checked[6] = 'Weld outside';
  let mergeInputs: Record<string, unknown> | undefined;
  const { doc } = await fixture(page, 3, where, (path, body) => {
    if (!path.endsWith('/workspace')) return;
    const q = JSON.parse(body).query;
    if (q.action === 'history')
      return reply({
        action: 'history',
        total: 1,
        rows: [
          {
            revision: 1,
            status: 'preliminary',
            action: 'routing_comments',
            changed_slots: [7, 20],
            actor_sid: context.actor_sid,
            saved_at: today + 'T17:00:00Z',
            reason: 'Engineering change',
          },
        ],
      });
    if (q.action === 'compare')
      return reply({
        action: 'compare',
        rows: [],
        before_comment: '',
        after_comment: 'Internal change note',
        before_routing: source,
        after_routing: saved,
      });
    if (q.action === 'merge') {
      mergeInputs = q;
      return reply({
        action: 'merge',
        lines: doc('FAB-001').source_lines,
        expected_revision: 1,
        source_fingerprint: doc('FAB-001').source_fingerprint,
        header_comment: 'Internal change note',
        routing_edit: { expected_fingerprint: 'd'.repeat(64), slots: checked },
        conflicts: [
          {
            line_id: 'routing',
            field: 'COMMENT7',
            base: JSON.stringify('Tack'),
            mine: JSON.stringify('Tack inside'),
            theirs: JSON.stringify('Weld outside'),
          },
        ],
      });
    }
  });
  const bom = doc('FAB-001');
  bom.source_routing = { state: 'available', fingerprint: 'd'.repeat(64), records: [source] };
  bom.draft = {
    revision: 1,
    source_fingerprint: bom.source_fingerprint,
    lines: bom.source_lines,
    actor_sid: context.actor_sid,
    saved_at: today + 'T17:00:00Z',
    header_comment: 'Internal change note',
    routing_edit: { expected_fingerprint: 'd'.repeat(64), slots: saved },
  };
  await openEditor(page);
  await catalog(page, 'FAB-001');
  await page.getByRole('button', { name: 'Revision history', exact: true }).click();
  await expect(page.getByText('pc/MRP BOM comments 7, 20', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Compare revisions' }).click();
  const rows = page.getByRole('table', { name: 'pc/MRP BOM comment changes' }).getByRole('row');
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(1)).toContainText('Tack inside');
  await expect(rows.nth(2)).toContainText('Check last');
  await expect(rows.nth(2)).toContainText('Empty');
  await expect(page.getByText('Companion revision note', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Recover edits against latest BOM' }).click();
  await expect(page.getByText('pc/MRP BOM comment 7', { exact: true })).toBeVisible();
  expect(mergeInputs?.base_routing).toEqual(saved);
  expect(mergeInputs?.routing_edit).toEqual({ expected_fingerprint: 'd'.repeat(64), slots: saved });
  const use = page.getByRole('button', { name: 'Use recovered draft' });
  await expect(use).toBeDisabled();
  await page.getByRole('radio', { name: 'Weld outside' }).check();
  await expect(use).toBeEnabled();
  await use.click();
  await expect(page.getByRole('heading', { name: 'Review recovered work' })).toHaveCount(0);
});

function importPreview(query: PreviewBomImport, matching = false) {
  return reply({
    action: 'import_preview',
    comparison: 'e'.repeat(64),
    rows: query.incoming.lines.map((line, i) => ({
      row: i + 2,
      line_id: line.line_id,
      part_number: line.part_number,
      quantity: line.quantity,
      declared_unit: query.incoming.declared_units?.[line.line_id] ?? '',
      unit: 'EA',
      category: 'ASSEMBLY',
      known: true,
      match: matching ? 'exact' : 'new',
      prior_revision: matching ? 1 : null,
      prior_item: matching ? '1' : '',
      prior_quantity: matching ? 1 : null,
      prior_unit: matching ? 'EA' : '',
      prior_proposal_id: null,
      prior_row: null,
    })),
  });
}

test('Bulk change audit opens the exact released ECN and separates a divergent later save @unattended', async ({
  page,
}) => {
  const id = 'b8643579-8ecc-4d3c-a153-042540ab14bb';
  const entry = {
    kind: 'bom',
    status: 'verified',
    part_number: 'FAB-001',
    description: 'Verified mount',
    proposal_id: id,
    source_revision: 'A',
    revision: 1,
    revision_label: '1',
    submitted_at: '2026-12-20T16:00:00Z',
    verified_at: '2026-12-21T16:00:00Z',
    submitted_by: 'Engineer',
    reason: 'Reviewed first mount',
  };
  const planned = {
    generation_id: 'capture-1',
    capture_id: 'source-1',
    captured_at: '2026-12-21T16:15:00Z',
    observed_at: '2026-12-21T16:30:00Z',
    planning_as_of: '2026-12-21',
    policy_revision: '2',
    cursor: '4',
    current_selection: true,
  };
  const bracket = { part_number: 'BRACKET', position: 2, item_number: '20', value: '3' };
  const returned = {
    parent_part_number: 'FAB-005',
    source_revision: 'A',
    status: 'returned',
    submission_id: 'b71b00e9-aafd-4597-abb4-b213eccbbdb1',
    applied_revision: 1,
    revision_label: '0.1',
    returned: {
      reason: 'Confirm bracket placement',
      corrections: [
        {
          id: '774ad775-1f76-44ed-94b4-e4a3a80e2317',
          line_id: 'right',
          field: 'quantity',
          note: 'Compare the second bracket to the drawing',
          original_parent: 'FAB-005',
          source_revision: 'A',
          revision: 1,
          original: bracket,
          current: bracket,
          open: true,
          change: 'unchanged',
          decisions: [],
          requested_by: 'Reviewer',
          requested_at: '2026-12-21T16:00:00Z',
          proposal_id: 'b71b00e9-aafd-4597-abb4-b213eccbbdb1',
        },
      ],
    },
  };
  const parents = [
    ...[1, 2, 3, 4].map((n) => ({
      parent_part_number: 'FAB-00' + n,
      source_revision: 'A',
      status: 'verified',
      verified_at: entry.verified_at,
      submission_id: n === 1 ? id : 'proposal-' + n,
      applied_revision: 1,
      revision_label: '1',
      planning_capture: n <= 3 ? planned : null,
      ...(n === 1
        ? {
            diverged: true,
            later_revision: 1,
            later_label: '1.1',
            later_source_revision: 'B',
            later_status: 'submitted',
            later_submission_id: 'later-1',
          }
        : {}),
    })),
    returned,
  ];
  await fixture(page, 3, where, (path, body) => {
    if (!path.endsWith('/workspace')) return;
    const q = JSON.parse(body).query;
    if (q.action === 'proposals')
      return reply({
        action: 'proposals',
        total: 1,
        rows: [
          {
            proposal_id: 'change-1',
            kind: 'replacement',
            reason: 'Mount update',
            state: 'applied',
            warnings: [],
            parents: parents.map(({ parent_part_number }) => ({ parent_part_number, lines: [] })),
            effective_date: today,
            parent_progress: parents,
            decisions: [
              {
                state: 'applied',
                actor: 'Reviewer',
                at: '2026-12-20T15:00:00Z',
                reason: 'Compared units',
              },
            ],
          },
        ],
      });
    if (q.action === 'review_detail') return { status: 409, data: { error: 'stale_bom' } };
    if (q.action === 'ecn_queue') {
      if (q.bom_target)
        expect(q.bom_target).toEqual({
          parent_part_number: 'FAB-001',
          source_revision: 'A',
          revision: 1,
        });
      return reply({
        action: 'ecn_queue',
        rows: q.stage === 'verified' ? [entry] : [],
        total: q.stage === 'verified' ? 1 : 0,
        submitted_count: 0,
        approved_count: 0,
        verified_count: 1,
      });
    }
  });
  await openEditor(page);
  await openServiceWorkflow(page, 'Bulk Changes');
  await page.getByRole('button', { name: 'Review change sets' }).click();
  await page.locator('summary').filter({ hasText: 'Applied to Preliminary' }).click();
  await expect(page.getByText('Differs from this set.')).toBeVisible();
  await expect(page.getByText('4 of 5 applied revisions verified in pc/MRP')).toBeVisible();
  await expect(
    page.getByText('3 confirmed in planning · 1 awaiting capture · 1 returned for correction'),
  ).toBeVisible();
  const progress = page.getByRole('region', { name: 'Release progress by parent' });
  await expect(progress.getByText('First plan · 2026-12-21')).toHaveCount(3);
  await expect(progress.getByRole('row', { name: /FAB-004/ })).toContainText(
    'Awaiting matching planning capture',
  );
  await expect(
    progress.getByRole('button', { name: /FAB-001.*1.1.*Awaiting approval/ }),
  ).toContainText('Source B');
  await progress
    .locator('summary')
    .filter({ hasText: /Returned for correction/ })
    .click();
  await expect(progress.getByText('Confirm bracket placement')).toBeVisible();
  await expect(progress.getByText('Compare the second bracket to the drawing')).toBeVisible();
  await expect(progress.getByText(/Original · BRACKET · position 2/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Reverse change set' })).toHaveCount(0);
  await page.locator('summary').filter({ hasText: 'decision history' }).click();
  await expect(page.getByText(/Compared units/)).toBeVisible();
  await page.getByRole('button', { name: /Open ECN for FAB-001.*Verified/ }).click();
  await expect(page.getByText('Reviewed first mount')).toBeVisible();
});

test('Engineering worksheet skips matches until the engineer confirms each distinct position @unattended', async ({
  page,
}) => {
  const commands: WorkspaceCommand['command'][] = [];
  await fixture(page, 3, where, (path, body) => {
    if (path.endsWith('/workspace') && JSON.parse(body).query.action === 'import_preview')
      return importPreview(JSON.parse(body).query, true);
    if (!path.endsWith('/command')) return;
    commands.push(JSON.parse(body).command);
    return reply({
      action: 'stage',
      status: 'staged',
      proposal_id: 'repeat-1',
      parents: ['FAB-001'],
    });
  });
  await openEditor(page);
  await catalog(page, 'FAB-001');
  await openServiceWorkflow(page, 'Bulk Changes');
  await page.getByRole('button', { name: 'Import a spreadsheet', exact: true }).click();
  await page
    .getByLabel('Paste cells from Excel')
    .fill('Part Number\tQuantity\nFAB-002\t1\nFAB-003\t5');
  await page.getByRole('button', { name: 'Preview import' }).click();
  await expect(page.getByText('Exact match', { exact: false })).toHaveCount(2);
  await page.getByLabel('Reason for change').fill('Separate support');
  const stage = page.getByRole('button', { name: 'Stage import for approval' });
  await expect(stage).toBeDisabled();
  await page.getByLabel('Append row 3 as a distinct position').check();
  await stage.click();
  await expect(page.getByText('Import staged · repeat-1')).toBeVisible();
  const request = commands[0];
  if (request.action !== 'stage') throw Error('No staged import');
  const [one, two] = request.parents[0].lines;
  expect(request.import_review?.choices).toEqual({
    [one.line_id]: 'skip',
    [two.line_id]: 'distinct',
  });
});

export async function bulkExample(page: Page) {
  const commands: WorkspaceCommand['command'][] = [];
  await fixture(page, 3, where, (path, body) => {
    if (path.endsWith('/workspace') && JSON.parse(body).query.action === 'import_preview')
      return importPreview(JSON.parse(body).query);
    if (!path.endsWith('/command')) return;
    const command = (JSON.parse(body) as WorkspaceCommand).command;
    commands.push(command);
    return reply({
      action: command.action,
      status: 'staged',
      proposal_id: 'change-1',
      parents: ['FAB-001'],
    });
  });
  return commands;
}

test('Engineering workflow previews individual replacements and signed spreadsheet occurrences before staging @unattended', async ({
  page,
}) => {
  const commands = await bulkExample(page);
  await openEditor(page);
  await catalog(page, 'FAB-001');
  await page.getByRole('row', { name: 'Line 2, FAB-003', exact: true }).press('Enter');
  await expect(page.getByRole('complementary', { name: 'BOM line details' })).toBeVisible();
  await openServiceWorkflow(page, 'Bulk Changes');
  await expect(page.getByRole('heading', { name: 'BOM Bulk Changes' })).toBeVisible();
  await pick(page, 'Replacement component', 'FAB-004');
  await page.getByRole('button', { name: 'Find affected occurrences' }).click();
  await page.getByRole('checkbox', { name: 'Replace FAB-001 item 2' }).check();
  await page.getByLabel('Reason for change').fill('Replace this positive occurrence');
  const usage = page.getByLabel('Replacement usage for FAB-001 item 2');
  await expect(usage).toHaveValue('');
  await expect(page.getByRole('button', { name: 'Stage selected replacements' })).toBeDisabled();
  await usage.fill('0.095');
  await page.getByRole('button', { name: 'Stage selected replacements' }).click();
  await expect(page.getByText('Replacement staged · change-1')).toBeVisible();
  expect(commands[0]).toMatchObject({
    action: 'stage',
    kind: 'replacement',
    parents: [
      {
        parent_part_number: 'FAB-001',
        lines: [
          { part_number: 'FAB-002', quantity: 1 },
          { part_number: 'FAB-004', quantity: 0.095 },
          { part_number: 'FAB-003', quantity: -2 },
        ],
      },
    ],
  });
  await page.getByRole('button', { name: 'Import a spreadsheet', exact: true }).click();
  await page
    .getByLabel('Paste cells from Excel')
    .fill('Part Number\tQuantity\tReference\nFAB-002\t-0.25\tSecond pass\nFAB-002\t1\tFinish');
  await page.getByRole('button', { name: 'Preview import' }).click();
  const section = page
    .locator('section')
    .filter({ has: page.getByRole('heading', { name: 'Stage spreadsheet import' }) })
    .last();
  await expect(section.getByText(/Repeated component/)).toBeVisible();
  await section.getByLabel('Reason for change').fill('Prototype worksheet');
  await expect(section.getByRole('button', { name: 'Stage import for approval' })).toBeDisabled();
  await section.getByRole('checkbox', { name: /flagged occurrences/ }).check();
  await section.getByRole('button', { name: 'Stage import for approval' }).click();
  await expect(section.getByText('Import staged · change-1')).toBeVisible();
  const stage = commands[1];
  if (stage?.action !== 'stage') throw Error('Missing import proposal');
  expect(
    stage.parents[0].lines.slice(-2).map((l) => [l.part_number, l.quantity, l.reference]),
  ).toEqual([
    ['FAB-002', -0.25, 'Second pass'],
    ['FAB-002', 1, 'Finish'],
  ]);
});

test('Bulk BOM replacement keeps typed usage and unit confirmations separate across parents @unattended', async ({
  page,
}) => {
  const commands: WorkspaceCommand['command'][] = [];
  const result = await fixture(
    page,
    3,
    (q) => {
      const usage = where(q);
      return {
        ...usage,
        parents: [
          ...usage.parents,
          { ...usage.parents[0], part_number: 'FAB-002', quantity: 0.75 },
        ],
      };
    },
    (path, body) => {
      if (!path.endsWith('/command')) return;
      const command = (JSON.parse(body) as WorkspaceCommand).command;
      commands.push(command);
      return reply({
        action: command.action,
        status: 'staged',
        proposal_id: 'two-parents',
        parents: ['FAB-001', 'FAB-002'],
      });
    },
  );
  const first = result.doc('FAB-001');
  result.doc('FAB-002').source_lines.push({ ...first.source_lines[1], quantity: 0.75 });
  await openEditor(page);
  await catalog(page, 'FAB-001');
  await page.getByRole('row', { name: 'Line 2, FAB-003', exact: true }).press('Enter');
  await expect(page.getByRole('complementary', { name: 'BOM line details' })).toBeVisible();
  await openServiceWorkflow(page, 'Bulk Changes');
  await pick(page, 'Replacement component', 'FAB-009');
  await page.getByRole('button', { name: 'Find affected occurrences' }).click();
  const select = (parent: string) =>
    page.getByRole('checkbox', { name: 'Replace ' + parent + ' item 2' });
  await select('FAB-001').check();
  await select('FAB-002').check();
  const quantity = (parent: string) =>
    page.getByLabel('Replacement usage for ' + parent + ' item 2');
  const button = page.getByRole('button', { name: 'Stage selected replacements' });
  await expect(quantity('FAB-001')).toHaveValue('');
  await expect(quantity('FAB-002')).toHaveValue('');
  await expect(quantity('FAB-001').locator('..')).toContainText('FT');
  await page.getByLabel('Reason for change').fill('Use plate');
  await quantity('FAB-001').fill('0.095');
  await quantity('FAB-002').fill('bad');
  await expect(button).toBeDisabled();
  await quantity('FAB-002').fill('-0.25');
  await expect(button).toBeEnabled();
  await select('FAB-001').uncheck();
  await expect(button).toBeDisabled();
  await page.getByLabel('Reason for skipped occurrences').fill('Keep the service variant');
  await expect(button).toBeEnabled();
  await select('FAB-001').check();
  await expect(quantity('FAB-001')).toHaveValue('');
  await expect(quantity('FAB-002')).toHaveValue('-0.25');
  await quantity('FAB-001').fill('0.095');
  await button.click();
  await expect(page.getByText('Replacement staged · two-parents')).toBeVisible();
  const command = commands[0];
  if (command?.action !== 'stage') throw Error('No staged bulk change');
  expect(command.replacement_review).toMatchObject({
    from_part: 'FAB-003',
    to_part: 'FAB-009',
    skip_reason: '',
    comparison: 'c'.repeat(64),
  });
  for (const [part, expected] of [
    ['FAB-001', 0.095],
    ['FAB-002', -0.25],
  ] as const) {
    const parent = command.parents.find((p) => p.parent_part_number === part);
    expect(parent?.lines.find((l) => l.line_id === '2')).toMatchObject({
      part_number: 'FAB-009',
      quantity: expected,
      reference: 'Keep this cut instruction',
    });
    expect(parent?.unit_confirmations).toEqual({
      '2': { from_unit: 'EA', to_unit: 'FT', quantity: expected },
    });
  }
  expect(command.parents[0].lines.find((l) => l.line_id === '3')).toMatchObject({
    part_number: 'FAB-003',
    quantity: -2,
  });
});

test('Bulk BOM replacement requires both stock units or neither @unattended', async ({ page }) => {
  const commands: WorkspaceCommand['command'][] = [];
  const { doc } = await fixture(
    page,
    3,
    (q) => {
      const usage = where(q);
      return { ...usage, parents: usage.parents.map((row) => ({ ...row, unit: '' })) };
    },
    (path, body) => {
      if (!path.endsWith('/command')) return;
      const command = (JSON.parse(body) as WorkspaceCommand).command;
      commands.push(command);
      return reply({
        action: command.action,
        status: 'staged',
        proposal_id: 'no-units',
        parents: ['FAB-001'],
      });
    },
  );
  doc('FAB-001').source_lines[1].unit = '';
  doc('FAB-008').unit = '';
  await openEditor(page);
  await catalog(page, 'FAB-001');
  await page.getByRole('row', { name: 'Line 2, FAB-003', exact: true }).press('Enter');
  await expect(page.getByRole('complementary', { name: 'BOM line details' })).toBeVisible();
  await openServiceWorkflow(page, 'Bulk Changes');
  const stage = page.getByRole('button', { name: 'Stage selected replacements' });
  for (const replacement of ['FAB-004', 'FAB-008']) {
    await pick(page, 'Replacement component', replacement);
    await page.getByRole('button', { name: 'Find affected occurrences' }).click();
    await page.getByRole('checkbox', { name: 'Replace FAB-001 item 2' }).check();
    const usage = page.getByLabel('Replacement usage for FAB-001 item 2');
    await expect(usage).toHaveValue('');
    await usage.fill('0.095');
    await page.getByLabel('Reason for change').fill('Use plate');
    if (replacement === 'FAB-004') {
      await expect(page.getByRole('alert')).toContainText('A stock unit is missing');
      await expect(stage).toBeDisabled();
    }
  }
  await stage.click();
  await expect(page.getByText('Replacement staged · no-units')).toBeVisible();
  expect(commands).toHaveLength(1);
  expect(commands[0]).toMatchObject({ parents: [{ unit_confirmations: {} }] });
});

test('older shared catalog offers a separate local practice launch @unattended', async ({
  page,
}) => {
  await fixture(page, 3, undefined, (path, body) => {
    if (path.endsWith('/workspace') && JSON.parse(body).query?.action === 'discover')
      return { status: 400, data: { error: 'invalid' } };
  });
  await openEditor(page);
  await page.getByRole('button', { name: 'Open UTEM-Practice', exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          window.__inventoryRequests.filter((r) => r.method === 'service.engineering.open-practice')
            .length,
      ),
    )
    .toBe(1);
  await expect(
    page.getByText('Your shared saved work stays available in this window.', { exact: false }),
  ).toBeVisible();
});
