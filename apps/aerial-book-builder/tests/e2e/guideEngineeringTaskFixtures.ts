import type { Page } from '@playwright/test';
import type {
  AffectedQuantity,
  ChangeSetParent,
  EcnCorrection,
  EcnQueueItem,
  EngineeringBomLine,
  ImportComparisonRow,
  PartEcn,
  PartMatch,
  ProposalSummary,
  ReplacementDisposition,
  WorkspaceCommand,
  WorkspaceQuery,
} from '../../src/service/generated/types.gen';
import { fixture } from './engineeringBomCases';

const context = {
  instance_id: '11111111-1111-4111-8111-111111111111',
  actor_sid: 'S-1-5-21-1-2-3-1001',
};
const fingerprint = 'a'.repeat(64);
const id = (n: number) => n.toString().padStart(8, '0') + '-4721-48cd-a307-145ed7e5d438';
const reply = (result: unknown) => ({
  status: 200,
  data: { contract: 'companion-v1', context, result },
});
type Command = WorkspaceCommand['command'];
type Query = WorkspaceQuery['query'];

// Keep the normal BOM fixture for catalog, navigation and source reads. A story
// can acknowledge only the particular synthetic command it demonstrates.
async function example(
  page: Page,
  read: (query: Query) => { status: number; data: unknown } | undefined,
  change?: (command: Command) => unknown,
) {
  const commands: Command[] = [];
  const { doc } = await fixture(page, 3, undefined, (path, body) => {
    if (path.endsWith('/workspace')) return read((JSON.parse(body) as WorkspaceQuery).query);
    if (!path.endsWith('/command')) return;
    const { command } = JSON.parse(body) as WorkspaceCommand;
    commands.push(command);
    const result = change?.(command);
    return result ? reply(result) : { status: 409, data: { error: 'invalid_bom_transition' } };
  });
  return { doc, commands };
}

export async function repeatedWorksheet(page: Page) {
  const sheet = [
    ['FAB-002', '1', 'EA', 'Frame'],
    ['FAB-003', '1', 'EA', 'Support'],
    ['FAB-005', '2', 'BOX', 'Clips'],
    ['FAB-004', '1', 'EA', 'Gusset'],
  ];
  const { doc, commands } = await example(
    page,
    (query) => {
      if (query.action !== 'import_preview') return;
      const rows = query.incoming.lines.map((line, index): ImportComparisonRow => {
        const saved = parent.source_lines[index];
        const unit = String(query.incoming.declared_units?.[line.line_id] ?? '');
        return {
          row: index + 2,
          line_id: line.line_id,
          part_number: line.part_number,
          quantity: line.quantity,
          unit: 'EA',
          declared_unit: unit,
          category: 'FAB',
          known: true,
          match: !saved ? 'new' : saved.unit === unit ? 'exact' : 'unit_changed',
          prior_revision: saved ? 0 : null,
          prior_proposal_id: null,
          prior_item: saved?.item_number ?? '',
          prior_quantity: saved?.quantity ?? null,
          prior_unit: saved?.unit ?? '',
          prior_row: null,
        };
      });
      return reply({ action: query.action, comparison: fingerprint, rows });
    },
    (command) =>
      command.action === 'stage' && {
        action: command.action,
        parents: ['FAB-001'],
        status: 'staged',
        proposal_id: id(21),
      },
  );
  const parent = doc('FAB-001');
  parent.description = 'Lift frame';
  parent.source_lines.forEach((line, i) => {
    const [part, quantity, , reference] = sheet[i];
    Object.assign(line, {
      part_number: part,
      quantity: Number(quantity),
      reference,
      description: reference,
      effective_from: null,
    });
  });
  return {
    commands,
    cells: [['Part Number', 'Quantity', 'Unit', 'Reference'], ...sheet]
      .map((row) => row.join('\t'))
      .join('\n'),
  };
}

