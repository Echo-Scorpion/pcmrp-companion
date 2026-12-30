import { formatUi } from './interfaceLanguage/issue';
import { useUiText } from './interfaceLanguage';
import { useState } from 'react';
import { Plus, RefreshCw } from 'lucide-react';
import type { SkillsGroup, SkillsGroupSave, SkillsSession } from './generated/types.gen';
import { LeanLoading, LeanPager, LeanProblem } from './LeanShared';
import { SessionEvidence } from './skillsSessions/SessionEvidence';
import { matchesPerson, profileDetails } from './skillsSessions/roster';
import { useLeanData, useLeanTask } from './leanHooks';
import { useLeanDraft } from './leanDrafts';
import { leanCode, leanId, leanIdHint } from './leanValues';
import { skillReasons } from './skillCoverage';
import { training, type SkillsProfile } from './skillsClient';
import { canContinue, groupCoverage } from './skillsGroupTools';
import { SkillsObservation, type ObservationSession } from './SkillsObservation';
import type { Destination, TrainingProps } from './SkillsTraining';

function GroupForm({
  owner,
  group,
  people,
  done,
  cancel,
}: {
  owner: TrainingProps['owner'];
  group?: SkillsGroup;
  people: SkillsProfile[];
  done: (id: string) => void;
  cancel: () => void;
}) {
  const t = useUiText();
  const [value, set, discard, restored] = useLeanDraft<Omit<SkillsGroupSave, 'expected_context'>>(
    ['skills-group', group?.group_id, group?.version],
    {
      expected_version: group?.version ?? '0',
      group_id: group?.group_id ?? '',
      name: group?.name ?? '',
      members: group?.members ?? [],
      archived: group?.archived ?? false,
    },
  );
  const [filter, search] = useState('');
  const task = useLeanTask();
  const available = people.filter(
    (p) => p.version !== '0' && (!p.archived || value.members.includes(p.employee_id)),
  );
  const visible = available.filter((p) => matchesPerson(p, filter));
  const valid =
    leanId.test(value.group_id) &&
    value.name.trim() &&
    value.members.length > 0 &&
    value.members.length <= 100;
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (!valid) return;
        const change =
          value.archived && group ? { ...value, name: group.name, members: group.members } : value;
        void task.run(
          (signal) => training.group(owner, change, signal, discard),
          () => {
            discard();
            done(value.group_id);
          },
        );
      }}
    >
      <fieldset className="lean-panel lean-stack" disabled={task.busy}>
        <h3>{group ? t('Edit group') : t('New group')}</h3>
        {restored && (
          <p role="status">{t('Unsaved membership restored. Check the list before saving.')}</p>
        )}
        <p>
          {t(
            'People can join several groups. Changes affect future sessions and leave earlier results in place.',
          )}
        </p>
        {group && (
          <label className="lean-check">
            <input
              type="checkbox"
              checked={value.archived}
              onChange={(e) => set({ ...value, archived: e.target.checked })}
            />
            {t('Archive this group and retain its saved roster')}
          </label>
        )}
        {!value.archived && (
          <>
            <div className="lean-fields">
              <label>
                {t('Group ID')}
                <input
                  required
                  maxLength={31}
                  disabled={!!group}
                  value={value.group_id}
                  onChange={(e) => set({ ...value, group_id: leanCode(e.target.value) })}
                />
              </label>
              <label>
                {t('Group name')}
                <input
                  required
                  maxLength={96}
                  value={value.name}
                  onChange={(e) => set({ ...value, name: e.target.value })}
                />
              </label>
              <label>
                {t('Find a person, station or shift')}
                <input
                  type="search"
                  value={filter}
                  placeholder={t('Also clock number, department or tag')}
                  onChange={(e) => search(e.target.value)}
                />
              </label>
            </div>
            {value.group_id && !leanId.test(value.group_id) && (
              <LeanProblem message={t(leanIdHint)} />
            )}
            <strong aria-live="polite">
              {value.members.length} {t('of 100 selected')}
            </strong>
            <div className="skills-choices">
              {visible.map((p) => {
                const selected = value.members.includes(p.employee_id);
                return (
                  <label key={p.employee_id} className="lean-check">
                    <input
                      type="checkbox"
                      checked={selected}
                      disabled={!selected && value.members.length >= 100}
                      onChange={(e) =>
                        set({
                          ...value,
                          members: e.target.checked
                            ? [...value.members, p.employee_id]
                            : value.members.filter((id) => id !== p.employee_id),
                        })
                      }
                    />
                    <span>
                      {p.employee} · {p.employee_id}
                      {p.details && <small>{profileDetails(p, t('Clock'))}</small>}
                      <small>
                        {p.station} / {p.shift}
                        {p.archived
                          ? ' ' + t('· Archived, remove from group')
                          : p.active_access
                            ? ''
                            : ' ' + t('· Record only')}
                      </small>
                    </span>
                  </label>
                );
              })}
              {!visible.length && <p>{t('Save active records in People or change the search.')}</p>}
            </div>
          </>
        )}
        <div className="lean-actions">
          <button type="submit" className="lean-primary" disabled={!valid}>
            {value.archived ? t('Archive group') : t('Save group')}
          </button>
          <button
            type="button"
            onClick={() => {
              discard();
              cancel();
            }}
          >
            {t('Discard changes')}
          </button>
        </div>
        <LeanProblem message={task.error} />
      </fieldset>
    </form>
  );
}

