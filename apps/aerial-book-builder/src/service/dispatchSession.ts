import { canonicalUuid, counter, isContext, record, sameContext } from '../lib/remoteProtocol';
import {
  changeDispatchJob,
  listDispatchQueue,
  listDispatchSources,
  previewDispatchRelease,
  readDispatchJob,
  readDispatchReceipt,
  releaseDispatchJob,
} from './client';
import type {
  DispatchChange,
  DispatchJob,
  DispatchPreview,
  DispatchQueue,
  DispatchQueueQuery,
  DispatchReceipt,
  DispatchRelease,
  DispatchRoute,
  DispatchSelection,
  DispatchSources,
  DispatchSourcesQuery,
  ServiceContext,
  UserAccessResponse,
} from './generated/types.gen';

import type { CompanyLink } from './companyLinks';
import { DispatchDraft } from './dispatchDraft';
import { millionths, validQuantity } from './dispatchFormat';

type ActorView = Pick<UserAccessResponse, 'role' | 'context'>;
type Journal = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
type Command = DispatchChange | DispatchRelease;
export type WorkAction = DispatchChange['action'];
type Message = { contract?: string; context: ServiceContext };
type ResponseFields<T> = { data?: T; error?: unknown; response?: Response };
const headers = { 'X-PCMRP-Contract': 'companion-v1' } as const;
const jobId = /^WO-[0-9A-F]{16}$/;
const unavailableSave =
  'This save cannot be retried. Have a supervisor verify the recorded work before entering anything again.';

export function dispatchAccess(
  access: UserAccessResponse | null,
  source: ActorView | null,
  sid: string | null,
) {
  return (
    !!access &&
    !!source &&
    access.role === source.role &&
    isContext(access.context) &&
    access.context.actor_sid === sid &&
    sameContext(access.context, source.context) &&
    access.systems?.enabled.includes('dispatch') === true
  );
}

/** A hidden dispatch form belongs to one account and its current authority. */
export function dispatchScope(
  access: UserAccessResponse | null,
  live: UserAccessResponse | null,
  source: ActorView | null,
  sid: string | null,
) {
  const supervisor = access?.systems?.supervised.includes('dispatch');
  if (
    !access ||
    !dispatchAccess(access, source, sid) ||
    !dispatchAccess(live, access, sid) ||
    access.systems?.revision !== live?.systems?.revision ||
    supervisor !== live?.systems?.supervised.includes('dispatch')
  )
    return null;
  return JSON.stringify([
    access.context.instance_id,
    sid,
    access.role,
    supervisor,
    access.systems?.revision,
  ]);
}

type Destination = {
  initialJobId?: string;
  link?: CompanyLink;
  packet?: { job_id: string; part_number: string };
};

const messages: Record<string, string> = {
  dispatch_source: 'The published source changed. Search for the order again before release.',
  dispatch_demand:
    'Check the open quantity and prior releases. Use a unique reference for a separate build.',
  dispatch_reconcile:
    'Release stopped. Reconcile the sales line, shipped quantity and finished Work Orders before trying again.',
  dispatch_units: 'A stock unit is missing. Verify the part master before release.',
  dispatch_bom:
    'The effective BOM could not be verified. Check line quantities, dates and component identities.',
  dispatch_packet:
    'Use your own unlinked Work Order PDF with the same build date, source, revision, quantity and components.',
  dispatch_quantity:
    'Check the remaining quantity and any scrap that needs a replacement decision.',
  dispatch_state: 'This operation is no longer available. Refresh the job and check its status.',
  dispatch_team: 'The other workers must pause before you finish this operation.',
  dispatch_dependency:
    'Complete the preceding operations first. A correction cannot invalidate work already started.',
  dispatch_overlap: 'You have an active clock. Pause that operation before starting another.',
  dispatch_staff:
    'Check that the chosen employees are enabled for My Work and the assignment has changed.',
  dispatch_review:
    'Review the original entry and resolve any pending correction before continuing.',
  dispatch_changed: 'Someone changed the job or its inputs. Refresh and review the latest version.',
  dispatch_time:
    'Check the labor interval. A correction must stay within the original clock times.',
  changed_command: 'This confirmation belongs to a different action. Check the latest job history.',
  not_found:
    'No matching release is available to this employee. Check the traveler ID and your assignment.',
  invalid: 'Check quantities, dates, assignments and the reason for this action.',
  capacity: 'The service is busy. Try again shortly.',
};
class AccessLost extends Error {}
class Refused extends Error {
  readonly code: string;
  constructor(code: string) {
    super(
      messages[code] ?? 'The service declined this action. Refresh My Work and check the details.',
    );
    this.code = code;
  }
}

