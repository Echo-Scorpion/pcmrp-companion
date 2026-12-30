import {
  changePolicy,
  counter,
  isContext,
  isPolicy,
  sameContext,
  readPolicy,
  subscribePolicy,
} from './client';
import type {
  ChangePolicy,
  PolicyResponse,
  PolicyView,
  ServiceContext,
} from './generated/types.gen';
import { CommandJournal, uuid } from '../lib/commandJournal';
import type { RetainedCommand } from '../lib/commandJournal';
import { pause } from './lifecycle';

const headers = { 'X-PCMRP-Contract': 'pilot-v2' } as const;
type Pending = RetainedCommand<ChangePolicy>;
export type PolicySessionState = {
  policy: PolicyView | null;
  observedAt: string | null;
  online: boolean;
  checked: boolean;
  context: ServiceContext | null;
  busy: boolean;
  pending: readonly Pending[];
  storageError: boolean;
  message: string;
};

function validChange(value: unknown): value is ChangePolicy {
  if (!value || typeof value !== 'object') return false;
  const body = value as ChangePolicy;
  return (
    Object.keys(body).sort().join() === 'days,expected_context,expected_revision' &&
    isContext(body.expected_context) &&
    Number.isInteger(body.days) &&
    body.days >= 0 &&
    body.days <= 3650 &&
    counter(body.expected_revision)
  );
}

/** Read-only device cache and explicit command recovery. No offline write queue. */
export class PolicySession {
  private readonly storage: Storage;
  private readonly prefix: string;
  private readonly instanceId: string;
  private readonly journal: CommandJournal<ChangePolicy>;
  private readonly listeners = new Set<() => void>();
  private active: AbortController | null = null;
  private refreshPending: Promise<boolean> | null = null;
  private state: PolicySessionState = {
    policy: null,
    observedAt: null,
    online: false,
    checked: false,
    context: null,
    busy: false,
    pending: [],
    storageError: false,
    message: '',
  };

  constructor(instanceId: string, storage: Storage) {
    if (!uuid.test(instanceId)) throw new Error('Invalid pilot instance');
    this.prefix = `pcmrp-pilot:v1:${instanceId}:`;
    this.instanceId = instanceId;
    this.storage = storage;
    this.journal = new CommandJournal(instanceId, storage, 'command', validChange);
    try {
      const cached = storage.getItem(`${this.prefix}read`);
      if (cached && cached.length <= 1024) {
        const value = JSON.parse(cached);
        if (
          value.version === 1 &&
          isPolicy(value.policy) &&
          typeof value.at === 'string' &&
          Number.isFinite(Date.parse(value.at))
        ) {
          this.state.policy = value.policy;
          this.state.observedAt = value.at;
        }
      }
      this.state.pending = this.journal.load();
    } catch {
      this.state.storageError = true;
      this.state.message = 'Device recovery data is unavailable. Changes are paused.';
    }
  }

  getSnapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private update(value: Partial<PolicySessionState>) {
    this.state = { ...this.state, ...value };
    this.listeners.forEach((listener) => listener());
  }
  private accept(policy: PolicyView) {
    const current = this.state.policy;
    // A replayed command can describe an earlier revision than a recent read.
    if (current && BigInt(policy.revision) < BigInt(current.revision)) return;
    const observedAt = new Date().toISOString();
    this.update({ policy, observedAt });
    try {
      this.storage.setItem(
        `${this.prefix}read`,
        JSON.stringify({ version: 1, policy, at: observedAt }),
      );
    } catch {
      /* A cache failure cannot turn cached data into authority. */
    }
  }

  refresh(signal?: AbortSignal): Promise<boolean> {
    if (this.refreshPending) return this.refreshPending;
    const work = async () => {
      try {
        const result = await readPolicy({ headers, signal });
        if (signal?.aborted) return false;
        if (
          !result.data ||
          result.data.contract !== 'pilot-v2' ||
          !isPolicy(result.data.policy) ||
          !isContext(result.data.context) ||
          result.data.context.instance_id !== this.instanceId
        ) {
          throw new Error('Unavailable policy');
        }
        if (
          this.state.policy &&
          BigInt(result.data.policy.revision) < BigInt(this.state.policy.revision)
        ) {
          throw new Error('Canonical read moved behind the confirmed revision');
        }
        this.accept(result.data.policy);
        this.update({ online: true, checked: true, context: result.data.context });
        return true;
      } catch {
        if (!signal?.aborted) this.update({ online: false, checked: true });
        return false;
      }
    };
    this.refreshPending = work().finally(() => {
      this.refreshPending = null;
    });
    return this.refreshPending;
  }

