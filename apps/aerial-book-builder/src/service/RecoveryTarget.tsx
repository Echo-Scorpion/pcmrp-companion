import { useContext } from 'react';
import { sameContext } from '../lib/remoteProtocol';
import type { BookOriginalView, ServiceContext } from './generated/types.gen';
import { printLabel } from './printFollowUp';
import { RecoveredPrint } from './RecoveredPrint';
import type { ReportSelection } from './reportFiles';
import { WorkspaceVisitContext } from './workspaceVisit';

export function RecoveryTarget({
  context,
  workflow,
  selected,
  canOpen,
  open,
  printHistory,
  online,
  original,
  bookPages,
}: {
  context?: ServiceContext | null;
  workflow: 'books' | 'reports' | 'work-orders';
  selected?: string | null;
  canOpen?: (id: string) => boolean;
  open: (id: string) => void;
  printHistory?: () => void;
  online?: boolean;
  original?: () => ReportSelection;
  bookPages?: BookOriginalView[];
}) {
  const target = useContext(WorkspaceVisitContext)?.recovery;
  if (!target || target.workflow !== workflow || !sameContext(target.context, context)) return null;
  const id = target.jobId;
  if (!id)
    return workflow === 'books' ? (
      <div className="recovery-target">
        <span>Review the saved requests here. Hidden requests are in Book history.</span>
        <button type="button" className="settings-button" onClick={() => open('')}>
          Book history
        </button>
      </div>
    ) : null;
  const local = canOpen?.(id) ?? true;
  const showing = selected === id && (!target.print || !!original);
  return (
    <div className="recovery-target">
      <span>
        Job <code className="select-all">{id}</code>
        {target.print && ' · ' + printLabel(workflow, target.print)}
        {showing
          ? ' · Selected'
          : !local
            ? ' · Use the device with this saved job if history is unavailable.'
            : ''}
      </span>
      {local && !showing && (
        <button type="button" className="settings-button" onClick={() => open(id)}>
          {workflow === 'books' ? 'Find in Book history' : 'Select saved job'}
        </button>
      )}
      {target.print && printHistory && (
        <button type="button" className="settings-button" onClick={printHistory}>
          Print history
        </button>
      )}
      {target.print &&
        (online ? (
          <RecoveredPrint
            target={{ context: target.context, workflow, jobId: id, print: target.print }}
            original={selected === id ? original : undefined}
            bookPages={selected === id && original ? bookPages : undefined}
          />
        ) : (
          <span role="status">Reconnect to check this print record.</span>
        ))}
    </div>
  );
}
