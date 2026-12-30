import type { Page } from '@playwright/test';
import type {
  PickCommand,
  PickHeader,
  PickHistory,
  PickJobsQuery,
  PickJobsResponse,
  PickReceipt,
  PickSheetQuery,
  PickSheetResponse,
} from '../../src/service/generated/types.gen';

type Source = Pick<PickSheetResponse, 'context' | 'generation_id'>;
type Reply = PickJobsResponse | PickSheetResponse | PickReceipt;
type Request = Record<string, string>;

declare global {
  interface Window {
    __pickFixture?: (params: Request, source: Source) => Promise<Reply | { error: 'stale_pick' }>;
  }
}

const exampleJob: PickHeader = {
  job_id: 'WO-0000000000001042',
  part_number: 'ARM-35',
  revision: 'A',
  quantity: '5',
  required_on: '2026-12-28',
  released_at: '2026-12-24T13:00:00Z',
  completed_at: null,
};
const digest = 'd'.repeat(64);
const component = {
  part_number: 'CLIP-010',
  unit: 'EA',
  area: 'STORES',
  bin: 'A-12',
  line_id: '010',
} as const;
const steps = ['gather', 'stage', 'issue'] as const;
const checkedAt = '2026-12-24T13:05:00Z';

// Each story gets its own in-memory ticket. Refuse anything beyond this one scripted exercise.
export function createPickFixture(job = exampleJob) {
  const history: PickHistory[] = [];
  return (params: Request, source: Source): Reply => {
    const { context, generation_id } = source;
    const envelope = { context, contract: 'companion-v1' as const };
    const body = JSON.parse(params.body) as PickJobsQuery | PickSheetQuery | PickCommand;
    if (
      body.expected_context.actor_sid !== context.actor_sid ||
      body.expected_context.instance_id !== context.instance_id
    )
      throw Error('Pick Lists guide identity changed');
    if (params.path === '/picking/jobs')
      return { ...envelope, dispatch_available: true, jobs: [job], total: 1 };

    const count = history.length;
    if (params.path === '/picking/command' && 'move' in body) {
      const { move } = body;
      const gather = count === 0;
      if (
        !params.commandId ||
        body.expected_generation !== generation_id ||
        body.expected_revision !== String(count) ||
        body.job_id !== job.job_id ||
        body.job_digest !== digest ||
        move.action !== steps[count] ||
        move.quantity !== '3' ||
        move.serial ||
        move.unit_cost ||
        (gather
          ? move.area !== component.area ||
            move.line_id !== component.line_id ||
            move.lot !== 'L-7' ||
            move.scan_id !== 'T-1042'
          : move.reference !== String(count) || move.scan_id || move.lot)
      )
        throw Error('Unexpected Pick Lists guide movement');
      const previous = history[0];
      if (previous) {
        previous.open_quantity = '0';
        previous.reversible = false;
      }
      const revision = String(count + 1);
      history.unshift({
        revision,
        generation_id,
        actor: context.actor_sid,
        actor_name: 'Casey Stone',
        recorded_at: '2026-12-24T13:1' + revision + ':00Z',
        open_quantity: '3',
        reversible: true,
        reversed_by: null,
        movement: {
          ...component,
          job_id: job.job_id,
          job_digest: digest,
          action: move.action,
          quantity: move.quantity,
          stock_change: gather ? '-3' : '0',
          reference: move.reference ?? null,
          lot: move.lot ?? previous?.movement.lot ?? null,
          serial: null,
          scan_id: move.scan_id ?? null,
          reason: null,
        },
      });
      return { ...envelope, revision };
    }
    if (params.path !== '/picking/sheet') throw Error('Unknown Pick Lists guide request');
    const { work_orders, job_ids } = body as PickSheetQuery;
    const ticket = work_orders?.[0];
    if (
      ticket
        ? work_orders?.length !== 1 ||
          ticket.work_order !== 'P-17' ||
          ticket.part_number !== job.part_number ||
          ticket.quantity !== 5 ||
          count
        : job_ids?.length !== 1 || job_ids[0] !== job.job_id
    )
      throw Error('Unexpected Pick Lists guide selection');
    const job_id = ticket?.work_order ?? job.job_id;
    const issued = count === 3 ? '3' : '0';
    return {
      ...envelope,
      generation_id,
      revision: String(count),
      can_record: !ticket,
      can_supervise: true,
      business_date: '2026-12-24',
      source_check: {
        checked_at: checkedAt,
        last_success_at: checkedAt,
        outcome: 'unchanged',
        overdue: false,
      },
      plan: {
        jobs: [
          {
            ...job,
            job_id,
            can_open_work: false,
            required_on: ticket ? null : job.required_on,
            released_at: ticket ? null : job.released_at,
            job_digest: digest,
            unit: 'EA',
            finished: '0',
            remaining_output: '5',
            receivable: issued,
            unpriced: count === 3,
            wip_value: '0',
            output_value: '0',
            scrap_value: '0',
            problem: null,
          },
        ],
        history: structuredClone(history),
        rows: [
          {
            ...component,
            job_id,
            description: 'Retaining clip',
            required: '5',
            free: count ? '0' : '3',
            remaining: count ? '2' : '5',
            suggested: count ? '0' : '3',
            short: '2',
            gathered: count === 1 ? '3' : '0',
            staged: count === 2 ? '3' : '0',
            issued,
            returned: '0',
            scrapped: '0',
            consumed: '0',
            wip: issued,
            trace: count ? ['Lot L-7 / #' + count + ' · 3 EA'] : [],
            problem: null,
          },
        ],
      },
    };
  };
}

