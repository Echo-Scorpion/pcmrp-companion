import {
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { sameContext } from '../lib/remoteProtocol';
import { queryInventory } from './client';
import { PartTypeAssignmentBadge } from './PartTypeBadge';
import type { InventorySession } from './inventorySession';
import type { PolicyCommands } from './policyCommands';
import type { PolicyDraft } from './PolicyEditor';
import { WorkflowPartEditor } from './WorkflowPartEditor';
import { hasPermission } from './userAccess';
import { AssignmentContext } from './bomTypeAssignments';

export function BomPartType({
  part,
  type,
  inventoryPart = true,
}: {
  part: string;
  type?: string;
  inventoryPart?: boolean;
}) {
  const { confirmed, edit } = useContext(AssignmentContext);
  return (
    <PartTypeAssignmentBadge
      partNumber={part}
      typeName={confirmed.get(part) ?? type}
      onEdit={inventoryPart && edit ? () => edit(part) : undefined}
    />
  );
}

export function BomPartTypes({
  inventory,
  commands,
  active,
  children,
}: {
  inventory: InventorySession;
  commands: PolicyCommands;
  active: boolean;
  children: ReactNode;
}) {
  const { view, access, online, blocked } = useSyncExternalStore(
    inventory.subscribe,
    inventory.getSnapshot,
  );
  const { lastApplied } = useSyncExternalStore(commands.subscribe, commands.getSnapshot);
  const [draft, setDraft] = useState<PolicyDraft | null>(null);
  const [confirmed, setConfirmed] = useState(new Map<string, string>());
  const [error, setError] = useState('');
  const edited = useRef(new Set<string>());
  const allowed =
    !!view && active && online && !blocked && hasPermission(view, access, 'assign_part_types');
  const actor = view?.context.actor_sid;
  const instance = view?.context.instance_id;
  const generation = view?.generation_id;
  const revision = view?.policy_revision;
  if (!allowed && draft) setDraft(null);
  const receipt =
    view && lastApplied && sameContext(view.context, lastApplied.intent.expected_context)
      ? lastApplied
      : null;
  const displayTypes = useMemo(() => {
    const edit = receipt?.intent.edit;
    if (
      !receipt ||
      !revision ||
      BigInt(receipt.revision) < BigInt(revision) ||
      edit?.kind !== 'classification' ||
      !edit.ticket_type
    )
      return confirmed;
    return new Map(confirmed).set(edit.part_number, edit.ticket_type);
  }, [receipt, revision, confirmed]);
  useEffect(() => {
    if (
      !active ||
      !online ||
      blocked ||
      !actor ||
      !instance ||
      !generation ||
      !revision ||
      !edited.current.size
    )
      return;
    const context = { actor_sid: actor, instance_id: instance };
    // Refresh classifications independently. The BOM may contain unsaved usage or expanded branches.
    const minimum =
      receipt && BigInt(receipt.revision) > BigInt(revision) ? receipt.revision : revision;
    const controller = new AbortController();
    const parts = [...edited.current];
    async function reconcile() {
      const current = new Map<string, string>();
      for (let start = 0; start < parts.length; start += 500) {
        const batch = parts.slice(start, start + 500);
        const reply = await queryInventory({
          headers: { 'X-PCMRP-Contract': 'companion-v1' },
          body: { column_filters: { partno: { type: 'set', values: batch } }, limit: batch.length },
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        const data = reply.data;
        if (
          reply.response?.status === 401 ||
          reply.response?.status === 403 ||
          (data && !sameContext(context, data.context))
        ) {
          inventory.denyAccess();
          return;
        }
        if (
          !data ||
          data.generation_id !== generation ||
          BigInt(data.policy_revision) < BigInt(minimum)
        )
          return;
        for (const row of data.result.items)
          if (edited.current.has(row.partno)) current.set(row.partno, row.parttype);
      }
      setConfirmed(current);
      setError('');
    }
    void reconcile().catch(() => {
      if (!controller.signal.aborted)
        setError('The latest part classifications could not be loaded.');
    });
    return () => controller.abort();
  }, [active, online, blocked, actor, instance, generation, revision, receipt, inventory]);

  function edit(part: string) {
    if (!allowed || !view) return;
    const trigger = document.activeElement;
    edited.current.add(part);
    setError('');
    setDraft({
      id: crypto.randomUUID(),
      part: { partno: part },
      view,
      policyRevision: view.policy_revision,
      returnFocus: trigger instanceof HTMLElement ? trigger : undefined,
    });
  }
  return (
    <AssignmentContext.Provider
      value={{ confirmed: displayTypes, edit: allowed ? edit : undefined }}
    >
      {children}
      {active && error && <p role="alert">{error}</p>}
      {allowed && draft && (
        <WorkflowPartEditor
          key={draft.id}
          draft={draft}
          session={inventory}
          commands={commands}
          onClose={() => {
            setDraft(null);
            draft.returnFocus?.focus({ preventScroll: true });
          }}
        />
      )}
    </AssignmentContext.Provider>
  );
}
