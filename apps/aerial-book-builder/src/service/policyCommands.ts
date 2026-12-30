import { hasPermission } from './userAccess';
import type { UserAccessResponse, InventoryResponse } from './generated/types.gen';
import {
  classifyParts,
  setPartLead,
  changeTypeDefault,
  createPartType,
  updatePartType,
  deletePartType,
} from './client';
import type {
  ChangeResponse,
  ServiceContext,
  TypeDefinition,
  TypePatch,
} from './generated/types.gen';
import { CommandJournal, type RetainedCommand } from '../lib/commandJournal';
import { counter, isContext, record, sameContext } from '../lib/remoteProtocol';
import type { InventorySession } from './inventorySession';
import { documentIdentity } from './documentOriginal';
import { workflowLabels } from './workspacePages';

const workflowFields = ['show_in_mrp', 'show_in_shortages', 'shortage_destination'];

export type PolicyEdit =
  | { kind: 'classification'; part_number: string; ticket_type: string | null }
  | { kind: 'classify-selection'; part_numbers: string[]; ticket_type: string | null }
  | { kind: 'part-lead'; part_number: string; days: number | null }
  | { kind: 'type-default'; name: string; days: number }
  | { kind: 'type-create'; value: TypeDefinition }
  | { kind: 'type-update'; name: string; changes: TypePatch }
  | { kind: 'type-delete'; name: string };
type AssignmentEdit = Extract<PolicyEdit, { ticket_type: string | null }>;
export function isAssignment(edit: PolicyEdit): edit is AssignmentEdit {
  return edit.kind === 'classification' || edit.kind === 'classify-selection';
}

export function assignmentNumbers(edit: AssignmentEdit) {
  return edit.kind === 'classification' ? [edit.part_number] : edit.part_numbers;
}

export function canApplyPolicyEdit(
  view: Pick<InventoryResponse, 'role' | 'context'> | null | undefined,
  access: UserAccessResponse | null | undefined,
  edit: PolicyEdit,
) {
  if (view?.role === 'Administrator') return true;
  if (isAssignment(edit))
    return edit.ticket_type !== null && hasPermission(view, access, 'assign_part_types');
  return (
    (edit.kind === 'type-create' ||
      edit.kind === 'type-delete' ||
      (edit.kind === 'type-update' &&
        Object.keys(edit.changes).length > 0 &&
        Object.keys(edit.changes).every((key) => workflowFields.includes(key)))) &&
    hasPermission(view, access, 'manage_part_types')
  );
}

export type BookPolicyOrigin = { preparation_id: string; part_number: string };
export type PolicyIntent = {
  book?: BookPolicyOrigin;
  expected_context: ServiceContext;
  expected_revision: string;
  edit: PolicyEdit;
};
type Pending = RetainedCommand<PolicyIntent>;
type InventoryOwner = Pick<
  InventorySession,
  'getSnapshot' | 'refresh' | 'refreshPolicy' | 'denyAccess'
> &
  Partial<Pick<InventorySession, 'refreshAccess'>>;
export const maxClassificationParts = 500;
type AppliedChange = { id: string; intent: PolicyIntent; revision: string; cursor: string };
export type PolicyCommandState = {
  busy: boolean;
  pending: readonly Pending[];
  storageError: boolean;
  message: string;
  outcome: ChangeResponse['status'] | null;
  confirmedCommandId: string | null;
  lastApplied: AppliedChange | null;
  recentAssignments: readonly AppliedChange[];
};

/** Only a chain of our own assignments can advance this page's unchanged type choices. */
export function assignmentRevision(
  view: Pick<InventoryResponse, 'context' | 'policy_revision' | 'cursor'>,
  state: Pick<PolicyCommandState, 'lastApplied' | 'recentAssignments'>,
  displayed = view.policy_revision,
) {
  const { lastApplied, recentAssignments } = state;
  if (
    !lastApplied ||
    !sameContext(view.context, lastApplied.intent.expected_context) ||
    BigInt(lastApplied.revision) <= BigInt(displayed)
  )
    return displayed;
  let revision = view.policy_revision;
  let cursor = BigInt(view.cursor);
  for (const saved of recentAssignments) {
    if (BigInt(saved.revision) <= BigInt(revision)) continue;
    if (
      !sameContext(view.context, saved.intent.expected_context) ||
      !isAssignment(saved.intent.edit) ||
      saved.intent.expected_revision !== revision ||
      BigInt(saved.revision) !== BigInt(revision) + 1n ||
      BigInt(saved.cursor) !== cursor + 1n
    )
      return null;
    revision = saved.revision;
    cursor = BigInt(saved.cursor);
  }
  return revision === lastApplied.revision && cursor === BigInt(lastApplied.cursor)
    ? revision
    : null;
}

