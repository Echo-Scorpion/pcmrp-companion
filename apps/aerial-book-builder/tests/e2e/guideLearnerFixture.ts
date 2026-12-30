import type { ServiceContext, SkillCoverage } from '../../src/service/generated/types.gen';
import type {
  SkillsAssignment,
  SkillsCourse,
  SkillsDetail,
  SkillsEvent,
  SkillsItem,
  SkillsResult,
  SkillsSubmission,
} from '../../src/service/skillsClient';
import { slipGrids } from './trainingCourseSlips';

export const today = '2027-04-05';
const due = '2027-04-09';
const code = '0041A1B2C303';
export const sid = 'S-1-5-21-1-2-3-1041';
const employee = { employee_id: '00041', employee: 'Ari Chen', station: 'Kitting', shift: 'Day' };
const base = { procedure_id: null, procedure_revision: null };
const tray: SkillsItem = {
  ...base,
  skill_id: 'TRAY',
  skill: 'Prepare the tray',
  material:
    'Put one practice card in the empty tray. Keep both bags beside it with their labels facing up.',
  check: 'self',
  trainer_check: false,
  questions: [],
  level: 1,
  renew_days: null,
};
const labels: SkillsItem = {
  ...base,
  skill_id: 'PAIR',
  skill: 'Match kit labels',
  material:
    'Read all four digits on the card. Put the matching bag in the tray. Leave the other bag outside and tell your trainer.',
  level: 3,
  renew_days: 30,
  check: 'quiz',
  trainer_check: true,
  questions: [
    {
      prompt: 'The card reads 0412. Which bag belongs in the tray?',
      choices: ['Bag 0421', 'Bag 0412'],
    },
    {
      prompt: 'What do you do with the other bag?',
      choices: ['Keep it outside and tell my trainer', 'Add it as a spare'],
    },
  ],
};
const course: SkillsCourse = {
  course_id: 'KIT-8',
  title: 'Prepare a practice kit',
  minutes: 15,
  description: 'Set up one tray and show your trainer how you match the bag to its card.',
  levels: ['Observing', 'Assisted', 'Independent', 'Trainer'],
  retries: 0,
  require_signature: true,
  require_photo: false,
  show_failures: true,
  archived: false,
  sections: [
    { title: 'Set up', items: [tray] },
    { title: 'Check the labels', items: [labels] },
  ],
};

export const example = {
  code: 'TR/' + code,
  name: employee.employee,
  course: course.title,
  tray: tray.material,
  labels: labels.material,
  setup: 'One card in the tray. Both bags are beside it with their labels up.',
  question: 'I checked the first two digits. How do I catch a swap at the end?',
  coaching: 'Point to each digit from left to right. Read the last two aloud before picking a bag.',
  retry: 'I read zero, four, one, two. The bag ending in 21 stays outside the tray.',
  observed: 'Ari matched a fresh card without help and pointed out the extra bag.',
};