function SessionHistory({
  owner,
  session,
  group,
  go,
  resume,
  canEdit,
}: {
  owner: TrainingProps['owner'];
  session: SkillsSession;
  group: SkillsGroup;
  go: TrainingProps['go'];
  resume: (session: SkillsSession) => void;
  canEdit: boolean;
}) {
  const t = useUiText();
  const course = session.assignments[0];
  const count = course
    ? session.assignments.filter((a) => !a.cancelled && a.done === a.total).length
    : session.observations.length;
  const review = () =>
    go({ view: 'groups', groupId: group.group_id, reviewSession: session.session_id });
  if (session.change)
    return (
      <section className="lean-panel lean-stack tight">
        <div className="lean-line">
          <strong>
            {session.planned_on} · {t('Session version')} {session.change.version}
          </strong>
          <button type="button" onClick={review}>
            {t('Review session')}
          </button>
        </div>
        <span>
          {t('Attendees')} · {session.change.members.length} · {t('Activities')} ·{' '}
          {session.change.subjects.map((item) => item.skill).join(', ')}
        </span>
        <p>{session.change.reason}</p>
      </section>
    );
  return (
    <details className="lean-panel">
      <summary>
        {session.planned_on} ·{' '}
        {course
          ? course.title + ' ' + t('· Revision') + ' ' + course.revision
          : t('Observed work ·') + ' ' + session.skill_id}{' '}
        · {count} {t('of')} {session.group.members.length} {course ? t('complete') : t('recorded')}
      </summary>
      <div className="lean-stack">
        <small>
          {session.group.name} {t('· Group revision')} {session.group.version}{' '}
          {t('· Original roster')} {session.group.members.join(', ')}
        </small>
        {course ? (
          session.assignments.map((a) => (
            <div className="lean-line" key={a.code}>
              <span>
                <strong>
                  {a.employee} · {a.employee_id}
                </strong>
                <small>
                  {a.cancelled
                    ? t('Cancelled')
                    : a.archived
                      ? t('Archived')
                      : formatUi(t('{done} of {total} complete · {waiting} awaiting review'), {
                          done: a.done,
                          total: a.total,
                          waiting: a.waiting,
                        })}
                  {a.planned_on !== session.planned_on &&
                    ' · ' +
                      (a.planned_on
                        ? formatUi(t('Rescheduled {date}'), { date: a.planned_on })
                        : t('Rescheduled without a date'))}
                </small>
              </span>
              <button
                type="button"
                onClick={() =>
                  go({ view: 'lesson', code: a.code, review: true, returnToGroup: group.group_id })
                }
              >
                {a.waiting && !a.cancelled ? t('Review') : t('View evidence for')}
                {a.employee}
              </button>
            </div>
          ))
        ) : (
          <>
            {session.observations.map((r) => (
              <SessionEvidence
                key={r.employee_id}
                owner={owner}
                go={go}
                item={r}
                skillId={session.skill_id!}
              />
            ))}
            {canContinue(group, session) && (
              <button type="button" onClick={() => resume(session)}>
                {t('Continue observations')}
              </button>
            )}
            {canEdit && session.skill_id && (
              <button type="button" onClick={review}>
                {t('Review session')}
              </button>
            )}
          </>
        )}
      </div>
    </details>
  );
}

function resumed(s: SkillsSession): ObservationSession {
  return {
    id: s.session_id,
    skill: s.skill_id!,
    date: s.planned_on,
    recorded: s.observations.map((row) => row.employee_id),
  };
}

