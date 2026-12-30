import type { Page } from '@playwright/test';
import type {
  ScheduleDraft,
  ScheduleEntry,
  ScheduleRun,
  ServiceContext,
} from '../../src/service/generated/types.gen';
import { planningScenario } from '../fixtures/planningScenario';

declare global {
  interface Window {
    __planningService?: (
      path: string,
      body: string,
      commandId?: string,
    ) => Promise<{ status: number; data: unknown }>;
  }
}

const scenarioId = '45454545-4545-4545-8545-454545454545';

// Fixed answers for the three synthetic comparisons in the written lessons.
// Reject any other combination instead of turning the fixture into a planner.
function sample(draft: ScheduleDraft): ScheduleRun {
  const run = structuredClone(planningScenario);
  const [frame, seal] = run.projection.lines!;
  if (
    draft.demand_ids.length !== 1 ||
    draft.demand_ids[0] !== frame.demand_id ||
    draft.required_on ||
    draft.start_on ||
    draft.dependencies?.length
  ) {
    throw new Error('Guide needs the original frame order and dates');
  }
  run.draft = draft;
  const center = draft.calendars?.[0];
  const move = draft.deliveries?.[0];
  if (center) {
    if (
      center.name !== 'Frame bench' ||
      center.owner !== 'Assembly' ||
      center.capacity !== 1 ||
      center.closed?.length ||
      center.weekdays?.join(',') !== '1,2,3,4,5' ||
      draft.rules?.[0]?.center !== center.name ||
      draft.rules?.[0]?.part_number !== 'FRAME' ||
      move
    ) {
      throw new Error('Guide needs the one-slot weekday frame bench');
    }
    run.preview_id = 'd'.repeat(64);
    frame.center = center.name;
    frame.issues = ['late'];
    frame.timing = {
      ...frame.timing,
      finite_start: '2027-01-08',
      finite_finish: '2027-01-11',
      days_late: 5,
      booked: ['2027-01-08', '2027-01-11'],
      calendar_wait: 2,
    };
    run.projection.blockers = [];
    run.firm_restrictions = ['captured_only', 'finish_unconfirmed'];
  } else if (move) {
    if (
      move.supply_id !== seal.receipts[0].supply_id ||
      move.quantity !== '6' ||
      move.available_on !== '2027-01-04' ||
      !move.keep_balance
    )
      throw new Error('Guide needs all six seals moved to Monday');
    run.preview_id = 'e'.repeat(64);
    seal.receipts[0].available_on = move.available_on;
    seal.timing = {
      ...seal.timing,
      forward_finish: '2027-01-04',
      finite_finish: '2027-01-04',
      days_late: 0,
    };
    seal.issues = [];
    frame.timing = {
      ...frame.timing,
      forward_start: '2027-01-04',
      forward_finish: '2027-01-05',
      limiting: null,
    };
    run.projection.impacts = [
      {
        part_number: 'SEAL',
        demand_id: frame.demand_id,
        before: '0',
        after: '0',
        prior_gross: '6',
        next_gross: '6',
        prior_stock: '0',
        next_stock: '0',
        prior_receipt: '2027-01-08',
        next_receipt: '2027-01-04',
        prior_supply: '6',
        next_supply: '6',
      },
    ];
    run.firm_restrictions.push('simulated_commitment');
  }
  return run;
}

export function planningGuideFixture() {
  const { generation_id, policy_revision, check, inputs, projection } = planningScenario;
  let run: ScheduleRun | undefined;
  let entry: ScheduleEntry | undefined;
  let saved: ScheduleRun | undefined;
  return (path: string, body: string, commandId?: string): { status: number; data: unknown } => {
    const request = JSON.parse(body);
    const context: ServiceContext = request.expected_context;
    if (!context?.actor_sid || !context.instance_id) throw new Error('Missing synthetic employee');
    const ok = (data: object) => ({
      status: 200,
      data: { contract: 'companion-v1', context, ...data },
    });
    switch (path) {
      case '/schedule/sources':
        return ok({
          generation_id,
          policy_revision,
          check,
          inputs,
          projection: { ...projection, lines: [], blockers: [] },
        });
      case '/schedule/preview':
        if (request.generation_id !== generation_id || request.policy_revision !== policy_revision)
          throw new Error('Unexpected guide selection');
        run = sample(request.draft);
        return ok({ run });
      case '/schedule/list':
        return ok({ entries: entry ? [entry] : [], more: false });
      case '/schedule/command':
        if (
          !commandId ||
          !run ||
          entry ||
          request.action !== 'save' ||
          request.scenario_id !== null ||
          request.expected_revision !== '0' ||
          request.preview_id !== run.preview_id ||
          !request.reason ||
          !request.name
        )
          throw new Error('Only a new example draft can be saved');
        saved = run;
        entry = {
          scenario_id: scenarioId,
          revision: '1',
          action: 'save',
          name: request.name,
          reason: request.reason,
          actor_sid: context.actor_sid,
          actor_name: 'Devon Bell',
          recorded_at: '2027-01-04T14:50:00Z',
          source_check: check,
        };
        return ok({ action: 'save', scenario_id: scenarioId, revision: '1' });
      case '/schedule/open':
        if (
          !entry ||
          request.scenario_id !== scenarioId ||
          (request.revision && request.revision !== '1')
        )
          throw new Error('Unknown guide draft');
        return ok({
          entry,
          run: saved,
          history: [entry],
          latest_revision: '1',
          more: false,
          current_check: check,
          stale: false,
        });
      default:
        throw new Error('Unknown planning guide request');
    }
  };
}

export async function registerPlanningGuide(page: Page) {
  await page.exposeFunction('__planningService', planningGuideFixture());
}
