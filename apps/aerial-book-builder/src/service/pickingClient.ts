import { counter, sameContext } from '../lib/remoteProtocol';
import { retainedWrite } from './buyerCommand';
import { listPickJobs, readPickSheet, recordPickMovement } from './client';
import type {
  PickCommand,
  PickJobsResponse,
  PickReceipt,
  PickSheetQuery,
  PickSheetResponse,
  ServiceContext,
} from './generated/types.gen';

const headers = { 'X-PCMRP-Contract': 'companion-v1' } as const;
export type Picker = {
  context: ServiceContext;
  generation: string;
  onAccessLost: () => void;
};
export type Selection = Omit<PickSheetQuery, 'expected_context'>;

const messages: Record<string, string> = {
  changed_command: 'That receipt belongs to different details. Refresh and check the journal.',
  stale_pick: 'The job, source or stock changed. Refresh and review the updated pick sheet.',
  pick_reference: 'That movement has too little left. Refresh and choose an open reference.',
  pick_reversal: 'Reverse the most recent active movement first. Check later use of this stock.',
  pick_scan: 'This ticket was already scanned. Check the journal before gathering more.',
  pick_serial: 'Check the serial, lot and area. A serial identifies exactly one unit.',
  pick_unit: 'Check the inventory unit against the release and the earlier movements.',
  pick_output:
    'Use a partial receipt for less than the balance. The final receipt takes the entire balance.',
  pick_wip: 'Issue enough material to cover this output. Check each line’s work in progress.',
  pick_short: 'The quantity exceeds free stock or open demand. Refresh to check both balances.',
  pick_missing: 'This job or part is unavailable. Check the number or choose another order.',
  pick_limit: 'The sheet is too large. Try a single order. This request recorded no movement.',
  pick_unverified:
    'The inventory check is overdue or unavailable. Wait for a successful check and refresh.',
  invalid: 'Check the quantities, references and required fields.',
};

export class PickRefused extends Error {}
export class UnconfirmedPick extends Error {
  constructor() {
    super('Could not confirm this movement. Retry the same entry or refresh to check its receipt.');
  }
}

type Envelope = PickReceipt | PickJobsResponse | PickSheetResponse;
type Reply<T> = { response?: Response; data?: T; error?: { error?: string } };
function checked<T extends Envelope>(reply: Reply<T>, owner: Picker, signal: AbortSignal): T {
  signal.throwIfAborted();
  const status = reply.response?.status;
  const failure = reply.error?.error ?? '';
  const data = reply.data;
  if (
    status === 401 ||
    status === 403 ||
    failure === 'context_changed' ||
    (data && !sameContext(data.context, owner.context))
  ) {
    owner.onAccessLost();
    throw new PickRefused('Your sign-in or access changed. Reopen Pick Lists.');
  }
  if (status === 409 || status === 400 || status === 422) {
    throw new PickRefused(
      messages[failure] ?? 'Check the pick sheet and refresh before continuing.',
    );
  }
  if (status !== 200 || data?.contract !== 'companion-v1') {
    throw new Error('Pick Lists is unavailable. Try Refresh.');
  }
  return data;
}

export async function loadPickJobs(owner: Picker, search: string, signal: AbortSignal) {
  const data = checked<PickJobsResponse>(
    await listPickJobs({
      headers,
      signal,
      body: { expected_context: owner.context, search: search.trim() },
    }),
    owner,
    signal,
  );
  if (!Array.isArray(data.jobs) || typeof data.dispatch_available !== 'boolean')
    throw new Error('Could not verify released jobs.');
  return data;
}

export async function loadSheet(owner: Picker, selection: Selection, signal: AbortSignal) {
  const data = checked<PickSheetResponse>(
    await readPickSheet({
      headers,
      signal,
      body: { ...selection, expected_context: owner.context },
    }),
    owner,
    signal,
  );
  const expected = new Set(
    selection.job_ids ?? selection.work_orders?.map((order) => order.work_order),
  );
  const page = selection.journal;
  if (
    page &&
    (data.revision !== page.revision ||
      data.plan?.journal?.page !== (page.page ?? 1) ||
      data.plan?.journal?.view !== (page.view ?? 'all') ||
      (page.links_revision &&
        !data.plan?.history?.some(
          (entry) =>
            entry.revision === page.links_revision && entry.links_page === (page.links_page ?? 1),
        )))
  ) {
    throw new PickRefused(messages.stale_pick);
  }
  if (
    data.generation_id !== owner.generation ||
    !counter(data.revision, true) ||
    !Array.isArray(data.plan?.rows) ||
    !Array.isArray(data.plan.history) ||
    data.plan.history.length > 25 ||
    !Array.isArray(data.plan.jobs) ||
    data.plan.jobs.length !== expected.size ||
    new Set(data.plan.jobs.map((job) => job.job_id)).size !== expected.size ||
    data.plan.jobs.some(
      (job) => !expected.has(job.job_id) || !!job.released_at !== !!selection.job_ids?.length,
    ) ||
    data.plan.rows.some((row) => !expected.has(row.job_id)) ||
    data.plan.history.some((event) => !expected.has(event.movement.job_id)) ||
    (selection.work_orders?.length && (data.can_record || data.plan.history.length))
  ) {
    throw new PickRefused(
      'The source or selected orders changed. Refresh Inventory and reopen this sheet.',
    );
  }
  return data;
}

// Reuse the authenticated sheet route, without pinning the old journal page.
// Only permissions leave this read. The displayed plan and draft keep their
// original movement revision even if stock changed during the detour.
export async function recheckPickWork(owner: Picker, jobIds: string[], signal: AbortSignal) {
  const latest = await loadSheet(owner, { job_ids: jobIds }, signal);
  const allowed = new Map<string, string>();
  for (const job of latest.plan.jobs) {
    if (job.can_open_work === true && job.job_digest) allowed.set(job.job_id, job.job_digest);
  }
  return allowed;
}

export async function postPick(owner: Picker, command: PickCommand, signal: AbortSignal) {
  if (
    !sameContext(owner.context, command.expected_context) ||
    command.expected_generation !== owner.generation
  ) {
    throw new PickRefused(messages.stale_pick);
  }
  return retainedWrite(
    'picking',
    owner.context,
    command,
    async (id) => {
      try {
        const response = await recordPickMovement({
          body: command,
          signal,
          headers: { ...headers, 'X-PCMRP-Command-Id': id },
        });
        const receipt = checked<PickReceipt>(response, owner, signal);
        if (
          !counter(receipt.revision) ||
          BigInt(receipt.revision) !== BigInt(command.expected_revision) + 1n
        )
          throw new UnconfirmedPick();
        return receipt.revision;
      } catch (error) {
        if (error instanceof PickRefused || signal.aborted) throw error;
        throw new UnconfirmedPick();
      }
    },
    signal,
  );
}
