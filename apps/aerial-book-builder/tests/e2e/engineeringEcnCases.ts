import { expect, test, type Page } from '@playwright/test';
import type {
  EcnQueueItem,
  PartEcn,
  ReadEcnQueue,
  ReviewQueueEntry,
  WorkspaceCommand,
  WorkspaceQuery,
} from '../../src/service/generated/types.gen';
import { fixture, openEditor } from './engineeringBomCases';
import { openServiceWorkflow } from './serviceNavigation';
import './engineeringCorrectionCases';

const context = {
  instance_id: '11111111-1111-4111-8111-111111111111',
  actor_sid: 'S-1-5-21-1-2-3-1001',
};
const reply = (result: unknown) => ({
  status: 200,
  data: { contract: 'companion-v1', context, result },
});
const lost = { status: 503, data: { error: 'unavailable' } };
const partId = 'eeeeeeee-1111-4111-8111-111111111111';
const bomId = 'eeeeeeee-2222-4222-8222-222222222222';
const operation = 'eeeeeeee-3333-4333-8333-333333333333';
const anotherId = 'eeeeeeee-4444-4444-8444-444444444444';
const when = '2026-12-09T18:10:00Z';
const digest = 'c'.repeat(64);

async function correction(page: Page, scenario: 'overlap' | 'occupied' | 'uncertain') {
  const taken = scenario === 'occupied';
  const number = taken ? 'FAB-001' : '00045';
  const commands: WorkspaceCommand['command'][] = [];
  const oldFields = {
    description: 'Plate',
    location: 'S1',
    part_kind: 'P' as const,
    unit: 'EA',
    part_type: 'FAB',
  };
  const official = { ...oldFields, location: 'E4' };
  const warning = 'Review location. The new preliminary keeps the current value.';
  let draft: PartEcn = {
    part_number: number,
    mode: taken ? 'create' : 'edit',
    source_fingerprint: digest,
    status: 'approved',
    proposal_id: partId,
    revision: 3,
    reason: 'Shop change',
    actor_name: 'Designer',
    submitted_by: 'Engineer',
    submitted_at: when,
    saved_at: when,
    approved_by: 'Reviewer',
    before: taken ? null : oldFields,
    proposed: { ...oldFields, description: 'Plate for the new mount', location: 'W3' },
    operation_id: operation,
    release_outcome: scenario === 'uncertain' ? 'not_confirmed' : 'conflict',
  };
  const original = draft;
  await fixture(page, 3, undefined, (path, body) => {
    if (path.endsWith('/workspace')) {
      const { query: q } = JSON.parse(body) as WorkspaceQuery;
      if (q.action === 'ecn_queue') {
        const row: EcnQueueItem = {
          part_number: number,
          kind: 'part',
          source_revision: '',
          proposal_id: partId,
          revision: 3,
          revision_label: '3',
          description: draft.proposed.description,
          reason: 'Shop change',
          submitted_by: 'Engineer',
          submitted_at: when,
          status: 'approved',
        };
        const rows = q.stage === 'approved' && draft.status === 'approved' ? [row] : [];
        return reply({
          action: q.action,
          rows,
          total: rows.length,
          submitted_count: 0,
          approved_count: draft.status === 'approved' ? 1 : 0,
          verified_count: 0,
        });
      }
      if (q.action === 'part_detail') {
        if (taken && q.part_number === number && draft.part_number !== number) {
          return reply({
            action: q.action,
            part_number: number,
            current: official,
            source_fingerprint: digest,
            draft: { ...original, status: 'returned' },
          });
        }
        expect(q.part_number).toBe(draft.part_number);
        if (draft.status === 'approved') expect(q.proposal_id).toBe(partId);
        return reply({
          action: q.action,
          part_number: draft.part_number,
          draft,
          current: taken && draft.status === 'preliminary' ? null : official,
          source_fingerprint: digest,
          release_available: true,
          release_target: 'UTEM-Practice',
        });
      }
    }
    if (!path.endsWith('/command')) return;
    const { command } = JSON.parse(body) as WorkspaceCommand;
    commands.push(command);
    if (command.action !== 'return_part') return;
    expect(command).toEqual({
      action: 'return_part',
      part_number: number,
      proposal_id: partId,
      expected_revision: 3,
      reason: 'Recheck the drawing',
      source_fingerprint: digest,
      ...(taken ? { replacement_part_number: '00049' } : {}),
    });
    draft = {
      ...draft,
      part_number: command.replacement_part_number ?? number,
      status: 'preliminary',
      proposal_id: anotherId,
      revision: taken ? 1 : 4,
      operation_id: null,
      release_outcome: null,
      reason: command.reason,
      proposed: { ...draft.proposed, location: taken ? 'W3' : official.location },
    };
    return reply({
      action: command.action,
      parents: [draft.part_number],
      revision: draft.revision,
      proposal_id: draft.proposal_id,
      status: 'preliminary',
      warnings: taken ? [] : [warning],
    });
  });
  await openEditor(page);
  await openServiceWorkflow(page, 'ECNs');
  await page.getByRole('button', { name: /^Awaiting pc\/MRP/ }).click();
  return { commands, warning };
}