type WorkState = {
  queue: DispatchQueue | null;
  query: DispatchQueueQuery;
  job: DispatchJob | null;
  draft: DispatchDraft | null;
  sources: DispatchSources | null;
  sourceQuery: DispatchSourcesQuery;
  review: { selection: DispatchSelection; preview: DispatchPreview } | null;
  busy: boolean;
  lost: boolean;
  error: string;
  notice: string;
  pending: string | null;
  canRetry: boolean;
  checkedMissing: boolean;
  stale: boolean;
};

function empty(): WorkState {
  return {
    queue: null,
    query: {},
    job: null,
    draft: null,
    sources: null,
    sourceQuery: {},
    review: null,
    busy: false,
    lost: false,
    error: '',
    notice: '',
    pending: null,
    canRetry: false,
    checkedMissing: false,
    stale: false,
  };
}

/** One identity and one request at a time. A pending receipt key never contains quantities or staff notes. */
export class DispatchSession {
  readonly context: ServiceContext;
  readonly supervisor: boolean;
  private readonly onLoss: () => void;
  private readonly onConfirmed?: () => void;
  private readonly journal: Journal | null;
  private readonly key: string;
  private readonly listeners = new Set<() => void>();
  private state = empty();
  private request: AbortController | null = null;
  private attempt: Command | null = null;
  private visible = true;
  private openedLink?: CompanyLink | string;
  private resumeJob?: string;
  private readonly drafts = new Map<string, DispatchDraft>();

  constructor(
    context: ServiceContext,
    supervisor: boolean,
    storage: Journal | null,
    onLoss: () => void,
    onConfirmed?: () => void,
  ) {
    this.onConfirmed = onConfirmed;
    this.context = context;
    this.supervisor = supervisor;
    this.onLoss = onLoss;
    this.journal = storage;
    this.key = 'companion:dispatch:' + context.instance_id + '/' + context.actor_sid;
    this.state.pending = this.pendingKey();
  }
  get unsavedJobs() {
    let count = 0;
    for (const [id, draft] of this.drafts) {
      if (!draft.dirty || (this.attempt && 'job_id' in this.attempt && this.attempt.job_id === id))
        continue;
      count++;
    }
    return count;
  }
  private pendingKey() {
    try {
      const key = this.journal?.getItem(this.key);
      return canonicalUuid(key) ? key : null;
    } catch {
      // This window can still reconcile a lost reply while it remains open.
      return null;
    }
  }
  getSnapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  // Keep only the bookmark, private edits and uncertain command. Never carry
  // an earlier assignment's details or retry permission through Back.
  stop = () => {
    this.visible = false;
    this.request?.abort();
    this.request = null;
    this.update({
      busy: false,
      job: null,
      queue: null,
      draft: null,
      canRetry: false,
      stale: false,
      notice: '',
      error: '',
    });
  };
  activate = ({ initialJobId, link, packet }: Destination = {}) => {
    this.visible = true;
    if (this.state.lost) return;
    const pending = this.state.pending ?? this.pendingKey();
    if (pending) {
      this.update({ pending, job: null, draft: null, queue: null, canRetry: false });
      if (!this.attempt) return;
      return this.run(async (signal) => {
        const authorized = await this.verifyAttempt(signal);
        this.update({
          canRetry: authorized && this.state.checkedMissing,
          notice: authorized ? '' : unavailableSave,
        });
      });
    }
    // Back restores a visit object. A new click on a Pick List gets a new
    // object, even if the employee previously opened that exact job.
    const id = initialJobId?.trim().toUpperCase();
    const destination = link ?? id;
    const fresh = id && destination !== this.openedLink;
    const requested = fresh ? id : this.resumeJob;
    const operation =
      fresh && link?.target.page === 'dispatch' && link.target.initialJobId === id
        ? link.target.initialOperation
        : undefined;
    if (requested) {
      return this.run(async (signal) => {
        if (!jobId.test(requested))
          throw new Error('Enter the WO- identifier printed on the traveler.');
        await this.openJob(requested, signal, this.drafts.get(requested)?.before, true, operation);
        if (requested === id) this.openedLink = destination;
      });
    }
    if (this.state.sources) return;
    if (packet && this.supervisor && !this.state.queue)
      return this.openPacket(packet.job_id, packet.part_number);
    return this.list();
  };
  private update(change: Partial<WorkState>) {
    this.state = { ...this.state, ...change };
    this.listeners.forEach((listener) => listener());
  }

