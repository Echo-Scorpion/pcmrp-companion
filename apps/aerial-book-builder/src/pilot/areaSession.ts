import { CommandJournal, type RetainedCommand } from '../lib/commandJournal';
import { canonicalUuid, counter, isContext, record, sameContext } from '../lib/remoteProtocol';
import {
  followsAreaView,
  matchesCount,
  matchesResult,
  operationRole,
  quantity,
  sameEntry,
  sameIntent,
  samePosition,
  validEffect,
  validPosition,
  validProposal,
} from './areaEvidence';
import { postAreaCommand, readAreaHistory, readInventoryAreas } from './client';
import type {
  AreaCommand,
  AreaEntry,
  AreaOutcome,
  AreaView,
  ServiceContext,
} from './generated/types.gen';

const headers = { 'X-PCMRP-Contract': 'pilot-v2' } as const;
type Pending = RetainedCommand<AreaCommand>;
type Operation = AreaCommand['operation'];
type Confirmation = { origin: AreaView; entry: AreaEntry | null; command: Pending };
const applied = new Set(['transferred', 'counted', 'matched', 'adjusted', 'dismissed']);

class AreaAccessDenied extends Error {}

function auditId(value: unknown) {
  return canonicalUuid(value) && value !== '00000000-0000-0000-0000-000000000000';
}

// datetime.now(UTC).isoformat() omits zero microseconds and writes six digits otherwise.
// Round-trip whole seconds to reject calendar rollover without truncating wire precision.
function auditTime(value: unknown) {
  if (typeof value !== 'string') return false;
  const match = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{6}))?\+00:00$/.exec(value);
  if (!match || match[1].startsWith('0000') || match[2] === '000000') return false;
  const seconds = match[1] + '.000Z';
  const instant = new Date(seconds);
  return Number.isFinite(instant.getTime()) && instant.toISOString() === seconds;
}

function area(value: unknown) {
  return value === 'STORES' || value === 'AREA2';
}

export function validOperation(op: unknown): op is Operation {
  return checkOperation(op, false);
}

export function validAreaReason(reason: unknown) {
  return (
    typeof reason === 'string' &&
    reason.length > 0 &&
    reason.length <= 192 &&
    reason === reason.trim() &&
    [...reason].length <= 96 &&
    /^(?: |[^\p{C}\p{Z}])+$/u.test(reason)
  );
}

export function validAreaQuantity(value: unknown, action: 'transfer' | 'count') {
  return (
    typeof value === 'string' && quantity.test(value) && (action === 'count' || /[1-9]/.test(value))
  );
}

function checkOperation(op: unknown, historicalDecline: boolean): op is Operation {
  if (!record(op) || !validAreaReason(op.reason)) return false;
  const keys = Object.keys(op).sort().join();
  if (op.action === 'approve' || op.action === 'dismiss') {
    const target = historicalDecline ? canonicalUuid(op.count_id) : auditId(op.count_id);
    return keys === 'action,count_id,reason' && target;
  }
  if (op.action === 'count')
    return (
      keys === 'action,area,quantity,reason' &&
      area(op.area) &&
      validAreaQuantity(op.quantity, op.action)
    );
  return (
    op.action === 'transfer' &&
    keys === 'action,destination,quantity,reason,source' &&
    area(op.source) &&
    area(op.destination) &&
    op.source !== op.destination &&
    validAreaQuantity(op.quantity, op.action)
  );
}

function validCommand(body: unknown): body is AreaCommand {
  return (
    record(body) &&
    Object.keys(body).sort().join() ===
      'expected_context,expected_revision,operation,part_number' &&
    body.part_number === 'PILOT-STOCK-1' &&
    isContext(body.expected_context) &&
    counter(body.expected_revision) &&
    validOperation(body.operation)
  );
}

function maySubmit(view: AreaView, op: Operation) {
  if (op.action === 'transfer') return view.role === 'Operator';
  if (op.action === 'count') return view.role === 'Operator' && !view.count;
  return (
    view.role === 'Administrator' &&
    view.count?.count_id === op.count_id &&
    view.context.actor_sid !== view.count.actor_sid &&
    (op.action === 'dismiss' || view.count.revision === view.revision)
  );
}

function validEntry(entry: AreaEntry, context: ServiceContext, source: 'history' | 'outcome') {
  // Earlier pilots could decline a nil review target. Only those history
  // rows may retain it. validEffect still requires unchanged stock and the
  // correct revision, and the command and assertion IDs must be nonzero.
  const historicalDecline =
    source === 'history' && (entry.status === 'unknown_count' || entry.status === 'stale_revision');
  return (
    auditId(entry.command_id) &&
    auditId(entry.assertion_id) &&
    isContext({ ...context, actor_sid: entry.actor_sid }) &&
    auditTime(entry.at) &&
    entry.part_number === 'PILOT-STOCK-1' &&
    counter(entry.expected_revision) &&
    counter(entry.revision) &&
    checkOperation(entry.operation, historicalDecline) &&
    validPosition(entry.before) &&
    validPosition(entry.after) &&
    validEffect(entry)
  );
}

