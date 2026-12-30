import { expect, type Page } from '@playwright/test';
import { isDeepStrictEqual } from 'node:util';
import type {
  Assessment,
  ServiceContext,
  SkillCoverage,
  SkillTarget,
  TrainingEvent,
} from '../../src/service/generated/types.gen';
import type {
  SkillsAssignment,
  SkillsCourse,
  SkillsDecision,
  SkillsEvent,
  SkillsGoal,
  SkillsGoalSave,
  SkillsPlan,
  SkillsPreview,
  SkillsProfile,
  SkillsResult,
  SkillsSubmission,
} from '../../src/service/skillsClient';
import { slipGrids } from './trainingCourseSlips';

const today = '2027-04-05';
const staff = {
  supervisor: { sid: 'S-1-5-21-1-2-3-1040', name: 'Sam Reed' },
  learner: { sid: 'S-1-5-21-1-2-3-1041', name: 'Ari Chen' },
};
type Role = keyof typeof staff;
const skill = { skill_id: 'PAIR', skill: 'Match kit labels' };

function profile(
  employee_id: string,
  employee: string,
  account_sid: string | null,
  station = 'Kitting',
  shift = 'Day',
): SkillsProfile {
  return {
    employee_id,
    employee,
    account_sid,
    active_access: !!account_sid,
    version: '1',
    archived: false,
    station,
    shift,
  };
}
const ari = profile('00041', staff.learner.name, staff.learner.sid);
const bo = profile('00042', 'Bo Diaz', 'S-1-5-21-1-2-3-1042');
const nia = profile('00043', 'Nia Bell', null);
const people = [
  ari,
  bo,
  profile('00044', 'Kit Lane', 'S-1-5-21-1-2-3-1044', 'Kitting', 'Night'),
  profile('00045', 'Luz Ford', 'S-1-5-21-1-2-3-1045', 'Shipping'),
  nia,
];
const accounts = people.flatMap((p) =>
  p.account_sid ? [{ sid: p.account_sid, name: p.employee }] : [],
);
accounts.push(staff.supervisor);

function targetFor(person: SkillsProfile, level: number, due_on: string | null): SkillTarget {
  const { employee_id, employee, station, shift } = person;
  return {
    employee_id,
    employee,
    station,
    shift,
    ...skill,
    level,
    due_on,
    archived: false,
    procedure_id: null,
  };
}

type RecordEntry = { assignment: SkillsAssignment; result: SkillsResult; events: SkillsEvent[] };

