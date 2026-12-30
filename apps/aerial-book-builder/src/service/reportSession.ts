import {
  calculateServiceReportTable,
  generateServiceReport,
  prepareServiceReport,
  queryInventory,
  readServiceReportJob,
} from './client';
import { CommandJournal, type RetainedCommand } from '../lib/commandJournal';
import { canonicalUuid, isContext, record, sameContext } from '../lib/remoteProtocol';
import { waitForJobStatus } from './jobStatusWait';
import { isProductionRefusal } from './productionReply';
import { PrintIntentJournal } from './reportPrintProtocol';
import {
  preparationJob,
  readReportBasis,
  readReportJob,
  readReportSnapshot,
  validReportIntent,
  validReportReference,
  reportScopeLabel,
} from './reportProtocol';
import type { ReportBasis, ReportIntent, ReportReference } from './reportProtocol';
import type { ReportTableBody, ReportWorkResponse, ServiceContext } from './generated/types.gen';

type Pending = RetainedCommand<ReportIntent>;
type Reply = { data?: unknown; error?: unknown; response?: { status: number } };
type Scope = Pick<ReportTableBody, 'aerials' | 'sales_order' | 'unit_types'>;
export type ReportSessionState = {
  basis: ReportBasis | null;
  references: readonly ReportReference[];
  removed: readonly ReportReference[];
  pending: readonly Pending[];
  selected: ReportWorkResponse | null;
  selectedId: string | null;
  online: boolean;
  blocked: boolean;
  busy: boolean;
  reading: boolean;
  storageError: boolean;
  historyFull: boolean;
  message: string;
};
const headers = { 'X-PCMRP-Contract': 'companion-v1' } as const;
const HISTORY_LIMIT = 256;
const RECOVERY_LIMIT = HISTORY_LIMIT + 16;
const INDEX_LIMIT = 1000;
const needSpace =
  'Free space in device storage before saving another Report. Existing requests and history are preserved.';
const occupying = (state: string) => ['queued', 'running', 'uncertain'].includes(state);
function dispatch(command: Pending, signal: AbortSignal): Promise<Reply> {
  const { kind, ...body } = command.body;
  const options = { signal, headers: { ...headers, 'X-PCMRP-Command-Id': command.id } };
  if (kind === 'table')
    return calculateServiceReportTable({ ...options, body: body as ReportTableBody });
  if (kind === 'prepare')
    return prepareServiceReport({
      ...options,
      body: body as Extract<ReportIntent, { kind: 'prepare' }>,
    });
  return generateServiceReport({
    ...options,
    body: body as Extract<ReportIntent, { kind: 'generate' }>,
  });
}
function sameBasis(
  left: Pick<ReportWorkResponse, 'generation_id' | 'policy_revision' | 'business_date'>,
  right: ReportBasis,
) {
  return (
    left.generation_id === right.generation_id &&
    left.policy_revision === right.policy_revision &&
    left.business_date === right.business_date
  );
}

/** Durable identities/intent; only explicit actions dispatch commands. */
export class ServiceReportSession {
  private readonly listeners = new Set<() => void>();
  private readonly journal: CommandJournal<ReportIntent>;
  private readonly instanceId: string;
  private readonly storage: Storage;
  private readonly prefix: string;
  private readonly removedPrefix: string;
  private references: ReportReference[] = [];
  private removed: ReportReference[] = [];
  private commands: Pending[] = [];
  private identity: ServiceContext | null = null;
  private lifetime: AbortController | null = null;
  private connection: Promise<boolean> | null = null;
  private reading = false;
  private state: ReportSessionState = {
    basis: null,
    references: [],
    removed: [],
    pending: [],
    selected: null,
    selectedId: null,
    online: false,
    blocked: false,
    busy: false,
    reading: false,
    storageError: false,
    historyFull: false,
    message: '',
  };