function validView(view: AreaView, context: ServiceContext) {
  const count = view.count;
  return (
    view.contract === 'pilot-v2' &&
    isContext(view.context) &&
    auditId(view.context.instance_id) &&
    sameContext(view.context, context) &&
    view.part_number === 'PILOT-STOCK-1' &&
    (view.role === 'Operator' || view.role === 'Administrator') &&
    counter(view.revision) &&
    counter(view.entries_checked, true) &&
    (view.next_before === null || counter(view.next_before)) &&
    validPosition(view.position) &&
    (count === null ||
      (auditId(count.count_id) &&
        counter(count.revision) &&
        BigInt(count.revision) > 1n &&
        BigInt(count.revision) <= BigInt(view.revision) &&
        auditTime(count.at) &&
        isContext({ ...context, actor_sid: count.actor_sid }) &&
        typeof count.expected === 'string' &&
        quantity.test(count.expected) &&
        typeof count.variance === 'string' &&
        /^-?[0-9]+(?:\.[0-9]+)?$/.test(count.variance) &&
        validOperation({
          action: 'count',
          area: count.area,
          quantity: count.counted,
          reason: count.reason,
        }) &&
        validPosition(count.proposed) &&
        validProposal(view, count))) &&
    Array.isArray(view.history) &&
    view.history.length <= 2 &&
    BigInt(view.entries_checked) >= BigInt(view.history.length) &&
    view.history.every(
      (entry) =>
        validEntry(entry, context, 'history') &&
        BigInt(entry.revision) <= BigInt(view.revision) &&
        (entry.role === view.role) === (entry.actor_sid === context.actor_sid),
    )
  );
}

function confirmed(
  outcome: AreaOutcome,
  http: number | undefined,
  { id, body }: Pending,
  origin: AreaView,
) {
  if (
    outcome.contract !== 'pilot-v2' ||
    !isContext(outcome.context) ||
    !sameContext(outcome.context, body.expected_context)
  )
    return false;
  const { entry, status } = outcome;
  if (status === 'changed_command') return http === 409 && entry === null;
  return (
    http === (applied.has(status) ? 200 : 409) &&
    entry &&
    validEntry(entry, outcome.context, 'outcome') &&
    entry.command_id === id &&
    entry.status === status &&
    entry.role === origin.role &&
    sameIntent(entry, body) &&
    (status === 'stale_revision' ||
      origin.revision !== entry.expected_revision ||
      samePosition(origin.position, entry.before)) &&
    (origin.revision !== entry.revision || matchesResult(origin, entry))
  );
}

type State = {
  view: AreaView | null;
  busy: boolean;
  message: string;
  pending: Pending[];
  status: AreaOutcome['status'] | null;
  storageError: boolean;
  visible: boolean;
};

/** Only current, server-confirmed balances can be used for an Inventory Area command. */
export class AreaSession {
  private readonly context: ServiceContext;
  private readonly listeners = new Set<() => void>();
  private readonly journal: CommandJournal<AreaCommand>;
  private verified?: AreaView;
  private state: State = {
    view: null,
    busy: false,
    message: '',
    pending: [],
    status: null,
    storageError: false,
    visible: false,
  };

