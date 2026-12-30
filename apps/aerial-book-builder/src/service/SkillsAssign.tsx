import { formatUi } from './interfaceLanguage/issue';
import { useUiText } from './interfaceLanguage';
import { useState } from 'react';
import { Printer, Users } from 'lucide-react';
import { LeanLoading, LeanPrint, LeanProblem } from './LeanShared';
import { SkillsQr } from './SkillsQr';
import { useLeanData, useLeanTask } from './leanHooks';
import { useLeanDraft } from './leanDrafts';
import { addDays, pending } from './skillsTools';
import { DateChanges } from './skillsMatrices/IndividualPlans';
import { reviewedPlan } from './skillsMatrices/reviewedPlan';
import { PassDesk } from './skillsStation/PassDesk';
import { PersonalLink } from './skillsStation/PersonalLink';
import {
  assignmentRoster,
  matchesPerson,
  profileDetails,
  readyToAssign,
} from './skillsSessions/roster';
import { RosterReview } from './skillsSessions/RosterReview';
import {
  training,
  type SkillsPlan,
  type SkillsProfile,
  type SkillsPreview,
  type SkillsSummary,
  type SkillsSlip,
} from './skillsClient';
import type { Destination, TrainingProps } from './SkillsTraining';

type AssignProps = TrainingProps & { route: Destination<'assign'> };

