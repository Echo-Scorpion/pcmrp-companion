import { deepStrictEqual, equal, ok } from 'node:assert/strict';
import type {
  ScheduleCommand,
  ScheduleDemand,
  ScheduleDraft,
  ScheduleEntry,
  ScheduleLine,
  ScheduleOpen,
  SchedulePreview,
  ScheduleRun,
  ScheduleSources,
} from '../../src/service/generated/types.gen';

const release: ScheduleDemand = {
  demand_id: 'sales:' + 'f'.repeat(32),
  kind: 'sales',
  reference: 'CS-000015',
  part_number: 'FAB-002',
  quantity: '10',
  unit: 'EA',
  required_on: '2027-01-08',
  issue: null,
  revision: null,
  released_at: null,
};
const brackets: ScheduleDemand = {
  ...release,
  part_number: 'FAB-001',
  quantity: '4',
  demand_id: 'sales:' + 'd'.repeat(32),
};
const shelf: ScheduleDemand = {
  ...release,
  demand_id: 'minimum-stock:FAB-002',
  reference: 'Safety stock',
  kind: 'target',
  quantity: '5',
  required_on: '2027-01-04',
};
const receipt = 'pcmrp-po-line:000812:001';
const insertId = release.demand_id + '/01:INSERT';
const wednesday = '2027-01-06',
  thursday = '2027-01-07',
  friday = '2027-01-08';
const benchA = {
  name: 'Bench A',
  owner: 'Assembly',
  capacity: 1,
  weekdays: [1, 2, 3, 4, 5],
  closed: [thursday],
};
const benchB = { ...benchA, name: 'Bench B', closed: [] };
const example = {
  generation_id: 'a'.repeat(64),
  policy_revision: '1',
  check: {
    outcome: 'unchanged' as const,
    overdue: false,
    checked_at: '2027-01-04T14:45:00Z',
    last_success_at: '2027-01-04T14:45:00Z',
  },
  inputs: {
    purchasing: true,
    sales_state: 'available' as const,
    jobs_state: 'unavailable_for_employee' as const,
    leads_state: 'unavailable_for_employee' as const,
  },
};
const capture = {
  snapshot_id: 'planning:b06008a49e0edc2e479d',
  business_date: '2027-01-04',
  source_time: '2027-01-04T08:00:00Z',
  warnings: [],
  reserved: {},
};

// The four cases were cross-checked against run_schedule and prepare_run with
// the released line from salesGuideFixture('blanket'). Reject other inputs.
export function plateRun(draft: ScheduleDraft): ScheduleRun {
  const count = draft.calendars?.length ?? 0;
  const earlier = !!draft.deliveries?.length;
  const onA = count === 1;
  const late = onA && !earlier;
  const center = count === 0 ? null : onA ? 'Bench A' : 'Bench B';
  deepStrictEqual(draft.demand_ids, [release.demand_id]);
  ok(!draft.start_on && !draft.required_on && !draft.dependencies?.length);
  deepStrictEqual(draft.calendars ?? [], [benchA, benchB].slice(0, count));
  deepStrictEqual(draft.rules ?? [], center ? [{ part_number: 'FAB-002', center }] : []);
  if (earlier) {
    ok(onA);
    deepStrictEqual(draft.deliveries, [
      { supply_id: receipt, available_on: wednesday, quantity: '6', keep_balance: true },
    ]);
  }
  const start = late ? friday : earlier ? wednesday : thursday;
  const finish = late ? '2027-01-11' : friday;
  const receive = earlier ? wednesday : thursday;
  const need = onA ? wednesday : thursday;
  const plate: ScheduleLine = {
    line_id: release.demand_id,
    demand_id: release.demand_id,
    parent_id: null,
    part_number: 'FAB-002',
    description: 'Mounting plate',
    unit: 'EA',
    action: 'make',
    gross: '10',
    shortage: '3',
    deficit: '0',
    on_hand: '12',
    open_supply: '0',
    allocated_stock: '7',
    minimum: '5',
    maximum: null,
    total_shortage: '3',
    purchase_quantity: null,
    purchase_unit: null,
    receipts: [],
    configured_days: '2',
    configured_source: 'override',
    lead_source: 'override',
    lead_days: 2,
    center,
    predecessors: [insertId],
    approved: [],
    missing_components: [],
    supply_issues: [],
    issues: !center ? ['missing_center'] : late ? ['late'] : [],
    timing: {
      need_by: friday,
      build_by: friday,
      latest_start: need,
      forward_start: start,
      forward_finish: finish,
      finite_start: center && start,
      finite_finish: center && finish,
      limiting: insertId,
      conflicts: [],
      capacity_wait: 0,
      calendar_wait: late ? 3 : earlier ? 1 : 0,
      days_late: center ? (late ? 3 : 0) : null,
      booked: center ? [start, finish] : [],
    },
  };
  const insert: ScheduleLine = {
    ...plate,
    line_id: insertId,
    parent_id: release.demand_id,
    part_number: 'INSERT',
    description: 'Threaded insert',
    action: 'covered',
    gross: '6',
    shortage: '0',
    on_hand: '0',
    open_supply: '6',
    allocated_stock: '0',
    minimum: '0',
    total_shortage: '0',
    receipts: [
      {
        supply_id: receipt,
        available_on: receive,
        allocated: '6',
        outstanding: '6',
        remaining: '0',
        pegged_to: null,
        eligible: true,
        reasons: [],
        date_locked: false,
      },
    ],
    configured_days: '4',
    configured_source: 'type_default',
    lead_source: 'type_default',
    lead_days: 4,
    center: null,
    predecessors: [],
    issues: late ? ['late_receipt', 'late'] : [],
    timing: {
      need_by: need,
      build_by: null,
      latest_start: need,
      forward_start: capture.business_date,
      forward_finish: receive,
      finite_start: capture.business_date,
      finite_finish: receive,
      limiting: null,
      conflicts: [],
      capacity_wait: 0,
      calendar_wait: 0,
      days_late: late ? 1 : 0,
      booked: [],
    },
  };
  const impact = {
    demand_id: release.demand_id,
    before: '0',
    after: '0',
    prior_gross: '0',
    prior_stock: '0',
    prior_receipt: null,
    next_receipt: null,
    prior_supply: '0',
    next_supply: '0',
  };
  return {
    ...example,
    draft,
    inputs_id: 'c'.repeat(64),
    preview_id: (center ? (late ? 'd' : earlier ? 'e' : 'f') : 'b').repeat(64),
    projection: {
      ...capture,
      sources: [release],
      total: 1,
      lines: [plate, insert],
      blockers: center ? [] : ['missing_center'],
      impacts: [
        { ...impact, part_number: 'FAB-002', after: '3', next_gross: '10', next_stock: '7' },
        {
          ...impact,
          part_number: 'INSERT',
          next_gross: '6',
          next_stock: '0',
          next_supply: '6',
          next_receipt: receive,
        },
        {
          ...impact,
          part_number: 'FAB-001',
          demand_id: brackets.demand_id,
          next_gross: '4',
          next_stock: '4',
        },
      ],
    },
    firm_restrictions: !center
      ? ['finish_unconfirmed', 'no_work', 'unresolved_inputs']
      : late
        ? ['finish_unconfirmed']
        : earlier
          ? ['simulated_commitment']
          : [],
  };
}

