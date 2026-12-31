import { DeclineEcn } from './DeclineEcn';
import { useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowRight } from 'lucide-react';
import { awaitingCopyResult, readBomWorkspace } from './engineeringWorkspaceClient';
import {
  applyCopyDecision,
  canApproveAndSend,
  copyStage,
  matchesCopyRow,
  practiceCommand,
  practiceStatus,
  type CopyDecision,
} from './assemblyCopyPractice';
import {
  copyTree,
  draftFor,
  planDraft,
  type CopyDraft,
  type CopyPlan,
  type CopyRow,
  type CopyTree,
  type Placement,
} from './assemblyCopy';
import type {
  CopyDetail,
  EcnQueueItem,
  EngineeringBomDisplayLine,
  SavedCopy,
} from './generated/types.gen';
import './assemblyCopy.css';
import { CopyPlanPreview } from './CopyPlanPreview';

type Authority = Parameters<typeof readBomWorkspace>[0];

export function CopyPath({ node }: { node: Placement }) {
  const path = node.ancestors.map((a) => a.part_number);
  if (node.assembly) path.push(node.assembly.part_number);
  return (
    <span className="ac-path">
      {node.positions.length ? 'Position ' + node.positions.join('.') + ' · ' : 'Root · '}
      {path.join(' › ')}
    </span>
  );
}

export function CopyScope({ tree, mode }: { tree: CopyTree; mode: CopyDraft['mode'] }) {
  const root = tree.source.assemblies[0];
  return (
    <div className="ac-scope">
      <strong>{mode === 'serial' ? 'Serial ' + root.part_number : 'Reusable design'}</strong>
      <span>
        {mode === 'serial'
          ? 'Approval links this serial in Companion only. The pc/MRP serial stays unchanged.'
          : 'No serial or sales order link.'}
      </span>
      <span>
        Source <b>{root.part_number}</b> · Model <b>{root.model || 'unrecorded'}</b> · Revision{' '}
        <b>{root.revision || 'unrecorded'}</b>
      </span>
    </div>
  );
}

export function Effectivity({ line }: { line: EngineeringBomDisplayLine }) {
  if (!line.effective_from && !line.effective_to) return null;
  return (
    <small>
      {line.effective_from ? 'From ' + line.effective_from : ''}{' '}
      {line.effective_to ? 'Through ' + line.effective_to : ''}
    </small>
  );
}

function ReviewLine({ row, draft, plan }: { row: CopyRow; draft: CopyDraft; plan: CopyPlan }) {
  const edit = plan.changedKeys.has(row.key) ? draft.edits[row.key] : undefined;
  const before = row.line;
  const copy = plan.affected.has(row.key) ? draft.numbers[row.key] : undefined;
  const target = copy?.new_part_number.trim().toUpperCase() || edit?.replacement?.number;
  const quantity = edit?.quantity ?? String(before.quantity);
  const unit = edit?.replacement?.unit ?? before.unit;
  return (
    <li
      data-edit-position={edit ? row.positions.join('.') : undefined}
      tabIndex={edit ? -1 : undefined}
    >
      <div>
        <small>
          Position {row.positions.join('.')} · Item {before.item_number || '—'}
        </small>
        <strong>
          {before.part_number}{' '}
          {target && (
            <>
              <ArrowRight size={14} aria-label="to" /> {target}
            </>
          )}
        </strong>
        <span>{before.description}</span>
        {copy && <span>{copy.description}</span>}
        {edit?.replacement && <span>{edit.replacement.description}</span>}
      </div>
      <div>
        <span>
          {before.quantity} {before.unit}
          {(quantity !== String(before.quantity) || unit !== before.unit) && (
            <>
              {' '}
              →{' '}
              <b>
                {quantity} {unit}
              </b>
            </>
          )}
        </span>
        <Effectivity line={before} />
        {before.reference && <span className="ac-note">{before.reference}</span>}
        {edit && edit.reference !== before.reference && (
          <span className="ac-note">New reference · {edit.reference || 'Removed'}</span>
        )}
      </div>
    </li>
  );
}

function SharedLines({ rows, draft, plan }: { rows: CopyRow[]; draft: CopyDraft; plan: CopyPlan }) {
  const [open, setOpen] = useState(false);
  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>
        {rows.length} unchanged {rows.length === 1 ? 'line' : 'lines'} · existing parts stay shared
      </summary>
      {open && (
        <ul>
          {rows.map((row) => (
            <ReviewLine key={row.key} row={row} draft={draft} plan={plan} />
          ))}
        </ul>
      )}
    </details>
  );
}