function identity(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= 256 &&
    !!value.trim() &&
    Array.from(value).every((char) => char.charCodeAt(0) >= 32)
  );
}
function days(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 3650;
}
function typeFields(value: unknown, create: boolean): boolean {
  if (!record(value) || !Object.keys(value).length) return false;
  const allowed = new Set([
    'color',
    'description',
    'sourcing',
    'sort_order',
    'is_work_order',
    'show_in_production_orders',
    'show_in_shipout',
    ...workflowFields,
    'default_lead_time_days',
    create ? 'name' : 'new_name',
  ]);
  if (create && (!identity(value.name) || typeof value.color !== 'string')) return false;
  return Object.entries(value).every(([key, field]) => {
    if (!allowed.has(key)) return false;
    if (key === 'sourcing') return field === 'auto' || field === 'make' || field === 'buy';
    if (key === 'shortage_destination')
      return (
        field === 'auto' || (typeof field === 'string' && Object.hasOwn(workflowLabels, field))
      );
    if (key === 'name' || key === 'new_name') return identity(field);
    if (key === 'color') return typeof field === 'string' && /^#[0-9a-fA-F]{6}$/.test(field);
    if (key === 'description') return typeof field === 'string' && field.length <= 16384;
    if (key === 'sort_order')
      return typeof field === 'number' && Number.isInteger(field) && Math.abs(field) <= 1000000;
    if (key === 'default_lead_time_days') return days(field) && Number.isInteger(field);
    return typeof field === 'boolean';
  });
}
export function validIntent(value: unknown): value is PolicyIntent {
  if (
    !record(value) ||
    Object.keys(value).sort().join() !==
      ('book' in value ? 'book,' : '') + 'edit,expected_context,expected_revision' ||
    !isContext(value.expected_context) ||
    !counter(value.expected_revision) ||
    !record(value.edit)
  )
    return false;
  const edit = value.edit;
  if ('book' in value) {
    const book = value.book;
    if (
      !record(book) ||
      Object.keys(book).sort().join() !== 'part_number,preparation_id' ||
      typeof book.preparation_id !== 'string' ||
      !documentIdentity.test(book.preparation_id) ||
      !identity(book.part_number) ||
      !(
        edit.kind === 'type-default' ||
        (edit.kind === 'classify-selection' &&
          Array.isArray(edit.part_numbers) &&
          edit.part_numbers.includes(book.part_number)) ||
        ((edit.kind === 'classification' || edit.kind === 'part-lead') &&
          edit.part_number === book.part_number)
      )
    )
      return false;
  }
  const keys = Object.keys(edit).sort().join();
  if (edit.kind === 'type-create') return keys === 'kind,value' && typeFields(edit.value, true);
  if (edit.kind === 'type-update')
    return keys === 'changes,kind,name' && identity(edit.name) && typeFields(edit.changes, false);
  if (edit.kind === 'type-delete') return keys === 'kind,name' && identity(edit.name);
  if (edit.kind === 'classify-selection') {
    const parts = edit.part_numbers;
    return (
      keys === 'kind,part_numbers,ticket_type' &&
      Array.isArray(parts) &&
      parts.length > 0 &&
      parts.length <= maxClassificationParts &&
      parts.every(identity) &&
      new Set(parts.map((part) => part.trim().toUpperCase())).size === parts.length &&
      (edit.ticket_type === null || identity(edit.ticket_type))
    );
  }
  if (edit.kind === 'classification')
    return (
      keys === 'kind,part_number,ticket_type' &&
      identity(edit.part_number) &&
      (edit.ticket_type === null || identity(edit.ticket_type))
    );
  if (edit.kind === 'part-lead')
    return (
      keys === 'days,kind,part_number' &&
      identity(edit.part_number) &&
      (edit.days === null || days(edit.days))
    );
  return (
    edit.kind === 'type-default' &&
    keys === 'days,kind,name' &&
    identity(edit.name) &&
    days(edit.days) &&
    Number.isInteger(edit.days)
  );
}

