import { useUiText } from './interfaceLanguage';
import { OwnerReview } from './procedureAccess/OwnerField';
import { TrackingPreview } from './procedureAccess/TrackingPreview';
import { trackingApproval } from './procedureAccess/trackingApproval';
import { routingProblem } from './procedureAccess/approval';
import { readerLabels } from './procedureAccess/rules';
import { useState } from 'react';
import { HistoryActor } from './HistoryActor';
import { lean, type LeanOwner } from './leanClient';
import { useLeanDraft } from './leanDrafts';
import type { ProcedureLogEntry, ProcedureResponse, ProcedureSummary } from './generated/types.gen';
import { useLeanData, useLeanTask } from './leanHooks';
import { leanDateTime } from './leanValues';
import { LeanLoading, LeanPager, LeanProblem } from './LeanShared';
import { displayedProcedure, languageName, operationText } from './procedureWork';
import Compare from './procedureComparison';
import { ApprovalPdf } from './procedureApprovals';
import { Impact } from './procedureImpact/ReviewImpact';
import { stage } from './procedureAccess/handoff';
import { SopCoverReview } from './SopCover';
import { PrintReview } from './procedurePaper/PrintReview';
import { checkReviewFiles } from './sopFiles';
import { needsSourceReview } from './instructionSourceTools';
import { Attachment } from './SopMedia';
import { PickSupervisor } from './SopAuthorTools';
import { timeLabel } from './sopAuthor';
import ExcelExport from './ExcelExport';
import { activityWorkbook, elapsed, resultLabel, type ActivityFilter } from './sopActivity';

type Props = { owner: LeanOwner; detail: ProcedureResponse };