const plan = {
  captured_at: '2026-12-07T16:30:00Z',
  observed_at: '2026-12-07T16:34:00Z',
  planning_as_of: '2026-12-07',
  policy_revision: '14',
  cursor: '202',
  current_selection: true,
  capture_id: 'c'.repeat(32),
  generation_id: 'b'.repeat(64),
};

function replacementSet(): ProposalSummary {
  const reason = 'Fit the revised clip to the production frames.';
  const verified = '2026-12-07T16:00:00Z';
  const positions: ReplacementDisposition[] = [];
  function addOccurrence(
    parent: number,
    item: string,
    state: ReplacementDisposition['disposition'],
  ) {
    const stale =
      state === 'stale' ? 'Parent source changed. Compare the Preliminary with pc/MRP again.' : '';
    positions.push({
      part_number: 'FAB-00' + parent,
      source_revision: 'A',
      line_id: 'clip-' + parent + '-' + item,
      item_number: item,
      quantity: 2,
      unit: 'EA',
      from_part: 'CLIP-A',
      to_part: 'CLIP-B',
      reference: item === '40' ? 'Service cover' : item === '10' ? 'Left guard' : 'Right guard',
      replacement_unit: 'EA',
      replacement_quantity: state === 'staged' ? 2 : null,
      disposition: state,
      stale_reason: stale,
      reason: state === 'skipped' ? 'Keep the original clip on service covers.' : stale || reason,
    });
  }
  for (const n of [1, 2, 3, 4, 5]) {
    addOccurrence(n, '10', 'staged');
    if (n < 5) addOccurrence(n, '20', 'staged');
    if (n === 2 || n === 5) addOccurrence(n, '40', 'skipped');
  }
  addOccurrence(6, '10', 'stale');
  const parents = [1, 2, 3, 4, 5].map(
    (n): ChangeSetParent => ({
      parent_part_number: 'FAB-00' + n,
      source_revision: 'A',
      applied_revision: 1,
      submission_id: id(n),
      status: n === 5 ? 'returned' : 'verified',
      revision_label: n === 5 ? '0.1' : '1',
      verified_at: n === 5 ? null : verified,
      planning_capture: n <= 3 ? plan : null,
      ...(n === 1 && {
        later_revision: 2,
        later_status: 'preliminary',
        later_label: '1.1',
        diverged: true,
      }),
    }),
  );
  const point = { part_number: 'CLIP-B', position: 1, item_number: '10', value: '2' };
  parents[4].returned = {
    reason: 'Check guard spacing.',
    corrections: [
      {
        field: 'quantity',
        note: 'Confirm left guard clip count.',
        id: id(51),
        line_id: 'clip-5-10',
        original_parent: 'FAB-005',
        source_revision: 'A',
        revision: 1,
        proposal_id: id(5),
        original: point,
        current: point,
        change: 'unchanged',
        requested_at: '2026-12-04T16:00:00Z',
        requested_by: 'Review team',
        open: true,
        decisions: [],
      },
    ],
  };
  function lines(number: string, after: boolean): EngineeringBomLine[] {
    return positions
      .filter((row) => row.part_number === number)
      .map((row) => ({
        part_number: after && row.disposition === 'staged' ? row.to_part : row.from_part,
        line_id: row.line_id,
        item_number: row.item_number,
        reference: row.reference,
        quantity: row.quantity,
        effective_from: null,
        effective_to: null,
      }));
  }
  const appliedAt = '2026-12-03T17:00:00Z';
  return {
    kind: 'replacement',
    proposal_id: id(20),
    state: 'applied',
    reason,
    actor_sid: context.actor_sid,
    saved_at: appliedAt,
    effective_date: '2026-12-07',
    warnings: [],
    dispositions: positions,
    parent_progress: parents,
    decisions: [
      { state: 'staged', actor: 'Design team', at: '2026-12-03T15:00:00Z', reason },
      {
        state: 'applied',
        actor: 'Review team',
        at: appliedAt,
        reason: 'Checked guard positions against drawing B.',
      },
    ],
    parents: parents.map(({ parent_part_number }) => ({
      parent_part_number,
      source_fingerprint: fingerprint,
      expected_revision: 0,
      lines: lines(parent_part_number, true),
    })),
    before: Object.fromEntries(parents.map(({ parent_part_number: n }) => [n, lines(n, false)])),
  };
}

