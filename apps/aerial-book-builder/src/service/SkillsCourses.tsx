import { formatUi } from './interfaceLanguage/issue';
import { useUiText } from './interfaceLanguage';
import { useState } from 'react';
import { ArrowDown, ArrowUp, BookOpen, Plus, Save } from 'lucide-react';
import type { SkillTarget } from './generated/types.gen';
import { LeanLoading, LeanProblem } from './LeanShared';
import { useLeanData, useLeanTask } from './leanHooks';
import { useLeanDraft } from './leanDrafts';
import { leanCode, leanIdHint } from './leanValues';
import { training, type SkillsItem, type SkillsCourse, type SkillsEdition } from './skillsClient';
import { blankCourse, blankItem, courseProblem, newQuestion } from './skillsTools';
import { SkillsProcedurePicker, SkillsQuestions } from './SkillsQuestions';
import type { Destination, TrainingProps } from './SkillsTraining';
import type { LeanOwner } from './leanClient';
import { TrainingItems } from './skillsMatrices/TrainingItems';
import { ManagedOriginal } from './skillsMaterials/ManagedOriginal';

type EditorProps = TrainingProps & { route: Destination<'editor'> };

export function SkillsCourses(props: TrainingProps) {
  const t = useUiText();
  const [items, show] = useLeanDraft(['training-items-view'], false);
  if (!props.owner.supervise) return null;
  return (
    <>
      <div className="lean-actions" role="group" aria-label={t('Browse training')}>
        <button type="button" aria-pressed={!items} onClick={() => show(false)}>
          {t('Course overview')}
        </button>
        <button type="button" aria-pressed={items} onClick={() => show(true)}>
          {t('Training items')}
        </button>
      </div>
      {items ? <TrainingItems {...props} /> : <CourseList {...props} />}
    </>
  );
}

