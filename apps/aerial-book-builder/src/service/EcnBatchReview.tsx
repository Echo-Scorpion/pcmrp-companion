import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { CopyReview } from './AssemblyCopyReview';
import { copyTree, draftFor, planDraft } from './assemblyCopy';
import { BomProposalComparison } from './BomProposalComparison';
import { PartChanges } from './PartEcnReview';
import { PartReviewEvidence } from './PartReviewEvidence';
import {
  approvalMessage,
  ecnKind,
  readDecision,
  selectionProblem,
  type BatchAuthority,
  type Decision,
} from './ecnBatch';
import {
  BatchApprovalRejected,
  changeBomWorkspace,
  WorkspaceAccessChanged,
} from './engineeringWorkspaceClient';
import { revisionName } from './bomRevisionLabel';
import type { EcnQueueItem } from './generated/types.gen';

function Changes({ decision }: { decision: Decision }) {
  if ('bom' in decision) return <BomProposalComparison detail={decision.bom} />;
  if ('draft' in decision)
    return (
      <>
        <PartChanges draft={decision.draft} />
        {decision.draft.review && (
          <PartReviewEvidence
            review={decision.draft.review}
            before={decision.draft.before}
            proposed={decision.draft.proposed}
          />
        )}
      </>
    );
  const { copy } = decision;
  const tree = copyTree(copy.source),
    draft = draftFor(copy.source, copy);
  return <CopyReview tree={tree} draft={draft} plan={planDraft(tree, draft)} />;
}

export function EcnBatchReview({
  activity,
  refreshing,
  rows,
  authority,
  assignTypes,
  onClose,
  onBusy,
  onFinish,
}: {
  activity: string;
  refreshing: boolean;
  rows: EcnQueueItem[];
  authority: BatchAuthority;
  assignTypes: boolean;
  onClose: () => void;
  onBusy: (busy: boolean) => void;
  onFinish: (message: string) => void;
}) {
  const panel = useRef<HTMLDialogElement>(null);
  const task = useRef<AbortController | null>(null);
  const [saving, setSaving] = useState(false);
  const [review, setReview] = useState<Decision[]>([]);
  const [checkedActivity, setCheckedActivity] = useState<string>();
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState('');
  const problem = selectionProblem(rows);
  useLayoutEffect(() => {
    const dialog = panel.current!;
    dialog.showModal();
    return () => {
      dialog.close();
      task.current?.abort();
    };
  }, []);
  useEffect(() => {
    if (problem) return;
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      const next: Decision[] = [];
      for (let i = 0; i < rows.length; i += 3) {
        const items = await Promise.all(
          rows.slice(i, i + 3).map((row) => readDecision(authority, row, assignTypes, signal)),
        );
        signal.throwIfAborted();
        next.push(...items);
        setProgress(next.length);
      }
      setReview(next);
      setCheckedActivity(activity);
      setError('');
    }
    void load().catch((e) => {
      if (signal.aborted || e instanceof WorkspaceAccessChanged) return;
      controller.abort();
      setError(e instanceof Error ? e.message : 'The selected proposals could not be checked.');
    });
    return () => controller.abort();
  }, [rows, authority, assignTypes, problem, activity]);
  const current = !refreshing && checkedActivity === activity;
  const ready = current && !!rows.length && !problem && !error && review.length === rows.length;
  function close() {
    if (!task.current) onClose();
  }
  async function approve() {
    if (!ready || task.current) return;
    const controller = new AbortController();
    task.current = controller;
    setSaving(true);
    onBusy(true);
    const approvals = review.map((d) => d.command);
    try {
      const receipt = await changeBomWorkspace(
        authority,
        { action: 'approve_ecns', approvals },
        controller.signal,
      );
      if (!controller.signal.aborted) onFinish(approvalMessage(approvals, receipt));
    } catch (e) {
      if (controller.signal.aborted || e instanceof WorkspaceAccessChanged) return;
      onFinish(
        e instanceof BatchApprovalRejected
          ? e.message
          : 'Approval could not be confirmed. Check the refreshed queue before trying again. ' +
              (e instanceof Error ? e.message : ''),
      );
    } finally {
      if (!controller.signal.aborted) {
        task.current = null;
        setSaving(false);
        onBusy(false);
      }
    }
  }
  return (
    <dialog
      className="brq-review"
      ref={panel}
      aria-label="Review selected ECNs"
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      <header>
        <h2>Review selected ECNs</h2>
        <p>
          All selected ECNs must still be awaiting approval. Eligible BOMs follow the existing
          automatic delivery rules. Parts and assembly copies stay in Companion for separate
          release.
        </p>
      </header>
      <div className="brq-selection">
        {!current && review.length > 0 && !problem && !error && (
          <p role="status">Rechecking the selected ECNs…</p>
        )}
        {problem || error ? (
          <p role="alert">{problem || error}</p>
        ) : !review.length ? (
          <p role="status">
            Checking {progress} of {rows.length} ECNs…
          </p>
        ) : (
          review.map((item) => {
            const { row } = item;
            return (
              <section key={row.kind + row.proposal_id}>
                <h3>
                  {row.part_number} · {ecnKind(row)} · {revisionName(row.revision_label)}
                </h3>
                <p>
                  {row.description} · {row.submitted_by}
                  {row.effective_date && ' · Effective ' + row.effective_date}
                  {row.serial_scope && ' · Serial ' + row.serial_scope}
                </p>
                <p>{row.reason}</p>
                <details>
                  <summary>Show proposed changes</summary>
                  <Changes decision={item} />
                </details>
              </section>
            );
          })
        )}
      </div>
      <footer>
        <button className="settings-button" onClick={close} disabled={saving}>
          Cancel
        </button>
        <button
          className="workspace-primary"
          disabled={!ready || saving}
          onClick={() => void approve()}
        >
          {saving
            ? 'Approving…'
            : 'Approve ' + rows.length + (rows.length === 1 ? ' ECN' : ' ECNs')}
        </button>
      </footer>
    </dialog>
  );
}
