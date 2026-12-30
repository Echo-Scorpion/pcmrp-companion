import { useContext, useEffect, useSyncExternalStore } from 'react';
import { sameContext } from '../lib/remoteProtocol';
import { PartTypeRegistryContext } from './partTypePalette';
import type { PolicyCommandState } from './policyCommands';
import type { InventoryResponse, ServiceContext } from './generated/types.gen';

/** All editors share the window's actor- and revision-bound settings read. */
export function usePolicyRead(
  current: InventoryResponse,
  context: ServiceContext,
  online: boolean,
  minimumRevision = current.policy_revision,
  partReceipt?: PolicyCommandState['lastApplied'],
) {
  const registry = useContext(PartTypeRegistryContext)!;
  const state = useSyncExternalStore(registry.subscribe, registry.getSnapshot);
  const required =
    BigInt(minimumRevision) > BigInt(current.policy_revision)
      ? minimumRevision
      : current.policy_revision;
  useEffect(() => {
    // A later fresh Inventory result may retry a failed read. The registry
    // owns cancellation and denies access on a changed service identity.
    if (online && sameContext(current.context, context)) {
      if (partReceipt !== undefined) {
        if (partReceipt) registry.confirmAssignment(partReceipt);
        if (registry.currentEditor(context, current.role, required)) return;
      }
      void registry.read(context, required).catch(() => {});
    }
  }, [registry, current, context, required, online, partReceipt]);

  const failed =
    state?.failed &&
    sameContext(state.context, context) &&
    BigInt(state.revision) >= BigInt(required);
  return {
    policy: online ? registry.currentPolicy(context, current.role, required) : null,
    editor: online ? registry.currentEditor(context, current.role, required) : null,
    error: failed ? 'Shared policy could not be loaded. Refresh Inventory to try again.' : '',
  };
}