export function ReviewDraft({
  owner,
  detail,
  language,
  done,
}: Props & { language: string; done: (notice: string) => void }) {
  const t = useUiText();
  const optionalApproval = !!detail.allow_blank_approval;
  const [note, setNote, discard] = useLeanDraft(
    ['review', detail.selected.procedure_id, detail.selected.revision],
    '',
  );
  const [reviewed, setReviewed] = useState<string[]>([]);
  const [checkedPlan, setCheckedPlan] = useState('');
  const approval = trackingApproval(detail.tracking, checkedPlan);
  const [withdrawal, setWithdrawal, discardWithdrawal] = useLeanDraft(
    ['review', detail.selected.procedure_id, detail.selected.revision, 'withdraw'],
    '',
  );
  function clearDecision() {
    discard();
    discardWithdrawal();
  }
  const [comparing, compare] = useState(false);
  const task = useLeanTask();
  const { selected, latest, reviews, author } = detail;
  const signed = reviews.some((review) => review.reviewer === owner.context.actor_sid);
  const assigned = detail.approvers ?? [];
  const reviewerNames = readerLabels(assigned);
  const route = detail.approval_plan;
  const isAuthor = author === owner.context.actor_sid;
  const routeProblem = routingProblem(
    route,
    assigned.map((p) => p.sid),
    author,
    [...reviews.map((r) => r.reviewer), owner.context.actor_sid],
    detail.review_pool,
    t,
  );
  const { turn: canSign, next } = stage(
    detail.handoff,
    assigned,
    selected.approvals,
    owner.context.actor_sid,
  );
  const missingSigner = assigned.some(
    (person) =>
      detail.handoff?.unavailable.includes(person.sid) || route?.unavailable.includes(person.sid),
  );
  const staleLinks = !!detail.links_changed?.length;
  const blockedSources = needsSourceReview(detail);
  const remaining = selected.languages.filter((item) => !reviewed.includes(item));
  const open =
    latest.revision === selected.revision && ['draft', 'reviewing'].includes(selected.status);
  function submit(decision: 'approve' | 'return' | 'withdraw') {
    const reason = (decision === 'withdraw' ? withdrawal : note).trim();
    if (
      !open ||
      signed ||
      (decision === 'withdraw' ? !isAuthor || reason.length > 1170 : !canSign) ||
      (!reason && !(decision === 'approve' && optionalApproval)) ||
      (decision === 'approve' &&
        (remaining.length || !approval || staleLinks || blockedSources || !!routeProblem))
    )
      return;
    void task.run(
      async (signal) => {
        if (decision === 'approve')
          await checkReviewFiles(owner, detail.content, selected.revision, signal);
        return lean.review(
          owner,
          {
            procedure_id: selected.procedure_id,
            revision: selected.revision,
            note: reason,
            decision,
            reviewed_languages: decision === 'approve' ? reviewed : [],
            ...(decision === 'approve' ? approval : {}),
          },
          signal,
          clearDecision,
        );
      },
      (receipt) => {
        clearDecision();
        done(
          decision === 'withdraw'
            ? t('Draft withdrawn. Earlier approvals are unchanged.')
            : receipt.outcome === 'approved'
              ? t('Approved revision {revision} is now current.').replace(
                  '{revision}',
                  () => selected.revision,
                )
              : receipt.outcome === 'returned'
                ? t('Returned for revision. Save a new draft to resubmit.')
                : t('Review saved. A second supervisor must sign.'),
        );
      },
    );
  }
  return (
    <section className="lean-panel lean-stack">
      <h3>
        {t('Supervisor review ·')} {selected.approvals} {t('of')} {selected.signoffs}{' '}
        {t('approved')}
      </h3>
      <SopCoverReview content={detail.content} />
      <PrintReview paper={detail.content.paper} />
      {owner.supervise && (open || selected.revision === detail.current?.revision) && (
        <Impact
          owner={owner}
          selected={selected}
          key={selected.procedure_id + '/' + selected.revision}
        />
      )}
      {open && route && (
        <div className="lean-stack tight">
          <b>
            {t('Approval rules')}
            {route.rules.length ? ' · ' + route.rules.join(', ') : ''}
          </b>
          {!!route.required.length && (
            <span>
              {t('Required ·')}{' '}
              {route.required
                .map((id) => reviewerNames.get(id) ?? t('Unassigned reviewer'))
                .join(', ')}
            </span>
          )}
          {route.pools?.map((group, index) => (
            <span key={index}>
              {group.name} ·{' '}
              {reviews.some((item) => group.members.includes(item.reviewer))
                ? t('Signed')
                : t('Needs one signature')}{' '}
              ·{' '}
              {group.members
                .filter((id) => reviewerNames.has(id))
                .map((id) => reviewerNames.get(id))
                .join(', ') || t('Create a revision with a matching reviewer')}
            </span>
          ))}
          {route.independent && (
            <span>{t('Approval must come from someone other than the author.')}</span>
          )}
          {!!routeProblem && !signed && (canSign || route.missing_tag) && (
            <p className="lean-caution">{routeProblem}</p>
          )}
        </div>
      )}
      {owner.supervise &&
        open &&
        detail.current &&
        detail.current.revision !== selected.revision && (
          <details onToggle={(event) => compare(event.currentTarget.open)}>
            <summary>
              {t('Review changes from approved revision')} {detail.current.revision}
            </summary>
            {comparing && (
              <Compare
                owner={owner}
                detail={detail}
                other={detail.current}
                review
                language={language}
              />
            )}
          </details>
        )}
      <span className="lean-muted">
        {t('Author ·')}{' '}
        {author === owner.context.actor_sid ? (
          t('You')
        ) : (
          <HistoryActor id={author} name={detail.author_name} />
        )}
      </span>
      <OwnerReview detail={detail} />
      {open && detail.tracking && <TrackingPreview plan={detail.tracking} />}
      {!!assigned.length && (
        <div className="lean-stack tight">
          <b>
            {detail.handoff?.ordered
              ? t('Review in order')
              : detail.review_pool
                ? t('Alternate reviewers')
                : t('Assigned reviewers')}
          </b>
          {assigned.map((person, i) => {
            const review = reviews.find((entry) => entry.reviewer === person.sid);
            return (
              <span key={person.sid}>
                {detail.handoff?.ordered ? i + 1 + '. ' : ''}
                {reviewerNames.get(person.sid) ?? t('Supervisor')} ·{' '}
                {review
                  ? review.decision === 'returned'
                    ? t('Returned')
                    : t('Signed')
                  : open
                    ? route?.unavailable.includes(person.sid)
                      ? t('Unavailable')
                      : detail.review_pool
                        ? route?.candidates?.includes(person.sid)
                          ? t('Can sign now')
                          : t('Cannot sign now')
                        : detail.handoff?.ordered && i === selected.approvals
                          ? t('Next to sign')
                          : t('Waiting')
                    : detail.review_pool && selected.status === 'approved'
                      ? t('Not needed')
                      : t('No signature')}
              </span>
            );
          })}
        </div>
      )}
      {reviews.map((item) => (
        <div className="lean-stack tight" key={item.reviewer}>
          <strong>
            {item.decision === 'returned' ? t('Returned') : t('Signed')} ·{' '}
            <HistoryActor id={item.reviewer} name={item.reviewer_name} /> ·{' '}
            {leanDateTime(item.reviewed_at)}
          </strong>
          {item.note && <p>{item.note}</p>}
        </div>
      ))}
      {open && staleLinks && (
        <p className="lean-caution">
          {t(
            'A linked procedure has changed. Return this draft or create a revision with the updated link.',
          )}
        </p>
      )}
      {open && isAuthor && !signed && (
        <details className="lean-stack tight">
          <summary>{t('Withdraw this draft')}</summary>
          <p>
            {t(
              'The current approved version stays in use. Your draft and any signatures stay in history.',
            )}
          </p>
          <label>
            {t('Why are you withdrawing this draft?')}
            <textarea
              maxLength={1170}
              rows={2}
              value={withdrawal}
              onChange={(event) => setWithdrawal(event.target.value)}
            />
          </label>
          <div className="lean-actions">
            <button
              type="button"
              disabled={task.busy || !withdrawal.trim() || withdrawal.trim().length > 1170}
              onClick={() => submit('withdraw')}
            >
              {t('Withdraw draft')}
            </button>
          </div>
          {!canSign && <LeanProblem message={task.error} />}
        </details>
      )}
      {open &&
        (!canSign ? (
          <p>
            {missingSigner
              ? t(
                  'An assigned reviewer is unavailable. Create a revision with an available reviewer.',
                )
              : detail.handoff?.ordered
                ? t('Waiting for {reviewer} to review this revision.').replace('{reviewer}', () =>
                    String(next),
                  )
                : t('Only the assigned supervisors can sign or return this revision.')}
          </p>
        ) : signed ? (
          <p>{t('A different supervisor must complete the next review.')}</p>
        ) : (
          <>
            <p>
              {t(
                'Check each step, open the photos and play the videos. Read the warnings and limits in every language before approving this revision for',
              )}{' '}
              {selected.station}.
            </p>
            <label className="lean-check">
              <input
                type="checkbox"
                checked={reviewed.includes(language)}
                onChange={(e) =>
                  setReviewed(
                    e.target.checked
                      ? [...reviewed, language]
                      : reviewed.filter((item) => item !== language),
                  )
                }
              />
              {t('I reviewed the')} {languageName(language)} {t('instruction for revision')}{' '}
              {selected.revision}.
            </label>
            {remaining.length > 0 && (
              <small>
                {t('Still to review ·')} {remaining.map(languageName).join(', ')}
              </small>
            )}
            {detail.tracking && (
              <label className="lean-check">
                <input
                  type="checkbox"
                  checked={!!approval}
                  onChange={(event) =>
                    setCheckedPlan(
                      event.target.checked ? (detail.tracking?.confirmation ?? '') : '',
                    )
                  }
                />
                {t('I reviewed the employees, deadlines and reminders for this revision.')}
              </label>
            )}
            <label>
              {t('Review note')}
              <textarea
                required={!optionalApproval}
                rows={2}
                maxLength={1200}
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />
            </label>
            {optionalApproval && <small>{t('The review note is optional for approval.')}</small>}
            <small>
              {t(
                'When returning a draft, describe what to correct. The author sees your note in Returned to me. Other supervisors can read it in revision history.',
              )}
            </small>
            <LeanProblem message={task.error} />
            <div className="lean-actions">
              <button
                type="button"
                className="lean-primary"
                disabled={
                  task.busy ||
                  remaining.length > 0 ||
                  !approval ||
                  (!optionalApproval && !note.trim()) ||
                  staleLinks ||
                  blockedSources ||
                  !!routeProblem
                }
                onClick={() => submit('approve')}
              >
                {selected.approvals + 1 === selected.signoffs
                  ? t('Approve revision')
                  : t('Sign first review')}
              </button>
              <button
                type="button"
                disabled={task.busy || !note.trim()}
                onClick={() => submit('return')}
              >
                {t('Return for changes')}
              </button>
            </div>
          </>
        ))}
    </section>
  );
}