for (const scenario of ['overlap', 'occupied', 'uncertain'] as const) {
  test(`Returning a part ECN for correction (${scenario}) respects the release outcome @unattended`, async ({
    page,
  }) => {
    const { commands, warning } = await correction(page, scenario);
    const detail = page.getByRole('article', { name: 'Selected proposal' });
    if (scenario === 'uncertain') {
      await expect(detail.getByRole('button', { name: 'Return for correction' })).toBeDisabled();
      await expect(detail.getByText(/pc\/MRP may already have applied/)).toBeVisible();
      await expect(detail.getByLabel('Reason for returning')).toHaveCount(0);
      expect(commands).toHaveLength(0);
      return;
    }
    await detail.getByText('Return for correction', { exact: true }).click();
    const submit = detail.getByRole('button', { name: 'Return to preliminary' });
    await expect(submit).toBeDisabled();
    await detail.getByLabel('Reason for returning').fill('Recheck the drawing');
    const taken = scenario === 'occupied';
    if (taken) {
      const newNumber = detail.getByLabel(/Enter a new part number/);
      await newNumber.fill('FAB-001');
      await expect(submit).toBeDisabled();
      await newNumber.fill('00049');
    }
    await submit.click();
    const form = page.getByRole('dialog', { name: taken ? '00049' : '00045' });
    await expect(form.getByText('Returned for correction')).toBeVisible();
    await expect(form.getByLabel('Description')).toHaveValue('Plate for the new mount');
    await expect(form.getByLabel('Location')).toHaveValue(taken ? 'W3' : 'E4');
    if (!taken) await expect(form.getByText(warning)).toBeVisible();
    await expect(form.getByLabel('Reason for change', { exact: false })).toHaveValue(
      'Recheck the drawing',
    );
    if (taken) {
      await form.getByRole('button', { name: 'Close part', exact: true }).click();
      await page.getByRole('searchbox', { name: 'Search inventory' }).fill('FAB-001');
      await page
        .getByRole('option', { name: /FAB-001/ })
        .first()
        .click();
      const occupied = page.getByRole('dialog', { name: 'FAB-001' });
      await expect(occupied.getByLabel('Description')).toHaveValue('Plate');
      await expect(occupied.getByLabel('Stock unit')).toHaveValue('EA');
      await expect(occupied.getByLabel('Reason for change', { exact: false })).toHaveValue('');
    }
    expect(commands).toHaveLength(1);
  });
}
type Scenario = 'verified' | 'other_operation' | 'other_proposal';