function dispatch(command: Pending, signal: AbortSignal) {
  const headers = { 'X-PCMRP-Contract': 'companion-v1' as const, 'X-PCMRP-Command-Id': command.id };
  // The originating Book belongs to this device's recovery UI, outside the service request.
  const { edit, expected_context, expected_revision } = command.body;
  const preconditions = { expected_context, expected_revision };
  if (edit.kind === 'type-create')
    return createPartType({ headers, signal, body: { ...preconditions, value: edit.value } });
  if (edit.kind === 'type-update')
    return updatePartType({
      headers,
      signal,
      body: { ...preconditions, name: edit.name, changes: edit.changes },
    });
  if (edit.kind === 'type-delete')
    return deletePartType({ headers, signal, body: { ...preconditions, name: edit.name } });
  if (isAssignment(edit)) {
    const numbers = assignmentNumbers(edit);
    return classifyParts({
      headers,
      signal,
      body: {
        ...preconditions,
        parts: numbers.map((part_number) => ({ part_number, ticket_type: edit.ticket_type })),
      },
    });
  }
  if (edit.kind === 'part-lead')
    return setPartLead({
      headers,
      signal,
      body: {
        ...preconditions,
        part_number: edit.part_number,
        days: edit.days,
      },
    });
  return changeTypeDefault({
    headers,
    signal,
    body: { ...preconditions, name: edit.name, days: edit.days },
  });
}

const rejectionMessages: Partial<Record<NonNullable<ChangeResponse['reason']>, string>> = {
  unknown_part_type:
    'The selected Part Type is no longer in the shared registry. Choose a current Part Type.',
  duplicate_part: 'A part number appears more than once in this change.',
  policy_limit: 'This change would exceed the shared policy limit.',
  duplicate_part_type: 'That Part Type name already exists.',
  builtin_part_type: 'Built-in Part Types cannot be renamed or deleted.',
  part_type_in_use: 'This Part Type is assigned to parts. Reassign those parts before deleting it.',
  source_part_type_in_use:
    'PCMRP source parts still name this Part Type. It cannot be renamed or deleted while those references exist.',
  source_changed:
    'The source refreshed during this change. Review the current data before trying again.',
};

function outcome(
  value: unknown,
  status: number | undefined,
  expected: ServiceContext,
): value is ChangeResponse {
  return (
    record(value) &&
    value.contract === 'companion-v1' &&
    sameContext(value.context as ServiceContext, expected) &&
    counter(value.policy_revision) &&
    counter(value.cursor, true) &&
    ((status === 200 && value.status === 'applied') ||
      (status === 409 &&
        ['stale_revision', 'changed_command', 'invalid_change'].includes(String(value.status))))
  );
}