  start() {
    this.active?.abort();
    const abort = new AbortController();
    this.active = abort;
    void this.observe(abort.signal);
    return () => {
      abort.abort();
      if (this.active === abort) this.active = null;
    };
  }

  private async observe(signal: AbortSignal) {
    while (!signal.aborted) {
      let failed = false;
      if (await this.refresh(signal)) {
        try {
          const events = await subscribePolicy({
            headers: { ...headers, 'Last-Event-ID': this.state.policy!.cursor },
            signal,
            onSseError: () => {
              failed = true;
            },
          });
          for await (const event of events.stream) {
            if (signal.aborted) break;
            if (
              'policy' in event ||
              BigInt(event.cursor) > BigInt(this.state.policy?.cursor ?? '0')
            ) {
              // Notices never replace canonical reads. A gap follows this same path.
              // A pre-notice read may have captured an older revision. Wait for
              // it, then issue a read that starts after the notice was received.
              if (this.refreshPending) await this.refreshPending;
              if (signal.aborted) break;
              if (!(await this.refresh(signal))) throw new Error('Canonical reload failed');
            }
          }
        } catch {
          failed = true;
        }
      } else failed = true;
      if (signal.aborted) break;
      if (failed) this.update({ online: false });
      // Bound even an endpoint that closes immediately. Renewal always reloads
      // canonical state and establishes a fresh authenticated native request.
      await pause(signal, 1000);
    }
  }

  async change(days: number, expectedRevision: string) {
    if (
      !this.state.online ||
      !this.state.context ||
      this.state.busy ||
      this.state.storageError ||
      this.state.pending.length
    )
      return;
    if (!Number.isInteger(days) || days < 0 || days > 3650 || !counter(expectedRevision)) return;
    let command: Pending;
    try {
      command = this.journal.retain({
        days,
        expected_revision: expectedRevision,
        expected_context: this.state.context,
      });
    } catch {
      this.update({
        storageError: true,
        message: 'Could not retain this command. Nothing was sent.',
      });
      return;
    }
    this.update({ pending: [command] });
    await this.send(command);
  }

  async retry(id: string) {
    if (!this.state.online || this.state.busy || this.state.storageError) return;
    const command = this.state.pending.find((entry) => entry.id === id);
    if (command && sameContext(command.body.expected_context, this.state.context))
      await this.send(command);
  }

  private async send(command: Pending) {
    this.update({ busy: true, message: 'Waiting for the command result…' });
    try {
      const result = await changePolicy({
        headers: { ...headers, 'X-PCMRP-Command-Id': command.id },
        body: command.body,
      });
      const outcome = (result.data ?? result.error) as Partial<PolicyResponse> | undefined;
      if (
        !outcome ||
        !isPolicy(outcome.policy) ||
        outcome.contract !== 'pilot-v2' ||
        !isContext(outcome.context) ||
        !sameContext(outcome.context, command.body.expected_context) ||
        (!(result.response?.status === 200 && outcome.status === 'applied') &&
          !(
            result.response?.status === 409 &&
            (outcome.status === 'stale_revision' || outcome.status === 'changed_command')
          ))
      ) {
        throw new Error('Command has no retained outcome');
      }
      this.accept(outcome.policy);
      this.journal.acknowledge(command.id);
      this.update({
        pending: this.state.pending.filter((entry) => entry.id !== command.id),
        message:
          outcome.status === 'applied'
            ? 'Change confirmed.'
            : outcome.status === 'stale_revision'
              ? 'The policy changed. Your entered value is preserved; compare it with the current revision.'
              : 'This command identifier has different retained input. No new change was made.',
      });
    } catch {
      this.update({
        online: false,
        message:
          'The result is unconfirmed. Reconnect, then explicitly retry the same command; it may apply if it was not previously committed.',
      });
    } finally {
      this.update({ busy: false });
    }
  }
}