async function ecnService(
  page: Page,
  scenario: Scenario,
  live?: 'approve' | 'stale' | 'lost' | 'paged' | 'decline' | 'recheck',
) {
  let sequence = 1;
  let earlierDeclined = live === 'recheck';
  let reviewedSequence = 0;
  let queueResponse: Promise<boolean> | undefined;
  const declined = new Map<string, string>();
  let paused = false;
  const commands: WorkspaceCommand['command'][] = [];
  const queries: ReadEcnQueue[] = [];
  let writes = 0,
    confirmationReads = 0;
  const fields = {
    description: 'Heavy plate',
    unit: 'EA',
    part_kind: 'P' as const,
    location: 'S1',
    part_type: 'FAB',
  };
  let draft: PartEcn = {
    part_number: '00045',
    mode: 'edit',
    source_part_number: '00045',
    source_fingerprint: digest,
    status: 'submitted',
    proposal_id: partId,
    reason: 'Move plates to welding',
    revision: 3,
    actor_name: 'Engineer',
    saved_at: when,
    submitted_at: when,
    submitted_by: 'Engineer',
    proposed: { ...fields, location: 'W3', unit: 'FT', part_kind: 'A' },
    before: fields,
  };
  const bom: EcnQueueItem = {
    kind: 'bom',
    part_number: 'FAB-001',
    source_revision: 'B',
    revision: 4,
    revision_label: '1.4',
    status: 'submitted',
    proposal_id: bomId,
    description: 'Fixture mount BOM',
    effective_date: '2026-12-09',
    serial_scope: '',
    reason: 'Shop instruction',
    submitted_at: when,
    submitted_by: 'Shop engineer',
  };
  const historic: EcnQueueItem = {
    ...bom,
    revision: 2,
    proposal_id: 'eeeeeeee-5555-4555-8555-555555555555',
    revision_label: '1',
    status: 'verified',
    reason: 'Earlier mount release',
    verified_at: when,
  };
  await fixture(page, 3, undefined, async (path, body) => {
    if (path.endsWith('/workspace')) {
      const { query: q } = JSON.parse(body) as WorkspaceQuery;
      if (q.action === 'ecn_activity' && paused) return lost;
      if (q.action === 'ecn_activity')
        return reply({ action: q.action, activity: String(sequence).padStart(64, '0') });
      if (q.action === 'ecn_queue') {
        queries.push(q);
        if (queueResponse && !(await queueResponse)) return lost;
        const part: EcnQueueItem = {
          kind: 'part',
          part_number: draft.part_number,
          source_revision: '',
          revision: draft.revision,
          revision_label: String(draft.revision),
          proposal_id: partId,
          status:
            draft.status === 'approved' || draft.status === 'verified' ? draft.status : 'submitted',
          description: fields.description,
          reason: draft.reason,
          submitted_at: when,
          submitted_by: 'Engineer',
          verified_at: draft.verified_at,
        };
        if (live === 'paged') {
          if (q.offset === 80) sequence = 2;
          const others = Array.from({ length: 81 }, (_, i) => ({
            ...part,
            part_number: 'TEST-' + (1000 + i),
            proposal_id: 'dddddddd-1111-4111-8111-' + String(i + 1).padStart(12, '0'),
          }));
          const all = sequence === 1 ? [part, ...others] : others;
          const start = q.offset ?? 0;
          return reply({
            action: q.action,
            total: all.length,
            supports_batch: true,
            activity: String(sequence).padStart(64, '0'),
            rows: all.slice(start, start + (q.limit ?? 80)),
            submitted_count: all.length,
            approved_count: sequence - 1,
            verified_count: 0,
          });
        }
        const all = [part, bom, historic]
          .map(
            (item): EcnQueueItem =>
              declined.has(item.proposal_id)
                ? {
                    ...item,
                    status: 'declined',
                    declined_by: 'Alex Reviewer',
                    declined_at: when,
                    decline_reason: declined.get(item.proposal_id),
                  }
                : item,
          )
          .filter((r) => q.kind === 'all' || !q.kind || r.kind === q.kind);
        const matches = all.filter((r) => r.status === q.stage);
        return reply({
          action: q.action,
          total: matches.length,
          ...(live && { supports_batch: true, activity: String(sequence).padStart(64, '0') }),
          rows: matches,
          ...(live === 'decline' && {
            supports_decline: true,
            declined_count: all.filter((r) => r.status === 'declined').length,
          }),
          submitted_count: all.filter((r) => r.status === 'submitted').length,
          approved_count: all.filter((r) => r.status === 'approved').length,
          verified_count: all.filter((r) => r.status === 'verified').length,
        });
      }
      if (q.action === 'review_detail') {
        reviewedSequence = sequence;
        const entry: ReviewQueueEntry = {
          parent_part_number: bom.part_number,
          source_revision: bom.source_revision,
          revision: bom.revision,
          revision_label: bom.revision_label,
          description: bom.description,
          source_fingerprint: digest,
          status: 'submitted',
          submission_id: bomId,
          reason: bom.reason,
          submitted_by: bom.submitted_by,
          submitted_at: when,
          effective_date: '2026-12-09',
          serial_scope: '',
          release_due: true,
        };
        return reply({
          action: q.action,
          entry,
          baseline_label: 'Released BOM',
          line_count: 1,
          before_description: bom.description,
          before_part_kind: 'P',
          after_part_kind: 'A',
          before_part_type: 'FAB',
          after_part_type: 'CNC Plasma',
          after_description: bom.description,
          source_changed: false,
          direct_release_available: !earlierDeclined,
          ...(earlierDeclined && {
            decline_reviews: [
              {
                revision: 3,
                submission_id: anotherId,
                reason: 'Keep the original hardware',
              },
              { revision: 2, submission_id: historic.proposal_id, reason: 'Check the hole pitch' },
            ],
          }),
          comparison: { action: 'compare', rows: [], before_comment: '', after_comment: '' },
        });
      }
      if (q.action === 'part_detail') {
        expect(q.part_number).toBe(draft.part_number);
        expect(q.proposal_id).toBe(partId);
        let found = draft;
        if (writes && draft.status !== 'verified') {
          confirmationReads++;
          if (confirmationReads === 1) return lost;
          if (confirmationReads === 2)
            found = { ...draft, operation_id: operation, release_outcome: 'queued' };
          if (confirmationReads >= 3) {
            found = {
              ...draft,
              operation_id: scenario === 'other_operation' ? anotherId : operation,
              proposal_id: scenario === 'other_proposal' ? anotherId : partId,
              status: 'verified',
              release_outcome: 'verified',
              verified_at: when,
            };
            if (scenario === 'verified') draft = found;
          }
        }
        return reply({
          action: q.action,
          part_number: '00045',
          source_fingerprint: digest,
          draft: found,
          current: fields,
          release_available: true,
          release_target: 'UTEM-Practice',
        });
      }
    }
    if (!path.endsWith('/command')) return;
    const { command: c } = JSON.parse(body) as WorkspaceCommand;
    commands.push(c);
    if (earlierDeclined && c.action === 'approve') {
      bom.status = 'approved';
      sequence++;
      return reply({
        action: 'approve',
        status: 'approved',
        revision: bom.revision,
        parents: [bom.part_number],
      });
    }
    if (c.action === 'decline_bom' || c.action === 'decline_part') {
      const id = c.action === 'decline_bom' ? c.submission_id : c.proposal_id;
      declined.set(id, c.reason);
      sequence++;
      return reply({
        action: c.action,
        parents: [c.action === 'decline_bom' ? c.parent_part_number : c.part_number],
        revision: c.expected_revision,
        proposal_id: id,
        status: 'declined',
      });
    }
    if (c.action === 'approve_ecns') {
      if (live === 'lost') return lost;
      draft = { ...draft, status: 'approved' };
      sequence++;
      if (live === 'stale') return { status: 409, data: { error: 'invalid_bom_transition' } };
      bom.status = 'approved';
      return reply({
        action: c.action,
        parents: ['00045', 'FAB-001'],
        status: 'approved',
        approval_ids: [partId, bomId],
        queued_boms: ['FAB-001'],
      });
    }
    expect(c).toMatchObject({
      part_number: draft.part_number,
      proposal_id: partId,
      expected_revision: 3,
      reason: draft.reason,
    });
    if (c.action === 'approve_part') {
      draft = { ...draft, status: 'approved', approved_by: 'Release operator' };
      return reply({
        action: c.action,
        parents: [draft.part_number],
        revision: 3,
        proposal_id: partId,
        status: 'approved',
      });
    }
    if (c.action === 'release_part') {
      writes++;
      return lost;
    }
  });
  await openEditor(page);
  await openServiceWorkflow(page, 'ECNs');
  return {
    commands,
    queries,
    reads: () => confirmationReads,
    pauseUpdates: (pause: boolean) => {
      paused = pause;
    },
    declineEarlier: () => {
      earlierDeclined = true;
      sequence++;
    },
    unrelatedActivity: () => ++sequence,
    reviewedSequence: () => reviewedSequence,
    delayQueue: () => {
      let release!: (ok: boolean) => void;
      queueResponse = new Promise<boolean>((resolve) => {
        release = resolve;
      });
      return (ok: boolean) => {
        queueResponse = undefined;
        release(ok);
      };
    },
    elsewhere: () => {
      draft = { ...draft, status: 'approved' };
      sequence++;
    },
  };
}

