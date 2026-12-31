import { CheckDeclinedRevision } from './DeclineEcn';
import { RecoveryHelp } from './guides/PageHelp';
import { useEffect, useRef, useState } from 'react';
import { EngineeringScope } from './ActionScopeNote';
import {
  changeBomWorkspace,
  DirectReleaseError,
  readBomWorkspace,
} from './engineeringWorkspaceClient';
import type { ReviewQueueDetail } from './generated/types.gen';
import { readbackDifference, type Authority } from './bomWorkflowShared';

type Outcome =
  | 'ready'
  | 'invalid'
  | 'verified'
  | 'retryable'
  | 'uncertain'
  | 'mismatch'
  | 'stale'
  | 'unavailable';

export function BomDirectRelease({
  authority,
  detail,
  onChanged,
  onFinish,
  onReload,
  onOpenBom,
  onBusyChange,
}: {
  authority: Authority;
  detail: ReviewQueueDetail;
  onChanged: () => void;
  onFinish: (message: string) => void;
  onReload: () => void;
  onOpenBom: () => void;
  onBusyChange: (busy: boolean) => void;
}) {
  const { entry, direct_release_target: target, direct_release_available: available } = detail;
  const [checkedDeclines, setCheckedDeclines] = useState<string[]>([]);
  const reviews = detail.decline_reviews ?? [];
  const [approvedHere, setApprovedHere] = useState(false);
  const pending = entry.status === 'submitted' && !approvedHere;
  const canSend = available && entry.release_due;
  const [outcome, setOutcome] = useState<Outcome>('ready');
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(false);
  const [notice, setNotice] = useState('');
  const [differences, setDifferences] = useState<string[]>([]);
  const task = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      task.current?.abort();
      onBusyChange(false);
    },
    [onBusyChange],
  );
  const blocked =
    (pending && reviews.some((r) => !checkedDeclines.includes(r.submission_id))) ||
    outcome === 'invalid' ||
    outcome === 'unavailable' ||
    outcome === 'stale' ||
    outcome === 'verified';
  const label = busy
    ? checking
      ? 'Checking release status…'
      : 'Processing revision…'
    : pending
      ? canSend
        ? 'Approve and send to pc/MRP'
        : 'Approve revision'
      : outcome === 'retryable'
        ? 'Retry release'
        : outcome === 'uncertain' || outcome === 'mismatch'
          ? 'Check release again'
          : 'Release to pc/MRP';
  async function release() {
    if ((!pending && !canSend) || blocked || task.current || (pending && detail.source_changed))
      return;
    const controller = new AbortController();
    task.current = controller;
    setBusy(true);
    onBusyChange(true);
    setNotice('');
    setDifferences([]);
    const scope = {
      parent_part_number: entry.parent_part_number,
      source_revision: entry.source_revision,
      expected_revision: entry.revision,
      source_fingerprint: entry.source_fingerprint,
      effective_date: entry.effective_date,
      serial_scope: entry.serial_scope,
      submission_id: entry.submission_id,
    };
    let approving = pending;
    try {
      if (pending) {
        const receipt = await changeBomWorkspace(
          authority,
          {
            action: 'approve',
            ...scope,
            reason: 'Approved proposed change',
            ...(reviews.length > 0 && { reviewed_declines: reviews.map((r) => r.submission_id) }),
          },
          controller.signal,
        );
        if (
          receipt.status !== 'approved' ||
          receipt.revision !== entry.revision ||
          receipt.parents.length !== 1 ||
          receipt.parents[0] !== entry.parent_part_number
        )
          throw new Error('Approval was not confirmed. Refresh ECNs to check its status.');
        controller.signal.throwIfAborted();
        approving = false;
        setApprovedHere(true);
        onChanged();
        if (!canSend) {
          onFinish(entry.parent_part_number + ' approved. Find it under Awaiting pc/MRP.');
          return;
        }
      }
      const result = await changeBomWorkspace(
        authority,
        { action: 'release', ...scope, reason: 'Send approved BOM to pc/MRP' },
        controller.signal,
        undefined,
        { entry, onChecking: () => setChecking(true) },
      );
      if (controller.signal.aborted) return;
      setDifferences(result.warnings ?? []);
      if (
        result.status === 'verified' &&
        result.operation_id &&
        result.revision === entry.revision
      ) {
        setOutcome('verified');
        setNotice('Released and verified in pc/MRP.');
        onChanged();
        onFinish(entry.parent_part_number + ' released and verified in pc/MRP.');
      } else if (result.status === 'retryable') {
        const latest = await readBomWorkspace(
          authority,
          {
            action: 'review_detail',
            parent_part_number: entry.parent_part_number,
            source_revision: entry.source_revision,
            revision: entry.revision,
          },
          controller.signal,
        ).catch(() => undefined);
        if (controller.signal.aborted) return;
        if (
          latest?.entry.submission_id === entry.submission_id &&
          latest.routine_delivery === 'waiting'
        ) {
          onFinish(
            entry.parent_part_number +
              ' approved and queued. Companion will send it automatically when pc/MRP is available.',
          );
          return;
        }
        setOutcome('retryable');
        setNotice(
          'The write did not complete. The service confirmed it is safe to retry this release.',
        );
      } else if (result.status === 'conflict') {
        setOutcome('stale');
        setNotice(
          result.warnings?.some(
            (warning) => warning === 'duplicate_part' || warning === 'duplicate_item',
          )
            ? 'The pc/MRP duplicate-entry setting prevents this release. Review the proposed occurrences.'
            : 'pc/MRP changed after this revision was reviewed. Reopen the BOM and compare the current source.',
        );
      } else if (result.status === 'readback_mismatch') {
        setOutcome('mismatch');
        setNotice(
          'pc/MRP readback differs from the approved revision. Review the differences before checking this release again.',
        );
      } else {
        setOutcome('uncertain');
        setNotice(
          'The service has not confirmed the write. Check this release again to reconcile the same operation.',
        );
      }
    } catch (e) {
      if (controller.signal.aborted) return;
      if (e instanceof DirectReleaseError) {
        setOutcome(e.kind);
        setNotice(e.message);
      } else if (approving) {
        setOutcome('stale');
        setNotice(
          e instanceof Error
            ? e.message
            : 'Approval could not be confirmed. Refresh the queue to check.',
        );
      } else {
        setOutcome('uncertain');
        setNotice(
          'Release confirmation is unavailable. Check this release again to reconcile the same operation.',
        );
      }
    } finally {
      if (task.current === controller) {
        task.current = null;
        if (!controller.signal.aborted) {
          setChecking(false);
          setBusy(false);
          onBusyChange(false);
        }
      }
    }
  }
  return (
    <div className="bom-direct-release">
      {pending &&
        reviews.map((review) => (
          <CheckDeclinedRevision
            key={review.submission_id}
            review={review}
            checked={checkedDeclines.includes(review.submission_id)}
            onCheck={(checked) =>
              setCheckedDeclines((ids) =>
                checked
                  ? [...ids, review.submission_id]
                  : ids.filter((id) => id !== review.submission_id),
              )
            }
            disabled={busy}
          />
        ))}
      {outcome !== 'verified' && (
        <EngineeringScope
          context={authority.context}
          subject="BOM"
          pending={pending}
          available={available === true}
          target={target}
          due={entry.release_due}
          routine={detail.routine_delivery}
          sourceChanged={pending && detail.source_changed}
          unconfirmed={outcome === 'uncertain' || outcome === 'mismatch'}
        />
      )}
      {!available && (
        <p>
          {detail.direct_release_notice ??
            'Direct release is unavailable on this service. Approved revisions wait here for a release destination.'}
        </p>
      )}
      {!entry.release_due && (
        <p>Release is available on the effective date, {entry.effective_date}.</p>
      )}
      {pending && detail.source_changed && (
        <p role="alert">
          The source BOM has changed. Open the BOM and review the updated source before submitting
          again.
        </p>
      )}
      {approvedHere && <p>Approval saved. This revision is available under Awaiting pc/MRP.</p>}
      {detail.routine_delivery === 'checking' && (
        <p role="status">Companion is checking whether pc/MRP received this revision.</p>
      )}
      {detail.routine_delivery !== 'waiting' && detail.routine_delivery !== 'attention' && (
        <button
          type="button"
          className="workspace-primary"
          disabled={(!pending && !canSend) || blocked || busy || (pending && detail.source_changed)}
          onClick={() => void release()}
        >
          {label}
        </button>
      )}
      {outcome === 'stale' && (
        <button type="button" onClick={onReload}>
          Refresh queue
        </button>
      )}
      {(outcome === 'stale' || outcome === 'mismatch') && <RecoveryHelp topic="ecn-conflict" />}
      {outcome === 'uncertain' && <RecoveryHelp topic="ecn-uncertain" />}
      {notice && (
        <p role={outcome === 'verified' ? 'status' : 'alert'}>
          {outcome === 'invalid' && pending && 'This proposal is still awaiting approval. '}
          {notice}
        </p>
      )}
      {(outcome === 'invalid' ||
        outcome === 'stale' ||
        detail.routine_delivery === 'attention') && (
        <button type="button" className="settings-button" onClick={onOpenBom}>
          Review BOM in editor
        </button>
      )}
      {!!differences.length && (
        <ul aria-label="pc/MRP readback differences">
          {differences.map((warning, i) => (
            <li key={i}>{readbackDifference(warning)}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