  private async read<T extends Message>(
    result: Promise<ResponseFields<T>>,
    signal: AbortSignal,
  ): Promise<T> {
    const { response, data, error } = await result;
    signal.throwIfAborted();
    const status = response?.status;
    const code = record(error) && typeof error.error === 'string' ? error.error : '';
    if (status === 401 || status === 403 || code === 'context_changed') throw new AccessLost();
    if (status !== 200 || !data || data.contract !== 'companion-v1') {
      if (status && [400, 404, 409, 422].includes(status)) throw new Refused(code);
      throw new Error(
        messages[code] ??
          'The service could not confirm this request. Check the connection and refresh.',
      );
    }
    if (
      !sameContext(data.context, this.context) ||
      ('supervisor' in data && data.supervisor !== this.supervisor)
    )
      throw new AccessLost();
    return data;
  }

  private async run(work: (signal: AbortSignal) => Promise<void>) {
    if (!this.visible || this.request || this.state.lost) return;
    const request = new AbortController();
    this.request = request;
    this.update({ busy: true, error: '', notice: '' });
    try {
      await work(request.signal);
    } catch (error) {
      if (request.signal.aborted) return;
      if (error instanceof AccessLost) {
        this.attempt = null;
        this.drafts.clear();
        this.resumeJob = undefined;
        this.openedLink = undefined;
        this.update({ ...empty(), lost: true });
        this.onLoss();
      } else {
        const missing = error instanceof Refused && error.code === 'not_found';
        this.update({
          error: this.state.pending
            ? 'The last save is unconfirmed. Check its receipt before recording anything else.'
            : error instanceof Error
              ? error.message
              : 'Could not load My Work.',
          stale: !!this.state.job,
          ...(missing || this.state.pending
            ? { job: null, queue: null, draft: null, canRetry: false }
            : {}),
        });
      }
    } finally {
      if (this.request === request) {
        this.request = null;
        this.update({ busy: false });
      }
    }
  }

  private async readQueue(query: DispatchQueueQuery, signal: AbortSignal) {
    const queue = await this.read(listDispatchQueue({ body: query, headers, signal }), signal);
    if (queue.employee?.sid !== this.context.actor_sid || !Array.isArray(queue.items))
      throw new AccessLost();
    return queue;
  }

  list = (query: DispatchQueueQuery = this.state.query) =>
    this.run(async (signal) => {
      const queue = await this.readQueue(query, signal);
      this.resumeJob = undefined;
      this.update({
        queue,
        query,
        job: null,
        draft: null,
        review: null,
        sources: null,
        stale: false,
      });
    });

