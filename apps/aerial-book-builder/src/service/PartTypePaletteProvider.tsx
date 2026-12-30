import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import {
  AssignmentContext,
  displayedAssignment,
  PartTypePaletteContext,
  PartTypeRegistry,
  PartTypeRegistryContext,
} from './partTypePalette';
import { sameContext } from '../lib/remoteProtocol';
import type { InventorySession } from './inventorySession';
import type { PolicyCommands } from './policyCommands';

const noChanges = () => () => {};
const noReceipt = () => null;

export function PartTypePalette({
  session,
  commands,
  children,
}: {
  session: InventorySession;
  commands: PolicyCommands | null;
  children: ReactNode;
}) {
  const changes = useSyncExternalStore(
    commands?.subscribe ?? noChanges,
    commands?.getSnapshot ?? noReceipt,
  );
  // Read the snapshot itself. A stable session reference must not memoize a
  // temporary assignment after Inventory publishes the confirmed value.
  const view = useSyncExternalStore(session.subscribe, session.getSource);
  const [registry] = useState(() => new PartTypeRegistry(session));
  const types = useSyncExternalStore(registry.subscribe, () => registry.paletteFor(view));
  const applied = changes?.lastApplied;
  useEffect(() => {
    if (!view) {
      registry.clear();
      return;
    }
    const revision =
      applied &&
      sameContext(applied.intent.expected_context, view.context) &&
      BigInt(applied.revision) > BigInt(view.policy_revision)
        ? applied.revision
        : view.policy_revision;
    if (applied) registry.confirmAssignment(applied);
    registry.observe(view.context, revision);
  }, [registry, view, applied]);
  useEffect(() => () => registry.clear(), [registry]);
  return (
    <PartTypeRegistryContext.Provider value={registry}>
      <AssignmentContext.Provider value={displayedAssignment(changes, view)}>
        <PartTypePaletteContext.Provider value={types}>{children}</PartTypePaletteContext.Provider>
      </AssignmentContext.Provider>
    </PartTypeRegistryContext.Provider>
  );
}
