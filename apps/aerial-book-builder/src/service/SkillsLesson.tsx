import { formatUi } from './interfaceLanguage/issue';
import { useUiText } from './interfaceLanguage';
import { useContext, useId, useLayoutEffect, useRef, useState } from 'react';
import { Printer, RefreshCw } from 'lucide-react';
import { LeanImage, LeanLoading, LeanPager, LeanPhotoInput, LeanProblem } from './LeanShared';
import { useLeanData, useLeanTask } from './leanHooks';
import { discardFields, draftKey, LeanDraftContext, useLeanDraft } from './leanDrafts';
import { lean, type LeanOwner } from './leanClient';
import { leanDateTime, leanLabel } from './leanValues';
import { displayedProcedure, languageName } from './procedureWork';
import { HistoryActor } from './HistoryActor';
import { SignTraining, SignatureEvidence } from './SkillsSignature';
import { pending, taskStatus } from './skillsTools';
import type { LeanPhoto, ProcedureResponse, SkillsManual } from './generated/types.gen';
import { IllustratedStep } from './ProcedureSheet';
import { RevisionDetails } from './RevisionDetails';
import { LinkedStep } from './linkedSteps/LinkedStep';
import { ManagedOriginal } from './skillsMaterials/ManagedOriginal';
import { sameManual } from './skillsMaterials/reference';
import {
  readLesson,
  training,
  type CourseReview,
  type SkillsAssignment,
  type SkillsDecision,
  type SkillsDetail,
  type SkillsEvent,
  type SkillsItem,
  type SkillsResult,
  type SkillsSignature,
} from './skillsClient';
import type { TrainingProps } from './SkillsTraining';
import { lessonPlan, type LessonRoute } from './skillsLearner';
import { SkillsLessonItems } from './SkillsLessonItems';

type LessonNotice =
  | { kind: 'decision'; action: SkillsDecision['action']; employee: string }
  | { kind: 'completed'; skill: string }
  | { kind: 'saved' };
type Done = (message: LessonNotice, advance?: boolean) => void;
type ItemProps = {
  owner: LeanOwner;
  detail: SkillsDetail;
  item: SkillsItem;
  result: SkillsResult;
  done: Done;
  review: boolean;
};

