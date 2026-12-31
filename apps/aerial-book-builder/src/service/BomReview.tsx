import { CheckDeclinedRevision } from './DeclineEcn';
import { useEffect, useState } from 'react';
import { ArrowUpRight, Send } from 'lucide-react';
import { readBomWorkspace } from './engineeringWorkspaceClient';
import { ErrorLine } from './BomWorkflowFields';
import { WhereUsed } from './BomScopeLifecycle';
import BomProductionReview from './BomProductionReview';
import { revisionName } from './bomRevisionLabel';
import {
  localDate,
  revisionKey,
  statusName,
  submitBomCommand,
  useBomOperation,
  type WorkflowProps,
} from './bomWorkflowShared';
import type { BomHistoryPage } from './generated/types.gen';

export function BomReview({ authority, bom, dirty, editable, onOpenProposals }: WorkflowProps) {
  const [reason, setReason] = useState('');
  const [checkedDeclines, setCheckedDeclines] = useState<string[]>([]);
  const [date, setDate] = useState(localDate);
  const [serial, setSerial] = useState('');
  const [history, setHistory] = useState<BomHistoryPage | null>(null);
  const [loadError, setLoadError] = useState('');
  const [epoch, setEpoch] = useState(0);
  const [sent, setSent] = useState(false);
  const { busy, error, run } = useBomOperation();
  const revision = bom.draft?.revision ?? 0;
  const parent = bom.parent_part_number;
  const source = bom.source_revision;
  useEffect(() => {
    if (!bom.review_queue_available) return;
    const controller = new AbortController();
    void readBomWorkspace(
      authority,
      { action: 'history', parent_part_number: parent, source_revision: source, limit: 20 },
      controller.signal,
    )
      .then((result) => {
        if (controller.signal.aborted || result.action !== 'history') return;
        setHistory(result);
        setCheckedDeclines([]);
        setSent(false);
        setLoadError('');
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted)
          setLoadError(cause instanceof Error ? cause.message : 'Could not load this revision.');
      });
    return () => controller.abort();
  }, [authority, parent, source, bom, epoch]);

  const latest = history?.rows.find((r) => r.revision === revision);
  const currentApproval =
    history?.active_approval?.revision === revision ? history.active_approval : null;
  const state = sent ? 'submitted' : (currentApproval?.status ?? latest?.status ?? 'preliminary');
  const summary = history?.rows.find((r) => r.revision === revision && r.action === 'save');
  const automaticReason =
    summary?.change_summary?.trim().slice(0, 2000) ||
    (bom.new_design ? 'New assembly BOM' : 'Updated assembly BOM');
  const submissionReason = reason.trim() || automaticReason;
  const needsFirstComponent =
    !bom.draft?.lines.length && (bom.new_design || bom.source_lines.length === 0);
  const waitingForComponent = bom.draft?.lines.some((line) => !!line.component_requirement);
  const reviews = history?.decline_reviews ?? [];
  const canSubmit =
    state === 'preliminary' &&
    reviews.every((r) => checkedDeclines.includes(r.submission_id)) &&
    editable &&
    !needsFirstComponent &&
    !waitingForComponent &&
    !dirty &&
    !busy &&
    !!date;
  const inQueue = state === 'submitted' || state === 'approved';
  const approval = history?.active_approval;
  const priorApproval =
    approval?.status === 'approved' && approval.revision !== revision ? approval : null;
  function submit() {
    if (!bom.review_queue_available || !canSubmit) return;
    void run(
      (signal) =>
        submitBomCommand(
          authority,
          {
            action: 'submit',
            ...revisionKey(bom),
            reason: submissionReason,
            ...(reviews.length > 0 && { reviewed_declines: reviews.map((r) => r.submission_id) }),
            effective_date: date,
            serial_scope: serial.trim(),
          },
          signal,
        ),
      (receipt) => {
        if (
          receipt.action !== 'submit' ||
          receipt.status !== 'submitted' ||
          receipt.revision !== revision ||
          !receipt.parents.includes(parent)
        )
          throw new Error(
            'The submission could not be confirmed. Reopen Review to check its status.',
          );
        setSent(true);
        setEpoch((n) => n + 1);
      },
    );
  }
  if (!bom.review_queue_available) {
    return (
      <section className="bom-workflow-panel bom-review" aria-label="Review BOM">
        <h3>Review</h3>
        <p>
          Open Companion – UTEM-Practice to try the proposed changes queue. You can still save and
          reopen Preliminary BOMs on this service.
        </p>
      </section>
    );
  }
  return (
    <section className="bom-workflow-panel bom-review" aria-label="Review BOM">
      <header>
        <h3>Review</h3>
        {revision > 0 && (
          <p className="bom-review-revision">
            {parent} · {revisionName(bom.draft?.revision_label)}
          </p>
        )}
      </header>
      <ErrorLine error={loadError || error} />
      {!!revision && (
        <BomProductionReview
          authority={authority}
          bom={bom}
          revision={revision}
          effectiveDate={date}
          serial={serial}
          dirty={dirty}
        />
      )}
      {loadError && <button onClick={() => setEpoch((n) => n + 1)}>Retry</button>}
      {!revision ? (
        <p>Save a Preliminary to propose changes to this BOM.</p>
      ) : !history && !loadError ? (
        <p role="status">Loading revision…</p>
      ) : (
        history && (
          <>
            {summary?.change_summary && <p>{summary.change_summary}</p>}
            {state === 'preliminary' && editable && (
              <form
                className="bom-review-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  submit();
                }}
              >
                <label>
                  Reason for change (optional)
                  <textarea
                    rows={3}
                    maxLength={2000}
                    value={reason}
                    placeholder={automaticReason}
                    autoFocus={!dirty && !needsFirstComponent}
                    onChange={(e) => setReason(e.target.value)}
                  />
                </label>
                {reviews.map((review) => (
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
                    disabled={busy || dirty}
                  />
                ))}
                <details className="bom-review-scope">
                  <summary>Effective date and serial scope · {date}</summary>
                  <div className="bom-workflow-fields">
                    <label>
                      Effective date
                      <input
                        type="date"
                        required
                        value={date}
                        onChange={(e) => setDate(e.target.value)}
                      />
                    </label>
                    <label>
                      Serial scope (optional)
                      <input value={serial} onChange={(e) => setSerial(e.target.value)} />
                    </label>
                  </div>
                </details>
                {dirty && <p>Save the current Preliminary before submitting it.</p>}
                {!dirty && needsFirstComponent && (
                  <p>Add a component and save the Preliminary before submitting it.</p>
                )}
                <button className="workspace-primary" disabled={!canSubmit}>
                  <Send size={15} /> {busy ? 'Submitting…' : 'Submit for review'}
                </button>
              </form>
            )}
            {(state !== 'preliminary' || !editable) && (
              <div className="bom-review-status">
                <strong role="status">{statusName(state)}</strong>
                {sent ? (
                  <p>{submissionReason}</p>
                ) : (
                  latest?.reason && state !== 'preliminary' && <p>{latest.reason}</p>
                )}
                {inQueue && onOpenProposals && (
                  <button type="button" onClick={() => onOpenProposals(parent, revision, source)}>
                    Open ECNs <ArrowUpRight size={14} />
                  </button>
                )}
              </div>
            )}
          </>
        )
      )}
      {priorApproval && onOpenProposals && (
        <button
          onClick={() =>
            onOpenProposals(parent, priorApproval.revision, priorApproval.source_revision)
          }
        >
          Open approved {revisionName(priorApproval.revision_label).toLowerCase()} in proposed
          changes <ArrowUpRight size={14} />
        </button>
      )}
      <WhereUsed key={parent} authority={authority} part={parent} />
    </section>
  );
}
