import { expect, test, type Page } from '@playwright/test';
import { catalog, fixture, openEditor } from './engineeringBomCases';
import { openServiceWorkflow } from './serviceNavigation';
import type {
  BomAuditEvent,
  ReviewQueueDetail,
  ReviewQueueEntry,
  WorkspaceCommand,
  WorkspaceQuery,
} from '../../src/service/generated/types.gen';

const context = {
  instance_id: '11111111-1111-4111-8111-111111111111',
  actor_sid: 'S-1-5-21-1-2-3-1001',
};
const reply = (result: unknown) => ({
  status: 200,
  data: { contract: 'companion-v1', context, result },
});
type DeliveryState = 'verified' | 'pending' | 'readback_mismatch' | 'other_revision';
export function lostReleaseReply(state: DeliveryState, firstRead: DeliveryState = state) {
  return { state, firstRead, writes: 0, reads: 0, windowClosed: false };
}

function releaseHistory(entry: ReviewQueueEntry, state: DeliveryState, previousMismatch: boolean) {
  const operation = { operation_id: '33333333-3333-4333-8333-333333333333' };
  const event = (action: string, status: BomAuditEvent['status'], seconds: number) => ({
    action,
    status,
    revision: state === 'other_revision' ? entry.revision + 1 : entry.revision,
    source_revision: entry.source_revision,
    saved_at:
      seconds === 0
        ? entry.submitted_at
        : new Date(Date.parse(entry.submitted_at) + seconds * 1000).toISOString(),
    actor_sid: context.actor_sid,
    reason: entry.reason,
    effective_date: entry.effective_date,
    serial_scope: entry.serial_scope,
  });
  const rows: BomAuditEvent[] = [
    event('submit', 'submitted', 0),
    event('approve', 'approved', 1),
    { ...event('release_queued', 'approved', 2), ...operation },
  ];
  if (state !== 'pending') {
    const verified = state !== 'readback_mismatch';
    if (previousMismatch)
      rows.push({
        ...event('release_result', 'approved', 3),
        ...operation,
        release_outcome: 'readback_mismatch',
      });
    rows.push({
      ...event('release_result', 'approved', 4),
      ...operation,
      release_outcome: verified ? 'verified' : state,
    });
    if (verified) rows.push({ ...event('verify', 'verified', 5), ...operation });
  }
  return rows.reverse();
}