function CourseList({ owner, go }: TrainingProps) {
  const t = useUiText();
  const view = useLeanData(owner, training.courses, {});
  const [search, find] = useLeanDraft(['course-search'], '');
  const [archived, show] = useLeanDraft(['course-archive'], false);
  if (!view.data) return <LeanLoading {...view} />;
  const rows = view.data.catalog.filter(
    (row) =>
      row.archived === archived &&
      (row.course_id + ' ' + row.title).toLowerCase().includes(search.trim().toLowerCase()),
  );
  return (
    <>
      <div className="lean-toolbar">
        <label className="lean-grow">
          {t('Find a course')}
          <input type="search" value={search} onChange={(e) => find(e.target.value)} />
        </label>
        <label>
          {t('Course list')}
          <select
            value={archived ? 'archived' : 'active'}
            onChange={(e) => show(e.target.value === 'archived')}
          >
            <option value="active">{t('Active')}</option>
            <option value="archived">{t('Archived')}</option>
          </select>
        </label>
        <button type="button" onClick={view.reload}>
          {t('Refresh')}
        </button>
      </div>
      {!rows.length ? (
        <div className="lean-panel lean-stack">
          <h3>
            {view.data.catalog.length
              ? t('No courses match these filters.')
              : t('Build a course for your team')}
          </h3>
          {!view.data.catalog.length && (
            <>
              <p>
                {t(
                  'Choose New course. For a first shift at Bay 4, try two items. Ask the employee to find a job card, then have a trainer check how they measure a clip.',
                )}
              </p>
              <p>
                {t(
                  'After you save, link each person to their sign-in and assign the course with a due date.',
                )}
              </p>
            </>
          )}
        </div>
      ) : (
        <>
          <p className="lean-muted">
            {t(
              'Progress includes active assignments across all revisions. Each assigned copy keeps its original questions and checks.',
            )}
          </p>
          {rows.map((row) => (
            <section key={row.course_id} className="lean-panel lean-stack tight">
              <div className="lean-line">
                <h3>{row.title}</h3>
                <span>
                  {row.course_id} {t('· Revision')} {row.revision} · {row.minutes} {t('min ·')}{' '}
                  {row.items} {row.items === 1 ? t('item') : t('items')}
                </span>
              </div>
              <div className="lean-line">
                <div className="skills-progress">
                  <progress
                    aria-label={formatUi(t('{title} progress'), { title: row.title })}
                    max={row.assigned_items || 1}
                    value={row.done}
                  />
                  <span>
                    {row.assignments
                      ? formatUi(
                          t(
                            '{completed} of {assignments} assignments finished · {done} of {total} items complete',
                          ),
                          {
                            completed: row.completed,
                            assignments: row.assignments,
                            done: row.done,
                            total: row.assigned_items,
                          },
                        )
                      : t('No assignments yet')}
                  </span>
                  {!!row.waiting && (
                    <strong className="lean-alert">
                      {row.waiting} {t('awaiting a trainer')}
                    </strong>
                  )}
                </div>
                <div className="lean-actions">
                  {!archived && (
                    <button
                      type="button"
                      className="lean-primary"
                      onClick={() => go({ view: 'assign', course: row.course_id })}
                    >
                      {t('Assign course')}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => go({ view: 'queue', course: row.course_id })}
                  >
                    {t('View progress')}
                  </button>
                  {!archived && (
                    <button
                      type="button"
                      onClick={() => go({ view: 'replacement', course: row.course_id })}
                    >
                      {t('Affected learners')}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => go({ view: 'editor', course: row.course_id })}
                  >
                    {archived ? t('View or restore') : t('Edit course')}
                  </button>
                  <button
                    type="button"
                    onClick={() => go({ view: 'editor', course: row.course_id, copy: true })}
                  >
                    {t('Copy course')}
                  </button>
                </div>
              </div>
            </section>
          ))}
        </>
      )}
    </>
  );
}

function moves<T>(source: T[], index: number, delta: number) {
  const next = [...source];
  const [value] = next.splice(index, 1);
  next.splice(index + delta, 0, value);
  return next;
}

function OrderButtons({
  label,
  index,
  count,
  move,
  remove,
}: {
  label: string;
  index: number;
  count: number;
  move: (by: number) => void;
  remove: () => void;
}) {
  const t = useUiText();
  if (count <= 1) return null;
  return (
    <div className="lean-actions">
      <button
        type="button"
        disabled={!index}
        aria-label={formatUi(t('Move {label} up'), { label })}
        onClick={() => move(-1)}
      >
        <ArrowUp size={16} />
      </button>
      <button
        type="button"
        disabled={index === count - 1}
        aria-label={formatUi(t('Move {label} down'), { label })}
        onClick={() => move(1)}
      >
        <ArrowDown size={16} />
      </button>
      <button type="button" onClick={remove}>
        {t('Remove')} {label}
      </button>
    </div>
  );
}

function CourseItem({
  managerCheck,
  owner,
  item,
  change,
  levels,
  group,
  skills,
}: {
  managerCheck: boolean;
  owner: LeanOwner;
  item: SkillsItem;
  change: (value: Partial<SkillsItem>) => void;
  levels: string[];
  group: string;
  skills: SkillTarget[];
}) {
  const t = useUiText();
  return (
    <>
      <div className="lean-fields">
        {!!skills.length && (
          <label>
            {t('Use an existing skill')}
            <select
              value=""
              onChange={(e) => {
                const target = skills.find((s) => s.skill_id === e.target.value);
                if (target)
                  change({
                    skill_id: target.skill_id,
                    skill: target.skill,
                    level: target.level,
                    procedure_id: target.procedure_id ?? null,
                    procedure_revision: null,
                    manual: target.manual ?? undefined,
                  });
              }}
            >
              <option value="">{t('Choose or enter a new skill')}</option>
              {skills.map((s) => (
                <option value={s.skill_id} key={s.skill_id}>
                  {s.skill_id} · {s.skill}
                </option>
              ))}
            </select>
          </label>
        )}
        <label>
          {t('Skill ID')}
          <input
            required
            title={t(leanIdHint)}
            maxLength={31}
            placeholder="GAUGE"
            value={item.skill_id}
            onChange={(e) => change({ skill_id: leanCode(e.target.value) })}
          />
        </label>
        <label>
          {t('Skill name')}
          <input
            required
            maxLength={96}
            placeholder={t('Check clip spacing')}
            value={item.skill}
            onChange={(e) => change({ skill: e.target.value })}
          />
        </label>
        <label>
          {t('Target level')}
          <select value={item.level} onChange={(e) => change({ level: Number(e.target.value) })}>
            {levels.map((label, i) => (
              <option key={i} value={i + 1}>
                {i + 1} · {label}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label>
        {t('What to read or do')}
        <textarea
          required
          rows={3}
          maxLength={1200}
          value={item.material}
          placeholder={t(
            'Use the sample clip. Measure between the inside faces. Show the reading to your trainer.',
          )}
          onChange={(e) => change({ material: e.target.value })}
        />
      </label>
      <div className="lean-fields">
        <label>
          {t('How to check')}
          <select
            value={item.check}
            onChange={(e) => {
              const check = e.target.value as SkillsItem['check'];
              change({
                check,
                questions: check === 'quiz' ? [newQuestion()] : [],
                trainer_check: check === 'quiz',
              });
            }}
          >
            <option value="self">{t('Self-check')}</option>
            <option value="quiz">{t('Quiz')}</option>
            <option value="trainer">{t('Show a trainer')}</option>
          </select>
        </label>
        <label>
          {t('Renew after (days)')}
          <input
            type="number"
            min={1}
            max={3650}
            placeholder={t('Leave blank for no expiry')}
            value={item.renew_days ?? ''}
            onChange={(e) => change({ renew_days: e.target.value ? Number(e.target.value) : null })}
          />
        </label>
      </div>
      {item.check !== 'trainer' && (
        <label className="lean-check">
          <input
            type="checkbox"
            checked={item.trainer_check}
            onChange={(e) => change({ trainer_check: e.target.checked })}
          />
          {t('Also require a Skills supervisor to check this item')}
        </label>
      )}
      <small>
        {managerCheck || item.check === 'trainer' || item.trainer_check
          ? t('The level is recorded only after a different supervisor signs.')
          : t('Completing this item will record level {level} without a supervisor check.').replace(
              '{level}',
              String(item.level),
            )}
      </small>
      {item.manual ? (
        <>
          <ManagedOriginal owner={owner} manual={item.manual} />
          <small>{t('Change this document in Courses → Training items.')}</small>
        </>
      ) : (
        <SkillsProcedurePicker owner={owner} item={item} change={change} />
      )}
      {item.check === 'quiz' && <SkillsQuestions item={item} change={change} group={group} />}
    </>
  );
}

function CourseForm({
  owner,
  go,
  route,
  edition,
  managers,
  skills,
}: EditorProps & { edition: SkillsEdition | null; managers: string[]; skills: SkillTarget[] }) {
  const t = useUiText();
  const [course, set, discard, restored] = useLeanDraft<SkillsCourse>(
    ['skills-course', route.course, edition?.revision, route.copy],
    () =>
      !edition
        ? blankCourse()
        : route.copy
          ? { ...edition.course, course_id: '', archived: false }
          : edition.course,
  );
  const [error, warn] = useState('');
  const task = useLeanTask();
  const editing = !!edition && !route.copy;
  const sections = course.sections;
  const total = sections.reduce((count, s) => count + s.items.length, 0);
  function change(patch: Partial<SkillsCourse>) {
    warn('');
    task.clearError();
    set({ ...course, ...patch });
  }
  function updateSection(index: number, patch: Partial<SkillsCourse['sections'][number]>) {
    change({ sections: sections.map((s, n) => (index === n ? { ...s, ...patch } : s)) });
  }
  function save() {
    const message = courseProblem(course, t);
    if (message) {
      warn(message);
      return;
    }
    void task.run(
      (signal) =>
        training.course(
          owner,
          { course, expected_version: editing ? edition.revision : '0' },
          signal,
          discard,
        ),
      (receipt) => {
        discard();
        if (route.impact && !course.archived) {
          go({
            view: 'replacement',
            course: course.course_id,
            notice:
              t('Saved revision') +
              ' ' +
              receipt.revision +
              t('. Review affected learners before reassigning.'),
          });
          return;
        }
        go({
          view: 'courses',
          notice:
            course.title +
            ' · Revision ' +
            receipt.revision +
            (course.archived
              ? ' ' + t('archived. Existing assignments keep their records.')
              : ' ' + t('saved. Choose Assign course to send it to your team.')),
        });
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
        {restored && (
          <p role="status" className="lean-note">
            {t('Unsaved course restored. Cancel discards these edits.')}
          </p>
        )}
        <div className="lean-panel lean-stack">
          {editing && (
            <p>
              {t('Editing revision')} {edition.revision}
              {t('. Saving creates a new revision. Existing assignments keep the old version.')}
            </p>
          )}
          <div className="lean-fields">
            <label>
              {t('Course ID')}
              <input
                required
                maxLength={31}
                placeholder="BAY-4"
                title={t(leanIdHint)}
                disabled={editing}
                value={course.course_id}
                onChange={(e) => change({ course_id: leanCode(e.target.value) })}
              />
            </label>
            <label>
              {t('Course title')}
              <input
                required
                maxLength={96}
                placeholder={t('First shift at Bay 4')}
                value={course.title}
                onChange={(e) => change({ title: e.target.value })}
              />
            </label>
            <label>
              {t('Minutes to finish')}
              <input
                type="number"
                required
                min={1}
                max={10080}
                value={course.minutes || ''}
                onChange={(e) => change({ minutes: Number(e.target.value) })}
              />
            </label>
          </div>
          <label>
            {t('What will the employee learn?')}
            <textarea
              required
              rows={2}
              maxLength={1200}
              placeholder={t('Find your card and check the spacing on a sample clip.')}
              value={course.description}
              onChange={(e) => change({ description: e.target.value })}
            />
          </label>
          <div className="lean-toolbar">
            <label>
              {t('Retries after a failed quiz')}
              <select
                value={course.unlimited_retries ? 'unlimited' : course.retries}
                onChange={(e) =>
                  change(
                    e.target.value === 'unlimited'
                      ? { unlimited_retries: true }
                      : { unlimited_retries: false, retries: Number(e.target.value) },
                  )
                }
              >
                <option value="unlimited">{t('Unlimited tries')}</option>
                {Array.from({ length: 11 }, (_, i) => (
                  <option key={i} value={i}>
                    {i} · {i + 1} {t('total')} {i ? t('tries') : t('try')}
                  </option>
                ))}
              </select>
            </label>
            <label className="lean-check">
              <input
                type="checkbox"
                checked={course.require_signature}
                onChange={(e) => change({ require_signature: e.target.checked })}
              />
              {t('Require signature')}
            </label>
            <label className="lean-check">
              <input
                type="checkbox"
                checked={course.require_photo}
                onChange={(e) =>
                  change({ require_photo: e.target.checked, trainee_photo: undefined })
                }
              />
              {t('Require photo')}
            </label>
            <label className="lean-check">
              <input
                type="checkbox"
                checked={course.show_failures}
                onChange={(e) => change({ show_failures: e.target.checked })}
              />
              {t('Show failed tries to employee')}
            </label>
          </div>
          <small>
            {t('These rules apply to each item. Supervisors can always see the full history.')}
          </small>
          <div className="lean-toolbar">
            <label>
              {t('Course manager')}
              <select
                value={course.manager_name ?? ''}
                onChange={(e) => change({ manager_name: e.target.value || null })}
              >
                <option value="">{t('Course creator')}</option>
                {course.manager_name && !managers.includes(course.manager_name) && (
                  <option disabled value={course.manager_name}>
                    {course.manager_name} · {t('Unavailable')}
                  </option>
                )}
                {managers.map((name) => (
                  <option value={name} key={name}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {t('Record each level')}
              <select
                value={course.level_write_mode ?? 'automatic'}
                onChange={(e) =>
                  change({
                    level_write_mode:
                      e.target.value === 'manager_sign_off' ? 'manager_sign_off' : 'automatic',
                  })
                }
              >
                <option value="automatic">{t('Use the check on each item')}</option>
                <option value="manager_sign_off">{t('After a supervisor signs off')}</option>
              </select>
            </label>
          </div>
          <fieldset className="lean-stack tight">
            <legend>{t('After a missed quiz')}</legend>
            {(
              [
                ['reopen_before_retry', 'Review the lesson again before retrying'],
                ['lock_on_failure', 'Wait for a trainer after each failed try'],
                [
                  'notify_manager_on_failure',
                  'Flag the failed quiz in the manager’s training queue',
                ],
                ['reveal_answers_on_failure', 'Show the right answers to missed questions'],
              ] as const
            ).map(([key, title]) => (
              <label key={key} className="lean-check">
                <input
                  type="checkbox"
                  checked={!!course[key]}
                  onChange={(e) => change({ [key]: e.target.checked })}
                />
                {t(title)}
              </label>
            ))}
          </fieldset>
          {course.require_photo && (
            <div className="lean-stack tight">
              <label>
                {t('Photo to request')}
                <select
                  value={course.trainee_photo ? 'person' : 'work'}
                  onChange={(event) =>
                    change({ trainee_photo: event.target.value === 'person' || undefined })
                  }
                >
                  <option value="work">{t('Photo of the work')}</option>
                  <option value="person">{t('Photo of the learner')}</option>
                </select>
              </label>
              {course.trainee_photo && (
                <p className="lean-caution">
                  {t(
                    'Each attempt keeps a personal photo for Skills supervisors. Obtain permission first. Offer an observed check or a separate course without photos if someone declines. Photos do not verify identity automatically.',
                  )}
                </p>
              )}
            </div>
          )}
          <details>
            <summary>{t('Rename levels 1–4 for this course')}</summary>
            <div className="lean-fields">
              {course.levels.map((level, n) => (
                <label key={n}>
                  {t('Level')} {n + 1}
                  <input
                    required
                    maxLength={96}
                    value={level}
                    onChange={(e) =>
                      change({
                        levels: course.levels.map((v, i) => (i === n ? e.target.value : v)),
                      })
                    }
                  />
                </label>
              ))}
            </div>
          </details>
        </div>
        {sections.map((section, s) => (
          <fieldset
            key={s}
            className="lean-stack skills-section"
            aria-label={t('Section') + ' ' + (s + 1)}
          >
            <div className="lean-toolbar">
              <label className="lean-grow">
                {t('Section')} {s + 1} {t('name')}
                <input
                  required
                  maxLength={96}
                  value={section.title}
                  placeholder={t('Inspect the clip')}
                  onChange={(e) => updateSection(s, { title: e.target.value })}
                />
              </label>
              <OrderButtons
                label={t('section')}
                count={sections.length}
                index={s}
                move={(n) => change({ sections: moves(sections, s, n) })}
                remove={() => change({ sections: sections.filter((_, i) => i !== s) })}
              />
            </div>
            {section.items.map((item, i) => (
              <fieldset
                className="lean-panel lean-stack"
                aria-label={t('Training item') + ' ' + (s + 1) + '.' + (i + 1)}
                key={i}
              >
                <div className="lean-line">
                  <h3>
                    {t('Item')} {s + 1}.{i + 1}
                    {item.skill && ' · ' + item.skill}
                  </h3>
                  <OrderButtons
                    label={t('item')}
                    count={section.items.length}
                    index={i}
                    move={(n) => updateSection(s, { items: moves(section.items, i, n) })}
                    remove={() =>
                      updateSection(s, { items: section.items.filter((_, n) => n !== i) })
                    }
                  />
                </div>
                <CourseItem
                  managerCheck={course.level_write_mode === 'manager_sign_off'}
                  owner={owner}
                  item={item}
                  levels={course.levels}
                  skills={skills}
                  group={s + '-' + i}
                  change={(patch) =>
                    updateSection(s, {
                      items: section.items.map((entry, n) =>
                        i === n ? { ...entry, ...patch } : entry,
                      ),
                    })
                  }
                />
              </fieldset>
            ))}
            {total < 20 && (
              <div className="lean-actions">
                <button
                  type="button"
                  onClick={() => updateSection(s, { items: [...section.items, blankItem()] })}
                >
                  <Plus size={16} />
                  {t('Add item to section')} {s + 1}
                </button>
              </div>
            )}
          </fieldset>
        ))}
        {editing && (
          <label className="lean-check">
            <input
              type="checkbox"
              checked={course.archived}
              onChange={(e) => change({ archived: e.target.checked })}
            />
            {t('Archive this course and stop new assignments')}
          </label>
        )}
        <LeanProblem message={error || task.error} />
        <div className="lean-line skills-save">
          <div className="lean-actions">
            {total < 20 && (
              <button
                type="button"
                onClick={() =>
                  change({ sections: [...sections, { title: '', items: [blankItem()] }] })
                }
              >
                <BookOpen size={16} />
                {t('Add section')}
              </button>
            )}
            <small>
              {total} {t('of 20 items')}
            </small>
          </div>
          <div className="lean-actions">
            <button
              type="button"
              onClick={() => {
                discard();
                go({ view: 'courses' });
              }}
            >
              {t('Cancel')}
            </button>
            <button className="lean-primary" type="submit">
              <Save size={16} />
              {t('Save course')}
            </button>
          </div>
        </div>
      </fieldset>
    </form>
  );
}

export function SkillsEditor(props: EditorProps) {
  const view = useLeanData(props.owner, training.courses, {
    course_id: props.route.course,
    manager_choices: true,
  });
  return view.data ? (
    <CourseForm
      {...props}
      managers={view.data.managers ?? []}
      edition={view.data.selected}
      skills={view.data.skills}
    />
  ) : (
    <LeanLoading {...view} />
  );
}
