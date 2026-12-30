import { useState } from 'react';
import type { SkillsGroup, SkillsSession } from '../generated/types.gen';
import { useUiText } from '../interfaceLanguage';
import { LeanLoading, LeanProblem } from '../LeanShared';
import { useLeanDraft } from '../leanDrafts';
import { useLeanData, useLeanTask } from '../leanHooks';
import { training, type SkillsProfile } from '../skillsClient';
import type { TrainingProps } from '../SkillsTraining';
import { Source } from './SessionEvidence';
import { matchesPerson, profileDetails } from './roster';
import {
  checkPlan,
  sameSubject,
  sessionDetail,
  sessionPlan,
  subjectChoices,
  type Plan,
} from './sessionPlan';

type EditProps = {
  session: SkillsSession;
  group: SkillsGroup;
  people: SkillsProfile[];
  owner: TrainingProps['owner'];
  finish: (saved: boolean) => void;
};
type Step = { plan: Plan; change: (fields: Partial<Plan>) => void };

function Attendees({
  plan,
  change,
  people,
  next,
}: Step & Pick<EditProps, 'people'> & { next: () => void }) {
  const t = useUiText();
  const [query, search] = useState('');
  const [limit, show] = useState(50);
  const available = people.filter((p) => !p.archived && p.version !== '0');
  const known = new Set(available.map((p) => p.employee_id));
  const chosen = new Set(plan.members);
  const inactive = plan.members.filter((id) => !known.has(id));
  const rows = available.filter((p) => matchesPerson(p, query));
  const remove = (person: string) =>
    change({ members: plan.members.filter((id) => id !== person) });
  return (
    <>
      <h4>
        {t('Choose attendees')} · {plan.members.length} {t('of 100')}
      </h4>
      <p>
        {t('Include only the people who attended this session. The saved group will not change.')}
      </p>
      <label>
        {t('Search for an attendee')}
        <input
          type="search"
          placeholder={t('Also clock number, department or tag')}
          value={query}
          onChange={(e) => {
            search(e.target.value);
            show(50);
          }}
        />
      </label>
      {inactive.map((id) => (
        <div className="lean-actions lean-caution" key={id}>
          {t('Archived or unavailable')} · {id}
          <button type="button" onClick={() => remove(id)}>
            {t('Remove')} {id}
          </button>
        </div>
      ))}
      <div className="sm-choices" role="group" aria-label={t('Attendees')}>
        {rows.slice(0, limit).map((person) => {
          const id = person.employee_id;
          return (
            <label className="lean-check" key={id}>
              <input
                type="checkbox"
                checked={chosen.has(id)}
                disabled={!chosen.has(id) && chosen.size >= 100}
                onChange={(e) =>
                  e.target.checked ? change({ members: [...plan.members, id] }) : remove(id)
                }
              />
              <span>
                {person.employee} · {id}
                {person.details && <small>{profileDetails(person, t('Clock'))}</small>}
                <small>
                  {person.station} / {person.shift}
                </small>
              </span>
            </label>
          );
        })}
        {rows.length > limit && (
          <button type="button" onClick={() => show(limit + 50)}>
            {t('Show more attendees')}
          </button>
        )}
        {!rows.length && <p>{t('No people match this filter.')}</p>}
      </div>
      <div className="lean-actions">
        <button
          className="lean-primary"
          type="button"
          disabled={!!inactive.length || !chosen.size || chosen.size > 100}
          onClick={next}
        >
          {t('Review training items')}
        </button>
      </div>
    </>
  );
}

function Activities({
  plan,
  change,
  options,
}: Step & { options: ReturnType<typeof subjectChoices> }) {
  const t = useUiText();
  const [query, search] = useState('');
  const [limit, show] = useState(50);
  const rows = options.filter((choice) =>
    [choice.id, choice.name, choice.item?.manual?.code, choice.item?.procedure_id]
      .join(' ')
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  );
  const selected = new Map(plan.subjects.map((s) => [s.skill_id, s]));
  const changed = plan.subjects.filter((item) => !options.some((c) => sameSubject(item, c.item)));
  const remove = (id: string) =>
    change({ subjects: plan.subjects.filter((item) => item.skill_id !== id) });
  return (
    <>
      <h4>
        {t('Choose activities')} · {plan.subjects.length} {t('of 30')}
      </h4>
      <p>
        {t(
          'Add or remove the work covered on this date. Select a current target to include a procedure, a document or another activity.',
        )}
      </p>
      {changed.map((item) => (
        <div className="lean-actions lean-caution" key={item.skill_id}>
          {t('Changed or unavailable activity')} · {item.skill || item.skill_id}{' '}
          <Source item={item} />
          <button type="button" onClick={() => remove(item.skill_id)}>
            {t('Remove activity')} {item.skill_id}
          </button>
        </div>
      ))}
      <label>
        {t('Search for an activity')}
        <input
          type="search"
          value={query}
          onChange={(e) => {
            search(e.target.value);
            show(50);
          }}
        />
      </label>
      <div className="sm-choices" role="group" aria-label={t('Activities')}>
        {rows.slice(0, limit).map(({ item, id, name, count }) => {
          const checked = !!item && sameSubject(item, selected.get(id));
          return (
            <label key={id} className="lean-check">
              <input
                type="checkbox"
                checked={checked}
                disabled={!item || (!checked && (selected.has(id) || selected.size >= 30))}
                onChange={() =>
                  checked ? remove(id) : item && change({ subjects: [...plan.subjects, item] })
                }
              />
              <span>
                {name} · {id}
                {item ? (
                  <>
                    <Source item={item} />
                    <small>
                      {count} {t('of')} {plan.members.length} {t('with targets')}
                    </small>
                  </>
                ) : (
                  <small>
                    {t('Check target names, materials and access before adding this activity.')}
                  </small>
                )}
              </span>
            </label>
          );
        })}
        {rows.length > limit && (
          <button type="button" onClick={() => show(limit + 50)}>
            {t('Show more activities')}
          </button>
        )}
        {!rows.length && (
          <p>
            {options.length
              ? t('No skills match this filter.')
              : t(
                  'No current targets for these attendees. Set targets in Skills before editing the session.',
                )}
          </p>
        )}
      </div>
    </>
  );
}