export function CopyReview({
  tree,
  draft,
  plan,
  authority,
}: {
  tree: CopyTree;
  draft: CopyDraft;
  plan: CopyPlan;
  authority?: Authority;
}) {
  const review = useRef<HTMLDivElement>(null);
  const changes = plan.changed.map((row) => {
    const edit = draft.edits[row.key];
    const target = edit.replacement?.number;
    const label = target
      ? row.line.part_number + ' → ' + target
      : row.line.part_number +
        (edit.quantity !== String(row.line.quantity) ? ' · Usage' : ' · Reference');
    return { position: row.positions.join('.'), label };
  });
  function jump(position: string) {
    // Positions belong to this exact review, including repeated occurrences.
    const line = review.current?.querySelector<HTMLElement>(
      '[data-edit-position="' + position + '"]',
    );
    if (!line) return;
    line.focus({ preventScroll: true });
    line.scrollIntoView({ block: 'center', inline: 'nearest' });
  }
  return (
    <div className="ac-review" ref={review}>
      <CopyScope tree={tree} mode={draft.mode} />
      <div className="ac-changes">
        <strong>
          {plan.branches.length} new {plan.branches.length === 1 ? 'BOM' : 'BOMs'}
          {' · '}
          {changes.length
            ? changes.length + (changes.length === 1 ? ' edited line' : ' edited lines')
            : 'No component edits'}
        </strong>
        {changes.length === 1 && (
          <button
            type="button"
            className="settings-button"
            aria-label={'Go to change at position ' + changes[0].position}
            onClick={() => jump(changes[0].position)}
          >
            <span>{changes[0].label}</span>
            <ArrowDown size={15} aria-hidden />
          </button>
        )}
        {changes.length > 1 && (
          <select
            aria-label="Go to an edited line"
            value=""
            onChange={(event) => jump(event.currentTarget.value)}
          >
            <option value="">Go to an edited line…</option>
            {changes.map((change) => (
              <option key={change.position} value={change.position}>
                {change.position} · {change.label}
              </option>
            ))}
          </select>
        )}
      </div>
      <CopyPlanPreview tree={tree} draft={draft} plan={plan} authority={authority} />
      {plan.placements.map((node, index) => {
        const source = node.assembly!;
        const branch = plan.branches[index];
        const rows = source.lines.map(
          (line) => tree.indexed.get(JSON.stringify([...node.path, line.line_id]))!,
        );
        const changed = rows.filter(
          (row) => plan.changedKeys.has(row.key) || plan.affected.has(row.key),
        );
        const unchanged = rows.filter(
          (row) => !plan.changedKeys.has(row.key) && !plan.affected.has(row.key),
        );
        const notes = (source.comments ?? []).flatMap((comment, i) =>
          comment.trim() ? [{ position: i + 1, comment }] : [],
        );
        const show = (row: CopyRow) => (
          <ReviewLine key={row.key} row={row} draft={draft} plan={plan} />
        );
        return (
          <section key={node.key}>
            <CopyPath node={node} />
            <h4>
              {source.part_number} <ArrowRight size={15} aria-label="to" />{' '}
              {branch.new_part_number.trim().toUpperCase()}
            </h4>
            <strong>{branch.description}</strong>
            <p>
              Source revision {source.revision || 'unrecorded'} · {source.unit || 'Unit unrecorded'}{' '}
              · {branch.part_type || 'Automatic part type'}
            </p>
            {changed.length > 0 && <ul>{changed.map(show)}</ul>}
            {unchanged.length > 0 && <SharedLines rows={unchanged} draft={draft} plan={plan} />}
            {source.comments === null && (
              <p className="ac-warning">
                BOM comments were unavailable in this capture. Check a fresh capture before relying
                on the copied instructions.
              </p>
            )}
            {notes.length > 0 && (
              <details>
                <summary>Copied BOM comments ({notes.length})</summary>
                {notes.map((note) => (
                  <p key={note.position} className="ac-note">
                    {note.position}. {note.comment}
                  </p>
                ))}
              </details>
            )}
          </section>
        );
      })}
    </div>
  );
}

export function CopyStatus({ proposal }: { proposal: SavedCopy }) {
  if (proposal.status === 'preliminary')
    return proposal.review_note ? (
      <p className="ac-alert">
        Returned by {proposal.reviewed_by} · {proposal.review_note}
      </p>
    ) : null;
  return (
    <div className="ac-status">
      <strong>
        {proposal.status === 'submitted' ? 'Submitted for review' : 'Approved in Companion'}
      </strong>
      <p>
        {proposal.submitted_by} · {proposal.reason}
      </p>
      {proposal.status === 'approved' && proposal.reviewed_by && (
        <p>
          {proposal.reviewed_by} · {proposal.review_note}
        </p>
      )}
      {proposal.serial_link && (
        <p>
          Companion serial {proposal.serial_link.serial_number} →{' '}
          {proposal.serial_link.root_part_number}
        </p>
      )}
      {proposal.delivery && (
        <p role="status">
          <strong>{practiceStatus[proposal.delivery.status]}</strong> · Attempt{' '}
          {proposal.delivery.attempt} · {proposal.delivery.recorded_by}
        </p>
      )}
    </div>
  );
}