export async function queue(
  page: Page,
  options: {
    available?: boolean;
    stale?: boolean;
    linkedApproval?: boolean;
    validationError?: string;
    destination?: string;
    examplePart?: string;
    notice?: string;
    routineDelivery?: ReviewQueueDetail['routine_delivery'];
    droppedReply?: ReturnType<typeof lostReleaseReply>;
  } = {},
) {
  const {
    available = true,
    stale = false,
    linkedApproval = false,
    validationError = '',
    destination = '',
    notice = '',
    droppedReply,
  } = options;
  let entry: ReviewQueueEntry = {
    parent_part_number: 'FAB-001',
    source_revision: 'A',
    revision: 3,
    revision_label: '0.3',
    description: 'Boom bracket fixture',
    source_fingerprint: 'a'.repeat(64),
    status: 'submitted',
    submission_id: '77777777-7777-4777-8777-777777777777',
    reason: 'Increase brackets for the new boom',
    submitted_by: 'Shop Designer',
    submitted_at: '2026-12-07T15:00:00Z',
    effective_date: '2026-12-01',
    serial_scope: destination ? '' : 'SERIAL-354',
    release_due: true,
  };
  if (linkedApproval) entry = { ...entry, status: 'approved', revision_label: '2' };
  const commands: { command: WorkspaceCommand['command']; id: string }[] = [];
  let finished = false;
  let releases = 0;
  const source = await fixture(page, 3, undefined, (path, body, id) => {
    if (path.endsWith('/workspace')) {
      const q = (JSON.parse(body) as WorkspaceQuery).query;
      if (q.action === 'history' && droppedReply && releases > 0) {
        expect(q.parent_part_number).toBe(entry.parent_part_number);
        expect(q.source_revision).toBe(entry.source_revision);
        expect(q.all_revisions).toBe(false);
        droppedReply.reads++;
        const state = droppedReply.reads === 1 ? droppedReply.firstRead : droppedReply.state;
        const rows = releaseHistory(
          entry,
          state,
          state === 'verified' && droppedReply.firstRead === 'readback_mismatch',
        );
        return reply({
          action: 'history',
          rows,
          total: rows.length,
          direct_release_available: false,
        });
      }
      if (q.action === 'history' && linkedApproval)
        return reply({
          action: 'history',
          rows: [
            {
              action: 'approve',
              status: 'approved',
              revision: 3,
              reason: entry.reason,
              actor_sid: context.actor_sid,
              actor_name: entry.submitted_by,
              saved_at: entry.submitted_at,
              revision_label: '2',
            },
          ],
          total: 1,
        });
      if (q.action === 'ecn_queue') {
        if (
          options.routineDelivery === 'waiting' &&
          q.stage === 'verified' &&
          q.query === entry.parent_part_number
        ) {
          finished = true;
          return reply({
            action: q.action,
            rows: [
              {
                ...entry,
                kind: 'bom',
                proposal_id: entry.submission_id,
                part_number: entry.parent_part_number,
                status: 'verified',
              },
            ],
            total: 1,
            approved_count: 0,
            submitted_count: 0,
            verified_count: 1,
          });
        }
        const rows =
          !finished &&
          q.stage === entry.status &&
          (!q.query || entry.parent_part_number.includes(q.query))
            ? [entry]
            : [];
        return reply({
          action: q.action,
          rows: rows.map((r) => ({
            ...r,
            kind: 'bom',
            part_number: r.parent_part_number,
            proposal_id: r.submission_id,
          })),
          verified_count: finished ? 1 : 0,
          total: rows.length,
          submitted_count: !finished && entry.status === 'submitted' ? 1 : 0,
          approved_count: !finished && entry.status === 'approved' ? 1 : 0,
        });
      }
      if (q.action === 'review_detail') {
        expect([q.parent_part_number, q.source_revision, q.revision]).toEqual(['FAB-001', 'A', 3]);
        const before = source.doc('FAB-001').source_lines[1];
        const detail: ReviewQueueDetail = {
          action: 'review_detail',
          entry,
          baseline_label: 'Approved revision 1',
          line_count: 3,
          before_description: entry.description,
          after_description: entry.description,
          source_changed: stale,
          direct_release_available: available && !droppedReply?.windowClosed,
          direct_release_target: destination || (available ? 'pc/MRP practice copy' : null),
          direct_release_notice: notice || null,
          routine_delivery: options.routineDelivery,
          comparison: {
            action: 'compare',
            rows: [
              {
                change: 'added',
                line_id: 'added-decal',
                fields: [],
                before: null,
                after: {
                  ...before,
                  line_id: 'added-decal',
                  part_number: options.examplePart ?? '601500SP',
                  item_number: '10',
                  quantity: 1,
                },
                before_index: null,
                after_index: 9,
              },
              {
                change: 'modified',
                line_id: before.line_id,
                fields: ['quantity'],
                before,
                after: { ...before, quantity: 8 },
                before_index: 1,
                after_index: 1,
              },
            ],
            before_comment: '',
            after_comment: '',
          },
        };
        return reply(detail);
      }
    }
    if (path.endsWith('/command')) {
      const { command } = JSON.parse(body) as WorkspaceCommand;
      commands.push({ command, id });
      if (command.action === 'approve') {
        expect(command.submission_id).toBe(entry.submission_id);
        expect(entry.status).toBe('submitted');
        if (validationError) return { status: 400, data: { error: validationError } };
        entry = { ...entry, status: 'approved', revision_label: '2' };
        return reply({
          action: 'approve',
          parents: ['FAB-001'],
          status: 'approved',
          revision: 3,
          revision_label: '2',
        });
      }
      if (command.action === 'release') {
        expect(command.submission_id).toBe(entry.submission_id);
        expect(entry.status).toBe('approved');
        releases += 1;
        if (droppedReply) {
          droppedReply.writes++;
          droppedReply.windowClosed = true;
          finished = droppedReply.state === 'verified';
          throw new Error('Workstation lost the release response');
        }
        finished = releases === 3;
        return reply({
          action: 'release',
          parents: ['FAB-001'],
          status:
            releases === 1 ? 'not_confirmed' : releases === 2 ? 'readback_mismatch' : 'verified',
          warnings: releases === 2 ? ['routing.COMMENT2'] : [],
          revision: 3,
          operation_id: '33333333-3333-4333-8333-333333333333',
        });
      }
    }
  });
  if (linkedApproval) {
    const bom = source.doc('FAB-001');
    bom.review_queue_available = true;
    bom.draft = {
      revision: 3,
      revision_label: '2',
      source_fingerprint: bom.source_fingerprint,
      actor_sid: context.actor_sid,
      saved_at: entry.submitted_at,
      lines: bom.source_lines,
    };
  }
  return commands;
}
async function openQueue(page: Page, admin = true) {
  if (admin) await openEditor(page);
  else {
    await page.goto('/');
    await expect(page.getByText('Connected', { exact: true }).first()).toBeVisible();
  }
  await openServiceWorkflow(page, 'ECNs');
}

