import type { Page } from '@playwright/test';
import type {
  DispatchChange,
  DispatchCounts,
  DispatchEmployee,
  DispatchJob,
  DispatchPreview,
  DispatchQueue,
  DispatchQueueQuery,
  DispatchReceipt,
  DispatchRelease,
  DispatchSelection,
  DispatchSource,
  DispatchSources,
} from '../../src/service/generated/types.gen';
import { context } from '../../src/service/reportTestFixtures';

type Reply = { status: number; data: unknown };
type Scenario = 'ready' | 'release' | 'review' | 'report-recovery';
type Action = DispatchChange['action'];

declare global {
  interface Window {
    __dispatchService?: (path: string, body: string, commandId: string) => Promise<Reply>;
  }
}

export const guideJobId = 'WO-0000000000007024';
const employee = { sid: context.actor_sid, name: 'Morgan Lee' };
const peer = { sid: 'S-1-5-21-1-2-3-2009', name: 'Casey Reed' };
const meta = { contract: 'companion-v1', context } as const;
const timestamp = (minute: number) => new Date(Date.UTC(2026, 9, 14, 14, minute)).toISOString();
const source: DispatchSource = {
  generation_id: 'a'.repeat(64),
  policy_revision: '1',
  captured_at: '2026-10-14T12:00:00Z',
  part_number: 'KIT-08',
  description: 'Bracket assembly',
  revision: 'C',
  unit: 'EA',
  quantity: '8',
  build_on: '2026-10-14',
  required_on: '2026-10-16',
  bom_fingerprint: 'b'.repeat(64),
  demand: {
    demand_id: 'demand:SO-7024:KIT-08:1',
    sales_order: 'SO-7024',
    serial: null,
    requested_on: '2026-10-16',
    part_number: 'KIT-08',
    description: 'Bracket assembly',
    quantity: '8',
  },
  native_comments: [],
  components: [
    {
      line_id: 's-' + 'b'.repeat(64),
      item_number: '10',
      part_number: 'FAB-001',
      description: 'Boom mounting bracket',
      quantity: '16',
      per_assembly: '2',
      unit: 'EA',
      effective_from: null,
      effective_to: null,
      instruction: '',
    },
  ],
};
const preview: DispatchPreview = {
  ...meta,
  source,
  already_released: '0',
  preview_id: 'c'.repeat(64),
};

function fixtureJob(worker: DispatchEmployee): DispatchJob {
  return {
    ...meta,
    employee,
    supervisor: true,
    version: '1',
    job_id: guideJobId,
    source,
    status: 'released',
    released_by: employee.name,
    released_at: timestamp(0),
    as_of: timestamp(0),
    routing_revision: '1',
    finished_at: null,
    approved_at: null,
    pending_version: null,
    before_version: null,
    earlier: null,
    employees: [employee, peer],
    events: [],
    sessions: [],
    qr_rows: [],
    operations: [
      {
        name: 'Assemble',
        work_center: 'Bench 2',
        instruction: 'Check both mounting holes.',
        line_ids: [],
        depends_on: [],
        original_workers: [worker],
        assigned: worker.sid === employee.sid,
        working: false,
        active_count: 0,
        can_resume: false,
        progress: {
          operation_id: 1,
          status: 'ready',
          good: '0',
          scrap: '0',
          rework: '0',
          remaining: '8',
          in_process: '8',
          replacements: '0',
          unresolved_scrap: '0',
          worker_sids: [worker.sid],
          active_sids: [],
          paused_sids: [],
          blocker: null,
          finished_at: null,
          labor_seconds: 0,
        },
      },
    ],
    timing: {
      elapsed_seconds: 0,
      labor_seconds: 0,
      active_seconds: 0,
      waiting_seconds: 0,
      run_seconds: 0,
      setup_seconds: 0,
      inspection_seconds: 0,
      rework_seconds: 0,
    },
  };
}