export function AssemblyCopyEcn({
  authority,
  row,
  allowed,
  supportsDecline,
  canAssignType,
  onBusyChange,
  onFinish,
  onChanged,
}: {
  authority: Authority;
  row: EcnQueueItem;
  allowed: boolean;
  supportsDecline: boolean;
  canAssignType: boolean;
  onBusyChange: (busy: boolean) => void;
  onFinish: (text: string, stage?: 'approved' | 'verified') => void;
  onChanged: () => void;
}) {
  const [detail, setDetail] = useState<CopyDetail>();
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [refreshOnly, setRefreshOnly] = useState(false);
  const [retryAvailable, setRetryAvailable] = useState(false);
  const task = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      if (task.current) {
        task.current.abort();
        onBusyChange(false);
      }
    },
    [onBusyChange],
  );
  useEffect(() => {
    // The queue keys this component by submission and refresh. Do not swap a review in progress.
    if (detail) return;
    const controller = new AbortController();
    void readBomWorkspace(
      authority,
      { action: 'copy_detail', proposal_id: row.proposal_id },
      controller.signal,
    )
      .then((result) => {
        if (controller.signal.aborted) return;
        const p = result.proposal;
        if (!matchesCopyRow(row, p)) throw new Error('This copy changed. Refresh the ECN list.');
        copyTree(p.source);
        draftFor(p.source, p);
        setDetail(result);
      })
      .catch((e: unknown) => {
        if (!controller.signal.aborted)
          setError(e instanceof Error ? e.message : 'Could not load this copy.');
      });
    return () => controller.abort();
  }, [authority, row, detail]);
  if (!detail)
    return error ? <p role="alert">{error}</p> : <p role="status">Loading assembly copy…</p>;
  const current = detail;
  const { proposal } = current;
  const tree = copyTree(proposal.source);
  const draft = draftFor(proposal.source, proposal);
  const plan = planDraft(tree, draft);
  const submitted = proposal.status === 'submitted';
  const stale = current.source_changed || !!current.conflicts.length;
  const needsTypePermission = !canAssignType && proposal.branches.some((b) => b.part_type != null);
  const canDeliver = allowed && !needsTypePermission;
  const waiting = awaitingCopyResult(authority, proposal);
  const combined = canDeliver && canApproveAndSend(current);
  const practice = canDeliver && !waiting ? practiceCommand(current) : undefined;
  const verify = practice?.action === 'verify_copy';
  const checkStatus = refreshOnly || waiting;
  const allowRetry =
    waiting && retryAvailable && canDeliver && practiceCommand(current)?.action === 'release_copy';

  function showLatest(latest: CopyDetail, warning = '') {
    const stage = copyStage(latest.proposal);
    if (stage !== row.status && (stage === 'approved' || stage === 'verified')) {
      const outcome =
        stage === 'verified' ? ' released to pc/MRP practice.' : ' approved in Companion.';
      onFinish((proposal.root_part_number + outcome + ' ' + warning).trim(), stage);
      return;
    }
    setDetail(latest);
    setError(warning);
    setRefreshOnly(false);
  }

  async function decide(decision: CopyDecision) {
    if (task.current || (checkStatus && decision !== 'refresh' && decision !== 'retry_copy'))
      return;
    if (decision === 'retry_copy' && !allowRetry) return;
    if (decision === 'approve_copy' && !canDeliver) return;
    if (decision !== 'refresh' && !allowed) return;
    if (decision === 'approve_and_send' && !combined) return;
    if (
      (decision === 'release_copy' || decision === 'verify_copy') &&
      decision !== practice?.action
    )
      return;
    const controller = new AbortController();
    const { signal } = controller;
    task.current = controller;
    setRetryAvailable(false);
    setBusy(
      {
        approve_copy: 'Approving in Companion…',
        approve_and_send: 'Approving in Companion and sending to pc/MRP practice…',
        return_copy: 'Returning to drafts…',
        release_copy: 'Sending to pc/MRP practice…',
        retry_copy: 'Checking and retrying the same practice request…',
        verify_copy: 'Verifying in pc/MRP practice…',
        refresh: 'Checking the saved copy…',
      }[decision],
    );
    onBusyChange(true);
    setError('');
    try {
      const result = await applyCopyDecision(authority, current, decision, note, signal);
      if (signal.aborted) return;
      onChanged();
      if ('message' in result) onFinish(result.message);
      else {
        setRetryAvailable(!!result.retryAvailable);
        showLatest(result.detail, result.warning);
      }
    } catch (e) {
      if (!signal.aborted) {
        setError(e instanceof Error ? e.message : 'Could not confirm the current copy status.');
        setRefreshOnly(true);
      }
    } finally {
      if (!signal.aborted) {
        task.current = null;
        setBusy('');
        onBusyChange(false);
      }
    }
  }
  return (
    <div className="ac-ecn">
      <CopyStatus proposal={proposal} />
      {detail.source_changed && (
        <p role="alert">
          The captured source or replacement changed.{' '}
          {proposal.status === 'submitted'
            ? 'Return this copy for correction.'
            : 'This is the approved version.'}
        </p>
      )}
      {detail.conflicts.length > 0 && (
        <p role="alert">
          {detail.conflicts.join(', ')} already in use.{' '}
          {submitted
            ? 'Return this copy for renumbering.'
            : 'Check these numbers before proceeding.'}
        </p>
      )}
      {proposal.delivery?.status === 'conflict' && (
        <p role="alert">
          Resolve the practice conflict with an administrator. This copy cannot be sent again.
        </p>
      )}
      {proposal.delivery &&
        current.practice_target &&
        proposal.delivery.target_id !== current.practice_target && (
          <p role="alert">
            This attempt belongs to a different practice destination. Check the original
            destination.
          </p>
        )}
      {allowed && needsTypePermission && (
        <p className="ac-hint">
          This copy assigns part types. Ask a reviewer with permission to assign part types to
          approve or send it.
        </p>
      )}
      {!(allowed && needsTypePermission) &&
        !waiting &&
        !stale &&
        (!canDeliver || !current.practice_target) &&
        !['verified', 'conflict'].includes(proposal.delivery?.status ?? '') && (
          <p className="ac-hint">
            Practice delivery is unavailable for this copy or your account.
            {submitted && canDeliver && ' You can still approve the copy in Companion.'}
          </p>
        )}
      <CopyReview
        tree={tree}
        draft={draft}
        plan={plan}
        authority={current.source_changed ? undefined : authority}
      />
      {(error || busy || checkStatus || (submitted && allowed) || practice) && (
        <div className="ac-decision">
          {error && <p role="alert">{error}</p>}
          {busy ? (
            <p role="status">{busy}</p>
          ) : checkStatus ? (
            <>
              <p role="status">
                {allowRetry
                  ? 'Companion has no record of this attempt yet. Retry uses the same request and checks again before sending.'
                  : 'Check the saved result before continuing. This will not resend the copy.'}
              </p>
              <button className="settings-button" onClick={() => void decide('refresh')}>
                Refresh copy status
              </button>
              {allowRetry && (
                <button
                  className="workspace-primary"
                  onClick={(event) => {
                    if (event.detail <= 1) void decide('retry_copy');
                  }}
                >
                  Retry same request
                </button>
              )}
            </>
          ) : (
            <>
              {(combined || practice) && (
                <p className="ac-practice">
                  {verify
                    ? 'Check the previous attempt without sending any BOMs.'
                    : 'Only new BOMs are created in practice. Original BOMs and pc/MRP serial assignments stay unchanged.'}
                </p>
              )}
              {submitted && allowed && (
                <>
                  <label>
                    Review note
                    <input
                      value={note}
                      onChange={(e) => setNote(e.target.value)}
                      maxLength={2000}
                    />
                  </label>
                  <button
                    className="settings-button"
                    disabled={!note.trim()}
                    onClick={() => void decide('return_copy')}
                  >
                    Return for changes
                  </button>
                  {supportsDecline && proposal.submission_id && !proposal.delivery && (
                    <DeclineEcn
                      authority={authority}
                      row={row}
                      disabled={!!busy}
                      onBusyChange={onBusyChange}
                      onChanged={onChanged}
                      onFinish={onFinish}
                      target={{
                        action: 'decline_copy',
                        proposal_id: proposal.proposal_id,
                        submission_id: proposal.submission_id,
                        expected_revision: proposal.revision,
                        content_hash: proposal.content_hash,
                      }}
                    />
                  )}
                  {canDeliver && (
                    <button
                      className={combined ? 'settings-button' : 'workspace-primary'}
                      disabled={!note.trim() || stale}
                      onClick={() => void decide('approve_copy')}
                    >
                      {combined ? 'Approve only' : 'Approve copy'}
                    </button>
                  )}
                  {combined && (
                    <button
                      className="workspace-primary"
                      disabled={!note.trim()}
                      onClick={() => void decide('approve_and_send')}
                    >
                      Approve and send to pc/MRP practice
                    </button>
                  )}
                </>
              )}
              {practice && (
                <button
                  className="workspace-primary"
                  onClick={(event) => {
                    if (event.detail <= 1) void decide(practice.action);
                  }}
                >
                  {verify ? 'Verify in pc/MRP practice' : 'Send to pc/MRP practice'}
                </button>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