/** Retain intent before dispatch; only explicit user action can send or retry it. */
export class PolicyCommands {
  private readonly journal: CommandJournal<PolicyIntent>;
  private readonly inventory: InventoryOwner;
  private readonly listeners = new Set<() => void>();
  private active: AbortController | null = null;
  private state: PolicyCommandState = {
    busy: false,
    pending: [],
    storageError: false,
    message: '',
    outcome: null,
    confirmedCommandId: null,
    lastApplied: null,
    recentAssignments: [],
  };
  constructor(instanceId: string, storage: Storage, inventory: InventoryOwner) {
    this.inventory = inventory;
    this.journal = new CommandJournal(instanceId, storage, 'service-policy', validIntent);
    try {
      this.state.pending = this.journal.load();
    } catch {
      this.state.storageError = true;
      this.state.message = 'Device recovery storage is unavailable. Changes are paused.';
    }
  }
  getSnapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private update(change: Partial<PolicyCommandState>) {
    this.state = { ...this.state, ...change };
    this.listeners.forEach((listener) => listener());
  }
  start = () => {
    const active = (this.active = new AbortController());
    return () => {
      active.abort();
      if (this.active === active) this.active = null;
    };
  };
  private allowed(context: ServiceContext, edit: PolicyEdit) {
    const current = this.inventory.getSnapshot();
    return (
      !!this.active &&
      !this.active.signal.aborted &&
      current.online &&
      !current.blocked &&
      !!current.view &&
      canApplyPolicyEdit(current.view, current.access, edit) &&
      sameContext(context, current.view.context) &&
      !this.state.busy &&
      !this.state.storageError
    );
  }
  submit = async (
    edit: PolicyEdit,
    expectedRevision: string,
    context: ServiceContext,
    options?: { onRetained?: (commandId: string) => void; book?: BookPolicyOrigin },
  ) => {
    const body = structuredClone({
      edit,
      ...(options?.book ? { book: options.book } : {}),
      expected_revision: expectedRevision,
      expected_context: context,
    });
    if (!validIntent(body) || !this.allowed(context, edit) || this.state.pending.length) return;
    let command: Pending;
    try {
      command = this.journal.retain(body);
    } catch {
      this.update({
        storageError: true,
        message: 'Could not retain this change. Nothing was sent.',
      });
      return;
    }
    this.update({ pending: [command], outcome: null });
    options?.onRetained?.(command.id);
    return this.send(command, false);
  };
  retry = async (id: string) => {
    const command = this.state.pending.find((entry) => entry.id === id);
    if (command && this.allowed(command.body.expected_context, command.body.edit))
      await this.send(command, true);
  };
  private async send(command: Pending, retry: boolean) {
    const active = this.active!;
    let acknowledged = false;
    this.update({ busy: true, outcome: null, message: 'Waiting for confirmation…' });
    try {
      const reply = await dispatch(command, active.signal);
      if (active.signal.aborted) return;
      if (
        reply.response?.status === 403 &&
        this.inventory.refreshAccess &&
        this.inventory.getSnapshot().access
      ) {
        await this.inventory.refreshAccess();
        const live = this.inventory.getSnapshot();
        if (active.signal.aborted) return;
        if (
          !live.blocked &&
          live.access &&
          sameContext(live.access.context, command.body.expected_context) &&
          !canApplyPolicyEdit(live.view, live.access, command.body.edit)
        ) {
          // An initial explicit refusal has no uncertain earlier attempt to recover.
          if (!retry) {
            this.journal.acknowledge(command.id);
            this.update({ pending: this.state.pending.filter((entry) => entry.id !== command.id) });
          }
          this.update({ message: 'Your permission to make this change was removed.' });
          return;
        }
      }
      if ([401, 403, 426].includes(reply.response?.status ?? 0)) {
        this.inventory.denyAccess();
        throw new Error('Access is unavailable. The retained command has not been retried.');
      }
      const result = reply.data ?? reply.error;
      if (
        record(result) &&
        'context' in result &&
        !sameContext(result.context as ServiceContext, command.body.expected_context)
      ) {
        this.inventory.denyAccess();
        throw new Error('The service identity changed. The command remains retained.');
      }
      if (!outcome(result, reply.response?.status, command.body.expected_context))
        throw new Error('Result unconfirmed. Reconnect, then explicitly retry the same change.');
      try {
        this.journal.acknowledge(command.id);
      } catch {
        this.update({
          storageError: true,
          message:
            'The server returned a result, but local recovery could not be cleared. Changes are paused.',
        });
        return;
      }
      acknowledged = result.status === 'applied';
      const applied = {
        id: command.id,
        intent: command.body,
        revision: result.policy_revision,
        cursor: result.cursor,
      };
      this.update({
        pending: this.state.pending.filter((entry) => entry.id !== command.id),
        outcome: result.status,
        confirmedCommandId: command.id,
        ...(result.status === 'applied' && {
          busy: false,
          lastApplied: applied,
          recentAssignments: this.assignmentsThrough(applied),
        }),
        message:
          result.status === 'applied'
            ? 'Change confirmed.'
            : result.status === 'stale_revision'
              ? 'The policy changed. Your entered value is preserved; review the current values before trying again.'
              : result.status === 'invalid_change'
                ? (result.reason && rejectionMessages[result.reason]) ||
                  'The service rejected this change. Review its values before trying again.'
                : 'This command has different retained input. No new change was made.',
      });
      if (result.status === 'applied')
        // Confirmation completes the edit. The session owns the new quantities
        // and rejects replies superseded by a later edit or source refresh.
        void this.inventory.refreshPolicy(result.cursor, result.policy_revision).catch(() => false);
      else await this.inventory.refresh();
      return result.status;
    } catch (error) {
      if (!active.signal.aborted) {
        this.update({
          message:
            error instanceof Error
              ? error.message
              : 'Result unconfirmed. Explicitly retry after reconnecting.',
        });
        void this.inventory.refresh();
      }
    } finally {
      // Closing cancels waiting only; the retained intent still records an
      // uncertain server outcome and will never replay automatically.
      if (!acknowledged) this.update({ busy: false });
    }
  }

  // Only bridge consecutive local receipts while the matching catalog catches
  // up. A gap can mean another employee has changed any of these assignments.
  private assignmentsThrough(applied: AppliedChange) {
    const { intent } = applied;
    if (!isAssignment(intent.edit)) return [];
    const view = this.inventory.getSnapshot().view;
    if (
      !view ||
      !sameContext(view.context, intent.expected_context) ||
      BigInt(view.policy_revision) >= BigInt(applied.revision)
    )
      return [];
    const previous = this.state.recentAssignments;
    if (previous.at(-1)?.revision !== intent.expected_revision) return [applied];
    return [
      ...previous
        .filter(
          (change) =>
            sameContext(change.intent.expected_context, view.context) &&
            BigInt(change.revision) > BigInt(view.policy_revision),
        )
        .slice(-15),
      applied,
    ];
  }
}