export async function replacementHistory(page: Page) {
  const set = replacementSet();
  let captured = false;
  const { commands } = await example(page, (query) => {
    if (query.action === 'proposals') return reply({ action: query.action, rows: [set], total: 1 });
    if (query.action === 'review_detail') return { status: 409, data: { error: 'stale_bom' } };
    if (query.action !== 'ecn_queue') return;
    const rows: EcnQueueItem[] =
      query.stage === 'verified'
        ? [
            {
              kind: 'bom',
              part_number: 'FAB-004',
              description: 'Guard frame',
              status: 'verified',
              source_revision: 'A',
              proposal_id: id(4),
              revision: 1,
              revision_label: '1',
              submitted_at: '2026-12-04T14:00:00Z',
              submitted_by: 'Design team',
              verified_at: '2026-12-07T16:00:00Z',
              reason: set.reason,
              planning_capture: captured ? plan : null,
            },
          ]
        : [];
    return reply({
      action: query.action,
      rows,
      total: rows.length,
      submitted_count: 0,
      approved_count: 0,
      verified_count: 1,
    });
  });
  return {
    commands,
    confirmPlan: () => {
      captured = true;
    },
  };
}

export async function checkParts(page: Page) {
  const number = 'FAB-001';
  const current = {
    description: 'Boom mounting bracket',
    unit: 'EA',
    location: 'A1',
    part_type: 'CNC Plasma',
    part_kind: 'P' as const,
  };
  const proposed = { ...current, unit: 'BOX' };
  const matches: PartMatch[] = [
    {
      part_number: 'BRK-PACK',
      description: 'Bracket pack',
      unit: 'PK',
      match: 'reference',
      status: 'preliminary',
    },
    {
      part_number: number,
      description: current.description,
      unit: 'EA',
      match: 'description',
      status: 'released',
    },
  ];
  const balance = {
    id: '1'.repeat(64),
    kind: 'balance' as const,
    label: 'Stores on hand',
    quantity: '-2',
    unit: 'EA',
    unresolved: '',
  };
  const impacts: AffectedQuantity[] = [
    balance,
    {
      id: '2'.repeat(64),
      kind: 'supply',
      label: 'Supply line 1',
      quantity: '2',
      unit: 'EA',
      stock_quantity: '2',
      unresolved: '',
    },
    {
      id: '3'.repeat(64),
      kind: 'supply',
      label: 'Supply line 2',
      quantity: '3',
      unit: 'EA',
      stock_quantity: '3',
      unresolved: '',
    },
    {
      id: '4'.repeat(64),
      kind: 'parent',
      label: 'LIFT-100 · revision A · position 2 · item 020',
      quantity: '2',
      unit: 'EA',
      unresolved: '',
    },
  ];
  const documents = { [impacts[1].id]: 'PO 2408 · item 10', [impacts[2].id]: 'PO 2409 · item 20' };
  const initial = {
    digest: '5'.repeat(64),
    total_matches: 0,
    matches: [],
    impacts,
    complete: false,
  };
  const afterReceipt = {
    ...initial,
    digest: '6'.repeat(64),
    impacts: [{ ...balance, quantity: '1' }, impacts[1], impacts[3]],
  };
  let received = false;
  let draft: PartEcn | null = null;
  const { commands } = await example(
    page,
    (query) => {
      if (query.action === 'part_detail' && query.part_number === number) {
        return reply({
          action: query.action,
          part_number: number,
          current: received ? { ...current, location: 'B2' } : current,
          source_fingerprint: received ? 'b'.repeat(64) : fingerprint,
          draft,
        });
      }
      if (query.action === 'part_review') {
        const create = query.mode === 'create';
        const candidates = matches.filter((item) =>
          item.match === 'reference'
            ? query.supplier_reference === 'MT-410'
            : query.fields.description === current.description,
        );
        return reply({
          action: query.action,
          part_number: query.part_number,
          reference_available: true,
          documents: create ? {} : documents,
          review: create
            ? {
                digest: '7'.repeat(64),
                total_matches: candidates.length,
                matches: candidates,
                impacts: [],
                complete: !candidates.length,
              }
            : received
              ? afterReceipt
              : initial,
        });
      }
    },
    (command) => {
      if (
        command.action !== 'save_part' ||
        command.mode !== 'edit' ||
        command.part_number !== number ||
        command.fields.unit !== 'BOX' ||
        command.decision?.digest !== initial.digest
      )
        return;
      draft = {
        mode: 'edit',
        part_number: number,
        source_part_number: number,
        source_fingerprint: fingerprint,
        proposed,
        before: current,
        status: 'preliminary',
        proposal_id: id(31),
        revision: 1,
        reason: '',
        actor_name: 'Design team',
        saved_at: '2026-12-07T15:00:00Z',
        review: initial,
      };
      return {
        action: command.action,
        parents: [number],
        revision: 1,
        proposal_id: draft.proposal_id,
        status: draft.status,
      };
    },
  );
  return {
    commands,
    receiveOrder: () => {
      received = true;
    },
  };
}