function PlanForm({
  owner,
  go,
  route,
  people,
  courses,
  today,
}: AssignProps & {
  people: SkillsProfile[];
  courses: SkillsSummary[];
  today: string;
}) {
  const t = useUiText();
  const first =
    courses.find(
      (c) => c.course_id === route.course && (!route.skill || c.skill_ids.includes(route.skill)),
    ) ??
    (route.skill
      ? courses.find((c) => c.skill_ids.includes(route.skill!))
      : !route.course
        ? courses[0]
        : null);
  const [plan, set, discard, restored] = useLeanDraft<SkillsPlan>(
    [
      'skills-assignment',
      route.course,
      route.employee,
      route.station,
      route.shift,
      route.skill,
      route.group?.group_id,
      route.group?.version,
      ...(route.matrix ? [route.matrix.matrix_id, route.matrix.version] : []),
      route.targetsOnly,
    ],
    {
      course_id: first?.course_id ?? '',
      revision: first?.revision ?? '0',
      due_on: addDays(today, 7),
      planned_on: route.group && !route.targetsOnly ? today : null,
      targets_only:
        !!route.targetsOnly ||
        (!!route.employee && !people.find((p) => p.employee_id === route.employee)?.active_access),
      employees:
        route.group?.members ?? route.matrix?.employees ?? (route.employee ? [route.employee] : []),
      ...(route.matrix
        ? { matrix: { matrix_id: route.matrix.matrix_id, version: route.matrix.version } }
        : {}),
      ...(route.group
        ? { group: { group_id: route.group.group_id, version: route.group.version } }
        : {}),
    },
  );
  const [station, chooseStation] = useState(route.station ?? '');
  const [shift, chooseShift] = useState(route.shift ?? '');
  const [search, find] = useState('');
  const [preview, show] = useState<SkillsPreview>();
  const [approved, approve] = useState<SkillsPreview>();
  const command = reviewedPlan(plan, preview, approved);
  const task = useLeanTask();
  const course = courses.find((c) => c.course_id === plan.course_id);
  const outdated = !course || course.revision !== plan.revision;
  const visible = people.filter(
    (p) =>
      (!station || p.station === station) &&
      (!shift || p.shift === shift) &&
      matchesPerson(p, search),
  );
  const eligible = (p: SkillsProfile) => readyToAssign(p, plan);
  const canSelect = visible.filter(eligible);
  const roster = assignmentRoster(people, plan);
  const unavailable = roster.some((row) => !row.ready);
  const needsDate = plan.group && !plan.targets_only && !plan.planned_on;
  function change(update: Partial<SkillsPlan>) {
    set({ ...plan, ...update });
    task.clearError();
    show(undefined);
  }
  function submit() {
    if (!preview || !command || outdated || unavailable || needsDate) return;
    void task.run(
      (signal) => training.assign(owner, command, signal, discard),
      (receipt) => {
        discard();
        if (plan.targets_only && plan.group)
          go({
            view: 'groups',
            groupId: plan.group.group_id,
            notice: preview.targets.length + ' ' + t('targets saved.'),
          });
        else if (plan.targets_only && plan.matrix)
          go({
            view: 'matrices',
            id: plan.matrix.matrix_id,
            notice: preview.targets.length + ' ' + t('targets saved.'),
          });
        else if (plan.targets_only)
          go({ view: 'matrix', notice: preview.targets.length + ' ' + t('targets saved.') });
        else
          go({
            view: 'slips',
            codes: receipt.reference.split(','),
            notice:
              t('Assigned') +
              ' ' +
              course.title +
              ' ' +
              t('to') +
              ' ' +
              plan.employees.length +
              ' ' +
              (plan.employees.length === 1 ? t('person') : t('people')) +
              t('. They can start from My training.'),
          });
      },
    );
  }
  return (
    <fieldset className="lean-stack" disabled={task.busy}>
      {restored && (
        <p className="lean-note" role="status">
          {t('Unsaved selection restored. Preview the current targets before saving.')}
        </p>
      )}
      <section className="lean-panel lean-stack">
        <h3>{t('1. Choose a course and deadline')}</h3>
        <div className="lean-fields">
          <label>
            {t('Course')}
            <select
              value={outdated ? '' : plan.course_id}
              onChange={(e) => {
                const chosen = courses.find((c) => c.course_id === e.target.value);
                if (chosen) change({ course_id: chosen.course_id, revision: chosen.revision });
              }}
            >
              {outdated && <option value="">{t('Choose the latest course')}</option>}
              {courses.map((c) => (
                <option key={c.course_id} value={c.course_id}>
                  {c.title} · {c.course_id} {t('· Revision')} {c.revision}
                </option>
              ))}
            </select>
          </label>
          {!plan.targets_only && (
            <label>
              {plan.group ? t('Group session date') : t('Training session (optional)')}
              <input
                type="date"
                min={today}
                max={plan.due_on ?? undefined}
                value={plan.planned_on ?? ''}
                onChange={(e) => change({ planned_on: e.target.value || null })}
              />
            </label>
          )}
          <label>
            {t('Due date (optional)')}
            <input
              type="date"
              min={today}
              value={plan.due_on ?? ''}
              onChange={(e) => change({ due_on: e.target.value || null })}
            />
          </label>
        </div>
        {course && !outdated && (
          <small>
            {course.items} {t('items ·')} {course.minutes}{' '}
            {t(
              'min · One deadline applies to every selected person. Plan a session only when you know when the team will meet.',
            )}
          </small>
        )}
        {outdated && (
          <p role="alert" className="lean-caution">
            {t('The saved course is unavailable or changed. Choose a current revision.')}
          </p>
        )}
        <label className="lean-check">
          <input
            type="checkbox"
            checked={plan.targets_only}
            onChange={(e) =>
              change({
                targets_only: e.target.checked,
                station_pass: e.target.checked ? undefined : plan.station_pass,
                planned_on: plan.group && !e.target.checked ? today : null,
              })
            }
          />
          {t('Set targets only, including people without sign-ins')}
        </label>
        <label className="lean-check">
          <input
            type="checkbox"
            checked={!!plan.station_pass}
            onChange={(e) =>
              change({
                station_pass: e.target.checked || undefined,
                targets_only: false,
                planned_on: plan.group ? (plan.planned_on ?? today) : plan.planned_on,
              })
            }
          />
          {t('Allow a private training slip at a shared station')}
        </label>
        {plan.station_pass && (
          <p className="lean-note">
            {t(
              'Use this for people without sign-ins. After you assign the course, issue one private slip per person. Restricted instructions still require a sign-in.',
            )}
          </p>
        )}
        {plan.targets_only && (
          <p className="lean-note">
            {t(
              'This will set levels and dates in the matrix. Employees will have no course to complete. Record observed work or a certificate from the matrix.',
            )}
          </p>
        )}
      </section>
      {route.matrix ? (
        <section className="lean-panel lean-stack">
          <h3>
            {t('2. Check')} {route.matrix.name} · {plan.employees.length} {t('people')}
          </h3>
          <RosterReview rows={roster} owner={owner} />
          <small>
            {t('Matrix version')} {route.matrix.version}{' '}
            {t(
              'sets the whole roster. The course supplies the training items. Check every target in the preview.',
            )}
          </small>
          {unavailable && (
            <p role="alert" className="lean-caution">
              {t(
                'Check inactive people. Choose a private training slip or set targets only for people without sign-ins.',
              )}
            </p>
          )}
          <div>
            <button
              type="button"
              onClick={() => go({ view: 'matrices', id: route.matrix?.matrix_id })}
            >
              {t('Review matrix')}
            </button>
          </div>
        </section>
      ) : route.group ? (
        <section className="lean-panel lean-stack">
          <h3>
            {t('2. Check')} {route.group.name} · {route.group.members.length} {t('people')}
          </h3>
          <RosterReview rows={roster} owner={owner} />
          <small>
            {t(
              'The saved group fixes this roster. Later edits leave earlier assignments and evidence intact.',
            )}
          </small>
          {unavailable && (
            <p role="alert" className="lean-caution">
              {t(
                'Check membership. Choose a private training slip or set targets only for people without accounts.',
              )}
            </p>
          )}
          {needsDate && (
            <p role="alert" className="lean-caution">
              {t('Choose the session date for this group.')}
            </p>
          )}
          <button
            type="button"
            onClick={() => go({ view: 'groups', groupId: route.group?.group_id })}
          >
            {t('Review group')}
          </button>
        </section>
      ) : (
        <section className="lean-panel lean-stack">
          <div className="lean-line">
            <h3>{t('2. Pick people')}</h3>
            <button type="button" onClick={() => go({ view: 'people' })}>
              {t('Manage people')}
            </button>
          </div>
          <div className="lean-toolbar">
            <label className="lean-grow">
              {t('Name or ID')}
              <input
                type="search"
                value={search}
                placeholder={t('Also clock number, department or tag')}
                onChange={(e) => find(e.target.value)}
              />
            </label>
            <label>
              {t('Station')}
              <select value={station} onChange={(e) => chooseStation(e.target.value)}>
                <option value="">{t('All stations')}</option>
                {[...new Set(people.map((p) => p.station))].sort().map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
            </label>
            <label>
              {t('Shift')}
              <select value={shift} onChange={(e) => chooseShift(e.target.value)}>
                <option value="">{t('All shifts')}</option>
                {[...new Set(people.map((p) => p.shift))].sort().map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
            </label>
          </div>
          <div className="lean-actions">
            <button
              type="button"
              disabled={!canSelect.length}
              onClick={() =>
                change({
                  employees: [
                    ...new Set([...plan.employees, ...canSelect.map((p) => p.employee_id)]),
                  ],
                })
              }
            >
              <Users size={16} />
              {t('Select all shown (')}
              {canSelect.length})
            </button>
            <button type="button" onClick={() => change({ employees: [] })}>
              {t('Clear all')}
            </button>
            <strong aria-live="polite">
              {plan.employees.length} {t('selected across all filters')}
            </strong>
          </div>
          <div className="skills-choices">
            {visible.map((p) => {
              const checked = plan.employees.includes(p.employee_id);
              return (
                <label key={p.employee_id} className="lean-check">
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={!eligible(p) && !checked}
                    onChange={(e) =>
                      change({
                        employees: e.target.checked
                          ? [...plan.employees, p.employee_id]
                          : plan.employees.filter((id) => id !== p.employee_id),
                      })
                    }
                  />
                  <span>
                    {p.employee} · {p.employee_id}
                    {p.details && <small>{profileDetails(p, t('Clock'))}</small>}
                    <small>
                      {p.station} / {p.shift}
                      {p.version === '0'
                        ? ' ' + t('· Save in People')
                        : p.active_access
                          ? ''
                          : plan.station_pass && !p.account_sid
                            ? ' ' + t('· Station slip')
                            : ' ' + t('· Record only')}
                    </small>
                  </span>
                </label>
              );
            })}
            {!visible.length && (
              <p>{t('No people match. Change the filters or choose Manage people.')}</p>
            )}
          </div>
          {unavailable && (
            <p className="lean-caution">
              {t(
                'Clear unavailable people or choose a private training slip for people without accounts.',
              )}
            </p>
          )}
          {plan.employees.length > 100 && (
            <p className="lean-caution">{t('Choose up to 100 people at a time.')}</p>
          )}
        </section>
      )}
      <div className="lean-actions">
        <button
          type="button"
          className="lean-primary"
          disabled={
            outdated ||
            unavailable ||
            needsDate ||
            !plan.employees.length ||
            plan.employees.length > 100
          }
          onClick={() => void task.run((signal) => training.plan(owner, plan, signal), show)}
        >
          {t('Preview')} {plan.targets_only ? t('targets') : t('assignment')}
        </button>
        <button
          type="button"
          onClick={() => {
            discard();
            go({ view: 'queue' });
          }}
        >
          {t('Cancel')}
        </button>
      </div>
      {preview && (
        <section className="lean-panel lean-stack">
          <h3>
            {t('3. Check')} {preview.targets.length} {t('targets before saving')}
          </h3>
          {plan.station_pass && (
            <p>
              {t('Delivery · Private slips for')} {plan.employees.length}{' '}
              {t('people at the training station.')}
            </p>
          )}
          <p>
            {t(
              'Check every person, level and date below. Old assessments stay in history. A blank deadline clears the old target date.',
            )}
            {plan.planned_on && ' ' + t('Session planned for') + ' ' + plan.planned_on + '.'}
          </p>
          {!!preview.problems.length && (
            <div role="alert" className="lean-caution">
              {preview.problems.map((problem, i) => (
                <p key={i}>{problem}</p>
              ))}
            </div>
          )}
          <DateChanges preview={preview} plan={plan} approved={approved} approve={approve} />
          <SkillsTargets preview={preview} plan={plan} />
          <div className="lean-actions">
            <button type="button" className="lean-primary" disabled={!command} onClick={submit}>
              {plan.targets_only
                ? t('Save') + ' ' + preview.targets.length + ' ' + t('targets')
                : t('Assign to') +
                  ' ' +
                  plan.employees.length +
                  ' ' +
                  (plan.employees.length === 1 ? t('person') : t('people'))}
            </button>
          </div>
        </section>
      )}
      <LeanProblem message={task.error} />
    </fieldset>
  );
}

export function SkillsTargets({ preview, plan }: { preview: SkillsPreview; plan: SkillsPlan }) {
  const t = useUiText();
  return (
    <div className="lean-scroll skills-preview-targets">
      <table className="lean-table" aria-label={t('Targets to save')}>
        <thead>
          <tr>
            <th>{t('Employee')}</th>
            <th>{t('Station / shift')}</th>
            <th>{t('Skill')}</th>
            <th>{t('Last result')}</th>
            <th>{t('Old → new target')}</th>
            <th>{t('Old → new date')}</th>
          </tr>
        </thead>
        <tbody>
          {preview.targets.map(
            ({ target, previous_level, previous_due_on, achieved_level, expires_on }) => (
              <tr key={target.employee_id + '/' + target.skill_id}>
                <th scope="row">
                  {target.employee}
                  <small>{target.employee_id}</small>
                </th>
                <td>
                  {target.station} / {target.shift}
                </td>
                <td>
                  {target.skill}
                  <small>
                    {target.skill_id}
                    {target.procedure_id && ' · ' + target.procedure_id}
                    {target.manual &&
                      ' · ' + target.manual.code + ' · ' + t('Rev') + ' ' + target.manual.revision}
                  </small>
                </td>
                <td>
                  {achieved_level ?? '—'}
                  {expires_on && (
                    <small>
                      {t('Expires')} {expires_on}
                    </small>
                  )}
                  {!plan.targets_only &&
                    achieved_level !== null &&
                    achieved_level > target.level && (
                      <small className="lean-alert">
                        {t('Completing this course will record a lower level.')}
                      </small>
                    )}
                </td>
                <td>
                  {previous_level ?? '—'} → {target.level}
                </td>
                <td>
                  {previous_due_on ?? '—'} → {target.due_on ?? t('None')}
                </td>
              </tr>
            ),
          )}
        </tbody>
      </table>
    </div>
  );
}

export function SkillsAssign(props: AssignProps) {
  const t = useUiText();
  const courses = useLeanData(props.owner, training.courses, {});
  const people = useLeanData(props.owner, training.roster, {});
  if (!courses.data) return <LeanLoading {...courses} />;
  if (!people.data) return <LeanLoading {...people} />;
  const active = courses.data.catalog.filter(
    (c) => !c.archived && (!props.route.skill || c.skill_ids.includes(props.route.skill)),
  );
  const staff = people.data.people.filter((p) => !p.archived);
  if (!active.length || !staff.length)
    return (
      <div className="lean-panel lean-stack">
        <p>
          {!active.length
            ? props.route.skill
              ? formatUi(t('Create a course with skill {skill} to assign it.'), {
                  skill: props.route.skill,
                })
              : t('Create an active course to assign training.')
            : t('Add your team and link the sign-ins first.')}
        </p>
        <div className="lean-actions">
          <button
            type="button"
            className="lean-primary"
            onClick={() => props.go({ view: !active.length ? 'editor' : 'people' })}
          >
            {!active.length ? t('New course') : t('Manage people')}
          </button>
        </div>
      </div>
    );
  return <PlanForm {...props} people={staff} courses={active} today={courses.data.today} />;
}

function Slips({ slips }: { slips: SkillsSlip[] }) {
  return (
    <div className="skills-slips" lang="en">
      {slips.map(({ assignment: a, qr }) => (
        <section key={a.code} data-fit className="skills-slip">
          <div>
            <strong>Companion · Skills</strong>
            <h3>{a.title}</h3>
            <p>
              {a.employee} · {a.employee_id}
            </p>
            <p>
              {a.station} / {a.shift} · {a.due_on ? 'Due ' + a.due_on : 'No due date'}
            </p>
            {a.planned_on && <p>Session · {a.planned_on}</p>}
            <p>
              Sign in with your account. Open Production → Skills → My training. Scan or type the
              code.
            </p>
          </div>
          <div>
            <SkillsQr grid={qr} slip={a.code} />
            <b>TR/{a.code}</b>
          </div>
        </section>
      ))}
    </div>
  );
}

export function SkillsSlips({ owner, go, codes }: TrainingProps & { codes: string[] }) {
  const view = useLeanData(owner, training.slips, { codes });
  if (!view.data) return <LeanLoading {...view} />;
  const { slips } = view.data;
  const station = slips.filter((s) => s.assignment.station_pass);
  const account = slips.filter((s) => !s.assignment.station_pass);
  return (
    <>
      {station.length > 0 && (
        <PassDesk owner={owner} slips={station} back={() => go({ view: 'queue' })} />
      )}
      {account.length > 0 && (
        <AccountSlips
          owner={owner}
          slips={account}
          refresh={view.reload}
          back={station.length ? undefined : () => go({ view: 'queue' })}
        />
      )}
    </>
  );
}

function AccountSlips({
  owner,
  slips,
  refresh,
  back,
}: {
  owner: TrainingProps['owner'];
  slips: SkillsSlip[];
  refresh: () => void;
  back?: () => void;
}) {
  const t = useUiText();
  const codes = slips.map((s) => s.assignment.code);
  const open = slips.map(({ assignment }) => assignment).filter(pending);
  const [recipient, choose] = useState('');
  const [sharing, share] = useState('');
  const selected = open.length === 1 ? open[0] : open.find((a) => a.code === recipient);
  return (
    <>
      <div className="lean-line">
        <h3>
          <Printer size={16} aria-hidden /> {slips.length} {t('training')}{' '}
          {slips.length === 1 ? t('slip') : t('slips')}
        </h3>
        <div className="lean-actions">
          {back && (
            <button type="button" onClick={back}>
              {t('View assignments')}
            </button>
          )}
          <LeanPrint
            owner={owner}
            verify={async (signal) => {
              const fresh = await training.slips(owner, { codes }, signal);
              if (JSON.stringify(fresh.slips) !== JSON.stringify(slips))
                throw new Error(t('Training changed. Refresh the slips before printing.'));
            }}
          >
            <Slips slips={slips} />
          </LeanPrint>
          <button type="button" onClick={refresh}>
            {t('Refresh')}
          </button>
        </div>
      </div>
      {owner.supervise && open.length > 0 && (
        <section className="lean-panel lean-stack tight" aria-label={t('Personal course link')}>
          <p>
            {t(
              'Share one private link with a learner who can sign in to Windows. The printed slips below contain only training codes.',
            )}
          </p>
          <div className="lean-toolbar">
            {open.length === 1 ? (
              <strong>
                {open[0].employee} · {open[0].employee_id} · {open[0].title}
              </strong>
            ) : (
              <label className="lean-grow">
                {t('Link recipient')}
                <select
                  value={selected?.code ?? ''}
                  onChange={(event) => choose(event.target.value)}
                >
                  <option value="">{t('Choose one learner and course')}</option>
                  {open.map((a) => (
                    <option key={a.code} value={a.code}>
                      {a.employee} · {a.employee_id} · {a.title} · {a.course_id} · {t('Revision')}{' '}
                      {a.revision} · TR/{a.code}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <button
              type="button"
              disabled={!selected}
              onClick={() => selected && share(selected.code)}
            >
              {t('Course link')}
            </button>
          </div>
          {selected && selected.code === sharing && (
            <PersonalLink
              key={selected.code}
              owner={owner}
              learner={selected}
              close={() => share('')}
            />
          )}
        </section>
      )}
      <p>
        {t(
          'Print on Letter at 100%. Cut along the dashed edges and give each slip to the named person. A code cannot sign anyone in.',
        )}
      </p>
      <div className="lean-preview">
        <Slips slips={slips} />
      </div>
    </>
  );
}
