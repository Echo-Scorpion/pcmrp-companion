import { useEffect, useReducer, useState } from 'react';
import { hasPermission } from './userAccess';
import type { InventorySession } from './inventorySession';
import { sameContext } from '../lib/remoteProtocol';
import { queryInventory } from './client';
import type { InventoryResponse, InventoryRow, ServiceContext } from './generated/types.gen';
import type { PolicyDraft } from './PolicyEditor';
import type { BookPolicyOrigin } from './policyCommands';
import { checkBookAccess } from './bookBasis';

export async function loadPartDraft(
  number: string,
  context: ServiceContext,
  session: InventorySession,
  book?: BookPolicyOrigin,
  onAccessLost?: () => void,
): Promise<PolicyDraft & { part: InventoryRow }> {
  const reply = await queryInventory({
    headers: { 'X-PCMRP-Contract': 'companion-v1' },
    body: { column_filters: { partno: { type: 'set', values: [number] } }, limit: 1 },
  });
  if (onAccessLost) checkBookAccess(reply, context, onAccessLost);
  const view = reply.data;
  const part = view?.result.items.find((row) => row.partno === number);
  if (
    !view ||
    !part ||
    !hasPermission(view, session.getSnapshot().access, 'assign_part_types') ||
    !sameContext(context, view.context)
  ) {
    throw new Error('Editing this part requires permission to assign part types.');
  }
  return { id: crypto.randomUUID(), view, part, book };
}

/** A confirmed assignment can arrive before the page's recalculated lead time. */
export function useCurrentPartDetails(
  draft: PolicyDraft,
  current: InventoryResponse,
  session: InventorySession,
  revision: string | undefined,
  required: boolean,
) {
  const { partno } = draft.part;
  const { generation_id, role } = current;
  const { context } = draft.view;
  const [attempt, retry] = useReducer((n: number) => n + 1, 0);
  const [lookup, setLookup] = useState<{ key: string; part?: InventoryRow }>();
  const key = JSON.stringify([draft.id, generation_id, revision, role, attempt]);
  const matches = (view: InventoryResponse) =>
    view.generation_id === generation_id &&
    view.role === role &&
    view.policy_revision === revision &&
    sameContext(view.context, context);
  const live = matches(current) ? current.result.items.find((row) => row.partno === partno) : null;
  const captured = matches(draft.view) && draft.part.lead_days !== undefined ? draft.part : null;
  const loaded = lookup?.key === key ? lookup : null;
  const part = live ?? captured ?? loaded?.part;
  const needed = required && !!revision && !part && !loaded;

  useEffect(() => {
    if (!needed) return;
    let active = true;
    void loadPartDraft(partno, context, session, draft.book, session.denyAccess)
      .then(({ part, view }) => {
        if (!active) return;
        const valid =
          view.generation_id === generation_id &&
          view.role === role &&
          view.policy_revision === revision;
        setLookup({ key, part: valid ? part : undefined });
      })
      .catch(() => {
        if (active) setLookup({ key });
      });
    return () => {
      active = false;
    };
  }, [needed, key, context, partno, session, draft.book, generation_id, role, revision]);
  return { part, waiting: needed, failed: required && !!loaded && !part, retry };
}