  constructor(context: ServiceContext, storage: Storage) {
    this.context = context;
    this.journal = new CommandJournal(context.instance_id, storage, 'area-command', validCommand);
    this.recover();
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

  private recover() {
    try {
      const pending = this.journal
        .load()
        .filter((c) => sameContext(c.body.expected_context, this.context));
      if (pending.some(({ id }) => !auditId(id))) throw new Error('Invalid retained command ID');
      this.update({ pending, storageError: false });
    } catch {
      this.update({ storageError: true });
    }
  }

  async refresh(before?: string) {
    if (this.state.busy) return;
    this.update({ busy: true, status: null });
    this.recover();
    await this.read(before);
    this.update({ busy: false });
  }

  private async fetchView(before?: string) {
    const result = before
      ? await readAreaHistory({ headers, path: { before } })
      : await readInventoryAreas({ headers });
    if (
      (result.response?.status === 403 && result.error?.error === 'forbidden') ||
      (!before && result.response?.status === 404 && result.error?.error === 'not_found')
    )
      throw new AreaAccessDenied();
    const view = result.data;
    if (
      result.response?.status !== 200 ||
      !view ||
      !validView(view, this.context) ||
      !followsAreaView(view, this.verified)
    )
      throw new Error('Unconfirmed Inventory Area read');
    // Each verified page sets a floor for subsequent reads, including a
    // manual refresh after a later request failed during recovery.
    this.verified = view;
    return view;
  }

  private async confirmHistory(
    latest: AreaView,
    earliest: bigint,
    matches: (recorded: AreaEntry) => boolean,
  ) {
    // The cursor bounds the history rows. Balances and the open count on
    // every page are current and can advance while we look up an older row.
    let page = latest;
    let before = BigInt(latest.entries_checked) + 1n;
    while (before > earliest && page.history.length) {
      if (page.history.some((row, i) => before - BigInt(i + 1) >= earliest && matches(row))) {
        if (page.revision === latest.revision && page.entries_checked === latest.entries_checked)
          return latest;
        // Retrieve the new head of history as well. Never publish the previous
        // balances or acknowledge the command if this last read regresses.
        return this.fetchView();
      }
      const next = page.next_before;
      if (
        !next ||
        BigInt(next) !== before - BigInt(page.history.length) ||
        BigInt(next) <= earliest
      )
        break;
      before = BigInt(next);
      page = await this.fetchView(next);
    }
    throw new Error('Missing Inventory Area journal evidence');
  }

  private async confirmView(view: AreaView, { origin, entry, command }: Confirmation) {
    if (origin.role !== view.role || (entry && !matchesResult(view, entry)))
      throw new Error('The read does not confirm the command');
    // A changed command returns no new entry. Its ID must already belong
    // to a different intent. Other conflicts are themselves journaled.
    if (!entry)
      return this.confirmHistory(
        view,
        1n,
        (row) => row.command_id === command.id && !sameIntent(row, command.body),
      );
    if (!applied.has(entry.status))
      return this.confirmHistory(view, BigInt(entry.revision), (row) => sameEntry(row, entry));
    if (entry.status !== 'adjusted') return view;
    if (origin.revision !== entry.expected_revision)
      return this.confirmHistory(view, BigInt(entry.expected_revision) - 1n, (row) =>
        matchesCount(entry, row),
      );
    if (
      entry.operation.action !== 'approve' ||
      origin.count?.count_id !== entry.operation.count_id ||
      origin.count.revision !== entry.expected_revision ||
      !samePosition(origin.count.proposed, entry.after)
    )
      throw new Error('The adjustment does not match the reviewed count');
    return view;
  }

  private async read(before?: string, confirmation?: Confirmation) {
    try {
      const latest = await this.fetchView(before);
      const view = confirmation ? await this.confirmView(latest, confirmation) : latest;
      this.update({ view, message: '', visible: true });
      return true;
    } catch (error) {
      if (error instanceof AreaAccessDenied) {
        this.update({ view: null, visible: false, status: null, message: '' });
        return false;
      }
      this.update({
        view: null,
        visible: true,
        message: confirmation
          ? 'The result is unconfirmed. Refresh balances before retrying.'
          : 'Inventory Areas could not be confirmed. Refresh to check access and balances.',
      });
      return false;
    }
  }

  async submit(operation: Operation, revision: string) {
    const { view, busy } = this.state;
    if (
      !view ||
      busy ||
      revision !== view.revision ||
      !validOperation(operation) ||
      !maySubmit(view, operation)
    )
      return;
    this.recover();
    if (this.state.storageError || this.state.pending.length) return;
    let command: Pending;
    try {
      command = this.journal.retain({
        expected_context: view.context,
        expected_revision: revision,
        part_number: view.part_number,
        operation,
      });
    } catch {
      this.update({ storageError: true });
      return;
    }
    await this.send(command);
  }

  async retry(id: string) {
    if (this.state.busy || !this.state.view) return;
    this.recover();
    const command = this.state.pending.find((entry) => entry.id === id);
    if (!this.state.storageError && command) await this.send(command);
  }

  private async send(command: Pending) {
    const origin = this.state.view;
    if (!origin || origin.role !== operationRole(command.body.operation.action)) return;
    this.update({ busy: true, status: null, message: '' });
    try {
      const result = await postAreaCommand({
        headers: { ...headers, 'X-PCMRP-Command-Id': command.id },
        body: command.body,
      });
      const outcome = result.data ?? result.error;
      if (
        !outcome ||
        !('entry' in outcome) ||
        !confirmed(outcome, result.response?.status, command, origin)
      )
        throw new Error('Unconfirmed Inventory Area result');
      if (!(await this.read(undefined, { origin, entry: outcome.entry, command }))) return;
      this.journal.acknowledge(command.id);
      this.update({ status: outcome.status });
    } catch {
      this.update({
        view: null,
        message: 'The result is unconfirmed. Refresh balances before retrying.',
      });
    } finally {
      this.recover();
      this.update({ busy: false });
    }
  }
}