test('ECN waiting shows role and age then opens the blocking proposal without submitting the parent @unattended', async ({
  page,
}) => {
  const commands: string[] = [];
  const orders: string[] = [];
  const part: EcnQueueItem = {
    kind: 'part',
    status: 'submitted',
    part_number: 'PUMP-SEAL',
    description: 'Rubber seal',
    proposal_id: partId,
    revision: 1,
    revision_label: '1',
    source_revision: '',
    submitted_at: when,
    submitted_by: 'Designer',
    reason: 'Create seal',
    waiting_since: when,
    next_role: 'Engineering approver',
  };
  const bom: EcnQueueItem = {
    ...part,
    part_number: 'PUMP',
    kind: 'bom',
    status: 'preliminary',
    proposal_id: '',
    description: 'Pump group',
    submitted_at: '',
    submitted_by: '',
    waiting_since: '2026-12-08T18:10:00Z',
    dependencies: [
      {
        kind: 'part',
        part_number: part.part_number,
        proposal_id: partId,
        requirement: 'approval',
        status: 'submitted',
      },
    ],
  };
  await fixture(page, 3, undefined, (path, body) => {
    if (path.endsWith('/command')) commands.push(body);
    if (!path.endsWith('/workspace')) return;
    const { query: q } = JSON.parse(body) as WorkspaceQuery;
    if (q.action === 'ecn_queue') {
      orders.push(q.order ?? '');
      expect(q.include_dependencies).toBe(true);
      const rows = q.kind === 'part' ? [part] : q.order === 'oldest' ? [bom, part] : [part, bom];
      return reply({
        action: q.action,
        rows,
        total: rows.length,
        observed_at: '2026-12-12T18:10:00Z',
        waiting_count: rows.length - 1,
        submitted_count: 1,
        approved_count: 0,
        verified_count: 0,
      });
    }
    if (q.action === 'part_detail') {
      expect(q.proposal_id).toBe(partId);
      return reply({
        action: q.action,
        part_number: q.part_number,
        draft: { ...part, mode: 'create', proposed: { description: 'Rubber seal', unit: 'EA' } },
      });
    }
  });
  await openEditor(page);
  await openServiceWorkflow(page, 'ECNs');
  const list = page.getByLabel('Proposals', { exact: true });
  await expect(list.getByRole('button').first()).toContainText(
    '3 days · Next · Engineering approver',
  );
  await page.getByRole('combobox', { name: 'ECN queue order' }).selectOption('oldest');
  await expect(list.getByRole('button').first()).toContainText('Waiting on PUMP-SEAL');
  const selection = page.getByRole('article', { name: 'Selected proposal' });
  await expect(selection.getByRole('button', { name: /Approve|Send to/ })).toHaveCount(0);
  await selection.getByRole('button', { name: 'Open part PUMP-SEAL' }).click();
  await expect(selection.getByRole('heading', { name: 'PUMP-SEAL' })).toBeVisible();
  await expect(selection.getByText('Create seal')).toBeVisible();
  expect(orders).toContain('actionable');
  expect(orders).toContain('oldest');
  expect(commands).toEqual([]);
});