// One practice shift, one skill. Every view reads the targets and attempts
// saved by the preceding form. Switching actors must not reset those records.
function trainingCase() {
  const writes: string[] = [];
  const history: TrainingEvent[] = [];
  const records: RecordEntry[] = [];
  let course: SkillsCourse | undefined;
  let goal: SkillsGoal | undefined;
  let prepared: { request: SkillsPlan; plan: SkillsPreview } | undefined;
  const stamp = () =>
    new Date(Date.parse(today + 'T14:00:00Z') + writes.length * 180000).toISOString();

  function saveTarget(target: SkillTarget, assessment: Assessment | null, at = stamp()) {
    const prior = history.find((h) => h.target.employee_id === target.employee_id);
    history.unshift({
      target,
      assessment,
      version: String(Number(prior?.version ?? 0) + 1),
      recorded_at: at,
      recorded_by: staff.supervisor.sid,
      recorded_by_name: staff.supervisor.name,
    });
  }
  // Nia has a current observation with no linked sign-in. Ari's last
  // assessment meets a lower personal target at the same station.
  for (const [person, level, date, evidence] of [
    [nia, 3, '2027-03-12', 'Matched both labels without prompting.'],
    [ari, 2, '2027-03-26', 'Compared the last two digits with help.'],
  ] as const) {
    const target = targetFor(person, level, null);
    saveTarget(target, null, date + 'T13:00:00Z');
    saveTarget(
      target,
      { level, kind: 'observed', assessed_on: date, evidence },
      date + 'T14:00:00Z',
    );
  }

  function coverage(): SkillCoverage[] {
    return people.flatMap(({ employee_id }) => {
      const entries = history.filter((h) => h.target.employee_id === employee_id);
      if (!entries.length) return [];
      const { target, version } = entries[0];
      const last = entries.find((h) => h.assessment)?.assessment;
      const open = records.find(
        (r) => r.assignment.employee_id === employee_id && !r.assignment.done,
      );
      const gaps: SkillCoverage['gaps'] = !last
        ? ['unassessed']
        : last.level < target.level
          ? ['below_target']
          : [];
      return [
        {
          target,
          version,
          gaps,
          level: last?.level ?? null,
          assessed_on: last?.assessed_on ?? null,
          expires_on: last?.expires_on ?? null,
          planned_on: open?.assignment.planned_on ?? null,
          assessed_revision: null,
          current_revision: null,
          reverify_since: null,
          reverify_on: null,
        },
      ];
    });
  }

  function submitEvent(
    row: RecordEntry,
    actor: (typeof staff)[Role],
    action: SkillsEvent['action'],
    fields: Partial<SkillsEvent>,
  ) {
    const { assignment, events, result } = row;
    assignment.version = String(events.length + 1);
    assignment.updated_at = stamp();
    assignment.done = Number(result.state === 'done');
    assignment.waiting = Number(result.state === 'waiting');
    assignment.locked = Number(result.state === 'locked');
    events.unshift({
      version: assignment.version,
      action,
      skill_id: action === 'assign' ? null : result.skill_id,
      recorded_at: assignment.updated_at,
      recorded_by: actor.sid,
      recorded_by_name: actor.name,
      signature: null,
      photo: null,
      answers: [],
      score: null,
      note: null,
      planned_on: null,
      due_on: null,
      ...fields,
    });
  }

  function assign(course: SkillsCourse, plan: SkillsPreview, planned_on: string | null) {
    const codes: string[] = [];
    for (const { target } of plan.targets) {
      const { employee_id, employee, station, shift, due_on } = target;
      const code = Object.keys(slipGrids)[records.length];
      saveTarget(target, null);
      const row: RecordEntry = {
        assignment: {
          employee_id,
          employee,
          station,
          shift,
          code,
          course_id: course.course_id,
          title: course.title,
          due_on: due_on ?? null,
          planned_on,
          assigned_at: stamp(),
          updated_at: stamp(),
          archived: false,
          version: '1',
          revision: '1',
          skill_ids: [target.skill_id],
          total: 1,
          done: 0,
          waiting: 0,
          locked: 0,
          cancelled: false,
        },
        result: {
          skill_id: target.skill_id,
          state: 'open',
          attempts: 0,
          remaining: course.retries + 1,
          score: null,
          feedback: null,
          completed_on: null,
          expires_on: null,
        },
        events: [],
      };
      submitEvent(row, staff.supervisor, 'assign', { due_on: row.assignment.due_on, planned_on });
      records.push(row);
      codes.push(code);
    }
    return codes;
  }

  function handle(path: string, raw: string, commandId?: string) {
    const { expected_context: context, ...input } = JSON.parse(raw) as {
      expected_context: ServiceContext;
      [key: string]: unknown;
    };
    const actor = Object.values(staff).find((p) => p.sid === context.actor_sid);
    const forbidden = { status: 403, data: { error: 'forbidden' } };
    const stale = { status: 409, data: { error: 'stale_lean' } };
    const reply = (data: object) => ({
      status: 200,
      data: structuredClone({ contract: 'companion-v1', context, ...data }),
    });
    const receipt = (reference: string, revision = '1', outcome = 'saved') =>
      reply({ outcome, revision, reference });
    const review = actor === staff.supervisor;
    if (
      !actor ||
      (!review &&
        !['/lean/skills-mine', '/lean/skills-assignment', '/lean/skills-submit'].includes(path))
    )
      return forbidden;
    if (commandId) writes.push(actor.name + ' ' + path);
    const write = [
      '/lean/skills-goal',
      '/lean/skills-course',
      '/lean/skills-assign',
      '/lean/skills-submit',
      '/lean/skills-check',
    ].includes(path);
    if (write !== !!commandId) return stale;
    const items = coverage();
    const assignments = records
      .map((r) => r.assignment)
      .sort((a, b) => b.assigned_at.localeCompare(a.assigned_at) || a.code.localeCompare(b.code));
    switch (path) {
      case '/lean/skills':
        return reply({ today, items, next_offset: null });
      case '/lean/skills-report':
        return reply({
          today,
          targets: items,
          history,
          goals: goal ? [goal] : [],
          assignments,
          activity: records.flatMap(({ events, assignment }) =>
            events.map(({ answers, signature, ...e }) => ({
              ...e,
              code: assignment.code,
              employee_id: assignment.employee_id,
              signed_name: signature?.name ?? null,
              has_photo: false,
              has_ink: false,
              questions: answers.length,
            })),
          ),
        });
      case '/lean/skills-goal': {
        const { level, minimum, expected_version, station, shift, skill_id } =
          input as SkillsGoalSave;
        if (
          goal ||
          expected_version !== '0' ||
          station !== 'Kitting' ||
          shift !== 'Day' ||
          skill_id !== skill.skill_id ||
          level !== 3 ||
          minimum !== 2
        )
          return stale;
        goal = { station, shift, ...skill, minimum, level, revision: '1' };
        return receipt([station, shift, skill_id].join(' / '));
      }
      case '/lean/skills-roster':
        return reply({ people, accounts });
      case '/lean/skills-courses':
        return reply({
          today,
          selected: null,
          skills: [history[0].target],
          catalog: course
            ? [
                {
                  course_id: course.course_id,
                  title: course.title,
                  minutes: course.minutes,
                  archived: false,
                  items: 1,
                  revision: '1',
                  skill_ids: [skill.skill_id],
                  assignments: assignments.length,
                  assigned_items: assignments.length,
                  waiting: assignments.filter((a) => a.waiting).length,
                  done: assignments.filter((a) => a.done).length,
                  completed: assignments.filter((a) => a.done).length,
                },
              ]
            : [],
        });
      case '/lean/skills-course': {
        const draft = input.course as SkillsCourse;
        const first = draft.sections[0].items[0];
        if (
          course ||
          input.expected_version !== '0' ||
          draft.course_id !== 'KIT-7' ||
          draft.archived ||
          draft.retries !== 0 ||
          !draft.require_signature ||
          draft.require_photo ||
          draft.sections.length !== 1 ||
          draft.sections[0].items.length !== 1 ||
          first.skill_id !== skill.skill_id ||
          first.skill !== skill.skill ||
          first.level !== 3 ||
          first.procedure_id ||
          first.renew_days !== 30 ||
          first.check !== 'quiz' ||
          !first.trainer_check ||
          first.questions.length !== 1 ||
          first.questions[0].choices[first.questions[0].correct ?? -1] !== 'Bag 0412'
        )
          return stale;
        course = draft;
        return receipt(course.course_id);
      }
      case '/lean/skills-plan': {
        const request = input as unknown as SkillsPlan;
        if (
          !course ||
          request.course_id !== course.course_id ||
          request.revision !== '1' ||
          request.targets_only
        )
          return stale;
        const renewal = records.length === 2;
        if (
          renewal
            ? !records[0].assignment.done ||
              request.employees.join(',') !== '00041' ||
              request.due_on !== '2027-04-30' ||
              request.planned_on !== '2027-04-28'
            : records.length !== 0 ||
              request.employees.join(',') !== '00041,00042' ||
              request.due_on !== '2027-04-09' ||
              request.planned_on !== today
        )
          return stale;
        const level = course.sections[0].items[0].level;
        const targets = request.employees.map((id) => {
          const person = people.find((p) => p.employee_id === id)!;
          const prior = items.find((r) => r.target.employee_id === id);
          return {
            target: targetFor(person, level, request.due_on),
            previous_level: prior?.target.level ?? null,
            previous_due_on: prior?.target.due_on ?? null,
            achieved_level: prior?.level ?? null,
            expires_on: prior?.expires_on ?? null,
            version: prior?.version ?? '0',
          };
        });
        const plan = { today, targets, problems: [], preview: (renewal ? 'b' : 'a').repeat(64) };
        prepared = { request, plan };
        return reply(plan);
      }
      case '/lean/skills-assign': {
        const { preview, ...request } = input;
        if (
          !course ||
          !prepared ||
          preview !== prepared.plan.preview ||
          !isDeepStrictEqual(request, prepared.request)
        )
          return stale;
        const codes = assign(course, prepared.plan, prepared.request.planned_on ?? null);
        prepared = undefined;
        return receipt(codes.join(','));
      }
      case '/lean/skills-slips': {
        const codes = input.codes as string[];
        const slips = codes.map((code) => ({
          assignment: assignments.find((a) => a.code === code),
          qr: slipGrids[code],
        }));
        return slips.some((s) => !s.assignment || !s.qr) ? stale : reply({ slips });
      }
      case '/lean/skills-queue':
        return reply({ today, assignments });
      case '/lean/skills-mine':
        if (review) return forbidden;
        return reply({
          today,
          linked: true,
          assignments: assignments.filter((a) => a.employee_id === ari.employee_id),
          targets: items.filter((r) => r.target.employee_id === ari.employee_id),
        });
    }

    const row = records.find((r) => r.assignment.code === input.code);
    if (!course || !row || row.assignment.employee_id !== ari.employee_id) return stale;
    const { assignment, result, events } = row;
    const item = course.sections[0].items[0];
    if (path === '/lean/skills-assignment') {
      if (input.review !== review) return forbidden;
      const edition = structuredClone(course);
      if (!review)
        for (const question of edition.sections[0].items[0].questions) delete question.correct;
      return reply({
        today,
        assignment,
        course: edition,
        results: [result],
        earlier_submissions: [],
        next_offset: null,
        blocked: {},
        own: !review,
        qr: slipGrids[assignment.code],
        events: review
          ? events
          : events.map((e) => ({
              ...e,
              recorded_by: null,
              recorded_by_name: null,
              signature: null,
            })),
      });
    }
    const work = input as unknown as SkillsSubmission | SkillsDecision;
    if (
      work.expected_version !== assignment.version ||
      work.skill_id !== item.skill_id ||
      work.signature?.name !== actor.name
    )
      return stale;
    if (path === '/lean/skills-submit' && 'answers' in work) {
      if (
        review ||
        !work.confirmed ||
        result.state !== 'open' ||
        !result.remaining ||
        work.answers.length !== 1 ||
        !item.questions[0].choices[work.answers[0]]
      )
        return stale;
      const pass = work.answers[0] === item.questions[0].correct;
      result.score = Number(pass);
      result.attempts++;
      result.remaining--;
      result.feedback = null;
      result.state = pass ? 'waiting' : 'locked';
      submitEvent(row, actor, pass ? 'pass' : 'fail', {
        answers: work.answers,
        score: result.score,
        note: work.note,
        signature: work.signature,
      });
    } else if (path === '/lean/skills-check' && 'action' in work) {
      if (!review || !work.note.trim()) return forbidden;
      if (work.action === 'retry' && result.state === 'locked') {
        result.state = 'open';
        result.remaining = 1;
        result.feedback = work.note;
      } else if (work.action === 'approve' && result.state === 'waiting') {
        const target = items.find((r) => r.target.employee_id === assignment.employee_id)!.target;
        result.state = 'done';
        result.completed_on = today;
        const end = new Date(today + 'T00:00:00Z');
        end.setUTCDate(end.getUTCDate() + item.renew_days!);
        result.expires_on = end.toISOString().slice(0, 10);
        saveTarget(target, {
          level: item.level,
          assessed_on: today,
          expires_on: result.expires_on,
          kind: 'course',
          trainer: work.signature.name,
          evidence:
            course.title +
            ' · ' +
            course.course_id +
            ' v1 · TR/' +
            assignment.code +
            ' · Quiz 1/1 · Supervisor approved',
        });
      } else return stale;
      submitEvent(row, actor, work.action, { note: work.note, signature: work.signature });
    } else return { status: 404, data: { error: 'unknown_route' } };
    return receipt(
      'TR/' + assignment.code,
      assignment.version,
      result.state === 'done' ? 'assessed' : 'recorded',
    );
  }
  return { handle, writes };
}

