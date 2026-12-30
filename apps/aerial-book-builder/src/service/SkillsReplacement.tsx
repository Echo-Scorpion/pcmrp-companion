import { useUiText } from './interfaceLanguage';
import { useLayoutEffect, useRef, useState } from 'react';
import { LeanLoading, LeanPager, LeanProblem } from './LeanShared';
import { useLeanData, useLeanTask } from './leanHooks';
import { useLeanDraft } from './leanDrafts';
import { SkillsTargets } from './SkillsAssign';
import { DateChanges } from './skillsMatrices/IndividualPlans';
import { reviewedPlan } from './skillsMatrices/reviewedPlan';
import { SignTraining, SignatureEvidence } from './SkillsSignature';
import { training, type SkillsEdition, type SkillsPreview } from './skillsClient';
import { addDays, pending, taskStatus } from './skillsTools';
import {
  affectedLearners,
  priorFor,
  replacementPlan,
  reviewedTargets,
  type AffectedLearner,
  type Reassignment,
} from './skillsRevisionImpact';
import type { TrainingProps } from './SkillsTraining';
import './skillsReplacement.css';

const pageSize = 25;
function ChangeSummary({ row, today }: { row: AffectedLearner; today: string }) {
  const t = useUiText();
  const a = row.assignment;
  return (
    <div className="skills-impact-summary">
      <div>
        <strong>
          {a.employee} · {a.employee_id}
        </strong>
        <p>
          {a.station} · {a.shift}
        </p>
        <small>
          {t('Revision')} {a.revision} · TR/{a.code}
        </small>
      </div>
      <div>
        <strong>{taskStatus(a, today, t)}</strong>
        <p>
          {a.done} {t('of')} {a.total} {t('complete')}
          {a.waiting > 0 && ' · ' + a.waiting + ' ' + t('awaiting a trainer')}
        </p>
        <small>
          {a.due_on ? t('Due') + ' ' + a.due_on : t('No deadline')}
          {a.planned_on && ' ' + t('· Session') + ' ' + a.planned_on}
        </small>
      </div>
      <div>
        {row.changes.length ? (
          <>
            <strong className="lean-alert">{t('Retraining required')}</strong>
            {row.changes.map((change) => (
              <p key={change.skill_id}>
                {change.skill_id} · {change.procedure_id} {t('revision')} {change.previous_revision}{' '}
                → {change.current_revision}
                <small>
                  {t('Required since revision')} {change.required_since}
                </small>
              </p>
            ))}
          </>
        ) : (
          <strong>{t('New course edition')}</strong>
        )}
        {row.problems.map((message) => (
          <p key={message} className="lean-alert">
            {message}
          </p>
        ))}
      </div>
    </div>
  );
}

type Props = TrainingProps & { course: string };

export function SkillsReplacement({ owner, go, course }: Props) {
  const t = useUiText();
  const library = useLeanData(owner, training.courses, { course_id: course });
  const edition = library.data?.selected;
  const queue = useLeanData(
    owner,
    training.queue,
    {
      course_id: course,
      impact_revision: edition?.revision,
    },
    !!edition,
  );
  function refresh() {
    queue.reload();
    library.reload();
  }
  if (!library.data) return <LeanLoading {...library} />;
  if (!edition || edition.course.course_id !== course || edition.course.archived)
    return <LeanProblem message={t('Open an active course to check learners.')} />;
  if (!queue.data) return <LeanLoading error={queue.error} reload={refresh} />;
  const rows = affectedLearners(edition, queue.data.assignments, queue.data.impact);
  if (!rows)
    return (
      <LeanLoading
        error={t(
          'This service could not verify revision impact. Check the Skills update and refresh.',
        )}
        reload={refresh}
      />
    );
  return (
    <ReplacementForm
      owner={owner}
      go={go}
      rows={rows}
      today={queue.data.today}
      edition={edition}
      refresh={refresh}
    />
  );
}

