import { counter, isContext, prepareReport, readReport, retryReport, sameContext } from './client';
import { CommandJournal, uuid } from '../lib/commandJournal';
import type { RetainedCommand } from '../lib/commandJournal';
import type { ReportResponse, ReportView, ServiceContext } from './generated/types.gen';
import { pause } from './lifecycle';
import type { PolicySessionState } from './policySession';

type Intent = { expected_context: ServiceContext } & (
  | { kind: 'prepare'; policy_revision: string }
  | { kind: 'retry'; report_id: string; expected_revision: string }
);
type Observed = { version: 1; report: ReportView; at: string };
type State = {
  reports: readonly Observed[];
  refreshFailures: readonly string[];
  pending: readonly RetainedCommand<Intent>[];
  busy: boolean;
  storageError: boolean;
  message: string;
};
const headers = { 'X-PCMRP-Contract': 'pilot-v2' } as const;
const failures = [
  'worker_lost',
  'cleanup_unverified',
  'deadline_exceeded',
  'render_failed',
  'invalid_artifact',
];

function isReport(value: unknown): value is ReportView {
  if (!value || typeof value !== 'object') return false;
  const item = value as ReportView;
  return (
    Object.keys(item).sort().join() === 'error,policy_revision,report_id,state,state_revision' &&
    typeof item.report_id === 'string' &&
    uuid.test(item.report_id) &&
    counter(item.policy_revision) &&
    counter(item.state_revision) &&
    ['queued', 'running', 'completed', 'failed', 'uncertain'].includes(item.state) &&
    (item.error === null || failures.includes(item.error))
  );
}

function isIntent(value: unknown): value is Intent {
  if (!value || typeof value !== 'object') return false;
  const item = value as Intent;
  if (!isContext(item.expected_context)) return false;
  return item.kind === 'prepare'
    ? Object.keys(item).sort().join() === 'expected_context,kind,policy_revision' &&
        counter(item.policy_revision)
    : item.kind === 'retry' &&
        Object.keys(item).sort().join() === 'expected_context,expected_revision,kind,report_id' &&
        typeof item.report_id === 'string' &&
        uuid.test(item.report_id) &&
        counter(item.expected_revision);
}

export function canRetryReport(report: ReportView) {
  // A failed state means cleanup was verified, including a reconciled lost
  // worker. Its original failure category remains retained in history.
  return report.state === 'failed' && failures.includes(report.error ?? '');
}

export function occupiesGeneration(report: ReportView) {
  return report.state === 'queued' || report.state === 'running' || report.state === 'uncertain';
}

/** Captured Report identities survive a restart; only explicit actions submit work. */
export class ReportSession {
  private readonly instanceId: string;
  private readonly storage: Storage;
  private readonly connection: () => PolicySessionState;
  private readonly prefix: string;
  private readonly journal: CommandJournal<Intent>;
  private readonly listeners = new Set<() => void>();
  private active: AbortController | null = null;
  private readonly refreshing = new Map<string, Promise<boolean>>();
  private state: State = {
    reports: [],
    refreshFailures: [],
    pending: [],
    busy: false,
    storageError: false,
    message: '',
  };

  constructor(instanceId: string, storage: Storage, connection: () => PolicySessionState) {
    this.prefix = `pcmrp-pilot:v1:${instanceId}:report:`;
    this.instanceId = instanceId;
    this.storage = storage;
    this.connection = connection;
    this.journal = new CommandJournal(instanceId, storage, 'report-command', isIntent);
    try {
      this.state.pending = this.journal.load();
      const reports: Observed[] = [];
      for (let i = 0; i < storage.length; i++) {
        const key = storage.key(i);
        if (!key?.startsWith(this.prefix)) continue;
        const text = storage.getItem(key);
        if (!text || text.length > 1024 || reports.length >= 32)
          throw new Error('Invalid Report history');
        const value = JSON.parse(text);
        if (
          !value ||
          value.version !== 1 ||
          Object.keys(value).sort().join() !== 'at,report,version' ||
          !isReport(value.report) ||
          key !== this.prefix + value.report.report_id ||
          typeof value.at !== 'string' ||
          !Number.isFinite(Date.parse(value.at))
        )
          throw new Error('Invalid Report history');
        reports.push(value);
      }
      this.state.reports = reports.sort((a, b) => b.at.localeCompare(a.at));
    } catch {
      this.state.storageError = true;
      this.state.message = 'Report recovery storage is unavailable. New requests are paused.';
    }
  }

  getSnapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private update(value: Partial<State>) {
    this.state = { ...this.state, ...value };
    this.listeners.forEach((listener) => listener());
  }
  private connected() {
    const value = this.connection();
    return value.online ? value.context : null;
  }
  private available() {
    return (
      !!this.connected() &&
      !this.state.busy &&
      !this.state.storageError &&
      !this.state.reports.some(({ report }) => occupiesGeneration(report)) &&
      this.state.pending.length === 0
    );
  }

  private accept(report: ReportView) {
    const known = this.state.reports.find((item) => item.report.report_id === report.report_id);
    if (known && known.report.policy_revision !== report.policy_revision)
      throw new Error('Report capture changed');
    if (known && BigInt(known.report.state_revision) > BigInt(report.state_revision)) return;
    if (!known && this.state.reports.length >= 32) throw new Error('Report history is full');
    const entry: Observed = { version: 1, report, at: new Date().toISOString() };
    const key = this.prefix + report.report_id;
    const encoded = JSON.stringify(entry);
    this.storage.setItem(key, encoded);
    if (this.storage.getItem(key) !== encoded) throw new Error('Report identity was not retained');
    this.update({
      reports: [
        entry,
        ...this.state.reports.filter((item) => item.report.report_id !== report.report_id),
      ],
      refreshFailures: this.state.refreshFailures.filter((id) => id !== report.report_id),
    });
  }