  private forgetJob(id: string) {
    this.drafts.delete(id);
    if (this.resumeJob === id) {
      this.resumeJob = undefined;
      this.openedLink = undefined;
    }
    if (this.attempt && 'action' in this.attempt && this.attempt.job_id === id) this.attempt = null;
  }
  private async openJob(
    id: string,
    signal: AbortSignal,
    before?: string,
    returning = false,
    operation?: number | 'working',
  ) {
    let job: DispatchJob;
    try {
      job = await this.read(
        readDispatchJob({ headers, body: { job_id: id, before_version: before }, signal }),
        signal,
      );
    } catch (error) {
      if (error instanceof Refused && error.code === 'not_found') this.forgetJob(id);
      throw error;
    }
    if (job.employee?.sid !== this.context.actor_sid) throw new AccessLost();
    if (
      job.job_id !== id ||
      !counter(job.version) ||
      !Array.isArray(job.operations) ||
      !job.operations.length ||
      !Array.isArray(job.source?.components) ||
      !Array.isArray(job.events) ||
      !Array.isArray(job.sessions)
    )
      throw new Error('The job could not be verified. Refresh before recording work.');
    // Someone can keep access to another step on this job. Check the pending
    // step before publishing a snapshot, even briefly, to the UI.
    const command = this.attempt;
    const action = command && 'action' in command && command.job_id === id ? command.action : null;
    const assigned =
      action && 'operation_id' in action && action.kind !== 'assign' && action.kind !== 'replace'
        ? job.operations[action.operation_id - 1]?.assigned === true
        : this.supervisor || job.operations.some((step) => step.assigned === true);
    if (!assigned) {
      this.forgetJob(id);
      throw new Refused('not_found');
    }
    // Reattach only the inputs for this authorized job at this exact version.
    // A new assignment or output invalidates the old worker's form.
    const previous = this.drafts.get(id);
    const changed = !!previous && previous.version !== job.version;
    const draft =
      previous && !changed ? previous : new DispatchDraft(job.version, () => this.update({}));
    // A fresh queue selection or operation link takes precedence over the
    // last tab. Back and history paging still restore that tab and its edits.
    const selected =
      operation === 'working'
        ? job.operations.find((step) => step.working)?.progress.operation_id
        : operation;
    if (selected && job.operations[selected - 1]?.progress?.operation_id === selected)
      draft.write('operation', selected);
    draft.before = job.before_version ?? undefined;
    this.drafts.set(id, draft);
    this.resumeJob = id;
    const stale = returning && (changed || draft.needsRefresh);
    draft.needsRefresh = stale;
    this.update({
      job,
      draft,
      sources: null,
      review: null,
      stale,
      ...(stale
        ? {
            notice:
              'The job changed while you were away. Previous entries were left unsent. Review and refresh before continuing.',
          }
        : {}),
    });
    return job;
  }
  lookup = (text: string, before?: string, operation?: number | 'working') =>
    this.run(async (signal) => {
      const id = text.trim().toUpperCase();
      if (!jobId.test(id)) throw new Error('Enter the WO- identifier printed on the traveler.');
      await this.openJob(id, signal, before, false, operation);
    });
  print = (print: (job: DispatchJob) => void) =>
    this.run(async (signal) => {
      const current = this.state.job;
      if (!current) return;
      const latest = await this.openJob(current.job_id, signal);
      signal.throwIfAborted();
      if (latest.version !== current.version) {
        this.update({ notice: 'The job changed. Review the current version before printing.' });
        return;
      }
      print(latest);
    });

  openPacket = (packetId: string, partNumber: string) =>
    this.run(async (signal) => {
      if (!this.supervisor) throw new AccessLost();
      const queue = await this.readQueue(
        { scope: 'team', state: 'all', packet_id: packetId, query: partNumber },
        signal,
      );
      const linked = queue.items.find((row) => row.part_number === partNumber);
      if (linked) await this.openJob(linked.job_id, signal);
      else {
        await this.readSources({ origin: 'assembly', query: partNumber }, signal);
        this.update({
          notice: 'Preparation only. No released job is linked to this Work Order packet.',
        });
      }
    });