test('A lost BOM release reply automatically confirms the saved change after the window closes @unattended', async ({
  page,
}) => {
  const delivery = lostReleaseReply('verified');
  const calls = await queue(page, {
    droppedReply: delivery,
    destination: 'pc/MRP · Detached test company',
  });
  await openQueue(page);
  await page.getByRole('button', { name: 'Approve and send to pc/MRP' }).click();
  await expect(page.getByText('FAB-001 released and verified in pc/MRP.')).toBeVisible();
  expect(delivery.windowClosed).toBe(true);
  expect(delivery.reads).toBeGreaterThan(0);
  expect(delivery.writes).toBe(1);
  expect(calls.map(({ command }) => command.action)).toEqual(['approve', 'release']);
});

for (const firstRead of ['pending', 'readback_mismatch'] as const) {
  test(`A lost BOM release reply automatically recognizes verification following ${firstRead} @unattended`, async ({
    page,
  }) => {
    const delivery = lostReleaseReply('verified', firstRead);
    const calls = await queue(page, { droppedReply: delivery });
    await openQueue(page);
    await page.getByRole('button', { name: 'Approve and send to pc/MRP' }).click();
    await expect(page.getByText('FAB-001 released and verified in pc/MRP.')).toBeVisible();
    expect(delivery.reads).toBeGreaterThanOrEqual(2);
    expect(delivery.writes).toBe(1);
    expect(calls.map(({ command }) => command.action)).toEqual(['approve', 'release']);
  });
}

for (const state of ['pending', 'readback_mismatch', 'other_revision'] as const) {
  test(`A lost BOM release reply keeps ${state} distinct from verified @unattended`, async ({
    page,
  }) => {
    const delivery = lostReleaseReply(state);
    const calls = await queue(page, {
      droppedReply: delivery,
      destination: 'pc/MRP · Detached test company',
    });
    await openQueue(page);
    await page.getByRole('button', { name: 'Approve and send to pc/MRP' }).click();
    await expect.poll(() => delivery.reads).toBeGreaterThan(0);
    await expect(page.getByRole('button', { name: 'Check release again' })).toBeVisible({
      timeout: 30000,
    });
    await expect(page.getByText('FAB-001 released and verified in pc/MRP.')).toHaveCount(0);
    if (state === 'readback_mismatch')
      await expect(page.getByRole('alert')).toContainText(
        'pc/MRP readback differs from the approved revision.',
      );
    expect(delivery.writes).toBe(1);
    expect(calls.map(({ command }) => command.action)).toEqual(['approve', 'release']);
  });
}