test('ECN waiting opens the approved child BOM for release without touching its blocked parent @unattended', async ({
  page,
}) => {
  const commands: string[] = [];
  const target = { parent_part_number: 'JOINT', source_revision: '', revision: 2 };
  const child: EcnQueueItem = {
    kind: 'bom',
    part_number: 'JOINT',
    status: 'approved',
    source_revision: '',
    revision: 2,
    revision_label: '0.2',
    description: 'Mounting joint',
    proposal_id: bomId,
    reason: 'Fit the new joint',
    submitted_at: when,
    submitted_by: 'Designer',
    waiting_since: when,
    next_role: 'Release operator',
  };
  const parent: EcnQueueItem = {
    ...child,
    part_number: 'PUMP',
    description: 'Pump group',
    status: 'preliminary',
    proposal_id: '',
    reason: '',
    submitted_by: '',
    submitted_at: '',
    dependencies: [
      {
        part_number: child.part_number,
        kind: 'bom',
        status: 'approved',
        proposal_id: bomId,
        requirement: 'approval',
        bom_target: target,
      },
    ],
  };
  await fixture(page, 3, undefined, (path, body) => {
    if (path.endsWith('/command')) commands.push(body);
    if (!path.endsWith('/workspace')) return;
    const { query: q } = JSON.parse(body) as WorkspaceQuery;
    if (q.action === 'ecn_queue') {
      const waiting = q.stage !== 'approved';
      const rows = waiting
        ? [parent]
        : [
            {
              ...child,
              source_revision: 'OLD',
              proposal_id: anotherId,
              description: 'Other revision',
            },
            child,
          ];
      return reply({
        action: q.action,
        rows,
        total: rows.length,
        observed_at: '2026-12-12T18:10:00Z',
        waiting_count: waiting ? 1 : 0,
        submitted_count: 0,
        approved_count: 2,
        verified_count: 0,
      });
    }
    if (q.action === 'review_detail') {
      expect(q).toMatchObject(target);
      return reply({
        action: q.action,
        entry: {
          ...child,
          ...target,
          source_fingerprint: digest,
          submission_id: bomId,
          effective_date: '2026-12-09',
          release_due: true,
          serial_scope: '',
        },
        baseline_label: 'Original',
        line_count: 1,
        before_description: child.description,
        after_description: child.description,
        source_changed: false,
        direct_release_available: false,
        comparison: { action: 'compare', rows: [], before_comment: '', after_comment: '' },
      });
    }
  });
  await openEditor(page);
  await openServiceWorkflow(page, 'ECNs');
  const list = page.getByLabel('Proposals', { exact: true });
  const selection = page.getByRole('article', { name: 'Selected proposal' });
  await expect(list).toContainText('3 days · Next · Release operator');
  await expect(selection).toContainText('Approved · awaiting release');
  await selection.getByRole('button', { name: 'Open BOM JOINT' }).click();
  await expect(page.getByRole('button', { name: /Awaiting pc\/MRP/ })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(page.getByRole('combobox', { name: 'ECN record type' })).toHaveValue('bom');
  await expect(list.getByRole('button', { name: /Mounting joint/ })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(selection.getByRole('heading', { name: 'JOINT', exact: true })).toBeVisible();
  await expect(selection).toContainText('Fit the new joint');
  expect(commands).toEqual([]);
});

test('Released ECN keeps verification separate from the first matching plan and never offers another send @unattended', async ({
  page,
}) => {
  let captured = false;
  const commands: string[] = [];
  const item: EcnQueueItem = {
    kind: 'bom',
    part_number: 'FRAME',
    revision: 3,
    revision_label: '2',
    source_revision: 'A',
    proposal_id: bomId,
    status: 'verified',
    description: 'Frame assembly',
    reason: 'Adjust braces',
    submitted_by: 'Engineer',
    submitted_at: '2026-12-08T09:00:00Z',
    verified_at: '2026-12-09T10:00:00Z',
  };
  const plan = {
    generation_id: 'b'.repeat(64),
    capture_id: 'a'.repeat(32),
    captured_at: '2026-12-09T10:30:00Z',
    observed_at: '2026-12-09T10:34:00Z',
    policy_revision: '14',
    cursor: '202',
    planning_as_of: '2026-12-09',
    current_selection: true,
  };
  await fixture(page, 3, undefined, (path, body) => {
    if (path.endsWith('/command')) commands.push(body);
    if (!path.endsWith('/workspace')) return;
    const { query } = JSON.parse(body) as WorkspaceQuery;
    if (query.action === 'ecn_queue') {
      const rows =
        query.stage === 'verified' ? [{ ...item, planning_capture: captured ? plan : null }] : [];
      return reply({
        action: query.action,
        rows,
        total: rows.length,
        submitted_count: 0,
        approved_count: 0,
        verified_count: 1,
      });
    }
  });
  await openEditor(page);
  await openServiceWorkflow(page, 'ECNs');
  await page.getByRole('button', { name: /^Released/ }).click();
  const detail = page.getByRole('article', { name: 'Selected proposal' });
  await expect(detail.getByText('Verified in pc/MRP', { exact: true })).toBeVisible();
  await expect(detail.getByText(/No matching planning capture/)).toBeVisible();
  await expect(detail.getByRole('button', { name: /send|approve/i })).toHaveCount(0);
  captured = true;
  await page.getByRole('button', { name: 'Refresh queue' }).click();
  const proof = detail.getByRole('region', { name: 'Planning visibility' });
  await expect(proof.locator('time')).toHaveAttribute('datetime', plan.captured_at);
  await proof.getByText('First plan · 2026-12-09 · policy 14').click();
  await expect(proof.getByText(plan.generation_id)).toBeVisible();
  await expect(proof.getByText(plan.capture_id)).toBeVisible();
  await expect(detail.getByRole('button', { name: /send|approve/i })).toHaveCount(0);
  expect(commands).toEqual([]);
});

test('Shared ECNs filter parts and BOMs and show released revisions @unattended', async ({
  page,
}) => {
  const { queries, commands } = await ecnService(page, 'verified');
  const type = page.getByRole('combobox', { name: 'ECN record type' });
  const queue = page.getByLabel('Proposals', { exact: true });
  await expect(queue.getByRole('button')).toHaveCount(2);
  const detail = page.getByRole('article', { name: 'Selected proposal' });
  await expect(detail.getByRole('row', { name: 'Location S1 W3' })).toBeVisible();
  await expect(detail.getByRole('row', { name: 'pc/MRP class Part Assembly' })).toBeVisible();
  await expect(detail.getByRole('row', { name: 'Stock unit EA FT' })).toBeVisible();
  await expect(
    detail
      .getByRole('note')
      .filter({ hasText: /Existing stock balances and transaction quantities/ }),
  ).toBeVisible();
  await expect(detail.getByText('Copied from')).toHaveCount(0);
  await type.selectOption('bom');
  await expect(queue.getByRole('button')).toHaveCount(1);
  await expect(detail.getByRole('button', { name: 'Open BOM' })).toBeVisible();
  await expect(detail.getByText('Shop instruction')).toBeVisible();
  await expect(detail.getByRole('row', { name: 'pc/MRP class Part Assembly' })).toBeVisible();
  await expect(detail.getByRole('row', { name: 'Part type FAB CNC Plasma' })).toBeVisible();
  await expect(detail.getByRole('note').filter({ hasText: /Material planning/ })).toBeVisible();
  await page.getByRole('button', { name: /^Released/ }).click();
  await expect(detail.getByText('Earlier mount release')).toBeVisible();
  await expect(detail.getByRole('button', { name: /approve|send/i })).toHaveCount(0);
  await type.selectOption('part');
  await expect(page.getByText('No released ECNs.')).toBeVisible();
  expect(queries.map((q) => [q.kind, q.stage])).toEqual(
    expect.arrayContaining([
      ['all', 'submitted'],
      ['bom', 'submitted'],
      ['bom', 'verified'],
      ['part', 'verified'],
    ]),
  );
  expect(commands).toEqual([]);
});

for (const scenario of ['verified', 'other_operation', 'other_proposal'] as const) {
  test(`Part ECN reconciles a dropped release reply (${scenario}) with one native send @unattended`, async ({
    page,
  }) => {
    const { commands, reads } = await ecnService(page, scenario);
    const type = page.getByRole('combobox', { name: 'ECN record type' });
    await type.selectOption('part');
    await page.getByRole('button', { name: 'Approve and send to pc/MRP' }).click();
    await expect(page.getByText('Checking pc/MRP release confirmation…')).toBeVisible();
    await expect(type).toBeDisabled();
    if (scenario === 'verified') {
      await expect(page.getByText('Part ECN released and verified in pc/MRP.')).toBeVisible();
      await page.getByRole('button', { name: /^Released/ }).click();
      await expect(
        page.getByRole('article').getByText('Verified in pc/MRP', { exact: true }),
      ).toBeVisible();
      await expect(page.getByRole('article').getByRole('status')).toContainText(
        'No matching planning capture has been confirmed yet',
      );
      await expect(
        page.getByRole('article').getByRole('button', { name: /approve|send/i }),
      ).toHaveCount(0);
    } else {
      await expect(
        page.getByText('The confirmation did not match this ECN. Refresh the queue.'),
      ).toBeVisible();
      await expect(page.getByText('Part ECN released and verified in pc/MRP.')).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Approve and send to pc/MRP' })).toHaveCount(0);
    }
    expect(reads()).toBe(3);
    expect(commands.map((c) => c.action)).toEqual(['approve_part', 'release_part']);
  });
}

test('Live ECNs drop a decision made elsewhere without switching the open approval @unattended', async ({
  page,
}) => {
  const { commands, elsewhere } = await ecnService(page, 'verified', 'approve');
  const select = page.getByRole('checkbox', { name: /Select part 00045/ });
  await select.check();
  await expect(page.getByRole('article').getByText('Move plates to welding')).toBeVisible();
  await expect(page.getByRole('button', { name: /Decline ECN|^Declined/ })).toHaveCount(0);
  elsewhere();
  await expect(select).toHaveCount(0, { timeout: 10000 });
  await expect(page.getByText(/no longer awaiting approval/)).toBeVisible();
  await expect(page.getByRole('article')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Review selected/ })).toBeDisabled();
  await expect(page.getByRole('checkbox', { name: /Select BOM FAB-001/ })).toBeVisible();
  expect(commands).toEqual([]);
});