  sources = (query: DispatchSourcesQuery = {}) =>
    this.run((signal) => this.readSources(query, signal));

  private async readSources(query: DispatchSourcesQuery, signal: AbortSignal) {
    if (!this.supervisor) throw new AccessLost();
    const sources = await this.read(listDispatchSources({ headers, body: query, signal }), signal);
    if (!Array.isArray(sources.items) || !Array.isArray(sources.employees))
      throw new Error('The order list is unavailable.');
    this.resumeJob = undefined;
    this.update({
      sources,
      sourceQuery: query,
      job: null,
      draft: null,
      review: null,
      stale: false,
    });
  }

  preview = (selection: DispatchSelection) =>
    this.run(async (signal) => {
      if (!this.supervisor) throw new AccessLost();
      const preview = await this.read(
        previewDispatchRelease({ headers, body: selection, signal }),
        signal,
      );
      if (
        preview.source?.part_number !== selection.part_number ||
        preview.source.generation_id !== selection.generation_id ||
        preview.source.policy_revision !== selection.policy_revision ||
        preview.source.build_on !== selection.build_on ||
        preview.source.required_on !== selection.required_on ||
        !validQuantity(preview.source.quantity) ||
        millionths(preview.source.quantity) !== millionths(selection.quantity) ||
        (selection.demand_id
          ? preview.source.demand?.demand_id !== selection.demand_id
          : preview.source.demand?.reference !== selection.reference?.trim()) ||
        preview.source.packet?.job_id !== (selection.packet_id ?? undefined) ||
        !preview.source.components?.length ||
        !preview.preview_id
      )
        throw new Error('This review no longer matches the selected assembly. Refresh the source.');
      this.update({ review: { selection, preview } });
    });
  editSelection = () => {
    if (this.visible) this.update({ review: null });
  };

