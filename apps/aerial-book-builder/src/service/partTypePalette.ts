import { createContext } from 'react';
import { counter, sameContext } from '../lib/remoteProtocol';
import { readServicePolicy } from './client';
import { bundledTypes } from './displayPartTypes';
import type { InventorySession } from './inventorySession';
import { assignmentNumbers, isAssignment, type PolicyCommandState } from './policyCommands';
import type { PartType, PolicyResponse, ServiceContext } from './generated/types.gen';

export const PartTypePaletteContext = createContext<readonly PartType[] | undefined>(undefined);

type Assignment = { name: string | null; saving: boolean };
export const AssignmentContext = createContext<ReadonlyMap<string, Assignment> | null>(null);

/** Visual receipts only. Quantities, filters and saved documents use the service result. */
export function displayedAssignment(
  state: PolicyCommandState | null,
  source: ReturnType<InventorySession['getSource']>,
) {
  if (!source || !state) return null;
  const displayed = new Map<string, Assignment>();
  const include = (intent: PolicyCommandState['pending'][number]['body'], saving: boolean) => {
    if (!sameContext(intent.expected_context, source.context)) return;
    const { edit } = intent;
    if (!isAssignment(edit)) return;
    const numbers = assignmentNumbers(edit);
    const change = { name: edit.ticket_type, saving };
    for (const number of numbers) displayed.set(number.trim().toUpperCase(), change);
  };
  for (const receipt of state.recentAssignments) {
    if (BigInt(receipt.revision) > BigInt(source.policy_revision)) include(receipt.intent, false);
  }
  const pending = state.busy && state.pending.length === 1 ? state.pending[0].body : null;
  if (pending && BigInt(pending.expected_revision) >= BigInt(source.policy_revision))
    include(pending, true);
  return displayed.size ? displayed : null;
}

// Only the confirmed values shown by the per-part editor. Whole Settings
// and calculations must continue to use a complete authorized service read.
type EditorRead = Pick<
  PolicyResponse,
  'context' | 'role' | 'generation_id' | 'policy_revision' | 'cursor'
> & {
  values: Pick<PolicyResponse['values'], 'part_types' | 'lead_overrides'> & {
    overrides: Pick<PolicyResponse['values']['overrides'][number], 'part_number' | 'ticket_type'>[];
  };
};

type RegistryRead = {
  context: ServiceContext;
  revision: string;
  types?: PartType[];
  policy?: PolicyResponse;
  editor?: EditorRead;
  role?: PolicyResponse['role'];
  failed?: true;
};
type Palette = Required<Pick<RegistryRead, 'context' | 'revision' | 'role' | 'types'>>;
type PaletteSource = Pick<PolicyResponse, 'context' | 'role' | 'policy_revision'>;

type ReadyRegistry = {
  context: ServiceContext;
  revision: string;
  types: PartType[];
  policy: PolicyResponse;
};