export function ProcedureHistory({
  owner,
  detail,
  offset,
  page,
  open,
  expanded,
}: Props & {
  expanded?: boolean;
  offset: number;
  page: (offset: number) => void;
  open: (revision: string) => void;
}) {
  const t = useUiText();
  const [comparison, setComparison] = useState<ProcedureSummary>();
  return (
    <details
      className="lean-panel"
      open={expanded}
      onToggle={(event) => {
        if (!event.currentTarget.open) setComparison(undefined);
      }}
    >
      <summary>{t('Revision history and comparison')}</summary>
      <div className="lean-stack">
        {detail.history.map((item) => (
          <div key={item.revision} className="lean-line">
            <div>
              <b>
                {t('Revision')} {item.revision} · {t(item.status)}
              </b>{' '}
              · {leanDateTime(item.changed_at)}
              {item.writer && (
                <span>
                  {' '}
                  {t('· Saved by')} {item.writer}
                </span>
              )}
              {item.owner_name && (
                <p>
                  {t('Accountable owner')} · <bdi>{item.owner_name}</bdi>
                </p>
              )}
              <p>{item.revision_note}</p>
              <small>
                {item.languages.map(languageName).join(', ')}
                {item.requires_reverification ? ' ' + t('· Re-verification required') : ''}
              </small>
            </div>
            {(item.revision !== detail.selected.revision ||
              (owner.supervise && item.status === 'approved')) && (
              <div className="lean-actions">
                {item.status === 'approved' && (
                  <ApprovalPdf
                    owner={owner}
                    procedureId={item.procedure_id}
                    revision={item.revision}
                  />
                )}
                {item.revision !== detail.selected.revision && (
                  <>
                    <button type="button" onClick={() => open(item.revision)}>
                      {t('Open revision')} {item.revision}
                    </button>
                    <button type="button" onClick={() => setComparison(item)}>
                      {t('Compare with')} {item.revision}
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
        ))}
        <LeanPager offset={offset} next={detail.next_offset} size={20} onPage={page} />
        {comparison && <Compare owner={owner} detail={detail} other={comparison} />}
      </div>
    </details>
  );
}

function RecordedChecks({
  owner,
  entry,
  id,
}: {
  owner: LeanOwner;
  entry: ProcedureLogEntry;
  id: string;
}) {
  const t = useUiText();
  const view = useLeanData(owner, lean.procedure, { procedure_id: id, revision: entry.revision });
  if (!view.data) return <LeanLoading {...view} />;
  const work = displayedProcedure(view.data.content, entry.language);
  return (
    <div lang={entry.language}>
      {entry.answers.map((answer) => {
        const step = work.steps[answer.step - 1];
        return (
          <div key={answer.step} className="sop-check-record">
            <b>
              {answer.step} · {step.title}
            </b>{' '}
            · {resultLabel(step, entry.language, answer.value)} {step.check?.unit}
            {step.check?.kind === 'measure' && (
              <small>
                {' '}
                · {step.check.minimum} {t('to')} {step.check.maximum} {step.check.unit}
              </small>
            )}
            {entry.failed.includes(answer.step) && (
              <strong className="lean-alert"> {t('· Failed')}</strong>
            )}
            {!!answer.comment && <p dir="auto">{answer.comment}</p>}
            {answer.evidence && (
              <figure>
                <div className="sop-media-box">
                  <Attachment
                    owner={owner}
                    link={{ procedure_id: id, revision: entry.revision }}
                    recordId={entry.record_id}
                    media={answer.evidence}
                  />
                </div>
                <figcaption>{answer.evidence.alt}</figcaption>
              </figure>
            )}
          </div>
        );
      })}
    </div>
  );
}

export function RecordRow({
  entry,
  owner,
  id,
  refresh,
  open,
}: {
  entry: ProcedureLogEntry & { operation_id?: number | null };
  owner: LeanOwner;
  id: string;
  refresh: () => void;
  open: (revision: string) => void;
}) {
  const t = useUiText();
  const [resolution, setResolution, discard] = useLeanDraft(
    ['resolution', id, entry.record_id, entry.revision],
    '',
  );
  const [expanded, setExpanded] = useState(false);
  const [assigning, toggle] = useState(false);
  const [assignee, pick] = useState('');
  const seconds = elapsed(entry);
  const task = useLeanTask();
  const review = entry.failed.length > 0 || entry.action === 'feedback';
  return (
    <section className="lean-panel lean-stack">
      <div className="lean-line">
        <h3>
          {entry.action === 'feedback'
            ? t('Feedback')
            : entry.action === 'read'
              ? t('Reading acknowledged')
              : entry.failed.length
                ? t('Failed checks')
                : t('Run')}{' '}
          {t('· Revision')} {entry.revision}
        </h3>
        <button type="button" onClick={() => open(entry.revision)}>
          {t('Open original instruction')}
        </button>
      </div>
      <div>
        <p>
          {[
            entry.job,
            operationText(entry.operation, entry.operation_id),
            entry.serial,
            entry.step ? 'Step ' + entry.step : null,
          ]
            .filter(Boolean)
            .join(' · ')}
        </p>
        <small>
          {leanDateTime(entry.recorded_at)} ·{' '}
          <HistoryActor id={entry.actor} name={entry.actor_name} /> · {languageName(entry.language)}{' '}
          · {entry.record_id}
        </small>
      </div>
      {entry.action === 'run' && (
        <div>
          {entry.operator_name && (
            <p>
              {t('Operator ·')} {entry.operator_name}
            </p>
          )}
          <p>
            {[
              entry.quantity && 'Quantity ' + entry.quantity,
              seconds !== null ? 'Elapsed ' + timeLabel(seconds) : null,
              entry.stopped ? t('Stopped at a failed check') : null,
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
          {entry.started_at && (
            <small>
              {t('Started')} {leanDateTime(entry.started_at)}
            </small>
          )}
          {!!entry.critical_failed?.length && (
            <strong className="lean-alert">
              {t('Critical steps failed ·')} {entry.critical_failed.join(', ')}
            </strong>
          )}
        </div>
      )}
      {entry.note && <p>{entry.note}</p>}
      {entry.assignee && (
        <span>
          {t('Assigned to')} {entry.assignee.name ?? entry.assignee.sid}
        </span>
      )}
      {entry.answers.length > 0 && (
        <details onToggle={(event) => setExpanded(event.currentTarget.open)}>
          <summary>
            {t('Recorded results (')}
            {entry.answers.length})
          </summary>
          {expanded && <RecordedChecks owner={owner} entry={entry} id={id} />}
        </details>
      )}
      {entry.resolution ? (
        <div>
          <p>
            {t('Resolved ·')} {entry.resolution}
          </p>
          <small>
            <HistoryActor id={entry.resolved_by} name={entry.resolved_by_name} /> ·{' '}
            {entry.resolved_at && leanDateTime(entry.resolved_at)}
          </small>
        </div>
      ) : (
        review && (
          <>
            {entry.failed.length > 0 && (
              <p className="lean-caution">
                {t(
                  'Open hold · The station supervisor must resolve the exception before another run.',
                )}
              </p>
            )}
            <div className="lean-actions">
              <button type="button" aria-expanded={assigning} onClick={() => toggle(!assigning)}>
                {entry.assignee ? t('Reassign review') : t('Assign review')}
              </button>
              {assigning && (
                <>
                  <PickSupervisor
                    owner={owner}
                    value={assignee}
                    change={pick}
                    label={t('Supervisor')}
                  />
                  <button
                    type="button"
                    disabled={!assignee || assignee === entry.assignee?.sid || task.busy}
                    onClick={() =>
                      void task.run(
                        (signal) =>
                          lean.sopAssign(
                            owner,
                            {
                              procedure_id: id,
                              revision: entry.revision,
                              record_id: entry.record_id,
                              expected_version: entry.assignment_version ?? '0',
                              assignee,
                            },
                            signal,
                          ),
                        refresh,
                      )
                    }
                  >
                    {t('Save assignment')}
                  </button>
                </>
              )}
            </div>
            <label>
              {t('Resolution')}
              <textarea
                maxLength={1200}
                value={resolution}
                onChange={(e) => setResolution(e.target.value)}
              />
            </label>
            <LeanProblem message={task.error} />
            <div className="lean-actions">
              <button
                type="button"
                className="lean-primary"
                disabled={!resolution.trim() || task.busy}
                onClick={() =>
                  void task.run(
                    (signal) =>
                      lean.resolve(
                        owner,
                        {
                          procedure_id: id,
                          revision: entry.revision,
                          record_id: entry.record_id,
                          resolution: resolution.trim(),
                        },
                        signal,
                        discard,
                      ),
                    () => {
                      discard();
                      refresh();
                    },
                  )
                }
              >
                {entry.failed.length ? t('Resolve hold') : t('Resolve feedback')}
              </button>
            </div>
          </>
        )
      )}
    </section>
  );
}

export function ProcedureLog({
  owner,
  id,
  open,
}: {
  owner: LeanOwner;
  id: string;
  open: (revision: string) => void;
}) {
  const t = useUiText();
  const [openOnly, setOpenOnly] = useLeanDraft(['open-log', id], true);
  const [offset, setOffset] = useLeanDraft(['log-offset', id], 0);
  const [filters, change] = useLeanDraft<ActivityFilter>(['sop-log-filter', id], {
    procedure_id: id,
  });
  function update(patch: Partial<ActivityFilter>) {
    change({ ...filters, ...patch });
    setOffset(0);
  }
  const query = { ...filters, search: filters.search?.trim() || null, open_only: openOnly };
  const invalid = !!(query.start_date && query.end_date && query.start_date > query.end_date);
  const view = useLeanData(owner, lean.log, { ...query, offset }, !invalid);
  return (
    <section className="lean-body lean-stack">
      <div className="lean-fields">
        <label>
          {t('Find activity')}
          <input
            type="search"
            maxLength={96}
            value={filters.search ?? ''}
            placeholder={t('Job, serial, operator or note')}
            onChange={(e) => update({ search: e.target.value })}
          />
        </label>
        <label>
          {t('Activity')}
          <select
            value={filters.show ?? 'all'}
            onChange={(e) => {
              const show = e.target.value as ActivityFilter['show'];
              if (show === 'read' || show === 'run') setOpenOnly(false);
              update({ show });
            }}
          >
            <option value="all">{t('All types')}</option>
            <option value="run">{t('Runs')}</option>
            <option value="read">{t('Reading acknowledgements')}</option>
            <option value="feedback">{t('Feedback')}</option>
            <option value="failed">{t('Failed checks')}</option>
            <option value="critical">{t('Critical failures')}</option>
          </select>
        </label>
        <label>
          {t('From (UTC)')}
          <input
            type="date"
            value={filters.start_date ?? ''}
            onChange={(e) => update({ start_date: e.target.value || null })}
          />
        </label>
        <label>
          {t('Through (UTC)')}
          <input
            type="date"
            value={filters.end_date ?? ''}
            onChange={(e) => update({ end_date: e.target.value || null })}
          />
        </label>
      </div>
      <div className="lean-line">
        <label className="lean-check">
          <input
            type="checkbox"
            checked={openOnly}
            onChange={(e) => {
              setOpenOnly(e.target.checked);
              setOffset(0);
            }}
          />
          {t('Open holds and feedback only')}
        </label>
        <button type="button" onClick={view.reload}>
          {t('Refresh')}
        </button>
        <ExcelExport
          key={JSON.stringify(query)}
          title={t('Export all matching activity and checks with photo references')}
          disabled={!view.data?.entries.length}
          source={view.data}
          workbook={(signal) => activityWorkbook(owner, query, signal)}
        />
      </div>
      {invalid ? (
        <LeanProblem message={t('Put the earlier date first.')} />
      ) : !view.data ? (
        <LeanLoading {...view} />
      ) : (
        <>
          {!view.data.entries.length && (
            <p>{openOnly ? t('No open holds or feedback.') : t('No activity recorded.')}</p>
          )}
          {view.data.entries.map((entry) => (
            <RecordRow
              key={entry.record_id}
              entry={entry}
              owner={owner}
              id={id}
              open={open}
              refresh={view.reload}
            />
          ))}
          <LeanPager offset={offset} size={20} next={view.data.next_offset} onPage={setOffset} />
        </>
      )}
    </section>
  );
}