  private clearAttempt() {
    try {
      if (this.journal && this.journal.getItem(this.key) === this.state.pending)
        this.journal.removeItem(this.key);
    } catch {
      /* A retained receipt is safe to check again. */
    }
    this.attempt = null;
    this.update({ pending: null, canRetry: false, checkedMissing: false });
  }
  private async confirmed(receipt: DispatchReceipt, signal: AbortSignal) {
    if (!jobId.test(receipt.job_id) || !counter(receipt.version))
      throw new Error('Unrecognized receipt.');
    const attempt = this.attempt;
    if (
      attempt &&
      ('action' in attempt
        ? receipt.job_id !== attempt.job_id ||
          receipt.kind !== attempt.action.kind ||
          BigInt(receipt.version) !== BigInt(attempt.expected_version) + 1n
        : receipt.kind !== 'release' || receipt.version !== '1')
    )
      throw new Error('The receipt did not match the action.');
    this.drafts.delete(receipt.job_id);
    this.clearAttempt();
    this.onConfirmed?.();
    this.update({ review: null, sources: null, job: null, draft: null, queue: null });
    await this.openJob(receipt.job_id, signal);
    this.update({ notice: 'Saved ' + receipt.job_id + ' · version ' + receipt.version + '.' });
  }
  private async post(command: Command, key: string, signal: AbortSignal) {
    const writeHeaders = { ...headers, 'X-PCMRP-Command-Id': key };
    let receipt: DispatchReceipt;
    try {
      const request =
        'action' in command
          ? changeDispatchJob({ headers: writeHeaders, body: command, signal })
          : releaseDispatchJob({ headers: writeHeaders, body: command, signal });
      receipt = await this.read(request, signal);
    } catch (error) {
      if (error instanceof Refused) {
        // A reassignment between verification and the locked server command
        // can also conceal an earlier success. Preserve its opaque key.
        if (error.code === 'not_found' && 'action' in command) this.forgetJob(command.job_id);
        else this.clearAttempt();
      }
      throw error;
    }
    await this.confirmed(receipt, signal);
  }
  private write(command: Command) {
    return this.run(async (signal) => {
      if (this.state.pending || this.state.stale) return;
      if (new TextEncoder().encode(JSON.stringify(command)).length > 256 * 1024)
        throw new Error(
          'This routing exceeds the service limit. Reduce the instruction text or number of linked items.',
        );
      const pending = this.pendingKey();
      if (pending) {
        this.update({
          pending,
          job: null,
          draft: null,
          queue: null,
          canRetry: false,
          checkedMissing: false,
        });
        return;
      }
      const key = crypto.randomUUID();
      this.attempt = command;
      try {
        this.journal?.setItem(this.key, key);
      } catch {
        /* Keep the attempt in memory. */
      }
      this.update({ pending: key, canRetry: false, checkedMissing: false });
      await this.post(command, key, signal);
    });
  }
  release = (route: DispatchRoute, shipmentConfirmed = false) => {
    const review = this.state.review;
    if (!this.supervisor || !review) return;
    const shipment = review.preview.shipment;
    if (shipment && !shipmentConfirmed) return;
    return this.write({
      expected_context: this.context,
      preview_id: review.preview.preview_id,
      ...(shipment ? { confirmed_shipments: shipment.job_ids } : {}),
      selection: review.selection,
      route,
    });
  };
  change = (action: WorkAction) => {
    const job = this.state.job;
    if (!job) return;
    return this.write({
      action,
      job_id: job.job_id,
      expected_context: this.context,
      expected_version: job.version,
    });
  };
  // A receipt 404 can also mean that a worker is no longer assigned. Only
  // the authenticated job read can restore the form and authorize a retry.
  private async verifyAttempt(signal: AbortSignal) {
    const command = this.attempt;
    if (!command) return false;
    if (!('action' in command)) return this.supervisor;
    this.update({ job: null, draft: null, queue: null, canRetry: false });
    try {
      const job = await this.openJob(
        command.job_id,
        signal,
        this.drafts.get(command.job_id)?.before,
        true,
      );
      if (job.version === command.expected_version) return true;
      this.attempt = null;
      return false;
    } catch (error) {
      if (error instanceof Refused && error.code === 'not_found') return false;
      throw error;
    }
  }
  recover = () =>
    this.run(async (signal) => {
      const key = this.state.pending;
      if (!key) return;
      this.update({ job: null, queue: null, draft: null, canRetry: false, checkedMissing: false });
      try {
        const receipt = await this.read(
          readDispatchReceipt({ headers, body: { command_id: key }, signal }),
          signal,
        );
        await this.confirmed(receipt, signal);
      } catch (error) {
        if (!(error instanceof Refused) || error.code !== 'not_found' || !this.state.pending)
          throw error;
        const canRetry = await this.verifyAttempt(signal);
        this.update({
          checkedMissing: true,
          canRetry,
          notice: canRetry
            ? 'No receipt is visible yet. Check the job history before making a new entry.'
            : unavailableSave,
        });
      }
    });
  retry = () =>
    this.run(async (signal) => {
      const { pending, canRetry } = this.state;
      if (!canRetry || !pending || !this.attempt) return;
      const command = this.attempt;
      if (!(await this.verifyAttempt(signal))) {
        this.update({ canRetry: false, notice: unavailableSave });
        return;
      }
      signal.throwIfAborted();
      // A receipt check predating this retry cannot establish its outcome.
      this.update({ canRetry: false, checkedMissing: false });
      await this.post(command, pending, signal);
    });
  returnAfterCheck = () => {
    if (!this.visible || !this.state.checkedMissing || this.request) return;
    this.clearAttempt();
    return this.list();
  };
}
