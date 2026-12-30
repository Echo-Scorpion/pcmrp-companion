import { useEffect, useRef, useSyncExternalStore } from 'react';
import { sameContext } from '../lib/remoteProtocol';
import type { InventorySession } from './inventorySession';
import { PolicyEditor, PolicyRecovery, type PolicyDraft } from './PolicyEditor';
import type { PolicyCommands } from './policyCommands';
import './workflowPartEditor.css';

export function WorkflowPartEditor({
  draft,
  session,
  commands,
  onClose,
  onApplied,
  workspaceRecovery = false,
}: {
  draft: PolicyDraft;
  session: InventorySession;
  commands: PolicyCommands;
  onClose: () => void;
  onApplied?: () => void;
  workspaceRecovery?: boolean;
}) {
  const { view, online, blocked } = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const panel = useRef<HTMLDivElement>(null);
  const current = view && sameContext(view.context, draft.view.context) ? view : null;
  useEffect(() => {
    const element = panel.current;
    function escape(event: KeyboardEvent) {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault();
        onClose();
      }
    }
    element?.addEventListener('keydown', escape);
    return () => element?.removeEventListener('keydown', escape);
  }, [onClose]);
  if (blocked || !current) return null;
  return (
    <div
      ref={panel}
      role="dialog"
      aria-label={`Edit part ${draft.part.partno}`}
      className="workflow-part-editor"
    >
      {!workspaceRecovery && <PolicyRecovery commands={commands} view={current} online={online} />}
      <PolicyEditor
        draft={draft}
        session={session}
        current={current}
        online={online}
        commands={commands}
        onClose={onClose}
        onApplied={() => {
          if (panel.current?.isConnected) {
            onApplied?.();
            onClose();
          }
        }}
      />
    </div>
  );
}