export async function registerPickFixture(page: Page) {
  await page.exposeFunction('__pickFixture', createPickFixture());
}

// Read-only sheet for the traveler in dispatchFixture. Do not allow this example to book movements.
export async function registerAssignedPick(page: Page, id: string, canOpenWork = true) {
  const sourceJob: PickHeader = {
    ...exampleJob,
    job_id: id,
    part_number: 'KIT-08',
    revision: 'C',
    quantity: '8',
    required_on: '2026-10-16',
    released_at: '2026-10-14T14:00:00Z',
  };
  const read = createPickFixture(sourceJob);
  await page.exposeFunction('__pickFixture', (params: Request, source: Source) => {
    if (params.path === '/picking/command') throw Error('Opening a job does not issue material');
    const result = read(params, source);
    if ('plan' in result) {
      result.plan.jobs[0].remaining_output = '8';
      result.plan.jobs[0].can_open_work = canOpenWork;
      Object.assign(result.plan.rows[0], {
        part_number: 'FAB-001',
        description: 'Boom mounting bracket',
        required: '16',
        remaining: '16',
        free: '3',
        suggested: '3',
        short: '13',
      });
    }
    return result;
  });
}

// Rehearse the end of a floor trip. All three were staged, but only two
// were issued. Each spare has to go back against its own open movement.
const excessHistory = [
  { action: 'gather', quantity: '3', reference: null, reason: null, stock_change: '-3' },
  { action: 'stage', quantity: '3', reference: '1', reason: null, stock_change: '0' },
  { action: 'issue', quantity: '2', reference: '2', reason: null, stock_change: '0' },
  {
    action: 'put_back',
    quantity: '1',
    reference: '2',
    reason: 'Unused staged clip',
    stock_change: '1',
  },
  {
    action: 'return',
    quantity: '1',
    reference: '3',
    reason: 'Unused issued clip',
    stock_change: '1',
  },
] as const;

export function createExcessPickFixture() {
  const read = createPickFixture();
  const receipts = new Map<string, { body: string; receipt: PickReceipt }>();
  return (params: Request, source: Source): Reply => {
    const { context, generation_id } = source;
    const revision = 3 + receipts.size;
    if (params.path === '/picking/command') {
      const body = JSON.parse(params.body) as PickCommand;
      if (
        !params.commandId ||
        body.expected_context.actor_sid !== context.actor_sid ||
        body.expected_context.instance_id !== context.instance_id ||
        body.expected_generation !== generation_id ||
        body.job_id !== exampleJob.job_id ||
        body.job_digest !== digest
      )
        throw Error('Return must use the original employee, source and released job');
      const previous = receipts.get(params.commandId);
      if (previous) {
        if (previous.body !== params.body) throw Error('Changed return details');
        return previous.receipt;
      }
      const next = excessHistory[revision];
      const { move } = body;
      if (
        !next ||
        body.expected_revision !== String(revision) ||
        Object.keys(move).length !== 4 ||
        move.action !== next.action ||
        move.reference !== next.reference ||
        move.quantity !== next.quantity ||
        move.reason !== next.reason
      )
        throw Error('Unexpected excess pick movement');
      const receipt: PickReceipt = {
        contract: 'companion-v1',
        context,
        revision: String(revision + 1),
      };
      receipts.set(params.commandId, { body: params.body, receipt });
      return receipt;
    }
    const sheet = read(params, source);
    if (!('plan' in sheet)) return sheet;
    if (!sheet.can_record) throw Error('A paper Work Order cannot return stock');
    const staged = revision === 3 ? '1' : '0';
    const wip = revision === 5 ? '1' : '2';
    const free = String(revision - 3);
    sheet.can_supervise = false;
    sheet.revision = String(revision);
    const { plan } = sheet;
    plan.journal = { page: 1, pages: 1, total: revision, view: 'all' };
    plan.history = excessHistory
      .slice(0, revision)
      .map(
        (move, index): PickHistory => ({
          revision: String(index + 1),
          actor: context.actor_sid,
          actor_name: 'Casey Stone',
          generation_id,
          recorded_at: '2026-12-24T13:1' + (index + 1) + ':00Z',
          open_quantity: move.action === 'stage' ? staged : move.action === 'issue' ? wip : '0',
          reversible: false,
          reversed_by: null,
          movement: {
            ...component,
            ...move,
            job_id: exampleJob.job_id,
            job_digest: digest,
            lot: 'L-7',
            serial: null,
            scan_id: move.action === 'gather' ? 'T-1042' : null,
          },
        }),
      )
      .reverse();
    plan.jobs[0] = {
      ...plan.jobs[0],
      receivable: wip,
      unpriced: true,
      wip_value: null,
      output_value: null,
      scrap_value: null,
    };
    plan.rows[0] = {
      ...plan.rows[0],
      staged,
      issued: '2',
      wip,
      returned: revision === 5 ? '1' : '0',
      remaining: String(2 + Number(free)),
      free,
      suggested: free,
      trace: [...(staged === '1' ? ['Lot L-7 / #2 · 1 EA'] : []), 'Lot L-7 / #3 · ' + wip + ' EA'],
    };
    return sheet;
  };
}

export async function registerExcessPickFixture(page: Page) {
  await page.exposeFunction('__pickFixture', createExcessPickFixture());
}
