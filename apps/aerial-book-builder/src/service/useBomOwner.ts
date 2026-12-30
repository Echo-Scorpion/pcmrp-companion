import { useMemo, useSyncExternalStore } from 'react';
import type { InventorySession } from './inventorySession';
import type { BomSearchOwner } from './bomPartSearch';

export function useBomOwner(session: InventorySession): BomSearchOwner | null {
  const source = useSyncExternalStore(session.subscribe, session.getSource);
  const actor = source?.context.actor_sid;
  const instance = source?.context.instance_id;
  const role = source?.role;
  return useMemo(
    () =>
      actor && instance && role
        ? { context: { actor_sid: actor, instance_id: instance }, role }
        : null,
    [actor, instance, role],
  );
}