export async function correctionQueue(page: Page) {
  const observedAt = '2026-12-07T17:00:00Z';
  const submittedAt = '2026-12-04T17:00:00Z';
  const item: EcnQueueItem = {
    kind: 'bom',
    part_number: 'LIFT-100',
    source_revision: 'A',
    revision: 4,
    revision_label: '0.4',
    status: 'submitted',
    proposal_id: id(41),
    description: 'Lift frame',
    reason: 'Fit paired right brackets',
    submitted_at: submittedAt,
    submitted_by: 'Design team',
    waiting_since: submittedAt,
    next_role: 'Engineering approver',
  };
  const child: EcnQueueItem = {
    ...item,
    part_number: 'PUMP-BRACKET',
    description: 'Pump bracket assembly',
    proposal_id: id(42),
    revision: 2,
    revision_label: '0.2',
    source_revision: '',
    reason: 'Use the revised pump guard',
    status: 'approved',
    next_role: 'Release operator',
  };
  const waiting: EcnQueueItem = {
    ...item,
    part_number: 'PUMP-200',
    description: 'Hydraulic pump',
    proposal_id: '',
    reason: '',
    status: 'preliminary',
    revision: 1,
    revision_label: '0.1',
    waiting_since: '2026-12-03T17:00:00Z',
    submitted_by: '',
    submitted_at: '',
    next_role: 'Release operator',
    dependencies: [
      {
        kind: 'bom',
        part_number: child.part_number,
        status: 'approved',
        proposal_id: child.proposal_id,
        requirement: 'approval',
        bom_target: {
          parent_part_number: child.part_number,
          revision: child.revision,
          source_revision: child.source_revision,
        },
      },
    ],
  };
  const target = {
    original_parent: item.part_number,
    source_revision: item.source_revision,
    revision: 3,
    proposal_id: id(39),
    requested_by: 'Review team',
    requested_at: '2026-12-03T16:30:00Z',
  };
  const left = { part_number: 'BRACKET', position: 1, item_number: '010', value: 'EA' };
  const right = { part_number: 'BRACKET', position: 2, item_number: '020', value: '1' };
  const revised = { ...right, position: 1, value: '2' };
  const unit: EcnCorrection = {
    ...target,
    field: 'unit',
    line_id: 'left',
    note: 'Check the unit for the left bracket.',
    id: id(43),
    original: left,
    current: { ...left, position: 2 },
    change: 'moved',
    open: false,
    decisions: [
      {
        actor: 'Review team',
        at: '2026-12-07T16:00:00Z',
        reason: 'Stores counts left brackets individually.',
        proposal_id: item.proposal_id,
        point: { ...left, position: 2 },
      },
    ],
  };
  const quantity: EcnCorrection = {
    ...target,
    field: 'quantity',
    line_id: 'right',
    note: 'Confirm the right bracket count against drawing B.',
    id: id(44),
    original: right,
    current: revised,
    change: 'moved',
    open: true,
    decisions: [],
  };
  const bracket = {
    line_id: 'right',
    part_number: 'BRACKET',
    item_number: '020',
    reference: 'Right bracket',
    description: 'Right bracket',
    quantity: 1,
    unit: 'EA',
    part_category: 'FAB',
    part_kind: 'P',
    has_children: false,
    effective_from: null,
    effective_to: null,
  };
  const { commands } = await example(
    page,
    (query) => {
      if (query.action === 'ecn_queue') {
        const rows = (
          query.stage === 'approved' ? [child] : query.stage === 'verified' ? [] : [item, waiting]
        ).filter((r) => r.part_number.includes(query.query ?? ''));
        return reply({
          action: query.action,
          observed_at: observedAt,
          rows,
          total: rows.length,
          submitted_count: query.query ? 0 : 1,
          approved_count: 1,
          verified_count: 0,
          waiting_count: rows.filter((r) => r.status === 'preliminary').length,
        });
      }
      if (query.action !== 'review_detail') return;
      const reviewing = query.parent_part_number === item.part_number;
      const selected = reviewing ? item : child;
      return reply({
        action: query.action,
        entry: {
          parent_part_number: selected.part_number,
          source_revision: selected.source_revision,
          revision: selected.revision,
          revision_label: selected.revision_label,
          description: selected.description,
          status: selected.status,
          reason: selected.reason,
          submitted_by: selected.submitted_by,
          submitted_at: selected.submitted_at,
          submission_id: selected.proposal_id,
          source_fingerprint: fingerprint,
          release_due: true,
          effective_date: '2026-12-07',
          serial_scope: '',
        },
        baseline_label: 'Original',
        source_changed: false,
        after_description: selected.description,
        before_description: selected.description,
        line_count: reviewing ? 2 : 1,
        direct_release_available: false,
        comparison: {
          action: 'compare',
          before_comment: '',
          after_comment: '',
          rows: reviewing
            ? [
                {
                  line_id: 'right',
                  before: bracket,
                  after: { ...bracket, quantity: 2 },
                  before_index: 1,
                  after_index: 0,
                  fields: ['position', 'quantity'],
                  change: 'modified',
                },
              ]
            : [],
        },
        corrections: reviewing ? [unit, quantity] : [],
        occurrences: reviewing
          ? [
              {
                line_id: 'right',
                part_number: 'BRACKET',
                position: 1,
                item_number: '020',
                quantity: '2',
                reference: 'Right bracket',
              },
              {
                line_id: 'left',
                part_number: 'BRACKET',
                position: 2,
                item_number: '010',
                quantity: '1',
                reference: 'Left bracket',
              },
            ]
          : [],
      });
    },
    (command) => {
      if (
        command.action !== 'resolve_correction' ||
        command.correction_id !== quantity.id ||
        command.proposal_id !== item.proposal_id ||
        !quantity.open
      )
        return;
      quantity.open = false;
      quantity.decisions.push({
        actor: 'Review team',
        at: observedAt,
        proposal_id: item.proposal_id,
        point: revised,
        reason: command.reason,
      });
      return {
        action: command.action,
        parents: [item.part_number],
        status: item.status,
        proposal_id: item.proposal_id,
        revision: item.revision,
      };
    },
  );
  return { commands, correction: quantity.id, proposal: item.proposal_id };
}