/** Share one read per signed-in operator and Settings revision across the desktop. */
export class PartTypeRegistry {
  private state: RegistryRead | null = null;
  private pinned: Palette | null = null;
  private pending: { controller: AbortController; result: Promise<ReadyRegistry> } | null = null;
  private readonly listeners = new Set<() => void>();
  private readonly session: InventorySession;
  constructor(session: InventorySession) {
    this.session = session;
  }
  getSnapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  paletteFor(view: PaletteSource | null) {
    if (!view) return;
    for (const source of [this.state, this.pinned]) {
      if (
        source?.types &&
        source.revision === view.policy_revision &&
        source.role === view.role &&
        sameContext(source.context, view.context)
      )
        return source.types;
    }
  }
  private update(value: RegistryRead | null) {
    // An editor can see the next revision before the current page reloads.
    // Keep only the display definitions for that page, never its full policy.
    const { view } = this.session.getSnapshot();
    const types = this.paletteFor(view);
    this.pinned =
      value &&
      view &&
      types &&
      sameContext(value.context, view.context) &&
      (!value.role || value.role === view.role) &&
      value.revision !== view.policy_revision
        ? { context: view.context, role: view.role, revision: view.policy_revision, types }
        : null;
    this.state = value;
    this.listeners.forEach((listener) => listener());
  }
  clear() {
    this.pending?.controller.abort();
    this.pending = null;
    if (this.state) this.update(null);
  }
  private current(context: ServiceContext, role: PolicyResponse['role'], minimum: string) {
    const { view, blocked, online } = this.session.getSnapshot();
    const saved = this.state;
    if (
      !online ||
      blocked ||
      !view ||
      !saved ||
      view.role !== role ||
      saved.role !== role ||
      !sameContext(view.context, context) ||
      !sameContext(saved.context, context) ||
      BigInt(saved.revision) < BigInt(minimum) ||
      BigInt(saved.revision) < BigInt(view.policy_revision)
    )
      return null;
    return saved;
  }
  currentPolicy(context: ServiceContext, role: PolicyResponse['role'], minimum: string) {
    return this.current(context, role, minimum)?.policy ?? null;
  }
  currentEditor(
    context: ServiceContext,
    role: PolicyResponse['role'],
    minimum: string,
  ): EditorRead | null {
    const saved = this.current(context, role, minimum);
    return saved?.policy ?? saved?.editor ?? null;
  }
  confirmAssignment(receipt: NonNullable<PolicyCommandState['lastApplied']>) {
    const { intent, revision, cursor } = receipt;
    const { edit, expected_context: context, expected_revision: expected } = intent;
    if (!isAssignment(edit)) return;
    const { view, blocked, online } = this.session.getSnapshot();
    const previous = this.state?.policy ?? this.state?.editor;
    // A missing event can mean someone else published a source or changed
    // Settings. Require an unbroken sequence before reusing any assignments.
    if (
      !online ||
      blocked ||
      !view ||
      !previous ||
      this.pending ||
      previous.role !== view.role ||
      !sameContext(previous.context, context) ||
      !sameContext(view.context, context) ||
      !previous.generation_id ||
      previous.generation_id !== view.generation_id ||
      previous.policy_revision !== expected ||
      BigInt(revision) !== BigInt(expected) + 1n ||
      !counter(previous.cursor, true) ||
      BigInt(cursor) !== BigInt(previous.cursor) + 1n ||
      BigInt(view.cursor) > BigInt(cursor) ||
      BigInt(view.policy_revision) > BigInt(revision) ||
      (edit.ticket_type !== null &&
        !previous.values.part_types.some((type) => type.name === edit.ticket_type))
    )
      return;
    const parts = assignmentNumbers(edit);
    const numbers = new Set(parts.map((number) => number.trim().toUpperCase()));
    const { part_types, lead_overrides } = previous.values;
    const overrides = previous.values.overrides.filter((row) => !numbers.has(row.part_number));
    if (edit.ticket_type !== null)
      for (const part_number of numbers)
        overrides.push({ part_number, ticket_type: edit.ticket_type });
    const editor: EditorRead = {
      context,
      role: view.role,
      generation_id: previous.generation_id,
      cursor,
      policy_revision: revision,
      values: { part_types, lead_overrides, overrides },
    };
    this.update({ context, revision, role: view.role, types: part_types, editor });
  }
  observe(context: ServiceContext, revision: string) {
    const { view, blocked, online } = this.session.getSnapshot();
    const current =
      this.state &&
      sameContext(this.state.context, context) &&
      (!this.state.types || this.state.role === view?.role) &&
      BigInt(this.state.revision) >= BigInt(revision);
    if (current && (!this.state?.failed || this.state.revision !== revision)) return;
    const types = bundledTypes(view?.type_registry);
    if (
      online &&
      !blocked &&
      view &&
      types &&
      sameContext(view.context, context) &&
      view.policy_revision === revision
    ) {
      this.pending?.controller.abort();
      this.pending = null;
      this.update({ context, revision, role: view.role, types });
      return;
    }
    if (current) return;
    void this.read(context, revision).catch(() => {
      /* Keep a failed read available for an explicit retry. */
    });
  }
  readTypes(
    context: ServiceContext,
    minimum: string,
  ): Promise<Pick<ReadyRegistry, 'revision' | 'types'>> {
    const { view } = this.session.getSnapshot();
    const display = view && this.current(context, view.role, minimum);
    if (display?.types)
      return Promise.resolve({ revision: display.revision, types: display.types });
    return this.read(context, minimum);
  }
  read(context: ServiceContext, revision: string): Promise<ReadyRegistry> {
    const { view, blocked, online } = this.session.getSnapshot();
    const previous = this.state;
    if (!online || blocked || (view && !sameContext(context, view.context))) {
      return Promise.reject(
        new Error('The shared Settings changed. Retry with the current selection.'),
      );
    }
    if (view && BigInt(view.policy_revision) > BigInt(revision)) revision = view.policy_revision;
    if (
      previous &&
      sameContext(context, previous.context) &&
      BigInt(previous.revision) >= BigInt(revision)
    ) {
      revision = previous.revision;
      if (previous.types && previous.policy && previous.role === view?.role)
        return Promise.resolve({
          context,
          revision,
          types: previous.types,
          policy: previous.policy,
        });
      if (this.pending) return this.pending.result;
    }
    this.pending?.controller.abort();
    // An explicit editor may require the complete policy. Keep the same
    // revision's verified display definitions while that request is in flight.
    const display =
      previous?.types &&
      previous.role === view?.role &&
      previous.revision === revision &&
      sameContext(previous.context, context)
        ? { types: previous.types, role: previous.role }
        : {};
    const controller = new AbortController();
    const fetchTypes = () =>
      readServicePolicy({
        headers: { 'X-PCMRP-Contract': 'companion-v1' },
        signal: controller.signal,
      });
    const result = (async () => {
      // A published Settings revision can change between the Inventory read and this read.
      for (let attempt = 0; attempt < 2; attempt++) {
        const { data, response } = await fetchTypes();
        controller.signal.throwIfAborted();
        const latest = this.session.getSnapshot();
        if (
          !latest.online ||
          latest.blocked ||
          (latest.view && !sameContext(latest.view.context, context))
        ) {
          throw new Error('The shared Settings changed while loading part types.');
        }
        if (
          [401, 403, 426].includes(response?.status ?? 0) ||
          (data && !sameContext(data.context, context))
        ) {
          this.session.denyAccess();
          throw new Error('Shared part types are unavailable for this sign-in.');
        }
        const types = data?.values?.part_types;
        if (
          response?.status !== 200 ||
          data?.contract !== 'companion-v1' ||
          !counter(data.policy_revision) ||
          !Array.isArray(types) ||
          !Array.isArray(data.values.overrides) ||
          !Array.isArray(data.values.lead_overrides) ||
          !types.every((type) => typeof type?.name === 'string' && type.name.trim())
        ) {
          throw new Error('The current shared part types could not be loaded.');
        }
        if (
          (latest.view && data.role !== latest.view.role) ||
          BigInt(data.policy_revision) < BigInt(revision) ||
          (latest.view && BigInt(data.policy_revision) < BigInt(latest.view.policy_revision))
        )
          continue;
        const ready = {
          context,
          revision: data.policy_revision,
          types,
          role: data.role,
          policy: data,
        };
        this.update(ready);
        return ready;
      }
      throw new Error('The service has not returned the current Settings revision.');
    })()
      .catch((error: unknown) => {
        const latest = this.state;
        if (
          controller.signal.aborted &&
          latest &&
          sameContext(latest.context, context) &&
          BigInt(latest.revision) > BigInt(revision)
        )
          return this.read(context, latest.revision);
        if (!controller.signal.aborted)
          this.update({ context, revision, ...display, failed: true });
        throw error;
      })
      .finally(() => {
        if (this.pending?.controller === controller) this.pending = null;
      });
    this.pending = { controller, result };
    this.update({ context, revision, ...display });
    return result;
  }
}

export const PartTypeRegistryContext = createContext<PartTypeRegistry | null>(null);