function Summary({
  before,
  after,
  people,
}: {
  before: Plan;
  after: Plan;
  people: SkillsProfile[];
}) {
  const t = useUiText();
  const names = new Map(people.map((p) => [p.employee_id, p.employee]));
  const members = (left: Plan, right: Plan) =>
    left.members
      .filter((id) => !right.members.includes(id))
      .map((id) => (names.has(id) ? names.get(id) + ' · ' + id : id));
  const activities = (left: Plan, right: Plan) =>
    left.subjects
      .filter((item) => !right.subjects.some((s) => sameSubject(item, s)))
      .map((s) =>
        [
          s.skill || s.skill_id,
          s.procedure_id,
          s.procedure_revision,
          s.manual?.code,
          s.manual?.revision,
        ]
          .filter(Boolean)
          .join(' · '),
      );
  const lines = [
    [t('Added attendees'), members(after, before)],
    [t('Removed attendees'), members(before, after)],
    [t('Added activities'), activities(after, before)],
    [t('Removed activities'), activities(before, after)],
  ] as const;
  return (
    <div className="lean-note">
      {lines.map(([label, items]) =>
        items.length ? (
          <p key={label}>
            <strong>{label}</strong> · {items.join(', ')}
          </p>
        ) : null,
      )}
    </div>
  );
}

export function SessionEditor({ session, group, people, owner, finish }: EditProps) {
  const t = useUiText();
  const before = sessionPlan(session, group);
  const [plan, set, discard, restored] = useLeanDraft<Plan>(
    ['skills-session', session.session_id],
    before,
  );
  const task = useLeanTask();
  const [review, show] = useState(false);
  const preview = useLeanData(
    owner,
    training.sessions,
    { group_id: group.group_id, session_id: session.session_id, members: plan.members },
    review,
  );
  const latest = preview.data && sessionDetail(preview.data, group.group_id, session.session_id);
  const options = subjectChoices(preview.data?.targets ?? [], plan.members);
  const problem = latest
    ? checkPlan(plan, latest.group, latest.session, options)
    : 'The session could not be verified. Return to the group and refresh.';
  function change(fields: Partial<Plan>) {
    task.clearError();
    set((prior) => ({ ...prior, ...fields }));
  }
  function close(saved: boolean) {
    discard();
    finish(saved);
  }
  function save() {
    if (task.busy || !review || problem || !owner.valid()) return;
    void task.run(
      (signal) =>
        training.saveSession(owner, { ...plan, reason: plan.reason.trim() }, signal, discard),
      () => close(true),
    );
  }
  return (
    <fieldset className="lean-panel lean-stack" disabled={task.busy}>
      <div className="lean-line">
        <h3>
          {t('Edit session')} · {session.planned_on}
        </h3>
        <button type="button" onClick={() => close(false)}>
          {t('Discard session draft')}
        </button>
      </div>
      {restored && (
        <p className="lean-note" role="status">
          {t('Session participants restored. Review your unsaved changes before continuing.')}
        </p>
      )}
      <small>
        {t(
          'Earlier attendance and evidence stay in history. A session edit changes no grades or course assignments.',
        )}
      </small>
      {!review ? (
        <Attendees
          plan={plan}
          change={change}
          people={people}
          next={() => {
            preview.reload();
            show(true);
          }}
        />
      ) : (
        <>
          <div className="lean-actions">
            <button type="button" onClick={() => show(false)}>
              {t('Back to attendees')}
            </button>
            <span>
              {t('Attendees')} · {plan.members.join(', ')}
            </span>
          </div>
          {!preview.data ? (
            <LeanLoading {...preview} />
          ) : !latest ? (
            <LeanProblem
              message={t('The session could not be verified. Return to the group and refresh.')}
            />
          ) : (
            <>
              <Activities plan={plan} change={change} options={options} />
              <Summary before={before} after={plan} people={people} />
              <label>
                {t('Reason for editing the session')}
                <textarea
                  rows={2}
                  maxLength={1200}
                  required
                  value={plan.reason}
                  onChange={(e) => change({ reason: e.target.value })}
                />
              </label>
              <div className="lean-line">
                {problem ? (
                  <span>{t(problem)}</span>
                ) : (
                  <span>
                    {plan.members.length} {t('people ×')} {plan.subjects.length} {t('skills')}
                  </span>
                )}
                <button className="lean-primary" type="button" disabled={!!problem} onClick={save}>
                  {t('Save session changes')}
                </button>
              </div>
              <LeanProblem message={task.error} />
            </>
          )}
        </>
      )}
    </fieldset>
  );
}
