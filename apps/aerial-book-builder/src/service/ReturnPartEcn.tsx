import { nextPartRevision } from './partReviewState';
import { useEffect, useRef, useState } from 'react';
import { canonicalUuid } from '../lib/remoteProtocol';
import { changeBomWorkspace } from './engineeringWorkspaceClient';
import type { CorrectionRequest, PartDetailResult } from './generated/types.gen';
import { CorrectionRequests } from './EcnCorrections';

export function ReturnPartEcn({
  detail,
  authority,
  busy,
  onBusyChange,
  onReturned,
}: {
  detail: PartDetailResult;
  authority: Parameters<typeof changeBomWorkspace>[0];
  busy: boolean;
  onBusyChange: (value: boolean) => void;
  onReturned: (number: string, warnings: string[]) => void;
}) {
  const [reason, setReason] = useState('');
  const [requests, setRequests] = useState<CorrectionRequest[]>([]);
  const [replacement, setReplacement] = useState('');
  const [error, setError] = useState('');
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  const draft = detail.draft;
  if (!draft || !['submitted', 'approved'].includes(draft.status)) return null;
  if (
    (draft.operation_id || draft.release_outcome) &&
    !['conflict', 'retryable'].includes(draft.release_outcome ?? '')
  )
    return (
      <div className="brq-return">
        <button type="button" className="settings-button" disabled>
          Return for correction
        </button>
        <p>
          pc/MRP may already have applied this change. Confirm the release before returning it for
          correction.
        </p>
      </div>
    );
  const needsNumber = draft.mode !== 'edit' && !!detail.current;
  const number = needsNumber ? replacement.trim().toUpperCase() : draft.part_number;
  const ready =
    !!reason.trim() &&
    !!number &&
    (!needsNumber || number !== draft.part_number) &&
    requests.every((r) => r.note.trim());
  return (
    <details className="brq-return">
      <summary>Return for correction</summary>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (!ready || busy || pending.current) return;
          const task = new AbortController();
          pending.current = task;
          onBusyChange(true);
          setError('');
          try {
            const saved = await changeBomWorkspace(
              authority,
              {
                action: 'return_part',
                part_number: draft.part_number,
                proposal_id: draft.proposal_id,
                expected_revision: draft.revision,
                reason: reason.trim(),
                source_fingerprint: detail.source_fingerprint,
                ...(needsNumber ? { replacement_part_number: number } : {}),
                ...(requests.length ? { corrections: requests } : {}),
              },
              task.signal,
            );
            if (
              saved.status !== 'preliminary' ||
              saved.parents.length !== 1 ||
              saved.parents[0] !== number ||
              saved.revision !==
                (needsNumber ? nextPartRevision(0, saved.declined_through) : draft.revision + 1) ||
              !canonicalUuid(saved.proposal_id) ||
              saved.proposal_id === draft.proposal_id
            )
              throw new Error(
                'The service could not confirm the corrected draft. Refresh the queue.',
              );
            onReturned(number, saved.warnings ?? []);
          } catch (e) {
            if (!task.signal.aborted)
              setError(e instanceof Error ? e.message : 'Could not return this ECN.');
          } finally {
            pending.current = null;
            if (!task.signal.aborted) onBusyChange(false);
          }
        }}
      >
        {needsNumber && (
          <label>
            This number is in use in pc/MRP. Enter a new part number
            <input
              maxLength={31}
              value={replacement}
              onChange={(e) => setReplacement(e.target.value)}
              disabled={busy}
              required
            />
          </label>
        )}
        <label>
          Reason for returning
          <textarea
            required
            maxLength={2000}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            disabled={busy}
          />
        </label>
        <CorrectionRequests requests={requests} onChange={setRequests} disabled={busy} />
        <button className="settings-button" disabled={busy || !ready}>
          Return to preliminary
        </button>
        {error && <p role="alert">{error}</p>}
      </form>
    </details>
  );
}