export function plateScenario() {
  const scenario_id = '85009964-8044-4cae-bce3-2f65aed2bd64';
  const history: ScheduleEntry[] = [];
  let preview: ScheduleRun | undefined;
  let saved: ScheduleRun | undefined;
  function reply(path: string, body: string, commandId?: string) {
    const query = JSON.parse(body);
    const context = (query as ScheduleSources).expected_context;
    ok(context.actor_sid && context.instance_id);
    const data = (fields: object) => ({
      status: 200,
      data: { contract: 'companion-v1', context, ...fields },
    });
    switch (path) {
      case '/schedule/sources': {
        const { find } = query as ScheduleSources;
        const text = (find?.search ?? '').toUpperCase();
        const sources = [shelf, brackets, release].filter(
          (s) =>
            (!find?.kind || find.kind === 'all' || find.kind === s.kind) &&
            (s.reference.includes(text) || s.part_number.includes(text)),
        );
        return data({
          ...example,
          projection: {
            ...capture,
            sources,
            total: sources.length,
            lines: [],
            blockers: [],
            impacts: [],
          },
        });
      }
      case '/schedule/preview': {
        const request = query as SchedulePreview;
        equal(request.generation_id, example.generation_id);
        equal(request.policy_revision, example.policy_revision);
        preview = plateRun(request.draft);
        return data({ run: preview });
      }
      case '/schedule/list':
        return data({ entries: history.slice(0, 1), more: false });
      case '/schedule/command': {
        const command = query as ScheduleCommand;
        ok(commandId && command.reason.trim());
        equal(command.expected_revision, String(history.length));
        equal(command.action, ['save', 'review', 'firm'][history.length]);
        if (command.action === 'save') {
          equal(command.scenario_id, null);
          ok(preview && command.name && command.preview_id === preview.preview_id);
          deepStrictEqual(command.draft, preview.draft);
          saved = structuredClone(preview);
        } else {
          equal(command.scenario_id, scenario_id);
          ok(saved && !saved.projection.blockers?.length);
          if (command.action === 'firm') deepStrictEqual(saved.firm_restrictions, []);
        }
        const revision = String(history.length + 1);
        const { action, reason } = command;
        history.unshift({
          scenario_id,
          revision,
          action,
          reason,
          name: command.name ?? history[0].name,
          actor_sid: context.actor_sid,
          actor_name: 'Devon Bell',
          recorded_at: '2027-01-04T14:5' + revision + ':00Z',
          source_check: example.check,
        });
        return data({ scenario_id, revision, action });
      }
      case '/schedule/open': {
        const request = query as ScheduleOpen;
        equal(request.scenario_id, scenario_id);
        const entry = request.revision
          ? history.find((r) => r.revision === request.revision)
          : history[0];
        ok(entry && saved);
        return data({
          entry,
          run: saved,
          history,
          latest_revision: history[0].revision,
          more: false,
          current_check: example.check,
          stale: false,
        });
      }
      default:
        throw Error('Unexpected planning course request');
    }
  }
  return { reply, history };
}