  constructor(instanceId: string, storage: Storage) {
    this.instanceId = instanceId;
    this.storage = storage;
    if (!canonicalUuid(instanceId)) throw new Error('Invalid Report service enrollment');
    this.prefix = `pcmrp-service:v1:${instanceId}:report-job:`;
    this.removedPrefix = `pcmrp-service:v1:${instanceId}:report-removed:`;
    this.journal = new CommandJournal(instanceId, storage, 'service-report', validReportIntent);
    try {
      this.reload();
    } catch {
      this.storageFailure('Report recovery storage is unavailable. New work is paused.');
    }
  }
  getSnapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private update(change: Partial<ReportSessionState>) {
    this.state = { ...this.state, ...change };
    this.listeners.forEach((listener) => listener());
  }
  private current(active: AbortController) {
    return this.lifetime === active && !active.signal.aborted;
  }
  private publishHistory() {
    const selectionRemoved = this.removed.some((item) => item.job_id === this.state.selectedId);
    this.update({
      ...(selectionRemoved ? { selected: null, selectedId: null } : {}),
      historyFull: this.references.length + this.commands.length >= HISTORY_LIMIT,
      removed: this.removed
        .filter((item) => sameContext(item.context, this.identity))
        .sort((a, b) => b.at.localeCompare(a.at)),
      references: this.references
        .filter((item) => sameContext(item.context, this.identity))
        .sort((a, b) => b.at.localeCompare(a.at) || a.job_id.localeCompare(b.job_id)),
      pending: this.commands.filter((item) =>
        sameContext(item.body.expected_context, this.identity),
      ),
    });
  }
  private reload() {
    if (this.storage.length > INDEX_LIMIT) throw new Error('Report history index exceeds limit');
    const references: ReportReference[] = [];
    const removed: ReportReference[] = [];
    for (let index = 0; index < this.storage.length; index++) {
      const key = this.storage.key(index);
      if (!key || (!key.startsWith(this.prefix) && !key.startsWith(this.removedPrefix))) continue;
      const archived = key.startsWith(this.removedPrefix);
      const text = this.storage.getItem(key);
      if (!text || new TextEncoder().encode(text).length > 256 * 1024)
        throw new Error('Invalid Report history');
      const value: unknown = JSON.parse(text);
      if (
        !validReportReference(value) ||
        value.context.instance_id !== this.instanceId ||
        key !== (archived ? this.removedPrefix : this.prefix) + value.job_id ||
        (archived && occupying(value.state))
      )
        throw new Error('Invalid Report history identity');
      if (archived) removed.push(value);
      else if (!this.storage.getItem(this.removedPrefix + value.job_id)) references.push(value);
    }
    if (references.length > RECOVERY_LIMIT) throw new Error('Report recovery history is full');
    this.references = references;
    this.removed = removed;
    this.commands = this.journal.load();
    this.publishHistory();
  }
  private save(reference: ReportReference) {
    if (!validReportReference(reference)) throw new Error('Invalid Report history');
    this.reload(); // Independent keys preserve another window's records.
    if (this.removed.some((item) => item.job_id === reference.job_id)) return false;
    const previous = this.references.find((item) => item.job_id === reference.job_id);
    if (previous) {
      if (
        !sameContext(previous.context, reference.context) ||
        previous.operation !== reference.operation ||
        !sameBasis(reference, { ...previous, expected_context: previous.context }) ||
        previous.preparation_id !== reference.preparation_id ||
        JSON.stringify(previous.table_request) !== JSON.stringify(reference.table_request)
      )
        throw new Error('Report history identity changed');
      if (BigInt(reference.state_revision) < BigInt(previous.state_revision)) return false;
      if (
        reference.state_revision === previous.state_revision &&
        (reference.state !== previous.state || reference.error !== previous.error)
      )
        throw new Error('Conflicting Report history revision');
      reference = {
        ...previous,
        state: reference.state,
        state_revision: reference.state_revision,
        error: reference.error,
      };
    } else if (this.references.length >= RECOVERY_LIMIT) {
      throw new Error('Report recovery history is full');
    }
    const text = JSON.stringify(reference),
      key = this.prefix + reference.job_id;
    if (!previous && this.storage.length >= INDEX_LIMIT)
      throw new Error('No room to retain a new Report history entry');
    this.storage.setItem(key, text);
    if (this.storage.getItem(this.removedPrefix + reference.job_id)) {
      this.reload();
      return false;
    }
    if (this.storage.getItem(key) !== text) throw new Error('Report history write failed');
    this.references = [
      ...this.references.filter((item) => item.job_id !== reference.job_id),
      reference,
    ];
    this.publishHistory();
    return true;
  }
  private storageFailure(message: string) {
    this.update({ storageError: true, message });
  }
  private block() {
    this.lifetime?.abort();
    this.update({
      online: false,
      blocked: true,
      basis: null,
      selected: null,
      selectedId: null,
      references: [],
      removed: [],
      pending: [],
      busy: false,
      reading: false,
      message:
        'Report access or the signed-in person changed. Close and reopen the app after access is restored.',
    });
  }
  private requireContext(value: unknown, expected: ServiceContext) {
    if (
      record(value) &&
      'context' in value &&
      (!isContext(value.context) || !sameContext(value.context, expected))
    ) {
      this.block();
      throw new Error('The signed-in Report person or service changed.');
    }
  }
  private requireAccess(reply: Reply) {
    if ([401, 403, 426].includes(reply.response?.status ?? 0)) {
      this.block();
      throw new Error('Report access is unavailable. Retained requests were not repeated.');
    }
  }
  start = () => {
    if (this.lifetime) throw new Error('Report session already started');
    const active = (this.lifetime = new AbortController());
    const changed = (event: StorageEvent) => {
      if (
        event.storageArea === this.storage &&
        (!event.key ||
          event.key.startsWith(this.prefix) ||
          event.key.startsWith(this.removedPrefix) ||
          this.journal.ownsKey(event.key))
      ) {
        try {
          this.reload();
        } catch {
          this.storageFailure('Report recovery storage changed unexpectedly. New work is paused.');
        }
      }
    };
    if (typeof window !== 'undefined') window.addEventListener('storage', changed);
    void this.watch(active);
    return () => {
      active.abort();
      if (typeof window !== 'undefined') window.removeEventListener('storage', changed);
      if (this.lifetime === active) {
        this.lifetime = null;
        this.update({ busy: false, reading: false, online: false });
      }
    };
  };
  refreshBasis = () => {
    if (this.connection) return this.connection;
    const active = this.lifetime;
    if (!active || active.signal.aborted || this.state.blocked) return Promise.resolve(false);
    this.connection = (async () => {
      try {
        const reply = await queryInventory({ headers, signal: active.signal, body: { limit: 1 } });
        if (!this.current(active)) return false;
        this.requireAccess(reply);
        if (reply.response?.status !== 200)
          throw new Error('The Report source could not be reached.');
        const selected = readReportBasis(reply.data, this.instanceId);
        if (this.identity && !sameContext(this.identity, selected.expected_context)) {
          this.block();
          return false;
        }
        this.identity = selected.expected_context;
        this.update({
          basis: selected,
          online: true,
          message: this.state.pending.length ? this.state.message : '',
        });
        this.publishHistory();
        return true;
      } catch (error) {
        if (this.current(active) && !this.state.blocked)
          this.update({
            online: false,
            message:
              error instanceof Error ? error.message : 'The Report source could not be reached.',
          });
        return false;
      } finally {
        this.connection = null;
      }
    })();
    return this.connection;
  };
  private initialReport() {
    const { references, removed, selectedId } = this.state;
    const latest = references[0];
    if (
      !selectedId &&
      latest &&
      (!removed[0] || latest.at > removed[0].at || occupying(latest.state))
    )
      return latest;
  }
  private nextReport() {
    const { references, selectedId, selected } = this.state;
    const current = references.find((item) => item.job_id === selectedId);
    return current && (!selected || occupying(current.state))
      ? current
      : references.find((item) => occupying(item.state));
  }
  private async watch(active: AbortController) {
    while (this.current(active) && !this.state.blocked) {
      if (!this.state.online) await this.refreshBasis();
      if (this.current(active) && this.state.online) {
        const initial = this.initialReport();
        if (initial) this.update({ selectedId: initial.job_id });
        const target = this.nextReport();
        if (target) await this.read(target.job_id, active);
      }
      await waitForJobStatus(
        active.signal,
        this.subscribe,
        () => !this.state.online || !!this.initialReport() || !!this.nextReport(),
        () => this.state.online,
        2000,
      );
    }
  }
  select = async (id: string) => {
    const reference = this.state.references.find((item) => item.job_id === id);
    if (!reference) return false;
    this.update({ selectedId: id, selected: null });
    return this.refreshSelected();
  };
  moveHistory = (id: string, restore = false) => {
    try {
      this.reload();
      if (this.state.blocked || this.state.storageError || this.state.busy || this.state.reading)
        return false;
      const row = (restore ? this.state.removed : this.state.references).find(
        (item) => item.job_id === id,
      );
      if (!row || occupying(row.state) || (restore && this.state.historyFull)) return false;
      if (
        !restore &&
        row.operation === 'generate' &&
        new PrintIntentJournal(this.instanceId, this.storage)
          .load()
          .some(
            (request) =>
              request.selection.job_id === id &&
              sameContext(request.selection.context, row.context),
          )
      ) {
        this.update({
          message: 'Resolve the pending print for this report before removing it from history.',
        });
        return false;
      }
      const active = this.prefix + id,
        archived = this.removedPrefix + id;
      const destination = restore ? active : archived;
      const source = restore ? archived : active;
      if (this.storage.length >= INDEX_LIMIT && this.storage.getItem(destination) === null) {
        this.update({ message: needSpace });
        return false;
      }
      const serialized = JSON.stringify(row);
      // Copy before removing. The archived reference takes precedence if a window closes mid-move.
      this.storage.setItem(destination, serialized);
      if (this.storage.getItem(destination) !== serialized)
        throw new Error('Report history write failed');
      this.storage.removeItem(source);
      if (this.storage.getItem(source) !== null) throw new Error('Report history move incomplete');
      this.reload();
      this.update({
        message: restore
          ? 'Report restored to history.'
          : 'Removed from this device’s history. You can restore it under Removed reports.',
      });
      return true;
    } catch {
      this.storageFailure(
        'This device could not update Report history. Its shared originals are preserved.',
      );
      return false;
    }
  };
  refreshSelected = async () => {
    const active = this.lifetime,
      id = this.state.selectedId;
    return active && id ? this.read(id, active) : false;
  };
  private async read(id: string, active: AbortController) {
    if (this.reading || !this.current(active) || this.state.blocked) return false;
    const previous = this.references.find(
      (item) => item.job_id === id && sameContext(item.context, this.identity),
    );
    if (!previous) return false;
    this.reading = true;
    this.update({ reading: true });
    try {
      const reply = await readServiceReportJob({
        headers,
        signal: active.signal,
        body: { job_id: id },
      });
      if (!this.current(active)) return false;
      this.requireAccess(reply);
      if (reply.response?.status !== 200)
        throw new Error('This Report could not be read. Its retained identity is preserved.');
      this.requireContext(reply.data, previous.context);
      const job = readReportJob(reply.data, previous.context);
      if (
        job.job_id !== id ||
        job.operation !== previous.operation ||
        !sameBasis(job, { ...previous, expected_context: previous.context }) ||
        BigInt(job.state_revision) < BigInt(previous.state_revision) ||
        (job.state_revision === previous.state_revision &&
          (job.state !== previous.state || job.error !== previous.error)) ||
        (job.pdf && job.pdf.preparation_id !== previous.preparation_id)
      )
        throw new Error('The retained Report identity changed.');
      let accepted = false;
      try {
        accepted = this.save({
          ...previous,
          state: job.state,
          state_revision: job.state_revision,
          error: job.error,
        });
      } catch {
        this.storageFailure(
          'Could not update Report history. New work is paused; server work is preserved.',
        );
      }
      this.update({
        online: true,
        ...(this.state.selectedId === id ? { selected: accepted ? job : null } : {}),
      });
      return true;
    } catch (error) {
      if (this.current(active) && !this.state.blocked)
        this.update({
          online: false,
          message:
            error instanceof Error
              ? error.message
              : 'Report status is unavailable. Nothing was repeated.',
        });
      return false;
    } finally {
      this.reading = false;
      if (this.current(active)) this.update({ reading: false });
    }
  }
  private allowed(context: ServiceContext) {
    return (
      !!this.lifetime &&
      !this.lifetime.signal.aborted &&
      this.state.online &&
      !this.state.blocked &&
      !this.state.busy &&
      !this.state.storageError &&
      sameContext(context, this.identity)
    );
  }
  calculate = async (scope: Scope) => {
    const basis = this.state.basis;
    return basis
      ? this.submit({ ...structuredClone(scope), ...structuredClone(basis), kind: 'table' })
      : false;
  };
  snapshot = async (reference: ReportReference, signal: AbortSignal) => {
    const active = this.lifetime;
    if (
      !active ||
      this.state.blocked ||
      !this.state.online ||
      signal.aborted ||
      !this.state.references.some(
        (row) => row.job_id === reference.job_id && row.state === 'completed',
      ) ||
      !sameContext(reference.context, this.identity)
    )
      throw new Error('Report unavailable.');
    const reply = await readServiceReportJob({
      headers,
      signal,
      body: { job_id: reference.job_id, include_snapshot: true },
    });
    if (!this.current(active) || signal.aborted) throw new Error('Report selection changed.');
    this.requireAccess(reply);
    this.requireContext(reply.data, reference.context);
    if (reply.response?.status !== 200 || !reply.data) throw new Error('Saved Report unavailable.');
    return readReportSnapshot(reply.data, reference);
  };
  prepare = async (
    visible: readonly string[],
    needsOnly: boolean,
    types: readonly string[],
    search?: string,
  ) => {
    const job = this.state.selected,
      reference = this.state.references.find((item) => item.job_id === job?.job_id);
    if (
      !job?.table ||
      job.operation !== 'table' ||
      job.state !== 'completed' ||
      !reference?.table_request ||
      !this.state.basis ||
      !sameBasis(job, this.state.basis)
    ) {
      this.update({
        message: 'Refresh the source and review a current Report table before preparing.',
      });
      return false;
    }
    const members = new Set(job.table.items.map((item) => item.part_number));
    if (new Set(visible).size !== visible.length || !visible.every((part) => members.has(part)))
      return false;
    return this.submit({
      ...structuredClone(reference.table_request),
      kind: 'prepare',
      table_id: job.table.table_id,
      visible_parts: [...visible],
      filter_needs_only: needsOnly,
      filter_types: [...types],
      ...(search !== undefined && search.length <= 4096 ? { filter_search: search } : {}),
    });
  };
  generate = async (acceptWarnings: boolean) => {
    const job = this.state.selected;
    if (job?.operation !== 'prepare' || job.state !== 'completed' || !job.reviewed) return false;
    if (job.reviewed.warning_ids.length && !acceptWarnings) {
      this.update({ message: 'Acknowledge the retained source warning before generating.' });
      return false;
    }
    return this.submit({
      kind: 'generate',
      expected_context: structuredClone(job.context),
      preparation_id: job.job_id,
      accepted_warning_ids: [...job.reviewed.warning_ids],
    });
  };
  private waitForCompletion(operation: 'prepare' | 'generate', signal?: AbortSignal) {
    const original = this.state.selected;
    if (original?.operation !== operation) return Promise.resolve(null);
    return new Promise<ReportWorkResponse | null>((resolve) => {
      const finish = (result: ReportWorkResponse | null) => {
        unsubscribe();
        signal?.removeEventListener('abort', cancelled);
        resolve(result);
      };
      const cancelled = () => finish(null);
      const inspect = () => {
        const { selected, selectedId, online, blocked, storageError, pending } = this.state;
        if (
          signal?.aborted ||
          !online ||
          blocked ||
          storageError ||
          pending.length ||
          selectedId !== original.job_id ||
          selected?.job_id !== original.job_id ||
          selected.operation !== operation ||
          !sameContext(selected.context, original.context)
        )
          return cancelled();
        if (selected.state === 'queued' || selected.state === 'running') return;
        finish(selected.state === 'completed' ? selected : null);
      };
      const unsubscribe = this.subscribe(inspect);
      signal?.addEventListener('abort', cancelled, { once: true });
      inspect();
    });
  }
  finishGeneration = async (acceptWarnings: boolean, signal?: AbortSignal) => {
    if (signal?.aborted || !(await this.generate(acceptWarnings))) return false;
    const completed = await this.waitForCompletion('generate', signal);
    return !!completed?.pdf && !signal?.aborted && this.state.selectedId === completed.job_id;
  };
  createPdf = async (
    visible: readonly string[],
    needsOnly: boolean,
    types: readonly string[],
    signal?: AbortSignal,
    search?: string,
  ) => {
    if (signal?.aborted || !(await this.prepare(visible, needsOnly, types, search))) return false;
    const prepared = await this.waitForCompletion('prepare', signal);
    if (
      !prepared?.reviewed ||
      prepared.reviewed.warning_ids.length ||
      signal?.aborted ||
      this.state.selectedId !== prepared.job_id
    )
      return false;
    return this.finishGeneration(false, signal);
  };
  private async submit(intent: ReportIntent) {
    try {
      this.reload();
    } catch {
      this.storageFailure('Report recovery storage is unavailable. Nothing was sent.');
      return false;
    }
    if (
      !validReportIntent(intent) ||
      !this.allowed(intent.expected_context) ||
      this.state.pending.length ||
      this.state.references.some((item) => occupying(item.state))
    )
      return false;
    if (this.references.length + this.commands.length >= HISTORY_LIMIT) {
      this.update({
        message:
          'Device Report history is full. Existing records and originals are preserved; new work was not sent.',
      });
      return false;
    }
    let command: Pending;
    try {
      // The pending request and confirmed job must briefly coexist, including after restart.
      if (this.storage.length > INDEX_LIMIT - 2) {
        this.update({ message: needSpace });
        return false;
      }
      command = this.journal.retain(structuredClone(intent));
      if (this.storage.length >= INDEX_LIMIT) {
        // A concurrent window used the last slot. Only our own unsent intent can be retired.
        this.journal.acknowledge(command.id);
        this.reload();
        this.update({ message: needSpace });
        return false;
      }
      this.commands = this.journal.load();
      this.publishHistory();
    } catch {
      this.storageFailure('Could not retain this Report request. Nothing was sent.');
      return false;
    }
    return this.send(command);
  }
  recover = async (id: string) => {
    const command = this.state.pending.find((item) => item.id === id);
    return command && this.allowed(command.body.expected_context) ? this.send(command) : false;
  };
  private async send(command: Pending) {
    const active = this.lifetime!;
    this.update({ busy: true, message: 'Waiting for Report confirmation…' });
    try {
      const reply = await dispatch(command, active.signal);
      if (!this.current(active)) return false;
      this.requireAccess(reply);
      const value = reply.data ?? reply.error;
      this.requireContext(value, command.body.expected_context);
      if (
        reply.response?.status === 409 &&
        isProductionRefusal(value, command.body.expected_context, command.body.kind === 'prepare')
      ) {
        this.journal.acknowledge(command.id);
        this.commands = this.journal.load();
        this.publishHistory();
        this.update({
          message:
            value.reason === 'stale_basis'
              ? 'The source, policy or backend day changed. Refresh and review a new table.'
              : 'The retained request could not be accepted. Its server history is preserved.',
        });
        return false;
      }
      if (reply.response?.status !== 200)
        throw new Error(
          reply.response?.status === 503
            ? 'Report capacity or the service is unavailable. Explicitly recover this same retained request when ready.'
            : 'The Report result is unconfirmed. Explicitly recover the retained request after reconnecting.',
        );
      const job =
        command.body.kind === 'prepare'
          ? preparationJob(value, command.body.expected_context)
          : readReportJob(value, command.body.expected_context);
      if (
        job.operation !== command.body.kind ||
        (command.body.kind !== 'generate' && !sameBasis(job, command.body)) ||
        (command.body.kind === 'generate' &&
          job.pdf &&
          job.pdf.preparation_id !== command.body.preparation_id)
      )
        throw new Error('The service returned a different Report command result.');
      const { kind: _kind, ...body } = command.body;
      const preparationId = command.body.kind === 'generate' ? command.body.preparation_id : null;
      const parent = this.references.find((item) => item.job_id === preparationId);
      const reference: ReportReference = {
        version: 1,
        context: job.context,
        job_id: job.job_id,
        operation: job.operation,
        generation_id: job.generation_id,
        policy_revision: job.policy_revision,
        business_date: job.business_date,
        state: job.state,
        state_revision: job.state_revision,
        error: job.error,
        at: new Date().toISOString(),
        table_request: command.body.kind === 'table' ? (body as ReportTableBody) : null,
        preparation_id: command.body.kind === 'generate' ? command.body.preparation_id : null,
        scope_label:
          command.body.kind === 'generate'
            ? (parent?.scope_label ?? 'Retained preparation')
            : reportScopeLabel(command.body),
        visible_count:
          command.body.kind === 'prepare'
            ? command.body.visible_parts!.length
            : command.body.kind === 'generate'
              ? (parent?.visible_count ?? null)
              : null,
      };
      let accepted = false;
      try {
        // Existing retained requests can complete or recover after another
        // window fills normal admission; their sixteen reserved slots remain.
        accepted = this.save(reference);
        this.journal.acknowledge(command.id);
        this.commands = this.journal.load();
        this.publishHistory();
      } catch {
        this.storageFailure(
          'The server returned a result, but device recovery could not be updated. New work is paused; the original request remains recoverable.',
        );
        return false;
      }
      this.update({
        selectedId: job.job_id,
        selected: accepted ? job : null,
        online: true,
        message: 'Report request confirmed.',
      });
      return true;
    } catch (error) {
      if (this.current(active) && !this.state.blocked)
        this.update({
          message:
            error instanceof Error
              ? error.message
              : 'The Report result is unconfirmed. Recover the same request explicitly.',
          online: false,
        });
      return false;
    } finally {
      if (this.current(active)) this.update({ busy: false });
    }
  }
}