export async function trainingPractice(page: Page) {
  const { handle, writes } = trainingCase();
  await page.clock.setFixedTime(new Date(today + 'T14:00:00Z'));
  await page.exposeFunction('__leanService', handle);
  await page.addInitScript(
    ({ staff, accounts }) => {
      document.addEventListener(
        'readystatechange',
        () => {
          const role = new URL(location.href).searchParams.get('training');
          const actor = role === 'supervisor' ? staff.supervisor : staff.learner;
          window.__inventoryScenario.role = 'Operator';
          window.__serviceContext = { actor_sid: actor.sid };
          window.__pilotSettings = {
            revision: '1',
            settings: [
              {
                system: 'skills',
                mode: 'pilot',
                revision: '1',
                members: accounts.map((a) => a.sid),
                supervisors: [staff.supervisor.sid],
                changed_at: '2027-04-05T13:00:00Z',
                changed_by: staff.supervisor.sid,
              },
            ],
          };
        },
        { once: true },
      );
    },
    { staff, accounts },
  );
  async function signIn(role: Role) {
    await page.goto('/?training=' + role);
    await expect(page.getByRole('status')).toHaveText('Connected');
    await expect(page.getByRole('navigation', { name: 'Workflows' })).toHaveAttribute(
      'data-navigation',
      'side',
    );
    expect(await page.evaluate(() => window.__serviceContext?.actor_sid)).toBe(staff[role].sid);
  }
  return { signIn, writes };
}
