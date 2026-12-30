import { sameContext, canonicalUuid, counter } from '../lib/remoteProtocol';
import type { ReceiptCounts } from './sessionWork';
import { retainedWrite } from './buyerCommand';
import {
  changeScheduleScenario,
  listScheduleScenarios,
  openScheduleScenario,
  previewProductionSchedule,
  queryScheduleSources,
} from './client';
import type {
  ScheduleChangeResult,
  ScheduleCommand,
  ScheduleDraft,
  ScheduleListResult,
  SchedulePreviewResult,
  ScheduleRecord,
  ScheduleSearch,
  ScheduleSourcePage,
  ServiceContext,
} from './generated/types.gen';

const headers = { 'X-PCMRP-Contract': 'companion-v1' } as const;
const messages: Record<string, string> = {
  schedule_limit: 'This comparison is too large. Select fewer builds or a smaller set of changes.',
  schedule_inputs_changed: 'Planning inputs changed. Refresh demand and run the comparison again.',
  stale_schedule: 'Someone changed this scenario. Reopen its latest revision before editing.',
  schedule_transition:
    'The status changed. Reopen this scenario to check which actions are available.',
  schedule_already_firm:
    'Check existing pilot schedules for this part. The release may already be booked.',
  schedule_blocked: 'Resolve the missing inputs before supervisor review.',
  schedule_unverified: 'The current source has no recent successful check. Refresh before review.',
  schedule_not_linked:
    'Firming needs one verified pilot release and a complete, feasible schedule.',
  changed_command:
    'The same request was used for a different change. Open the saved scenario to check its history.',
  invalid_schedule: 'Check dates, quantities and work center dependencies.',
};

type Reply<T> = {
  response?: Response;
  data?: T;
  error?: { error?: string; message?: string | null };
};
type Selection = Pick<ScheduleSourcePage, 'generation_id' | 'policy_revision'>;
export type PlanningChange = Omit<ScheduleCommand, 'expected_context'>;
export type PlanningClient = ReturnType<typeof scheduleClient>;
export class UnconfirmedPlanningChange extends Error {}

export function scheduleClient(context: ServiceContext, lost: () => void, counts?: ReceiptCounts) {
  function checked<T extends { contract: string; context: ServiceContext }>(
    reply: Reply<T>,
    signal: AbortSignal,
    write = false,
  ) {
    signal.throwIfAborted();
    const { response, data, error } = reply;
    const status = response?.status;
    if (
      status === 401 ||
      status === 403 ||
      error?.error === 'context_changed' ||
      (data && !sameContext(context, data.context))
    ) {
      lost();
      throw new Error('Your Planning access changed. Reconnect before continuing.');
    }
    if (status === 409)
      throw new Error(
        error?.message || messages[error?.error ?? ''] || 'Reopen the latest scenario.',
      );
    if (status === 400 || status === 422)
      throw new Error('Check required fields, decimal quantities and valid calendar dates.');
    if (status === 404 || status === 426)
      throw new Error('Planning is unavailable on this service version.');
    if (status !== 200 || data?.contract !== 'companion-v1') {
      if (write)
        throw new UnconfirmedPlanningChange(
          'Could not confirm this decision. Retry with the same details or check saved scenarios.',
        );
      throw new Error('Planning could not be loaded. Try Refresh.');
    }
    return data;
  }

  return {
    async sources(find: ScheduleSearch, signal: AbortSignal) {
      return checked<ScheduleSourcePage>(
        await queryScheduleSources({
          headers,
          body: { expected_context: context, find },
          signal,
        }),
        signal,
      );
    },
    async list(offset: number, signal: AbortSignal) {
      return checked<ScheduleListResult>(
        await listScheduleScenarios({
          headers,
          body: { expected_context: context, offset },
          signal,
        }),
        signal,
      );
    },
    async open(scenario_id: string, signal: AbortSignal, revision?: string, history_offset = 0) {
      const record = checked<ScheduleRecord>(
        await openScheduleScenario({
          headers,
          body: { expected_context: context, scenario_id, revision, history_offset },
          signal,
        }),
        signal,
      );
      if (
        record.entry.scenario_id !== scenario_id ||
        record.entry.revision !== (revision ?? record.latest_revision)
      )
        throw new Error('The requested revision could not be confirmed. Reopen the scenario.');
      return record;
    },
    async preview(source: Selection, draft: ScheduleDraft, signal: AbortSignal) {
      const { generation_id, policy_revision } = source;
      const { run } = checked<SchedulePreviewResult>(
        await previewProductionSchedule({
          headers,
          body: { expected_context: context, generation_id, policy_revision, draft },
          signal,
        }),
        signal,
      );
      if (
        run.generation_id !== generation_id ||
        run.policy_revision !== policy_revision ||
        JSON.stringify(run.draft.demand_ids) !== JSON.stringify(draft.demand_ids)
      )
        throw new Error(messages.schedule_inputs_changed);
      return run;
    },
    async change(change: PlanningChange, signal: AbortSignal) {
      const body = { ...change, expected_context: context };
      return retainedWrite(
        'planning',
        context,
        body,
        async (id) => {
          counts?.sent(id);
          const reply = await changeScheduleScenario({
            headers: { ...headers, 'X-PCMRP-Command-Id': id },
            body,
            signal,
          });
          counts?.responded(id, reply.response?.status);
          const receipt = checked<ScheduleChangeResult>(reply, signal, true);
          if (
            !canonicalUuid(receipt.scenario_id) ||
            !counter(receipt.revision) ||
            receipt.action !== change.action ||
            (change.scenario_id && receipt.scenario_id !== change.scenario_id) ||
            BigInt(receipt.revision) !== BigInt(change.expected_revision) + 1n
          )
            throw new UnconfirmedPlanningChange(
              'Could not confirm the saved revision. Check saved scenarios before retrying.',
            );
          counts?.verified(id);
          return receipt;
        },
        signal,
      );
    },
  };
}