// Model only the employee's three actual endpoints. An off-screen trainer can
// respond to an existing attempt. The learner never receives the answer key.
export function learnerCase() {
  const items = [tray, labels];
  const results: SkillsResult[] = items.map(({ skill_id }) => ({
    skill_id,
    state: 'open',
    attempts: 0,
    remaining: 1,
    score: null,
    feedback: null,
    completed_on: null,
    expires_on: null,
  }));
  const submissions: SkillsSubmission[] = [];
  const events: SkillsEvent[] = [];
  const denied: string[] = [];
  function record(
    action: SkillsEvent['action'],
    item?: SkillsResult,
    note: string | null = null,
    answers: number[] = [],
  ) {
    events.unshift({
      action,
      version: String(events.length + 1),
      recorded_at: new Date(
        Date.parse(today + 'T14:00:00Z') + events.length * 180000,
      ).toISOString(),
      skill_id: item?.skill_id ?? null,
      due_on: action === 'assign' ? due : null,
      planned_on: action === 'assign' ? today : null,
      score: answers.length ? item!.score : null,
      answers,
      note,
      signature: null,
      photo: null,
      recorded_by: null,
      recorded_by_name: null,
    });
  }
  record('assign');
  function assignment(): SkillsAssignment {
    return {
      ...employee,
      code,
      title: course.title,
      course_id: course.course_id,
      revision: '1',
      version: events[0].version,
      assigned_at: events[events.length - 1].recorded_at,
      updated_at: events[0].recorded_at,
      planned_on: today,
      due_on: due,
      cancelled: false,
      archived: false,
      total: results.length,
      skill_ids: results.map((result) => result.skill_id),
      done: results.filter((r) => r.state === 'done').length,
      waiting: results.filter((r) => r.state === 'waiting').length,
      locked: results.filter((r) => r.state === 'locked').length,
    };
  }
  function targets(): SkillCoverage[] {
    return items.map(({ skill_id, skill, level }, index) => {
      const r = results[index];
      const done = r.state === 'done';
      return {
        target: {
          ...employee,
          skill_id,
          skill,
          level,
          archived: false,
          procedure_id: null,
          due_on: due,
        },
        level: done ? level : null,
        version: done ? '2' : '1',
        gaps: done ? [] : ['unassessed'],
        assessed_on: r.completed_on,
        expires_on: r.expires_on,
        assessed_revision: null,
        current_revision: null,
        reverify_since: null,
        reverify_on: null,
        planned_on: done ? null : today,
      };
    });
  }
  function handle(path: string, raw: string, commandId?: string) {
    const { expected_context: context, ...input } = JSON.parse(raw) as {
      expected_context: ServiceContext;
      [key: string]: unknown;
    };
    const reply = <T extends object>(data: T) => ({
      status: 200,
      data: structuredClone({ contract: 'companion-v1', context, ...data }),
    });
    const refuse = () => {
      denied.push(path);
      return { status: 403, data: { error: 'forbidden' } };
    };
    if (context.actor_sid !== sid) return refuse();
    if (!commandId && path === '/lean/skills-mine')
      return reply({ today, linked: true, assignments: [assignment()], targets: targets() });
    if (input.code !== code) return refuse();
    if (!commandId && path === '/lean/skills-assignment' && input.review === false)
      return reply({
        today,
        assignment: assignment(),
        course,
        events,
        results,
        own: true,
        next_offset: null,
        earlier_submissions: [],
        blocked: {},
        qr: slipGrids[code],
      } satisfies SkillsDetail);
    if (path !== '/lean/skills-submit' || !commandId) return refuse();
    const work = input as unknown as SkillsSubmission;
    const result = results.find((r) => r.skill_id === work.skill_id);
    const key = work.skill_id === labels.skill_id ? [1, 0] : [];
    if (
      !result ||
      result.state !== 'open' ||
      !result.remaining ||
      work.expected_version !== events[0].version ||
      work.signature?.name !== employee.employee ||
      !work.confirmed ||
      work.photo ||
      work.answers.length !== key.length ||
      work.answers.some((answer) => answer !== 0 && answer !== 1)
    )
      return { status: 409, data: { error: 'stale_lean' } };
    submissions.push(work);
    const score = work.answers.filter((choice, i) => choice === key[i]).length;
    result.score = key.length ? score : null;
    result.feedback = null;
    result.attempts++;
    result.remaining--;
    const passed = score === key.length;
    result.state = !passed ? 'locked' : key.length ? 'waiting' : 'done';
    if (result.state === 'done') result.completed_on = today;
    record(passed ? 'pass' : 'fail', result, work.note, work.answers);
    return reply({
      outcome: result.state === 'done' ? 'assessed' : 'recorded',
      revision: events[0].version,
      reference: example.code,
    });
  }
  function coach() {
    const result = results[1];
    if (result.state !== 'locked' || result.score !== 1)
      throw new Error('Expected a missed question');
    result.state = 'open';
    result.remaining = 1;
    result.feedback = example.coaching;
    record('retry', result, example.coaching);
  }
  function approve() {
    const result = results[1];
    if (result.state !== 'waiting' || result.score !== 2)
      throw new Error('Expected a pass awaiting review');
    result.state = 'done';
    result.completed_on = today;
    result.expires_on = '2027-05-05';
    record('approve', result, example.observed);
  }
  return { handle, submissions, denied, coach, approve };
}