// A single synthetic shift at the same IPC boundary as the other service tutorials.
// Unsupported transitions fail closed.
export function createDispatchFixture(scenario: Scenario = 'ready') {
  const worker = scenario === 'ready' || scenario === 'report-recovery' ? employee : peer;
  const job = fixtureJob(worker);
  if (scenario === 'report-recovery') {
    // Operation IDs are one-based routing positions, not just display labels.
    const template = job.operations[0];
    job.operations = Array.from({ length: 20 }, (_, index) => {
      const operation = structuredClone(template);
      const id = index + 1;
      operation.progress.operation_id = id;
      operation.name = id === 10 ? 'Cut blanks' : id === 20 ? 'Inspect blanks' : 'Bench work';
      return operation;
    });
  }
  const step = job.operations[scenario === 'report-recovery' ? 9 : 0],
    progress = step.progress;
  const receipts = new Map<string, DispatchReceipt>();
  let released = scenario !== 'release';
  let started = 0;
  const matches = (selection: DispatchSelection) =>
    selection.demand_id === source.demand.demand_id &&
    selection.quantity === source.quantity &&
    selection.build_on === source.build_on &&
    selection.required_on === source.required_on &&
    selection.part_number === source.part_number &&
    selection.generation_id === source.generation_id &&
    selection.policy_revision === source.policy_revision;

  function record(action: Action, minute: number, actor = employee) {
    const at = timestamp(minute);
    const version = String(Number(job.version) + 1);
    let effective_output: DispatchCounts | null = null;
    if (action.kind === 'start' || action.kind === 'resume') {
      progress.status = job.status = 'active';
      step.working = step.assigned;
      step.can_resume = false;
      step.active_count = 1;
      progress.active_sids = [actor.sid];
      progress.paused_sids = [];
      started = minute;
    }
    if (action.kind === 'report' || action.kind === 'finish') {
      effective_output = { good: action.good, scrap: '0', rework: '0' };
      progress.good = String(Number(progress.good) + Number(action.good));
      progress.in_process = progress.remaining = String(8 - Number(progress.good));
    }
    if (action.kind === 'pause' || action.kind === 'finish') {
      job.sessions.unshift({
        employee: actor,
        started_at: timestamp(started),
        ended_at: at,
        phase: 'run',
        operation_id: 1,
        stop_version: version,
        worked_seconds: (minute - started) * 60,
      });
      step.working = false;
      step.active_count = 0;
      progress.active_sids = [];
      if (action.kind === 'pause') {
        progress.status = job.status = 'paused';
        step.can_resume = true;
        progress.paused_sids = [actor.sid];
      } else {
        progress.status = 'finished';
        job.status = 'awaiting_approval';
        job.finished_at = progress.finished_at = at;
      }
    }
    if (action.kind === 'correct') {
      job.pending_version = version;
      job.status = 'correction_review';
    }
    if (action.kind === 'accept') {
      job.events[0].decision = 'accept';
      job.sessions[0].worked_seconds = 1200;
      job.pending_version = null;
      job.status = 'awaiting_approval';
    }
    if (action.kind === 'approve') {
      job.approved_at = at;
      job.status = 'approved';
    }
    const timing = job.timing;
    const closed = job.sessions.reduce((total, row) => total + row.worked_seconds, 0);
    timing.elapsed_seconds =
      (Date.parse(job.finished_at ?? at) - Date.parse(job.released_at)) / 1000;
    timing.active_seconds =
      timing.run_seconds =
      timing.labor_seconds =
      progress.labor_seconds =
        closed + (step.active_count ? (minute - started) * 60 : 0);
    timing.waiting_seconds = timing.elapsed_seconds - timing.active_seconds;
    job.events.unshift({ version, action, at, actor, decision: null, effective_output });
    job.as_of = at;
    job.version = version;
  }

  if (scenario === 'report-recovery') {
    record({ kind: 'start', operation_id: 10 }, 5);
  }
  if (scenario === 'review') {
    record({ kind: 'start', operation_id: 1 }, 5, peer);
    record({ kind: 'finish', operation_id: 1, good: '8' }, 35, peer);
    record(
      {
        kind: 'correct',
        target_version: '3',
        employee_sid: peer.sid,
        worked_seconds: 1200,
        reason: 'Clock ran through a ten-minute break.',
      },
      36,
      peer,
    );
  }

  function queue(query: DispatchQueueQuery): DispatchQueue {
    const visible =
      released &&
      (query.scope === 'team' || step.assigned) &&
      (query.state === 'all' || (query.state === 'approved') === (job.status === 'approved'));
    return {
      ...meta,
      employee,
      supervisor: true,
      more: false,
      running_job: step.working ? guideJobId : null,
      as_of: job.as_of,
      items: visible
        ? [
            {
              job_id: guideJobId,
              version: job.version,
              part_number: source.part_number,
              revision: source.revision,
              required_on: source.required_on,
              reference: 'SO-7024',
              quantity: '8',
              unit: 'EA',
              status: job.status,
              operation_id: progress.operation_id,
              operation: step.name,
              work_center: step.work_center,
              operation_status: progress.status,
              remaining: progress.remaining,
              blocker: null,
              running: step.working,
            },
          ]
        : [],
    };
  }

  const ok = (data: unknown): Reply => ({ status: 200, data });
  const outOfSequence = { status: 409, data: { error: 'dispatch_changed' } };
  const missing = { status: 404, data: { error: 'not_found' } };
  return (path: string, raw: string, key: string): Reply => {
    const request = JSON.parse(raw);
    if (path === '/dispatch/queue') return ok(queue(request));
    if (path === '/dispatch/job')
      return released && request.job_id === guideJobId ? ok(job) : missing;
    if (path === '/dispatch/receipt')
      return receipts.has(request.command_id) ? ok(receipts.get(request.command_id)) : missing;
    if (path === '/dispatch/sources' && scenario === 'release')
      return ok({
        ...meta,
        generation_id: source.generation_id,
        policy_revision: source.policy_revision,
        captured_at: source.captured_at,
        items: [source.demand],
        total: 1,
        employees: job.employees,
      } satisfies DispatchSources);
    if (path === '/dispatch/preview' && scenario === 'release')
      return matches(request) ? ok(preview) : outOfSequence;
    if (
      !key ||
      request.expected_context?.actor_sid !== employee.sid ||
      request.expected_context?.instance_id !== context.instance_id
    )
      return { status: 403, data: { error: 'forbidden' } };
    if (receipts.has(key)) return ok(receipts.get(key));
    let kind: string;
    if (path === '/dispatch/release' && !released) {
      const { route, selection, preview_id } = request as DispatchRelease;
      const op = route.operations[0];
      if (
        !matches(selection) ||
        preview_id !== preview.preview_id ||
        route.operations.length !== 1 ||
        op.worker_sids.length !== 1 ||
        op.worker_sids[0] !== peer.sid ||
        !op.work_center ||
        !op.instruction
      )
        return outOfSequence;
      step.name = op.name;
      step.work_center = op.work_center;
      step.instruction = op.instruction;
      job.routing_revision = route.revision;
      released = true;
      kind = 'release';
    } else if (
      path === '/dispatch/action' &&
      released &&
      request.job_id === guideJobId &&
      request.expected_version === job.version
    ) {
      const { action } = request as DispatchChange;
      kind = action.kind;
      if (scenario === 'review') {
        if (
          job.version === '4' &&
          action.kind === 'accept' &&
          action.request_version === '4' &&
          action.reason
        )
          record(action, 39);
        else if (job.version === '5' && action.kind === 'approve') record(action, 40);
        else return outOfSequence;
      } else if (scenario === 'report-recovery') {
        if (action.kind !== 'report' || action.operation_id !== progress.operation_id)
          return outOfSequence;
        record(action, 15);
      } else if (scenario === 'ready') {
        const index = Number(job.version) - 1;
        if (
          kind !== ['start', 'report', 'pause', 'resume', 'finish'][index] ||
          (action.kind === 'report' && action.good !== '5') ||
          (action.kind === 'pause' && !action.reason) ||
          (action.kind === 'finish' && action.good !== '3')
        )
          return outOfSequence;
        record(action, [5, 15, 20, 25, 35][index]);
      } else return outOfSequence;
    } else return missing;
    const receipt = { ...meta, job_id: guideJobId, kind, version: job.version, at: job.as_of };
    receipts.set(key, receipt);
    return ok(receipt);
  };
}

export async function registerDispatchFixture(page: Page, scenario: Scenario = 'ready') {
  await page.exposeFunction('__dispatchService', createDispatchFixture(scenario));
}

export async function registerInterruptedReport(page: Page) {
  // The exposed service and its receipt journal survive a browser reload.
  const service = createDispatchFixture('report-recovery');
  const submissions: { key: string; action: Action }[] = [];
  const lookups: string[] = [];
  let dropReply!: () => void;
  const held = new Promise<void>((resolve) => {
    dropReply = resolve;
  });
  await page.exposeFunction(
    '__dispatchService',
    async (path: string, body: string, key: string) => {
      const result = service(path, body, key);
      if (path === '/dispatch/receipt') lookups.push(JSON.parse(body).command_id);
      if (path === '/dispatch/action') {
        const { action } = JSON.parse(body) as DispatchChange;
        submissions.push({ key, action });
        if (submissions.length === 1 && action.kind === 'report' && result.status === 200) {
          await held;
          throw new Error('Synthetic reply lost after the quantity report was accepted');
        }
      }
      return result;
    },
  );
  return { submissions, lookups, dropReply };
}