test('Proposed changes reviews exact quantities and reconciles the original release after reopening @unattended', async ({
  page,
}) => {
  const calls = await queue(page);
  await openQueue(page);
  const decide = page.getByRole('button', { name: 'Approve and send to pc/MRP' });
  await expect(decide).toBeVisible();
  const panel = page.getByRole('article', { name: 'Selected proposal' });
  await expect(panel.getByText('Shop Designer')).toBeVisible();
  await expect(panel.getByText('Increase brackets for the new boom')).toBeVisible();
  await expect(panel.getByText('pc/MRP practice copy', { exact: true })).toBeVisible();
  await expect(
    panel.getByRole('table', { name: 'Component changes' }).getByRole('row').last(),
  ).toContainText('5 EA8 EA');
  await expect(
    panel.getByRole('row', { name: /601500SP/ }).getByText('Item 10', { exact: true }),
  ).toBeVisible();
  for (const width of [1280, 800]) {
    await page.setViewportSize({ width, height: 760 });
    await expect(decide).toBeInViewport({ ratio: 0.98 });
    const changes = panel.getByRole('table', { name: 'Component changes' });
    await changes.getByRole('row').last().scrollIntoViewIfNeeded();
    await expect(decide).toBeInViewport({ ratio: 0.98 });
    await expect(changes.getByRole('row').last()).toBeInViewport();
    await panel.getByRole('heading', { name: 'FAB-001', exact: true }).scrollIntoViewIfNeeded();
    await expect(decide).toBeInViewport({ ratio: 0.98 });
    expect(await panel.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1);
    await page.screenshot({ path: test.info().outputPath('proposed-changes-' + width + '.png') });
  }
  await decide.click();
  await expect(page.getByText('Approval saved.', { exact: false })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Check release again' })).toBeVisible();
  expect(calls.map((c) => c.command.action)).toEqual(['approve', 'release']);
  await openQueue(page);
  await expect(page.getByText('No changes awaiting approval.')).toBeVisible();
  await page.getByRole('button', { name: 'Awaiting pc/MRP' }).click();
  await page.getByRole('button', { name: 'Release to pc/MRP' }).click();
  await expect(
    page.getByText('pc/MRP BOM comment 2 differs from the approved revision.'),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Check release again' }).click();
  await expect(page.getByText('FAB-001 released and verified in pc/MRP.')).toBeVisible();
  await expect(page.getByText('No approved changes awaiting pc/MRP.')).toBeVisible();
  expect(calls.map((c) => c.command.action)).toEqual(['approve', 'release', 'release', 'release']);
  expect(new Set(calls.slice(1).map((c) => c.id)).size).toBe(1);
  for (const { command } of calls)
    expect(command).toMatchObject({
      parent_part_number: 'FAB-001',
      source_revision: 'A',
      expected_revision: 3,
      serial_scope: 'SERIAL-354',
      effective_date: '2026-12-01',
    });
});
for (const [code, message] of [
  ['bom_invalid_item_numbers', 'Review the item numbers'],
  ['bom_native_export_unsupported', 'pc/MRP cannot store this saved BOM'],
]) {
  test(`Proposed changes opens a rejected BOM for correction (${code}) @unattended`, async ({
    page,
  }) => {
    const commands = await queue(page, { validationError: code });
    await openQueue(page);
    const panel = page.getByRole('article', { name: 'Selected proposal' });
    await panel.getByRole('button', { name: 'Approve and send to pc/MRP' }).click();
    await expect(panel.getByRole('alert')).toContainText(message);
    await expect(panel.getByRole('button', { name: 'Refresh queue' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Awaiting approval\s*1/ })).toBeVisible();
    await panel.getByRole('button', { name: 'Review BOM in editor' }).click();
    await expect(
      page.getByRole('heading', { name: /Find FAB-001 in Inventory Test engineering parent/ }),
    ).toBeVisible();
    expect(commands.map(({ command }) => command.action)).toEqual(['approve']);
  });
}
test('Proposed changes allows approval alone when there is no pc/MRP destination @unattended', async ({
  page,
}) => {
  const calls = await queue(page, { available: false });
  await openQueue(page);
  await page.getByRole('button', { name: 'Approve revision', exact: true }).click();
  await expect(page.getByText('FAB-001 approved. Find it under Awaiting pc/MRP.')).toBeVisible();
  await page.getByRole('button', { name: 'Awaiting pc/MRP' }).click();
  await expect(page.getByRole('button', { name: 'Release to pc/MRP' })).toBeDisabled();
  expect(calls.map((c) => c.command.action)).toEqual(['approve']);
});
test('Proposed changes identifies the production company and the closed maintenance window @unattended', async ({
  page,
}) => {
  const calls = await queue(page, {
    available: false,
    destination: 'pc/MRP · Engineering qualification company',
    notice:
      'Production Release is closed. An administrator can open a maintenance window for the selected BOM.',
  });
  await openQueue(page);
  const panel = page.getByRole('article', { name: 'Selected proposal' });
  await expect(panel.getByText('pc/MRP · Engineering qualification company')).toBeVisible();
  await expect(panel.getByText('Production Release is closed.', { exact: false })).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Approve and send to pc/MRP' })).toHaveCount(0);
  await panel.getByRole('button', { name: 'Approve revision' }).click();
  await expect(page.getByText('FAB-001 approved. Find it under Awaiting pc/MRP.')).toBeVisible();
  expect(calls.map(({ command }) => command.action)).toEqual(['approve']);
});

test('Queued routine BOM approval shows automatic delivery without asking for a second send @unattended', async ({
  page,
}) => {
  const calls = await queue(page, {
    available: false,
    linkedApproval: true,
    routineDelivery: 'waiting',
    notice:
      'Approved and queued. Companion will send this BOM automatically when pc/MRP is available.',
  });
  await openQueue(page);
  await page.getByRole('button', { name: 'Awaiting pc/MRP' }).click();
  await expect(page.getByText(/Companion will send this BOM automatically/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Release to pc/MRP' })).toHaveCount(0);
  await expect(page.getByText('FAB-001 released and verified in pc/MRP.')).toBeVisible({
    timeout: 25000,
  });
  expect(calls).toHaveLength(0);
});
test('Proposed changes blocks stale sources and has a read-only operator view @unattended', async ({
  page,
}) => {
  const calls = await queue(page, { stale: true });
  await openQueue(page, false);
  await expect(
    page.getByText('Approval and release require BOM release permission.'),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Approve and send to pc/MRP' })).toHaveCount(0);
  await openQueue(page);
  await expect(page.getByText('The source BOM has changed.', { exact: false })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Approve and send to pc/MRP' })).toBeDisabled();
  expect(calls).toEqual([]);
});
test('Proposed changes opens the linked approved revision on its own stage @unattended', async ({
  page,
}) => {
  await queue(page, { linkedApproval: true });
  await openEditor(page);
  await catalog(page, 'FAB-001');
  await page.getByRole('button', { name: 'Review', exact: true }).click();
  await page.getByRole('button', { name: 'Open ECNs', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Awaiting pc/MRP' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(
    page
      .getByRole('article', { name: 'Selected proposal' })
      .getByText('Revision 2', { exact: true }),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Release to pc/MRP' })).toBeVisible();
});