function Instruction({ detail, owner }: { detail: ProcedureResponse; owner: LeanOwner }) {
  const t = useUiText();
  const { content, selected } = detail;
  const source = { procedure_id: content.procedure_id, revision: selected.revision };
  const [language, select] = useState(content.language);
  const displayed = displayedProcedure(content, language);
  return (
    <section className="skills-instructions lean-stack tight">
      <div className="lean-line">
        <h4>{displayed.title}</h4>
        {!!content.translations?.length && (
          <label>
            {t('Language')}
            <select value={language} onChange={(e) => select(e.target.value)}>
              {[content.language, ...content.translations.map((v) => v.language)].map((id) => (
                <option key={id} value={id}>
                  {languageName(id)}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      <RevisionDetails detail={detail} language={language} />
      <div lang={language} className="lean-stack">
        {displayed.steps.map((step, index) => (
          <IllustratedStep
            key={index}
            step={step}
            index={index}
            language={language}
            owner={owner}
            source={source}
            fullImages={content.paper?.full_images}
            changed={detail.links_changed}
            reference={
              step.link && (
                <LinkedStep
                  key={step.link.procedure_id + '/' + step.link.revision}
                  owner={owner}
                  parent={{ source, step: index + 1 }}
                  source={step.link}
                  language={language}
                  changed={detail.links_changed}
                  disabled={false}
                />
              )
            }
          />
        ))}
      </div>
    </section>
  );
}

type Work = {
  answers: number[];
  note: string;
  signature: SkillsSignature;
  photo: LeanPhoto | null;
};
function SubmitItem({ owner, detail, item, result, done }: ItemProps) {
  const t = useUiText();
  const { course, assignment: a } = detail;
  const [work, set, discard, restored] = useLeanDraft<Work>(
    ['skills-submit', a.code, item.skill_id, result.attempts],
    {
      answers: item.questions.map(() => -1),
      note: '',
      signature: { name: '', ink: [] },
      photo: null,
    },
  );
  const [confirmed, confirm] = useState(false);
  const [reviewed, setReviewed] = useState(false);
  const [reading, setReading] = useState(false);
  const [error, warn] = useState('');
  const task = useLeanTask();
  function change(patch: Partial<Work>) {
    confirm(false);
    warn('');
    task.clearError();
    set({ ...work, ...patch });
  }
  const trainer =
    course.level_write_mode === 'manager_sign_off' ||
    item.trainer_check ||
    item.check === 'trainer';
  function submit() {
    if (!confirmed || reading || (result.review_required && !reviewed)) return;
    if (work.answers.some((value) => value < 0)) {
      warn(t('Answer each question first.'));
      return;
    }
    if (course.require_signature && !leanLabel(work.signature.name)) {
      warn(t('Type your name to sign.'));
      return;
    }
    if (course.require_photo && !leanLabel(work.photo?.alt)) {
      warn(t('Choose a photo and describe it.'));
      return;
    }
    void task.run(
      (signal) =>
        training.submit(
          owner,
          {
            code: a.code,
            skill_id: item.skill_id,
            expected_version: a.version,
            confirmed: true,
            ...(result.review_required ? { reviewed_attempt: result.attempts } : {}),
            answers: work.answers,
            signature: course.require_signature ? work.signature : null,
            photo: course.require_photo ? work.photo : null,
            note: work.note.trim() || null,
          },
          signal,
          discard,
        ),
      (receipt) => {
        discard();
        done(
          receipt.outcome === 'assessed'
            ? { kind: 'completed', skill: item.skill }
            : { kind: 'saved' },
          receipt.outcome === 'assessed',
        );
      },
    );
  }
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <fieldset disabled={task.busy || reading} className="lean-stack">
        {restored && (
          <p className="lean-note">{t('Your draft is here. Check your answers before signing.')}</p>
        )}
        {result.feedback && (
          <p className="lean-note">
            {t('Trainer note ·')} {result.feedback}
          </p>
        )}
        {item.check === 'quiz' && (
          <>
            <h3>{t('Check what you learned')}</h3>
            {result.score != null &&
              (course.show_failures !== false || result.score === item.questions.length) && (
                <p className="lean-caution" role="status">
                  {t('Last score ·')} {result.score} {t('of')} {item.questions.length}.{' '}
                  {result.score < item.questions.length
                    ? t('Read the instructions again before your next try.')
                    : t('Check the trainer note before trying again.')}
                </p>
              )}
            {result.review_required && (
              <label className="lean-check">
                <input
                  type="checkbox"
                  required
                  checked={reviewed}
                  onChange={(e) => {
                    confirm(false);
                    setReviewed(e.target.checked);
                  }}
                />
                {t('I reviewed this lesson again.')}
              </label>
            )}
            {course.unlimited_retries ? (
              <p>{t('Get every question right. You can retry as often as needed.')}</p>
            ) : (
              <p>
                {t('Get every question right. You have')} {result.remaining}{' '}
                {result.remaining === 1 ? t('try') : t('tries')} {t('left.')}
              </p>
            )}
            {item.questions.map((q, n) => (
              <fieldset key={n} className="lean-stack tight skills-question">
                <legend>
                  {n + 1}. {q.prompt}
                </legend>
                {q.choices.map((choice, index) => (
                  <label key={index} className="lean-check">
                    <input
                      type="radio"
                      required
                      name={'quiz-' + n}
                      checked={work.answers[n] === index}
                      onChange={() =>
                        change({ answers: work.answers.map((v, i) => (i === n ? index : v)) })
                      }
                    />
                    {choice}
                  </label>
                ))}
              </fieldset>
            ))}
          </>
        )}
        <label>
          {t('Note for your trainer (optional)')}
          <textarea
            rows={2}
            maxLength={1200}
            value={work.note}
            placeholder={t('Which step did you practice? Where do you need help?')}
            onChange={(e) => change({ note: e.target.value })}
          />
        </label>
        {course.require_photo && (
          <div className="lean-stack tight">
            <strong>
              {course.trainee_photo
                ? t('Add a photo of yourself')
                : t('Add a photo for your trainer')}
            </strong>
            {course.trainee_photo && (
              <p>
                {t(
                  'Only include yourself. Skills supervisors can review this photo with your attempt. If you prefer not to share a photo, ask your trainer for another option.',
                )}
              </p>
            )}
            <LeanPhotoInput
              reading={setReading}
              photo={work.photo}
              change={(photo) => change({ photo })}
            />
            {!course.trainee_photo && (
              <small>
                {t(
                  'Your photo and signature stay with this attempt. Only add a photo you can share for training.',
                )}
              </small>
            )}
          </div>
        )}
        {course.require_signature && (
          <SignTraining
            label={t('Your signature')}
            value={work.signature}
            change={(signature) => change({ signature })}
          />
        )}
        <label className="lean-check">
          <input
            required
            type="checkbox"
            checked={confirmed}
            onChange={(e) => confirm(e.target.checked)}
          />
          {t('I reviewed this item')}
          {item.procedure_id
            ? ' ' +
              t('and') +
              ' ' +
              item.procedure_id +
              ' ' +
              t('revision') +
              ' ' +
              item.procedure_revision
            : ''}{' '}
          {t('and completed the work myself.')}
        </label>
        <small>
          {trainer
            ? t('A Skills supervisor must check your work before the level counts.')
            : t('Finishing records level {level} on your training record.').replace(
                '{level}',
                String(item.level),
              )}
        </small>
        <LeanProblem message={error || task.error} />
        <div className="lean-actions">
          <button
            type="submit"
            className="lean-primary"
            disabled={!confirmed || (result.review_required && !reviewed)}
          >
            {item.check === 'quiz'
              ? t('Submit quiz')
              : trainer
                ? t('Ask for a trainer check')
                : t('Complete self-check')}
          </button>
        </div>
      </fieldset>
    </form>
  );
}

const decisions = {
  approve: 'Approve and record level',
  return: 'Send back for practice',
  retry: 'Allow one more try',
  cancel: 'Cancel assignment',
  reschedule: 'Change dates',
} as const;
const assignmentDecision = (code: string, skill?: string) =>
  skill ? (['skills-check', code, skill] as const) : (['skills-check', code] as const);

function Decide({
  owner,
  assignment: a,
  done,
  item,
  result,
  today,
}: {
  owner: LeanOwner;
  assignment: SkillsAssignment;
  done: Done;
  item?: SkillsItem;
  result?: SkillsResult;
  today: string;
}) {
  const t = useUiText();
  const options: SkillsDecision['action'][] = !item
    ? ['reschedule', 'cancel']
    : result?.state === 'waiting'
      ? ['approve', 'return']
      : ['retry'];
  const initial = {
    version: a.version,
    action: options[0],
    note: '',
    signature: { name: '', ink: [] } as SkillsSignature,
    planned: a.planned_on ?? '',
    due: a.due_on && a.due_on >= today ? a.due_on : today,
  };
  const [draft, set, discard, restored] = useLeanDraft(
    assignmentDecision(a.code, item?.skill_id),
    initial,
  );
  // A planned session can move without moving its deadline. Never attach a
  // saved date, cancellation or signature to a different assignment version.
  const superseded = draft.version !== a.version;
  const value = superseded ? initial : draft;
  const [confirm, check] = useState(false);
  const [edited, markEdited] = useState(false);
  const task = useLeanTask();
  function change(patch: Partial<typeof value>) {
    markEdited(true);
    check(false);
    task.clearError();
    set({ ...value, ...patch });
  }
  function save() {
    if (!confirm || !value.note.trim() || !value.signature.name.trim()) return;
    void task.run(
      (signal) =>
        training.decide(
          owner,
          {
            code: a.code,
            skill_id: item?.skill_id,
            expected_version: a.version,
            action: value.action,
            note: value.note.trim(),
            signature: value.signature,
            due_on: value.action === 'reschedule' ? value.due : undefined,
            planned_on: value.action === 'reschedule' ? value.planned || null : undefined,
          },
          signal,
          discard,
        ),
      () => {
        discard();
        done(
          { kind: 'decision', action: value.action, employee: a.employee },
          value.action === 'approve',
        );
      },
    );
  }
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <fieldset className="lean-stack" disabled={task.busy}>
        {superseded && (
          <p className="lean-caution" role="status">
            {t(
              'This assignment changed. Check the new dates and sign again if you still want to make a change.',
            )}
          </p>
        )}
        {restored && !superseded && !edited && (
          <p className="lean-note">
            {t('Unsaved decision restored. Check the evidence again before signing.')}
          </p>
        )}
        <label>
          {item ? t('Trainer decision') : t('Change this assignment')}
          <select
            value={value.action}
            onChange={(e) => change({ action: e.target.value as SkillsDecision['action'] })}
          >
            {options.map((id) => (
              <option key={id} value={id}>
                {t(decisions[id])}
              </option>
            ))}
          </select>
        </label>
        {value.action === 'reschedule' && (
          <div className="lean-fields">
            <label>
              {t('Training session (optional)')}
              <input
                type="date"
                min={value.planned === a.planned_on ? undefined : today}
                max={value.due}
                value={value.planned}
                onChange={(e) => change({ planned: e.target.value })}
              />
            </label>
            <label>
              {t('New due date')}
              <input
                type="date"
                required
                min={today}
                value={value.due}
                onChange={(e) => change({ due: e.target.value })}
              />
            </label>
          </div>
        )}
        {value.action === 'cancel' && (
          <p className="lean-caution">
            {t(
              'The employee cannot continue this course. Existing targets and signed results stay on the matrix.',
            )}
          </p>
        )}
        <label>
          {item ? t('What you saw or what to practice') : t('Reason for this change')}
          <textarea
            required
            rows={3}
            maxLength={1200}
            value={value.note}
            placeholder={
              item
                ? t('Measured between the inside faces without help.')
                : t('The team moved to the next shift.')
            }
            onChange={(e) => change({ note: e.target.value })}
          />
        </label>
        <small>{t('The employee can read this note.')}</small>
        <SignTraining
          label={t('Supervisor signature')}
          value={value.signature}
          change={(signature) => change({ signature })}
        />
        <label className="lean-check">
          <input
            type="checkbox"
            required
            checked={confirm}
            onChange={(e) => check(e.target.checked)}
          />
          {value.action === 'approve' && item
            ? formatUi(t('I checked {employee} at level {level} for {skill}.'), {
                employee: a.employee,
                level: item.level,
                skill: item.skill,
              })
            : formatUi(t('I checked this change for {employee}.'), { employee: a.employee })}
        </label>
        <LeanProblem message={task.error} />
        <div className="lean-actions">
          <button
            type="submit"
            className="lean-primary"
            disabled={!confirm || !value.note.trim() || !value.signature.name.trim()}
          >
            {t(decisions[value.action])}
          </button>
        </div>
      </fieldset>
    </form>
  );
}

const actions: Record<SkillsEvent['action'], string> = {
  assign: 'Assigned',
  pass: 'Submitted',
  fail: 'Quiz failed',
  approve: 'Level approved',
  return: 'More practice requested',
  retry: 'Another try allowed',
  cancel: 'Cancelled',
  reschedule: 'Deadline changed',
};
function EventEvidence({
  event,
  item,
  review,
  traineePhoto,
}: {
  event: SkillsEvent;
  item?: SkillsItem;
  review: boolean;
  traineePhoto?: boolean;
}) {
  const t = useUiText();
  return (
    <div className="lean-stack tight skills-event">
      <strong>
        {actions[event.action]}
        {item ? ' · ' + item.skill : ''} · {leanDateTime(event.recorded_at)}
      </strong>
      {event.recorded_by && (
        <span>
          {event.station_pass ? t('Training station · Host account') : t('Recorded by')}
          <HistoryActor id={event.recorded_by} name={event.recorded_by_name} />
        </span>
      )}
      {event.planned_on && (
        <span>
          {t('Session ·')} {event.planned_on}
        </span>
      )}
      {event.due_on && (
        <span>
          {t('Due')} {event.due_on}
        </span>
      )}
      {event.score !== null && (
        <span>
          {t('Score ·')} {event.score} {t('of')} {event.answers.length}
        </span>
      )}
      {review &&
        item &&
        event.answers.map((answer, n) => {
          const question = item.questions[n];
          return (
            <div key={n}>
              <strong>{question.prompt}</strong>
              <p>
                {t('Answer ·')} {question.choices[answer]}
              </p>
              {question.correct !== undefined && (
                <p>
                  {t('Correct choice ·')} {question.choices[question.correct]}
                </p>
              )}
            </div>
          );
        })}
      {event.note && <p className="skills-evidence">{event.note}</p>}
      {event.photo && review && (
        <>
          <strong>{traineePhoto ? t('Photo of the learner') : t('Photo of the work')}</strong>
          <LeanImage photo={event.photo} />
        </>
      )}
      {event.signature && <SignatureEvidence signature={event.signature} />}
    </div>
  );
}

function LessonItem(props: ItemProps & { canContinue: boolean }) {
  const t = useUiText();
  const { owner, item, detail, review, result, done } = props;
  const { course, assignment: a } = detail;
  const rule = detail.blocked[item.skill_id];
  const [shown, read] = useState<SkillsManual>();
  const link = useLeanData(
    owner,
    lean.procedure,
    { procedure_id: item.procedure_id ?? '', revision: item.procedure_revision ?? undefined },
    !!item.procedure_id && owner.procedures && !rule,
  );
  const pause =
    'A linked instruction changed. Ask your supervisor to review this procedure before continuing.';
  const blocked = rule === pause || link.data?.link_review_required ? t(pause) : rule;
  const ready = item.manual
    ? !!owner.documents && sameManual(shown, item.manual)
    : !item.procedure_id ||
      (owner.procedures &&
        link.data?.selected.status === 'approved' &&
        link.data.content.procedure_id === item.procedure_id &&
        link.data.selected.revision === item.procedure_revision &&
        link.data.selected.procedure_id === item.procedure_id);
  const recent = [...detail.events, ...detail.earlier_submissions].find(
    (event) =>
      event.skill_id === item.skill_id && (event.action === 'pass' || event.action === 'fail'),
  );
  const waiting = result.state === 'waiting';
  const locked = result.state === 'locked';
  return (
    <section className="lean-stack lean-panel skills-lesson">
      <h3>{item.skill}</h3>
      <p>
        {t('Level')} {item.level} · {course.levels[item.level - 1]}
        {item.renew_days ? ' ' + t('· Renew after') + ' ' + item.renew_days + ' ' + t('days') : ''}
      </p>
      <p className="skills-evidence">{item.material}</p>
      {item.manual && !blocked && (
        <>
          <ManagedOriginal owner={owner} manual={item.manual} onRead={read} />
          {!ready && pending(a) && result.state !== 'done' && (
            <p className="lean-note">
              {t('Review the approved document before recording your result.')}
            </p>
          )}
        </>
      )}
      {item.procedure_id && (
        <strong>
          {item.procedure_id} {t('· Revision')} {item.procedure_revision}
        </strong>
      )}
      {blocked ? (
        <p className="lean-caution" role="alert">
          {blocked}
        </p>
      ) : (
        item.procedure_id &&
        (!owner.procedures ? (
          <p className="lean-caution">{t('You need Procedures access to read this revision.')}</p>
        ) : !link.data ? (
          <LeanLoading {...link} />
        ) : ready ? (
          <>
            {link.data.current?.revision !== item.procedure_revision && (
              <p className="lean-note">
                {t(
                  'This course keeps the original revision. The current work instruction is revision',
                )}{' '}
                {link.data.current?.revision}.
              </p>
            )}
            <Instruction detail={link.data} owner={owner} />
          </>
        ) : (
          <p className="lean-caution">{t('Check the approved procedure with your supervisor.')}</p>
        ))
      )}
      {result.state === 'done' && (
        <p className="lean-confirm">
          {t('Completed')} {result.completed_on}
          {result.expires_on ? ' · ' + t('Expires') + ' ' + result.expires_on : ''}
        </p>
      )}
      {result.score != null &&
        result.state !== 'open' &&
        (review || course.show_failures !== false || result.score === item.questions.length) && (
          <p>
            {t('Score ·')} {result.score} {t('of')} {item.questions.length}
          </p>
        )}
      {pending(a) && !review && waiting && (
        <p className="lean-note">
          {props.canContinue
            ? t(
                'Waiting for a trainer. Show your work to a Skills supervisor. You can work on another item while you wait.',
              )
            : t('Waiting for a trainer. Show your work to a Skills supervisor.')}
        </p>
      )}
      {!review &&
        !blocked &&
        result.corrections?.map((entry) => (
          <p key={entry.question} className="lean-note">
            <strong>{item.questions[entry.question - 1]?.prompt}</strong> {entry.answer}
          </p>
        ))}
      {pending(a) && !review && locked && (
        <p className="lean-caution">
          {t(
            'No attempts left. Ask a trainer to go through this item with you and allow another try.',
          )}
        </p>
      )}
      {review && recent && (
        <EventEvidence event={recent} item={item} review traineePhoto={course.trainee_photo} />
      )}
      {review &&
        pending(a) &&
        (waiting || locked) &&
        (detail.own ? (
          <p className="lean-caution">{t('A different supervisor must check your work.')}</p>
        ) : !blocked && ready && !recent ? (
          <p className="lean-caution">{t('Refresh to load the submission before deciding.')}</p>
        ) : (
          !blocked &&
          ready && (
            <Decide
              owner={owner}
              item={item}
              result={result}
              assignment={a}
              done={done}
              today={detail.today}
            />
          )
        ))}
      {review && pending(a) && result.state === 'open' && (
        <p className="lean-note">{t('The employee needs to complete this item first.')}</p>
      )}
      {!review && ready && !blocked && pending(a) && result.state === 'open' && (
        <SubmitItem {...props} />
      )}
    </section>
  );
}

function EventHistory({
  owner,
  detail,
  review,
  expected,
}: {
  owner: LeanOwner;
  detail: SkillsDetail;
  review: boolean;
  expected?: CourseReview;
}) {
  const t = useUiText();
  const [offset, page] = useState(0);
  const view = useLeanData(
    owner,
    readLesson,
    { code: detail.assignment.code, review, offset, expected },
    offset > 0,
  );
  const source = offset ? view.data : detail;
  if (!source) return <LeanLoading {...view} />;
  if (source.assignment.version !== detail.assignment.version)
    return (
      <p className="lean-caution">
        {t('This assignment changed. Refresh to see its latest history.')}
      </p>
    );
  const items = detail.course.sections.flatMap((s) => s.items);
  return (
    <section className="lean-stack lean-panel">
      <h3>{t('Course history')}</h3>
      {source.events.map((event) => (
        <EventEvidence
          key={event.version}
          event={event}
          review={review}
          traineePhoto={detail.course.trainee_photo}
          item={items.find((i) => i.skill_id === event.skill_id)}
        />
      ))}
      <LeanPager offset={offset} size={20} next={source.next_offset} onPage={page} />
    </section>
  );
}

export function SkillsLesson({ owner, go, route }: TrainingProps & { route: LessonRoute }) {
  const t = useUiText();
  const { code, review } = route;
  const view = useLeanData(owner, readLesson, { code, review, expected: route.expected });
  const book = useContext(LeanDraftContext);
  const assignment = view.data?.assignment;
  useLayoutEffect(() => {
    // Keep unrelated attempts and other learners' drafts. A superseded or
    // closed assignment no longer owns an actionable edit in Review my work.
    if (!book || !review || !assignment || assignment.code !== code) return;
    for (const id of [undefined, ...assignment.skill_ids]) {
      const slot = assignmentDecision(code, id);
      const saved = book.values.get(draftKey(book.scope, slot)) as { version: string } | undefined;
      if (saved && (!pending(assignment) || saved.version !== assignment.version)) {
        discardFields(book, slot);
      }
    }
  }, [book, review, code, assignment]);
  const [chosen, choose] = useState(route.initialSkill ?? '');
  const [notice, tell] = useState<LessonNotice>();
  const noticeId = useId();
  const overview = useRef<HTMLHeadingElement>(null);
  const region = useRef<HTMLDivElement>(null);
  const focus = useRef<'overview' | 'item' | null>(route.initialSkill ? 'item' : 'overview');
  function focusItem() {
    region.current?.focus({ preventScroll: true });
    region.current?.scrollIntoView({ block: 'start' });
  }
  useLayoutEffect(() => {
    if (!view.data || !focus.current) return;
    if (focus.current === 'item') focusItem();
    else overview.current?.focus();
    focus.current = null;
  }, [chosen, view.data]);
  if (!view.data) return <LeanLoading {...view} />;
  const detail = view.data;
  const { assignment: a, course, today } = detail;
  const plan = lessonPlan(detail, owner, review, chosen);
  if (!plan)
    return (
      <div className="lean-panel lean-stack">
        <LeanProblem
          message={t('The assignment does not match. Reopen it from Skills or Procedures.')}
        />
        <div className="lean-actions">
          <button type="button" onClick={view.reload}>
            {t('Refresh')}
          </button>
          <button type="button" onClick={() => go(review ? { view: 'queue' } : { view: 'mine' })}>
            {review ? t('Assignments') : t('My training')}
          </button>
        </div>
      </div>
    );
  const { item, result: selected } = plan.selected;
  function openSkill(id: string) {
    tell(undefined);
    if (id === selected.skill_id) {
      focusItem();
      return;
    }
    focus.current = 'item';
    choose(id);
  }
  function done(message: LessonNotice, advance = false) {
    const finished = advance && a.done + 1 === a.total;
    focus.current = finished ? 'overview' : 'item';
    choose(advance && !finished ? '' : selected.skill_id);
    tell(message);
    view.reload();
  }
  return (
    <>
      {notice && (
        <p id={noticeId} className="lean-confirm" role="status">
          {notice.kind === 'decision'
            ? t('Saved') + ' · ' + t(decisions[notice.action]) + ' · ' + notice.employee
            : notice.kind === 'completed'
              ? notice.skill + ' ' + t('completed. Your level is on the matrix.')
              : t('Saved. Check your result below.')}
        </p>
      )}
      <section className="lean-panel lean-stack tight">
        <div className="lean-line">
          <h3 ref={overview} tabIndex={-1} aria-describedby={notice ? noticeId : undefined}>
            {review ? a.employee + ' · ' : ''}
            {a.title}
          </h3>
          <div className="lean-actions">
            {review && !a.cancelled && !a.archived && (
              <button type="button" onClick={() => go({ view: 'slips', codes: [code] })}>
                <Printer size={16} />
                {t('Print slip')}
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                focus.current = 'overview';
                choose(selected.skill_id);
                tell(undefined);
                view.reload();
              }}
            >
              <RefreshCw size={16} />
              {t('Refresh')}
            </button>
          </div>
        </div>
        <p>{course.description}</p>
        <small>
          {review && a.employee_id + ' · '}
          {a.course_id} {t('· Revision')} {a.revision} · {course.minutes} {t('min ·')} {a.station} /{' '}
          {a.shift} · TR/{code}
        </small>
        <div className="lean-line">
          <div className="skills-progress">
            <strong>
              {a.done} {t('of')} {a.total} {t('items complete')}
            </strong>
            <progress value={a.done} max={a.total} aria-label={t('Course progress')} />
          </div>
          <strong>
            {taskStatus(a, today, t)}
            {pending(a) && a.planned_on ? ' · ' + t('Session') + ' ' + a.planned_on : ''}
            {a.due_on ? ' · ' + t('Due') + ' ' + a.due_on : ''}
          </strong>
        </div>
        {review && !a.cancelled && !a.archived && !!Object.keys(detail.blocked).length && (
          <div className="lean-line lean-note">
            <p>
              {t('Check whether a revised course is needed before cancelling or changing dates.')}
            </p>
            <button type="button" onClick={() => go({ view: 'replacement', course: a.course_id })}>
              {t('Affected learners')}
            </button>
          </div>
        )}
        {review && pending(a) && (
          <details>
            <summary>{t('Change dates or cancel')}</summary>
            <Decide key={a.version} owner={owner} assignment={a} done={done} today={today} />
          </details>
        )}
        {review && !pending(a) && !a.archived && (
          <div className="lean-actions">
            <button
              type="button"
              onClick={() => go({ view: 'assign', course: a.course_id, employee: a.employee_id })}
            >
              {t('Assign again')}
            </button>
          </div>
        )}
        {!review && a.done === a.total && (
          <div className="lean-actions">
            <button type="button" onClick={() => go({ view: 'mine' })}>
              {t('Check my targets')}
            </button>
          </div>
        )}
      </section>
      <SkillsLessonItems
        plan={plan}
        assignment={a}
        review={review}
        openSkill={openSkill}
        region={region}
        noticeId={notice ? noticeId : undefined}
      >
        <LessonItem
          canContinue={!!plan.next}
          owner={owner}
          detail={detail}
          review={review}
          item={item}
          result={selected}
          done={done}
          key={item.skill_id + '/' + a.version}
        />
      </SkillsLessonItems>
      <EventHistory owner={owner} review={review} detail={detail} expected={route.expected} />
    </>
  );
}