for (const outcome of ['approve', 'stale', 'lost'] as const) {
  test(`ECN batch reviews the exact selected changes and handles ${outcome} @unattended`, async ({
    page,
  }) => {
    const { commands } = await ecnService(page, 'verified', outcome);
    await page.getByRole('button', { name: 'Select loaded' }).click();
    const open = page.getByRole('button', { name: 'Review selected (2)' });
    await open.click();
    const dialog = page.getByRole('dialog', { name: 'Review selected ECNs' });
    await expect(dialog.getByText('Move plates to welding')).toBeVisible();
    await expect(dialog.getByText('Shop instruction')).toBeVisible();
    await expect(dialog.getByText(/automatic delivery/)).toBeVisible();
    await dialog.getByText('Show proposed changes').first().click();
    await expect(dialog.getByText(/stock unit changes how/)).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    expect(commands).toEqual([]);
    await open.click();
    const confirm = dialog.getByRole('button', { name: 'Approve 2 ECNs' });
    await expect(confirm).toBeEnabled();
    if (outcome === 'approve')
      await page.screenshot({ path: test.info().outputPath('ecn-batch.png') });
    await confirm.click();
    if (outcome === 'approve') {
      await expect(
        page.getByText('Approved 2 ECNs. Requested automatic delivery for FAB-001.'),
      ).toBeVisible();
      await expect(page.getByText('No changes awaiting approval.')).toBeVisible();
    } else if (outcome === 'stale') {
      await expect(page.getByText(/No ECNs were approved by this request/)).toBeVisible();
      await expect(page.getByRole('checkbox', { name: /Select part 00045/ })).toHaveCount(0);
    } else {
      await expect(page.getByText(/Approval could not be confirmed/)).toBeVisible();
    }
    expect(commands).toHaveLength(1);
    expect(commands[0]).toMatchObject({
      action: 'approve_ecns',
      approvals: [
        { action: 'approve_part', part_number: '00045', proposal_id: partId, expected_revision: 3 },
        {
          action: 'approve',
          parent_part_number: 'FAB-001',
          source_revision: 'B',
          expected_revision: 4,
          submission_id: bomId,
          effective_date: '2026-12-09',
          source_fingerprint: digest,
        },
      ],
    });
  });
}

