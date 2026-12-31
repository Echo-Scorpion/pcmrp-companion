import { useEffect, useRef, useState } from 'react';
import { LookupDialog } from './LookupDialog';
import { changeBomWorkspace } from './engineeringWorkspaceClient';
import { confirmDecline, type DeclineTarget } from './ecnDecline';
import { revisionName } from './bomRevisionLabel';
import type { DeclineReview, EcnQueueItem } from './generated/types.gen';
import './declineEcn.css';

export function DeclineEcn({
  authority,
  row,
  target,
  disabled,
  onBusyChange,
  onFinish,
  onChanged,
}: {
  authority: Parameters<typeof changeBomWorkspace>[0];
  row: EcnQueueItem;
  target: DeclineTarget;
  disabled: boolean;
  onBusyChange: (busy: boolean) => void;
  onFinish: (message: string) => void;
  onChanged: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const task = useRef<AbortController | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (open) input.current?.focus();
  }, [open]);
  useEffect(
    () => () => {
      task.current?.abort();
    },
    [],
  );

  function cancel() {
    if (task.current) return;
    setOpen(false);
    setReason('');
    setError('');
  }
  async function decline() {
    if (task.current || disabled || !reason.trim()) return;
    const call = new AbortController();
    task.current = call;
    setBusy(true);
    onBusyChange(true);
    setError('');
    try {
      const receipt = await changeBomWorkspace(
        authority,
        { ...target, reason: reason.trim() },
        call.signal,
      );
      if (call.signal.aborted) return;
      confirmDecline(target, row.part_number, receipt);
      setOpen(false);
      onFinish(row.part_number + ' declined. See Declined for the decision.');
      onChanged();
    } catch (cause) {
      if (!call.signal.aborted)
        setError(
          cause instanceof Error
            ? cause.message
            : 'Could not confirm the decline. Refresh the queue.',
        );
    } finally {
      task.current = null;
      if (!call.signal.aborted) {
        setBusy(false);
        onBusyChange(false);
      }
    }
  }
  return (
    <>
      <button
        className="settings-button ecn-decline"
        type="button"
        disabled={disabled || busy}
        onClick={() => setOpen(true)}
      >
        Decline ECN
      </button>
      {open && (
        <LookupDialog title="Decline ECN" closeLabel="Cancel decline" onClose={cancel}>
          <form
            className="ecn-decline-form"
            onSubmit={(e) => {
              e.preventDefault();
              e.stopPropagation();
              void decline();
            }}
          >
            <strong>
              {row.part_number} · {revisionName(row.revision_label)} · {row.description}
            </strong>
            <p>
              This closes the proposal and removes its edits from active work.{' '}
              {row.kind === 'copy'
                ? 'The original assemblies stay in place. The proposed copy numbers become available.'
                : 'The last approved record stays in place.'}{' '}
              Companion keeps your name, the date and your reason in Declined.
            </p>
            <p>To let the author revise these edits, cancel and return the ECN for correction.</p>
            <label>
              Reason for declining
              <textarea
                required
                ref={input}
                value={reason}
                maxLength={2000}
                rows={4}
                disabled={busy}
                onChange={(e) => setReason(e.target.value)}
              />
            </label>
            {error && <p role="alert">{error}</p>}
            <div>
              <button type="button" className="settings-button" disabled={busy} onClick={cancel}>
                Cancel
              </button>
              <button
                type="submit"
                className="settings-button ecn-decline"
                disabled={busy || disabled || !reason.trim()}
              >
                {busy ? 'Declining…' : 'Confirm decline'}
              </button>
            </div>
          </form>
        </LookupDialog>
      )}
    </>
  );
}

export function CheckDeclinedRevision({
  review,
  checked,
  onCheck,
  disabled,
}: {
  review: DeclineReview;
  checked: boolean;
  onCheck: (checked: boolean) => void;
  disabled: boolean;
}) {
  return (
    <div className="ecn-check-decline">
      <strong>Revision {review.revision} was declined after this work began.</strong>
      <p>{review.reason}</p>
      <label>
        <input
          type="checkbox"
          checked={checked}
          disabled={disabled}
          onChange={(e) => onCheck(e.target.checked)}
        />{' '}
        I reviewed the declined edits and checked this revision.
      </label>
    </div>
  );
}