  private response(value: ReportResponse | undefined, context: ServiceContext): ReportView {
    if (
      !value ||
      value.contract !== 'pilot-v2' ||
      !isContext(value.context) ||
      value.context.instance_id !== this.instanceId ||
      !sameContext(value.context, context) ||
      !isReport(value.report)
    )
      throw new Error('Invalid Report response');
    return value.report;
  }

  async prepare() {
    const connection = this.connection();
    if (!this.available() || !connection.policy || !connection.context) return;
    if (this.state.reports.length >= 32) {
      this.update({ message: 'The device trial history is full. Retained Reports are preserved.' });
      return;
    }
    await this.submit({
      kind: 'prepare',
      policy_revision: connection.policy.revision,
      expected_context: connection.context,
    });
  }

  async retryGeneration(id: string) {
    if (!this.available()) return;
    const report = this.state.reports.find((item) => item.report.report_id === id)?.report;
    const context = this.connected();
    if (!report || !context || !canRetryReport(report)) return;
    await this.submit({
      kind: 'retry',
      report_id: id,
      expected_revision: report.state_revision,
      expected_context: context,
    });
  }

  private async submit(intent: Intent) {
    let command: RetainedCommand<Intent>;
    try {
      command = this.journal.retain(intent);
    } catch {
      this.update({
        storageError: true,
        message: 'Could not retain this Report request. Nothing was sent.',
      });
      return;
    }
    this.update({ pending: [command] });
    await this.send(command);
  }

  async recover(id: string) {
    if (this.state.busy || this.state.storageError) return;
    const command = this.state.pending.find((item) => item.id === id);
    if (command && sameContext(command.body.expected_context, this.connected()))
      await this.send(command);
  }

  private async send(command: RetainedCommand<Intent>) {
    this.update({ busy: true, message: 'Waiting for the Report request result…' });
    const intent = command.body;
    const requestHeaders = { ...headers, 'X-PCMRP-Command-Id': command.id };
    try {
      const result =
        intent.kind === 'prepare'
          ? await prepareReport({
              headers: requestHeaders,
              body: {
                policy_revision: intent.policy_revision,
                expected_context: intent.expected_context,
              },
            })
          : await retryReport({
              headers: requestHeaders,
              path: { report_id: intent.report_id },
              body: {
                expected_revision: intent.expected_revision,
                expected_context: intent.expected_context,
              },
            });
      if (
        result.response?.status === 409 &&
        result.error &&
        ['stale_revision', 'changed_command', 'cleanup_required'].includes(result.error.error)
      ) {
        // These operation-level conflicts are issued after checking the exact
        // command ledger. A prior committed command would return its outcome.
        this.journal.acknowledge(command.id);
        this.update({ pending: this.state.pending.filter((entry) => entry.id !== command.id) });
        if (intent.kind === 'retry') {
          // An earlier read can have captured state before the conflicting
          // command. Finish it, then read after the conflict was received.
          await this.refreshing.get(intent.report_id);
          await this.refresh(intent.report_id);
        }
        this.update({
          message:
            result.error.error === 'cleanup_required'
              ? 'Cleanup has not been verified. Generation remains blocked.'
              : 'The Report request conflicts with retained state. Review its current status before another action.',
        });
        return;
      }
      if (result.response?.status !== 202) throw new Error('Unconfirmed request');
      const report = this.response(result.data, intent.expected_context);
      if (
        (intent.kind === 'prepare' && report.policy_revision !== intent.policy_revision) ||
        (intent.kind === 'retry' && report.report_id !== intent.report_id)
      )
        throw new Error('Different Report returned');
      this.accept(report);
      this.journal.acknowledge(command.id);
      this.update({
        pending: this.state.pending.filter((entry) => entry.id !== command.id),
        message: 'Report request confirmed. Its captured policy revision is retained.',
      });
    } catch {
      this.update({
        message:
          'Report request is unconfirmed. Retry the original request explicitly to recover its result; no new request was sent automatically.',
      });
    } finally {
      this.update({ busy: false });
    }
  }

  refresh(id: string, signal?: AbortSignal): Promise<boolean> {
    const pending = this.refreshing.get(id);
    if (pending) return pending;
    const context = this.connected();
    if (
      !context ||
      signal?.aborted ||
      !this.state.reports.some((entry) => entry.report.report_id === id)
    )
      return Promise.resolve(false);
    const work = this.read(id, context, signal).finally(() => {
      this.refreshing.delete(id);
    });
    this.refreshing.set(id, work);
    return work;
  }

  private async read(id: string, context: ServiceContext, signal?: AbortSignal) {
    try {
      const result = await readReport({ headers, path: { report_id: id }, signal });
      if (signal?.aborted) return false;
      const report = this.response(result.data, context);
      if (report.report_id !== id) throw new Error('Different Report returned');
      this.accept(report);
      return true;
    } catch {
      if (!signal?.aborted && !this.state.refreshFailures.includes(id))
        this.update({
          refreshFailures: [...this.state.refreshFailures, id],
        });
      return false;
    }
  }

  start() {
    this.active?.abort();
    const abort = new AbortController();
    this.active = abort;
    void (async () => {
      while (!abort.signal.aborted) {
        for (const { report } of this.state.reports) {
          if (abort.signal.aborted) break;
          if (report.state === 'queued' || report.state === 'running')
            await this.refresh(report.report_id, abort.signal);
        }
        await pause(abort.signal, 1000);
      }
    })();
    return () => {
      abort.abort();
      if (this.active === abort) this.active = null;
    };
  }
}