test('Live ECNs block stale decisions and restore review when the queue reconnects @unattended', async ({
  page,
}) => {
  const { commands, pauseUpdates } = await ecnService(page, 'verified', 'approve');
  const select = page.getByRole('checkbox', { name: /Select part 00045/ });
  await select.check();
  const open = page.getByRole('button', { name: 'Review selected (1)' });
  await open.click();
  const dialog = page.getByRole('dialog', { name: 'Review selected ECNs' });
  await expect(dialog.getByRole('button', { name: 'Approve 1 ECN' })).toBeEnabled();
  pauseUpdates(true);
  await expect(page.getByText(/Live updates paused/)).toBeVisible();
  await expect(dialog).toHaveCount(0);
  await expect(open).toBeDisabled();
  pauseUpdates(false);
  await expect(open).toBeEnabled();
  await page.getByRole('combobox', { name: 'ECN record type' }).selectOption('bom');
  await expect(page.getByRole('button', { name: 'Review selected (0)' })).toBeDisabled();
  expect(commands).toEqual([]);
});

test('Live ECNs replace the loaded prefix if another reviewer acts between pages @unattended', async ({
  page,
}) => {
  const { queries, commands } = await ecnService(page, 'verified', 'paged');
  const selected = page.getByRole('checkbox', { name: /Select part 00045/ });
  await selected.check();
  await page.getByRole('checkbox', { name: /Select part TEST-1078/ }).scrollIntoViewIfNeeded();
  await expect(page.getByRole('checkbox', { name: /Select part TEST-1080/ })).toHaveCount(1);
  await expect(selected).toHaveCount(0);
  await expect(page.getByRole('checkbox', { name: /Select part TEST/ })).toHaveCount(81);
  await expect(page.getByRole('button', { name: 'Review selected (0)' })).toBeDisabled();
  expect(queries.map((q) => q.offset)).toEqual(expect.arrayContaining([0, 80]));
  expect(commands).toEqual([]);
});

test('Decline ECNs closes only the reviewed revision and keeps the decision history @unattended', async ({
  page,
}) => {
  const { commands } = await ecnService(page, 'verified', 'decline');
  const selection = page.getByRole('article', { name: 'Selected proposal' });
  const decline = selection.getByRole('button', { name: 'Decline ECN' });
  await decline.click({ timeout: 10000 });
  const dialog = page.getByRole('dialog', { name: 'Decline ECN' });
  const confirm = dialog.getByRole('button', { name: 'Confirm decline' });
  const reason = dialog.getByLabel('Reason for declining');
  await reason.fill('   ');
  await expect(confirm).toBeDisabled();
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(dialog).toBeHidden();
  expect(commands).toEqual([]);
  await decline.click();
  await reason.fill('  Keep the existing stock unit  ');
  await page.screenshot({ path: test.info().outputPath('decline-ecn.png') });
  await confirm.click();
  await expect(page.getByText(/00045 declined/)).toBeVisible();
  await expect(page.getByRole('checkbox', { name: /Select part 00045/ })).toHaveCount(0);
  await page.getByRole('button', { name: /FAB-001.*Fixture mount BOM/ }).click();
  await decline.click();
  await reason.fill('Keep the approved mount');
  await confirm.click();
  await expect(page.getByText(/No changes awaiting approval/)).toBeVisible();
  expect(commands).toEqual([
    {
      action: 'decline_part',
      part_number: '00045',
      proposal_id: partId,
      expected_revision: 3,
      reason: 'Keep the existing stock unit',
    },
    {
      action: 'decline_bom',
      parent_part_number: 'FAB-001',
      source_revision: 'B',
      submission_id: bomId,
      expected_revision: 4,
      source_fingerprint: digest,
      reason: 'Keep the approved mount',
    },
  ]);
  await page.getByRole('button', { name: 'Declined 2' }).click();
  await expect(selection.getByText('Alex Reviewer')).toBeVisible();
  await expect(selection.getByText('Keep the existing stock unit')).toBeVisible();
  await expect(selection.getByText('Move plates to welding')).toBeVisible();
  await page.getByRole('button', { name: /FAB-001.*Fixture mount BOM/ }).click();
  await expect(selection.getByText('Keep the approved mount')).toBeVisible();
  await expect(selection.getByText('Shop instruction')).toBeVisible();
  await expect(selection.getByRole('button')).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath('declined-history.png') });
  await page.getByRole('button', { name: /Released 1/ }).click();
  await expect(selection.getByText('Earlier mount release')).toBeVisible();
});

test('Live ECNs show a new decline on the selected BOM without changing the selection @unattended', async ({
  page,
}) => {
  const { commands, declineEarlier, delayQueue, queries } = await ecnService(
    page,
    'verified',
    'approve',
  );
  await page.getByRole('button', { name: /FAB-001.*Fixture mount BOM/ }).click();
  const article = page.getByRole('article', { name: 'Selected proposal' });
  await expect(article.getByRole('button', { name: /^Approve/ })).toBeEnabled();
  const reason = article.getByText('Keep the original hardware');
  await expect(reason).toHaveCount(0);
  const before = queries.length;
  const resume = delayQueue();
  declineEarlier();
  try {
    await expect.poll(() => queries.length, { timeout: 10000 }).toBeGreaterThan(before);
    await expect(article).toHaveAttribute('inert', '', { timeout: 3000 });
  } finally {
    resume(true);
  }
  await expect(reason).toBeVisible({ timeout: 10000 });
  await expect(article).not.toHaveAttribute('inert');
  await expect(article.getByRole('button', { name: 'Approve revision' })).toBeDisabled();
  expect(commands).toEqual([]);
});