function ReplacementForm({
  owner,
  go,
  rows,
  today,
  edition,
  refresh,
}: TrainingProps & {
  rows: AffectedLearner[];
  today: string;
  edition: SkillsEdition;
  refresh: () => void;
}) {
  const t = useUiText();
  const { course, revision } = edition;
  const [draft, setDraft, discard, restored] = useLeanDraft<Reassignment>(
    ['skills-assignment', 'replace', course.course_id],
    () => ({
      revision,
      previous: [],
      due: addDays(today, 7),
      session: '',
      note: '',
      signature: { name: '', ink: [] },
    }),
    (old) => ({ ...old, signature: { name: '', ink: [] } }),
  );
  const [search, find] = useState('');
  const [filter, choose] = useState('all');
  const [offset, page] = useState(0);
  const [preview, show] = useState<SkillsPreview>();
  const [approved, approve] = useState<SkillsPreview>();
  const [confirmed, confirm] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const task = useLeanTask();
  const chosen = new Map(draft.previous.map((p) => [p.code, p]));
  const selected = rows.filter((r) => chosen.has(r.code));
  const stale =
    draft.revision !== revision ||
    selected.length !== draft.previous.length ||
    selected.some(
      (r) => chosen.get(r.code)?.expected_version !== r.assignment.version || !!r.problems.length,
    );
  const required = rows.filter((r) => r.changes.length).length;
  const visible = rows.filter(
    ({ assignment: a, changes, code }) =>
      (filter === 'all' ||
        (filter === 'required' && changes.length) ||
        (filter === 'edition' && !changes.length) ||
        (filter === 'selected' && chosen.has(code))) &&
      [a.employee, a.employee_id, a.station, a.shift, code, ...changes.map((c) => c.procedure_id)]
        .join(' ')
        .toLowerCase()
        .includes(search.trim().toLowerCase()),
  );
  const start = Math.min(
    offset,
    Math.max(0, Math.floor((visible.length - 1) / pageSize) * pageSize),
  );
  const displayed = visible.slice(start, start + pageSize);
  const eligible = displayed.filter(
    (r) =>
      !r.problems.length &&
      !r.assignment.archived &&
      r.assignment.revision !== revision &&
      !chosen.has(r.code),
  );
  const plan = replacementPlan(edition, rows, draft, today);
  const command = plan && reviewedPlan(plan, preview, approved);
  const open = selected.filter((r) => pending(r.assignment)).length;
  useLayoutEffect(() => {
    heading.current?.focus();
  }, [preview]);
  function change(values: Partial<Reassignment>) {
    setDraft({ ...draft, signature: { name: '', ink: [] }, ...values });
    task.clearError();
    confirm(false);
    show(undefined);
  }
  function inspect() {
    if (!plan) return;
    void task.run(async (signal) => {
      const result = await training.plan(owner, plan, signal);
      if (result.problems?.length) throw new Error(result.problems.join(' '));
      if (!reviewedTargets(edition, plan, result))
        throw new Error(
          t(
            'The proposed targets do not match this selection. Refresh and check the current course.',
          ),
        );
      return result;
    }, show);
  }
  function issue() {
    if (!preview || !plan || !command || !confirmed || !reviewedTargets(edition, plan, preview))
      return;
    void task.run(
      (signal) => training.assign(owner, command, signal, discard),
      (receipt) => {
        discard();
        go({
          view: 'slips',
          codes: receipt.reference.split(','),
          notice:
            course.title +
            ' revision ' +
            revision +
            (' ' + t('reassigned. Previous results remain in history.')),
        });
      },
    );
  }
  return (
    <fieldset className="lean-stack skills-impact" disabled={task.busy}>
      <div className="lean-line">
        <div>
          <h3 tabIndex={-1} ref={heading}>
            {preview ? t('Review reassignment') : course.title}
          </h3>
          <p>
            {course.course_id} {t('· Revision')} {revision} · {course.minutes} {t('min')}
          </p>
        </div>
        {!preview && (
          <div className="lean-actions">
            <button
              type="button"
              onClick={() => go({ view: 'editor', course: course.course_id, impact: true })}
            >
              {t('Edit course')}
            </button>
            <button type="button" onClick={refresh}>
              {t('Refresh')}
            </button>
          </div>
        )}
      </div>
      <details className="lean-panel lean-stack tight">
        <summary>
          {t('What learners will repeat · Revision')} {revision}
        </summary>
        <p>{course.description}</p>
        {course.sections.map((section, index) => (
          <div key={index}>
            <strong>{section.title}</strong>
            {section.items.map((item) => (
              <p key={item.skill_id}>
                {item.skill} {t('· Level')} {item.level}
                {item.procedure_id &&
                  ' · ' + item.procedure_id + ' ' + t('revision') + ' ' + item.procedure_revision}
                {' · '}
                {item.check === 'quiz'
                  ? t('Quiz')
                  : item.check === 'trainer'
                    ? t('Demonstration')
                    : t('Self-check')}
                {(course.level_write_mode === 'manager_sign_off' ||
                  item.trainer_check ||
                  item.check === 'trainer') &&
                  ' ' + t('· Trainer approval')}
              </p>
            ))}
          </div>
        ))}
        {(course.require_signature || course.require_photo) && (
          <small>
            {[
              course.require_signature && t('Learner signature required'),
              course.require_photo && t('Photo required'),
            ]
              .filter(Boolean)
              .join(' · ')}
          </small>
        )}
      </details>
      {preview && plan ? (
        <>
          <p className="lean-caution">
            {t('Unfinished assignments to close with your signed reason ·')} {open}
            {t('. Completions to keep ·')} {selected.length - open}
            {t(
              '. Each selected learner starts the entire course again. Previous attempts and earned levels remain in history.',
            )}
          </p>
          <section className="lean-panel lean-stack" aria-label={t('Assignments to replace')}>
            <h3>
              {course.title} {t('· Revision')} {revision}
            </h3>
            <p>
              {plan.planned_on ? t('Session') + ' ' + plan.planned_on : t('No session planned')} ·{' '}
              {plan.due_on
                ? t('Due') + ' ' + plan.due_on
                : t('Existing target deadlines will clear')}
            </p>
            {selected.map((row) => (
              <div className="skills-impact-row" key={row.code}>
                <ChangeSummary row={row} today={today} />
                <strong>
                  {pending(row.assignment)
                    ? t('Close and replace')
                    : t('Keep completion and reassign')}
                </strong>
              </div>
            ))}
            <p>
              <strong>{t('Reason')}</strong> {draft.note}
            </p>
            <SignatureEvidence signature={draft.signature} />
          </section>
          <DateChanges preview={preview} plan={plan} approved={approved} approve={approve} />
          <SkillsTargets preview={preview} plan={plan} />
          <label className="lean-check">
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(e) => confirm(e.target.checked)}
            />
            {t('I checked each learner, the earlier assignments, new targets and dates.')}
          </label>
          <div className="lean-actions">
            <button type="button" onClick={() => change({})}>
              {t('Back to selection')}
            </button>
            <button
              type="button"
              className="lean-primary"
              disabled={!confirmed || !command}
              onClick={issue}
            >
              {t('Reassign')} {selected.length}{' '}
              {selected.length === 1 ? t('learner') : t('learners')}
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="lean-note">
            {t('Procedure retraining ·')} {required}
            {t('. Other course updates ·')} {rows.length - required}
            {t(
              '. The most recent uncancelled assignment is shown for each learner. Check the new course and select only the people who should repeat it.',
            )}
          </p>
          {stale ? (
            <p className="lean-caution" role="alert">
              {t(
                'The course or a selected assignment changed. Clear this selection and review the new details.',
              )}
            </p>
          ) : (
            restored && (
              <p className="lean-note" role="status">
                {t('Selection restored. Check the current records and sign again.')}
              </p>
            )
          )}
          <div className="lean-line">
            <strong role="status">
              {selected.length} {t('of 100 selected')}
            </strong>
            <button
              type="button"
              onClick={() => {
                discard();
                refresh();
              }}
            >
              {t('Clear selection and details')}
            </button>
          </div>
          {!rows.length ? (
            <p>{t('No earlier assignments need review for this revision.')}</p>
          ) : (
            <>
              <div className="lean-toolbar">
                <label className="lean-grow">
                  {t('Find learner, station, shift or procedure')}
                  <input
                    type="search"
                    value={search}
                    onChange={(e) => {
                      find(e.target.value);
                      page(0);
                    }}
                  />
                </label>
                <label>
                  {t('Show learners')}
                  <select
                    value={filter}
                    onChange={(e) => {
                      choose(e.target.value);
                      page(0);
                    }}
                  >
                    <option value="all">{t('All affected')}</option>
                    <option value="required">{t('Retraining required')}</option>
                    <option value="edition">{t('Other course updates')}</option>
                    <option value="selected">{t('Selected only')}</option>
                  </select>
                </label>
                <button
                  type="button"
                  disabled={stale || !eligible.length || chosen.size + eligible.length > 100}
                  onClick={() =>
                    change({ previous: [...draft.previous, ...eligible.map(priorFor)] })
                  }
                >
                  {t('Select eligible on this page')}
                </button>
              </div>
              <section className="lean-panel" aria-label={t('Affected learners')}>
                {!visible.length && <p>{t('No learners match these filters.')}</p>}
                {displayed.map((r) => (
                  <div className="skills-impact-row" key={r.code}>
                    <div className="skills-impact-choice">
                      <input
                        type="checkbox"
                        aria-label={
                          t('Select') +
                          ' ' +
                          r.assignment.employee +
                          ' · ' +
                          r.assignment.employee_id
                        }
                        disabled={
                          stale ||
                          !!r.problems.length ||
                          r.assignment.archived ||
                          r.assignment.revision === revision ||
                          (chosen.size === 100 && !chosen.has(r.code))
                        }
                        checked={chosen.has(r.code)}
                        onChange={(event) =>
                          change({
                            previous: event.target.checked
                              ? [...draft.previous, priorFor(r)]
                              : draft.previous.filter((p) => p.code !== r.code),
                          })
                        }
                      />
                      <ChangeSummary row={r} today={today} />
                    </div>
                    <button
                      type="button"
                      onClick={() => go({ view: 'lesson', code: r.code, review: true })}
                    >
                      {t('View assignment')}
                    </button>
                  </div>
                ))}
              </section>
              <LeanPager
                offset={start}
                size={pageSize}
                next={start + pageSize < visible.length ? start + pageSize : null}
                onPage={page}
              />
              <section className="lean-panel lean-stack" aria-label={t('Reassignment details')}>
                <h3>{t('New dates and supervisor sign-off')}</h3>
                <p>
                  {t(
                    'Every selected learner gets a fresh assignment. The reason and signature stay with the change. Review all selected people, including those outside the current filter.',
                  )}
                </p>
                <div className="lean-fields">
                  <label>
                    {t('New session (optional)')}
                    <input
                      type="date"
                      min={today}
                      max={draft.due || undefined}
                      value={draft.session}
                      onChange={(e) => change({ session: e.target.value })}
                    />
                  </label>
                  <label>
                    {t('New due date (optional)')}
                    <input
                      type="date"
                      min={draft.session || today}
                      value={draft.due}
                      onChange={(e) => change({ due: e.target.value })}
                    />
                  </label>
                </div>
                {((draft.session && draft.session < today) ||
                  (draft.due && draft.due < (draft.session || today))) && (
                  <p role="alert" className="lean-caution">
                    {t('Choose today or later and schedule the session on or before its deadline.')}
                  </p>
                )}
                <label>
                  {t('Reason for reassignment')}
                  <textarea
                    required
                    maxLength={1000}
                    rows={2}
                    value={draft.note}
                    placeholder={t('What changed and why must these learners repeat the course?')}
                    onChange={(e) => change({ note: e.target.value })}
                  />
                </label>
                <SignTraining
                  label={t('Supervisor signature')}
                  value={draft.signature}
                  change={(signature) => change({ signature })}
                />
                <div className="lean-actions">
                  <button
                    type="button"
                    className="lean-primary"
                    disabled={!plan || stale}
                    onClick={inspect}
                  >
                    {t('Preview reassignment')}
                  </button>
                </div>
              </section>
            </>
          )}
        </>
      )}
      <LeanProblem message={task.error} />
    </fieldset>
  );
}