export function SkillsGroups({
  owner,
  go,
  route,
}: TrainingProps & { route: Destination<'groups'> }) {
  const t = useUiText();
  const [offset, page] = useState(0);
  const [edit, open] = useState<'new' | 'edit'>();
  const [started, start] = useState<ObservationSession | null>();
  const data = useLeanData(owner, training.sessions, { group_id: route.groupId, offset });
  const roster = useLeanData(owner, training.roster, {});
  if (!data.data) return <LeanLoading {...data} />;
  if (!roster.data) return <LeanLoading {...roster} />;
  const { groups, sessions, targets, next_offset, today, can_edit_sessions } = data.data;
  const { people } = roster.data;
  const group = groups.find((g) => g.group_id === route.groupId);
  const saved = sessions.find((s) => s.session_id === route.sessionId);
  const active =
    started === undefined && saved && group && canContinue(group, saved) ? resumed(saved) : started;
  const coverage = group ? groupCoverage(group, targets) : [];
  if (edit)
    return (
      <GroupForm
        key={edit}
        group={edit === 'new' ? undefined : group}
        people={people}
        owner={owner}
        cancel={() => open(undefined)}
        done={(id) => {
          open(undefined);
          data.reload();
          go({ view: 'groups', groupId: id, notice: 'Group saved.' });
        }}
      />
    );
  if (active && group)
    return (
      <SkillsObservation
        group={group}
        session={active}
        people={people}
        targets={targets}
        owner={owner}
        go={go}
        cancel={() => start(null)}
      />
    );
  return (
    <>
      <div className="lean-toolbar">
        <label className="lean-grow">
          {t('Training group')}
          <select
            value={route.groupId ?? ''}
            onChange={(e) => go({ view: 'groups', groupId: e.target.value || undefined })}
          >
            <option value="">{t('Select a group')}</option>
            {groups.map((g) => (
              <option key={g.group_id} value={g.group_id}>
                {g.name} · {g.group_id}
                {g.archived ? ' ' + t('· Archived') : ''}
              </option>
            ))}
          </select>
        </label>
        <button type="button" onClick={() => open('new')}>
          <Plus size={16} />
          {t('New group')}
        </button>
        <button
          type="button"
          onClick={() => {
            roster.reload();
            data.reload();
          }}
        >
          <RefreshCw size={16} />
          {t('Refresh')}
        </button>
      </div>
      {!group ? (
        <section className="lean-panel lean-stack">
          <h3>{t('Train a group together')}</h3>
          <p>
            {t(
              'Choose a saved group or create one from People. Schedule a course for individual sign-off or record observed work against existing targets.',
            )}
          </p>
          <div className="lean-actions">
            <button type="button" onClick={() => go({ view: 'people' })}>
              {t('Manage people')}
            </button>
          </div>
        </section>
      ) : (
        <>
          <section className="lean-panel lean-stack">
            <div className="lean-line">
              <h3>
                {group.name} · {group.members.length} {t('members')}
              </h3>
              <button type="button" onClick={() => open('edit')}>
                {group.archived ? t('Restore group') : t('Edit membership')}
              </button>
            </div>
            <p>
              {group.members
                .map((id) => {
                  const profile = people.find((p) => p.employee_id === id);
                  return profile && !profile.archived
                    ? profile.employee + ' · ' + id
                    : id + ' · ' + t('Unavailable');
                })
                .join(', ')}
            </p>
            {!group.archived && (
              <div className="lean-actions">
                <button
                  type="button"
                  className="lean-primary"
                  onClick={() => go({ view: 'assign', group })}
                >
                  {t('Schedule group course')}
                </button>
                <button
                  type="button"
                  onClick={() => go({ view: 'assign', group, targetsOnly: true })}
                >
                  {t('Set group targets')}
                </button>
              </div>
            )}
          </section>
          <section className="lean-panel lean-stack">
            <h3>{t('Current coverage')}</h3>
            <p>
              {t(
                'Counts include current assessments that meet each person’s target. Scheduling and attendance grant no level.',
              )}
            </p>
            {!coverage.length ? (
              <p>{t('Set targets to start tracking this group.')}</p>
            ) : (
              coverage.map((skill) => (
                <div className="lean-stack" key={skill.id}>
                  <div className="lean-line">
                    <strong>
                      {skill.name} · {skill.id}
                    </strong>
                    <span>
                      {skill.qualified} {t('of')} {skill.rows.length} {t('meet target ·')}{' '}
                      {group.members.length - skill.rows.length} {t('without active targets')}
                    </span>
                    {!group.archived && (
                      <button
                        type="button"
                        onClick={() =>
                          start({
                            id:
                              'S' +
                              crypto.randomUUID().replaceAll('-', '').slice(0, 24).toUpperCase(),
                            skill: skill.id,
                            date: today,
                            recorded: [],
                          })
                        }
                      >
                        {t('Observe')} {skill.id}
                      </button>
                    )}
                  </div>
                  <details>
                    <summary>{t('Individual coverage')}</summary>
                    {skill.rows.map((row) => (
                      <p key={row.target.employee_id}>
                        {row.target.employee} · {row.target.employee_id} ·{' '}
                        {row.level === null ? t('No result') : t('Level') + ' ' + row.level}{' '}
                        {t('/ target')} {row.target.level} · {skillReasons(row, t).join(', ')}
                      </p>
                    ))}
                  </details>
                </div>
              ))
            )}
          </section>
          <h3>{t('Session history')}</h3>
          {!sessions.length && (
            <p>{t('Schedule a course or save the first observation to start a session.')}</p>
          )}
          {sessions.map((s) => (
            <SessionHistory
              key={s.session_id}
              owner={owner}
              session={s}
              canEdit={!!can_edit_sessions}
              group={group}
              go={go}
              resume={(s) => start(resumed(s))}
            />
          ))}
          <LeanPager size={10} offset={offset} next={next_offset} onPage={page} />
        </>
      )}
    </>
  );
}