test('Live ECNs hold an open batch while the replacement queue is delayed or fails @unattended', async ({
  page,
}) => {
  const { commands, declineEarlier, delayQueue, queries, pauseUpdates } = await ecnService(
    page,
    'verified',
    'approve',
  );
  await page.getByRole('button', { name: 'Select loaded' }).click();
  const open = page.getByRole('button', { name: 'Review selected (2)' });
  await open.click();
  const dialog = page.getByRole('dialog', { name: 'Review selected ECNs' });
  const approve = dialog.getByRole('button', { name: 'Approve 2 ECNs' });
  await expect(approve).toBeEnabled();
  const before = queries.length;
  const resume = delayQueue();
  declineEarlier();
  try {
    await expect.poll(() => queries.length, { timeout: 10000 }).toBeGreaterThan(before);
    await expect(approve).toBeDisabled({ timeout: 3000 });
  } finally {
    pauseUpdates(true);
    resume(false);
  }
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText(/Live updates paused/)).toBeVisible();
  await expect(open).toBeDisabled();
  pauseUpdates(false);
  await expect(open).toBeEnabled();
  await open.click();
  await expect(dialog.getByText(/Open the individual ECN/)).toBeVisible();
  await expect(approve).toBeDisabled();
  expect(commands).toEqual([]);
});

test('Live ECNs keep a stale list blocked when a filter leaves the same queue on screen @unattended', async ({
  page,
}) => {
  const { commands, declineEarlier, delayQueue, queries } = await ecnService(
    page,
    'verified',
    'approve',
  );
  await page.getByRole('combobox', { name: 'ECN record type' }).selectOption('bom');
  const article = page.getByRole('article', { name: 'Selected proposal' });
  const select = page.getByRole('button', { name: 'Select loaded' });
  await expect(article.getByRole('button', { name: /^Approve/ })).toBeEnabled();
  const before = queries.length;
  const resume = delayQueue();
  declineEarlier();
  try {
    await expect.poll(() => queries.length, { timeout: 10000 }).toBeGreaterThan(before);
    await expect(select).toBeDisabled();
    await page.getByRole('button', { name: /Awaiting approval/ }).click();
    await expect(select).toBeDisabled({ timeout: 3000 });
    await page.getByRole('searchbox', { name: 'Search proposed changes' }).fill(' ');
    await expect(select).toBeDisabled({ timeout: 3000 });
    await expect(article).toHaveAttribute('inert', '');
  } finally {
    resume(true);
  }
  await expect(article.getByText('Keep the original hardware')).toBeVisible();
  await expect(select).toBeEnabled();
  expect(commands).toEqual([]);
});

test('Live ECNs recheck an open batch when an earlier BOM is declined @unattended', async ({
  page,
}) => {
  const { commands, declineEarlier, unrelatedActivity, reviewedSequence } = await ecnService(
    page,
    'verified',
    'approve',
  );
  await page.getByRole('button', { name: 'Select loaded' }).click();
  await page.getByRole('button', { name: 'Review selected (2)' }).click();
  const dialog = page.getByRole('dialog', { name: 'Review selected ECNs' });
  const approve = dialog.getByRole('button', { name: 'Approve 2 ECNs' });
  await expect(approve).toBeEnabled();
  await dialog.getByText('Show proposed changes').first().click();
  const marker = unrelatedActivity();
  await expect.poll(reviewedSequence, { timeout: 10000 }).toBe(marker);
  await expect(approve).toBeEnabled();
  await expect(dialog.getByText(/stock unit changes how/)).toBeVisible();
  declineEarlier();
  await expect(dialog.getByText(/Open the individual ECN/)).toBeVisible({ timeout: 10000 });
  await expect(approve).toBeDisabled();
  expect(commands).toEqual([]);
});

test('Earlier decline requires individual review of the newer BOM before approval @unattended', async ({
  page,
}) => {
  const { commands } = await ecnService(page, 'verified', 'recheck');
  await page.getByRole('button', { name: /FAB-001.*Fixture mount BOM/ }).click();
  const article = page.getByRole('article', { name: 'Selected proposal' });
  const accept = article.getByRole('button', { name: 'Approve revision' });
  await expect(article.getByText('Keep the original hardware')).toBeVisible();
  await expect(accept).toBeDisabled();
  await page.getByRole('checkbox', { name: /Select BOM FAB-001/ }).check();
  await page.getByRole('button', { name: 'Review selected (1)' }).click();
  const dialog = page.getByRole('dialog', { name: 'Review selected ECNs' });
  await expect(dialog.getByText(/Open the individual ECN/)).toBeVisible();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  expect(commands).toEqual([]);
  const checks = article.getByRole('checkbox', { name: /I reviewed the declined edits/ });
  await checks.first().check();
  await expect(accept).toBeDisabled();
  await checks.last().check();
  await accept.click();
  await expect(page.getByRole('checkbox', { name: /Select BOM FAB-001/ })).toHaveCount(0);
  expect(commands).toHaveLength(1);
  expect(commands[0]).toMatchObject({
    action: 'approve',
    submission_id: bomId,
    expected_revision: 4,
    reviewed_declines: [anotherId, 'eeeeeeee-5555-4555-8555-555555555555'],
  });
});
