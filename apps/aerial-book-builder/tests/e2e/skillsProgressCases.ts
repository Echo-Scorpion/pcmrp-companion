import { expect, test, type Locator, type Page } from '@playwright/test';
import type { SkillsAssignment, SkillsCourse } from '../../src/service/skillsClient';
import { button, home, nav } from './guideMovie';
import { pilotFor } from './pilotFixture';
import { leanGuideHandler } from './leanGuideFixture';

const terms = ['Watch a lead', 'Work in pairs', 'Run this station', 'Teach the team'];
const day = '2026-12-25';
const recorded = day + 'T12:30:00Z';
const base: SkillsAssignment = {
  code: 'ABCD12345678',
  version: '4',
  course_id: 'BAY-4',
  title: 'Measure the clip',
  revision: '1',
  employee_id: '001',
  employee: 'Jules Vale',
  station: 'Bay 4',
  shift: 'Day',
  due_on: null,
  planned_on: null,
  assigned_at: recorded,
  updated_at: recorded,
  done: 2,
  waiting: 0,
  locked: 0,
  total: 2,
  cancelled: false,
  archived: false,
  skill_ids: ['CARD', 'GAUGE'],
};
const assignments: SkillsAssignment[] = [
  base,
  {
    ...base,
    code: '000000000002',
    version: '2',
    employee_id: '0010',
    employee: 'Robin Lake',
    done: 0,
    locked: 1,
  },
  {
    ...base,
    code: '000000000003',
    version: '3',
    employee_id: '002',
    employee: 'Jo Wilson',
    done: 1,
    waiting: 1,
  },
  {
    ...base,
    code: '000000000004',
    version: '2',
    course_id: 'PACK',
    title: 'Pack the clip',
    skill_ids: ['BOX', 'LABEL'],
    done: 1,
  },
  {
    ...base,
    code: '000000000005',
    version: '2',
    course_id: 'PACK',
    title: 'Pack the clip',
    skill_ids: ['BOX', 'LABEL'],
    done: 0,
    cancelled: true,
  },
];
const question = {
  prompt: 'Which face is the reference?',
  choices: ['Outside', 'Inside'],
  correct: 1,
};
const issued: SkillsCourse = {
  course_id: 'BAY-4',
  title: base.title,
  minutes: 47,
  description: 'Find the card and check the clip.',
  levels: terms,
  retries: 0,
  require_signature: true,
  require_photo: false,
  show_failures: true,
  archived: false,
  sections: [
    {
      title: 'Before starting',
      items: [
        {
          skill_id: 'CARD',
          skill: 'Find the job card',
          material: 'Read the card.',
          level: 1,
          check: 'self',
          trainer_check: false,
          questions: [],
          procedure_id: null,
          procedure_revision: null,
          renew_days: null,
        },
      ],
    },
    {
      title: 'At the bench',
      items: [
        {
          skill_id: 'GAUGE',
          skill: 'Measure the gap',
          material: 'Read from the inside face.',
          level: 3,
          check: 'quiz',
          trainer_check: true,
          questions: [question],
          procedure_id: 'INS-10',
          procedure_revision: '3',
          renew_days: 30,
        },
      ],
    },
  ],
};

async function openProgress(
  page: Page,
  policy: { deny?: string; pauseQueue?: Promise<void> } = {},
) {
  await pilotFor(page, ['skills', 'procedures']);
  const guide = leanGuideHandler();
  const saved: SkillsCourse[] = [];
  const opened: string[] = [];
  const scopes: { course_id?: string; employee_id?: string }[] = [];
  await page.exposeFunction('__leanService', (path: string, body: string, command?: string) => {
    const { expected_context: context, ...query } = JSON.parse(body);
    const ok = (data: object) => ({
      status: 200,
      data: { context, contract: 'companion-v1', today: day, ...data },
    });
    if (policy.deny === path) return { status: 403, data: { error: 'forbidden' } };
    if (path === '/lean/skills') return ok({ items: [], next_offset: null });
    if (path === '/lean/skills-mine') return ok({ linked: false, targets: [], assignments: [] });
    if (path === '/lean/skills-roster')
      return ok({
        people: assignments.slice(0, 3).map(({ employee, employee_id, station, shift }) => ({
          employee_id,
          employee,
          station,
          shift,
          version: '1',
          archived: false,
          account_sid: null,
          active_access: false,
        })),
        accounts: [],
      });
    if (path === '/lean/skills-course' && command) {
      saved.push(query.course);
      return ok({ outcome: 'saved', reference: query.course.course_id, revision: '1' });
    }
    if (path === '/lean/skills-courses') {
      const library = [issued, ...saved];
      const selected = library.find((c) => c.course_id === query.course_id);
      return ok({
        catalog: library.map(({ title, course_id, minutes, archived, sections }) => ({
          course_id,
          title,
          minutes,
          archived,
          revision: '1',
          items: sections.length,
          skill_ids: sections.flatMap((s) => s.items.map((i) => i.skill_id)),
          ...(course_id === 'BAY-4'
            ? { assignments: 3, completed: 1, assigned_items: 6, done: 3, waiting: 1 }
            : { assignments: 0, completed: 0, assigned_items: 0, done: 0, waiting: 0 }),
        })),
        selected: selected ? { course: selected, revision: '1' } : null,
        skills: [],
      });
    }
    if (path === '/lean/skills-queue' || path === '/lean/skills-report') {
      scopes.push(query);
      const result = ok({
        assignments: assignments.filter(
          (a) =>
            (!query.course_id || a.course_id === query.course_id) &&
            (!query.employee_id || a.employee_id === query.employee_id),
        ),
        goals: [],
        targets: [],
        history: [],
        activity: [],
      });
      if (policy.pauseQueue && path === '/lean/skills-queue')
        return policy.pauseQueue.then(() => result);
      return result;
    }
    if (path === '/lean/skills-assignment') {
      if (query.code !== base.code || !query.review) throw new Error('Unexpected learner record');
      opened.push(query.code);
      const results = base.skill_ids.map((skill_id) => ({
        skill_id,
        state: 'done',
        attempts: 1,
        remaining: 0,
        completed_on: day,
      }));
      const event = (
        version: string,
        action: string,
        skill_id: string | null,
        extra: object = {},
      ) => ({
        version,
        action,
        skill_id,
        recorded_at: recorded,
        score: null,
        answers: [],
        ...extra,
      });
      const events = [
        event('4', 'approve', 'GAUGE', {
          note: 'Trainer confirmed the 13 mm gap.',
          signature: { name: 'River', ink: [] },
        }),
        event('3', 'pass', 'GAUGE', { answers: [1], score: 1 }),
        event('2', 'pass', 'CARD'),
        event('1', 'assign', null),
      ];
      return ok({
        course: issued,
        assignment: base,
        results,
        events,
        earlier_submissions: [],
        next_offset: null,
        blocked: {},
        own: false,
        qr: [],
      });
    }
    if (path === '/lean/procedure') return guide(path, body, command);
    throw new Error('Unexpected training progress request ' + path);
  });
  await home(page);
  await nav(page, 'Skills').press('Enter');
  return { area: page.locator('.lean-area'), scopes, opened, saved };
}

async function verifyOriginal(area: Locator) {
  await expect(area).toContainText('Find the card and check the clip.');
  await expect(area).toContainText('BAY-4 · Revision 1 · 47 min');
  const menu = area.getByRole('navigation', { name: 'Course items' });
  await expect(menu.locator('h4')).toHaveText(['1. Before starting', '2. At the bench']);
  const item = area.locator('.skills-lesson');
  await expect(item).toContainText('Level 1 · Watch a lead');
  await menu.getByRole('button', { name: /Measure the gap/ }).click();
  await expect(item).toContainText('Level 3 · Run this station');
  await expect(item).toContainText('INS-10 · Revision 3');
  await expect(item).toContainText('Verify clip spacing');
  const history = area
    .locator('section')
    .filter({ has: area.page().getByRole('heading', { name: 'Course history' }) })
    .last();
  for (const text of [
    'Trainer confirmed the 13 mm gap.',
    'Score · 1 of 1',
    'Answer · Inside',
    'Correct choice · Inside',
  ])
    await expect(history).toContainText(text);
}

test('Skills progress · preserve course timing, terms, section order and lesson checks @skills-walkthrough', async ({
  page,
}) => {
  const { area, saved } = await openProgress(page);
  await button(area, 'Courses').click();
  await button(area, 'New course').click();
  const field = (where: Locator, name: string) => where.getByLabel(name, { exact: true });
  const choice = (where: Locator, name: string) =>
    where.getByRole('combobox', { name, exact: true });
  await field(area, 'Course ID').fill('LEARN');
  await field(area, 'Course title').fill('Inspect the assembly');
  await field(area, 'Minutes to finish').fill('47');
  await field(area, 'What will the employee learn?').fill(issued.description);
  await area.getByText('Rename levels 1–4 for this course', { exact: true }).click();
  for (const [i, name] of terms.entries()) await field(area, 'Level ' + (i + 1)).fill(name);
  await button(area, 'Add section').click();
  const section = (n: number) => area.getByRole('group', { name: 'Section ' + n, exact: true });
  const item = (n: number) =>
    area.getByRole('group', { name: 'Training item ' + n + '.1', exact: true });
  for (const [index, part] of issued.sections.entries()) {
    const n = 2 - index;
    const value = part.items[0];
    await field(area, 'Section ' + n + ' name').fill(part.title);
    await field(item(n), 'Skill ID').fill(value.skill_id);
    await field(item(n), 'Skill name').fill(value.skill);
    const levels = choice(item(n), 'Target level');
    await expect(levels.getByRole('option')).toHaveText(
      terms.map((name, i) => i + 1 + ' · ' + name),
    );
    await levels.selectOption(String(value.level));
    await field(item(n), 'What to read or do').fill(value.material);
    await choice(item(n), 'How to check').selectOption(value.check);
  }
  await field(item(1), 'Question 1').fill(question.prompt);
  await field(item(1), 'Choice 1 for question 1').fill(question.choices[0]);
  await field(item(1), 'Choice 2 for question 1').fill(question.choices[1]);
  await field(item(1), 'Correct choice 2 for question 1').check();
  await button(section(2), 'Move section up').click();
  await expect(item(2).getByRole('textbox', { name: 'Question 1', exact: true })).toHaveValue(
    question.prompt,
  );
  await button(area, 'Save course').click();
  await expect(area.getByRole('status').filter({ hasText: 'Inspect the assembly' })).toBeVisible();
  expect(saved).toHaveLength(1);
  expect(saved[0]).toMatchObject({
    minutes: 47,
    description: issued.description,
    levels: terms,
    sections: [
      {
        title: 'Before starting',
        items: [{ skill_id: 'CARD', level: 1, check: 'self', trainer_check: false, questions: [] }],
      },
      {
        title: 'At the bench',
        items: [
          {
            skill_id: 'GAUGE',
            level: 3,
            check: 'quiz',
            trainer_check: true,
            questions: [question],
          },
        ],
      },
    ],
  });
  const course = area
    .locator('section')
    .filter({ has: page.getByRole('heading', { name: 'Inspect the assembly' }) })
    .last();
  await button(course, 'Edit course').click();
  await expect(field(area, 'Minutes to finish')).toHaveValue('47');
  await expect(choice(item(1), 'How to check')).toHaveValue('self');
  await expect(choice(item(2), 'How to check')).toHaveValue('quiz');
  await expect(field(item(2), 'Correct choice 2 for question 1')).toBeChecked();
  await expect(choice(item(2), 'Target level').locator('option:checked')).toHaveText(
    '3 · Run this station',
  );
});

test('Skills progress · trace one assessed revision by person and by course without losing filters @skills-walkthrough', async ({
  page,
}) => {
  const { area, scopes, opened, saved } = await openProgress(page);
  const table = (name: string) => area.getByRole('table', { name, exact: true });
  const byPerson = table('Progress by person');
  const byCourse = table('Progress by course');
  const list = table('Course assignments');
  const search = area.getByLabel('Person, course, skill ID, station or shift');
  const status = area.getByRole('combobox', { name: 'Show', exact: true });
  await button(area, 'Assignments').click();
  await expect(area).toContainText('4 of 8 items complete');
  await button(area, 'By person').click();
  const person = byPerson.getByRole('row').filter({ hasText: 'Jules Vale' });
  await expect(person.getByRole('cell')).toHaveText(['1 / 2', '3 / 4', '1', '0', '0', 'Open']);
  await search.fill('Bay 4');
  await status.selectOption('done');
  await expect(byPerson.locator('tbody tr')).toHaveCount(1);
  await button(person, 'Open assignments for Jules Vale · 001').click();
  await button(list, 'Open').click();
  await verifyOriginal(area);
  await button(area, 'Back').click();
  await expect(search).toHaveValue('Bay 4');
  await expect(status).toHaveValue('done');
  await expect(list.locator('tbody tr')).toHaveCount(1);
  await button(area, 'Back to people').click();
  await expect(person).toContainText('2 / 2');
  await status.selectOption('current');
  await button(area, 'By course').click();
  const course = byCourse.getByRole('row').filter({ hasText: 'Measure the clip' });
  await expect(course.getByRole('cell')).toHaveText(['1 / 3', '3 / 6', '1', '1', '1', 'Open']);
  await button(course, 'Open assignments for Measure the clip · BAY-4').click();
  await expect(list).toContainText('Needs coaching');
  await expect(list).toContainText('Trainer check');
  await expect(list).not.toContainText('Pack the clip');
  await button(list.getByRole('row').filter({ hasText: 'Jules Vale' }), 'Open').click();
  await verifyOriginal(area);
  await button(area, 'Back').click();
  await expect(list.locator('tbody tr')).toHaveCount(3);
  await button(area, 'Back to courses').click();
  await status.selectOption('history');
  await expect(byCourse.locator('tbody tr')).toHaveCount(1);
  await expect(byCourse).toContainText('Pack the clip');
  await expect(byCourse).not.toContainText('Measure the clip');
  await button(area, 'People').click();
  const employees = table('People in Skills');
  const jules = employees.getByRole('row').filter({ hasText: 'Jules Vale' });
  await area.getByLabel('Find a person, station or shift').fill('Jules');
  await button(jules, 'View progress').click();
  await expect(list.locator('tbody tr')).toHaveCount(2);
  await expect(list).not.toContainText('Robin Lake');
  expect(scopes.at(-1)).toMatchObject({ employee_id: '001' });
  await button(area, 'Back').click();
  await expect(area.getByLabel('Find a person, station or shift')).toHaveValue('Jules');
  await button(jules, 'History').click();
  await button(area, 'Course records · 3').click();
  const records = table('Course records');
  await button(
    records.getByRole('row').filter({ hasText: 'Measure the clip' }),
    'View evidence',
  ).click();
  await verifyOriginal(area);
  await button(area, 'Back').click();
  await expect(records).toBeVisible();
  await expect(area.getByLabel('Employee ID', { exact: true })).toHaveValue('001');
  await button(area, 'Courses').click();
  await area.getByLabel('Find a course').fill('Measure');
  await expect(area).toContainText('1 of 3 assignments finished · 3 of 6 items complete');
  await button(area, 'View progress').click();
  await expect(list.locator('tbody tr')).toHaveCount(3);
  expect(scopes.at(-1)).toMatchObject({ course_id: 'BAY-4' });
  await button(list.getByRole('row').filter({ hasText: 'Jules Vale' }), 'Open').click();
  await verifyOriginal(area);
  await button(area, 'Back').click();
  await expect(list.locator('tbody tr')).toHaveCount(3);
  await button(area, 'Back').click();
  await expect(area.getByLabel('Find a course')).toHaveValue('Measure');
  expect(opened).toEqual(Array(4).fill(base.code));
  expect(saved).toHaveLength(0);
});

// Start just before a shortcut, then use actual tab order and keyboard activation.
// A button that responds to a forced click but has tabIndex=-1 must fail this check.
async function nextControl(before: Locator, next: Locator, key: 'Enter' | 'Space') {
  const keyboard = before.page().keyboard;
  await before.focus();
  await keyboard.press('Tab');
  await expect(next).toBeFocused();
  await keyboard.press(key);
}

async function supervise(page: Page, allowed: boolean) {
  await page.evaluate((enabled) => {
    const rollout = window.__pilotSettings!;
    const skills = rollout.settings.find((row) => row.system === 'skills')!;
    skills.supervisors = enabled ? [...skills.members] : [];
    rollout.revision = String(Number(rollout.revision) + 1);
    skills.revision = rollout.revision;
  }, allowed);
  await page.clock.fastForward(31_000);
}

const privateResult = /Jules Vale|BAY-4|ABCD12345678|Inside|13 mm gap|INS-10|Measure the clip/;

test('Skills progress · reach both views by keyboard and clear open evidence on access loss @skills-walkthrough', async ({
  page,
}) => {
  await page.clock.install();
  const { area, opened, scopes } = await openProgress(page);
  const list = area.getByRole('table', { name: 'Course assignments' });
  await button(area, 'People').press('Enter');
  const employee = area.getByRole('row').filter({ hasText: 'Jules Vale' });
  await nextControl(button(employee, 'Assign'), button(employee, 'View progress'), 'Space');
  await expect(list.locator('tbody tr')).toHaveCount(2);
  expect(scopes.at(-1)).toMatchObject({ employee_id: '001' });
  const people = button(area, 'By person');
  await nextControl(button(area, 'Assignment list'), people, 'Enter');
  await expect(people).toHaveAttribute('aria-pressed', 'true');
  await button(area, 'Open assignments for Jules Vale · 001').press('Enter');
  await expect(list).not.toContainText('Robin Lake');
  await button(area, 'Back to people').press('Space');
  await expect(people).toHaveAttribute('aria-pressed', 'true');
  await button(area, 'Back').press('Enter');
  await button(area, 'Courses').press('Space');
  await nextControl(button(area, 'Assign course'), button(area, 'View progress'), 'Enter');
  await expect(list.locator('tbody tr')).toHaveCount(3);
  expect(scopes.at(-1)).toMatchObject({ course_id: 'BAY-4' });
  const courses = button(area, 'By course');
  await nextControl(people, courses, 'Space');
  await expect(courses).toHaveAttribute('aria-pressed', 'true');
  await button(area, 'Open assignments for Measure the clip · BAY-4').press('Enter');
  await button(list.getByRole('row').filter({ hasText: 'Jules Vale' }), 'Open').press('Space');
  const menu = area.getByRole('navigation', { name: 'Course items' });
  await nextControl(
    menu.getByRole('button', { name: /Find the job card/ }),
    menu.getByRole('button', { name: /Measure the gap/ }),
    'Enter',
  );
  await expect(area.locator('.skills-lesson')).toContainText('Verify clip spacing');
  await expect(area).toContainText('Trainer confirmed the 13 mm gap.');
  await expect(area).toContainText('Answer · Inside');
  await supervise(page, false);
  await expect(area.getByRole('heading', { name: 'My training' })).toBeVisible();
  await expect(area).not.toContainText(privateResult);
  await expect(button(area, 'Assignments')).toHaveCount(0);
  await expect(button(area, 'Print slip')).toHaveCount(0);
  await supervise(page, true);
  await expect(button(area, 'Assignments')).toBeVisible();
  await expect(area).not.toContainText(privateResult);
  expect(opened).toEqual([base.code]);
});

test('Skills progress · refusal clears the course group before the next access poll @skills-walkthrough', async ({
  page,
}) => {
  const policy = { deny: '' };
  const { area, scopes } = await openProgress(page, policy);
  await button(area, 'Assignments').click();
  await button(area, 'By course').click();
  const search = area.getByLabel('Person, course, skill ID, station or shift');
  await search.fill('BAY-4');
  await expect(area.getByRole('table', { name: 'Progress by course' })).toContainText(
    'Measure the clip',
  );
  policy.deny = '/lean/skills-queue';
  await button(area, 'Refresh').click();
  await expect(area).toContainText('Access changed. This view has been cleared.');
  await expect(area).not.toContainText(privateResult);
  await expect(area.getByRole('table')).toHaveCount(0);
  policy.deny = '';
  await button(area, 'Recheck access').click();
  await button(area, 'Assignments').click();
  await expect(area.getByRole('table', { name: 'Course assignments' })).toContainText(
    'Pack the clip',
  );
  await expect(search).toHaveValue('');
  expect(scopes.length).toBeGreaterThanOrEqual(2);
});

test('Skills progress · a delayed filtered reply cannot reopen a former supervisor’s rows @skills-walkthrough', async ({
  page,
}) => {
  await page.clock.install();
  let finish!: () => void;
  const pauseQueue = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const { area, scopes } = await openProgress(page, { pauseQueue });
  await page.evaluate(() => {
    const read = window.__leanService!;
    window.__leanService = async (...args) => {
      const reply = await read(...args);
      if (args[0] === '/lean/skills-queue' && reply.status === 200)
        document.documentElement.dataset.oldQueueDelivered = 'true';
      return reply;
    };
  });
  try {
    await button(area, 'Courses').click();
    await button(area, 'View progress').click();
    await expect.poll(() => scopes.at(-1)?.course_id).toBe('BAY-4');
    await supervise(page, false);
    await expect(area.getByRole('heading', { name: 'My training' })).toBeVisible();
  } finally {
    finish();
  }
  await expect(page.locator('html')).toHaveAttribute('data-old-queue-delivered', 'true');
  await page.clock.fastForward(1_000);
  await expect(area.getByRole('heading', { name: 'My training' })).toBeVisible();
  await expect(area).not.toContainText(privateResult);
  await expect(area.getByRole('table', { name: 'Course assignments' })).toHaveCount(0);
});

function sessionReviewFixture(withSubmission = false) {
  const supervisors = ['S-1-5-21-1-2-3-1001', 'S-1-5-21-1-2-3-1040'];
  const oldSession = '2026-12-31';
  const newSession = '2027-01-01';
  const due = '2027-01-04';
  const extension = '2027-01-06';
  const writes: unknown[] = [];
  let current: SkillsAssignment = {
    ...base,
    version: '2',
    done: 0,
    waiting: withSubmission ? 1 : 0,
    planned_on: oldSession,
    due_on: due,
  };
  const unrelated: SkillsAssignment = {
    ...current,
    code: '000000000003',
    employee_id: '002',
    employee: 'Jo Wilson',
    version: '1',
    waiting: 0,
  };

  async function review(tab: Page, sid: string) {
    let reads = 0;
    await tab.addInitScript(
      ({ sid, supervisors }) => {
        window.__serviceContext = { actor_sid: sid };
        window.__personalSettings = { default_menu: 'side', menu_revision: '1' };
        window.__pilotSettings = {
          revision: '1',
          settings: (['skills', 'procedures'] as const).map((system) => ({
            system,
            mode: 'pilot' as const,
            revision: '1',
            members: supervisors,
            supervisors,
            changed_at: '2026-12-25T12:00:00Z',
            changed_by: supervisors[0],
          })),
        };
      },
      { sid, supervisors },
    );
    const guide = leanGuideHandler();
    await tab.exposeFunction('__leanService', (path: string, body: string, command?: string) => {
      const { expected_context: actor, ...query } = JSON.parse(body);
      if (actor.actor_sid !== sid) throw Error('Unexpected supervisor for this page');
      const ok = (data: object) => ({
        status: 200,
        data: { contract: 'companion-v1', context: actor, today: '2026-12-28', ...data },
      });
      if (path === '/lean/procedure') return guide(path, body, command);
      if (path === '/lean/skills') return ok({ items: [], next_offset: null });
      if (path === '/lean/skills-queue')
        return ok({ assignments: withSubmission ? [current, unrelated] : [current] });
      const assignment =
        query.code === current.code
          ? current
          : withSubmission && query.code === unrelated.code
            ? unrelated
            : null;
      if (path === '/lean/skills-assignment' && assignment && query.review) {
        reads++;
        const waiting = assignment.waiting === 1;
        return ok({
          course: issued,
          assignment,
          results: base.skill_ids.map((skill_id) => ({
            skill_id,
            state: 'open',
            attempts: 0,
            remaining: 1,
            score: null,
            feedback: null,
            completed_on: null,
            expires_on: null,
            ...(waiting && skill_id === 'GAUGE'
              ? { state: 'waiting', attempts: 1, remaining: 0, score: 1 }
              : {}),
          })),
          events: waiting
            ? [
                {
                  version: '2',
                  action: 'pass',
                  skill_id: 'GAUGE',
                  recorded_at: recorded,
                  answers: [1],
                  score: 1,
                  signature: { name: base.employee, ink: [] },
                },
              ]
            : [],
          earlier_submissions: [],
          next_offset: null,
          blocked: {},
          own: false,
          qr: [],
        });
      }
      if (path !== '/lean/skills-check' || !command || query.code !== base.code)
        throw Error('Unexpected assignment command or read ' + path);
      writes.push({ sid: actor.actor_sid, ...query });
      const cancel = withSubmission && query.action === 'cancel';
      if (query.expected_version !== current.version || (!cancel && query.action !== 'reschedule'))
        return { status: 409, data: { error: 'stale_lean' } };
      current = {
        ...current,
        version: String(Number(current.version) + 1),
        ...(cancel ? { cancelled: true } : { planned_on: query.planned_on, due_on: query.due_on }),
      };
      return ok({
        outcome: 'recorded',
        revision: current.version,
        reference: 'TR/' + current.code,
      });
    });
    await home(tab);
    await nav(tab, 'Skills').click();
    const area = tab.locator('.lean-area');
    await button(area, 'Assignments').click();
    const table = area.getByRole('table', { name: 'Course assignments' });
    await button(
      table.getByRole('row').filter({ hasText: base.employee }),
      withSubmission ? 'Check work' : 'Open',
    ).click();
    const summary = area.getByText('Change dates or cancel', { exact: true });
    const details = area.locator('details').filter({
      has: tab.getByText('Change dates or cancel', { exact: true }),
    });
    const field = (name: string) => details.getByLabel(name, { exact: true });
    const session = field('Training session (optional)');
    const deadline = field('New due date');
    const reason = details.getByRole('textbox', { name: 'Reason for this change', exact: true });
    const signature = field('Supervisor signature');
    const confirm = details.getByRole('checkbox', {
      name: 'I checked this change for ' + base.employee + '.',
      exact: true,
    });
    const save = button(details, 'Change dates');
    async function openForm() {
      await expect(summary).toBeVisible();
      await expect(details).toHaveJSProperty('open', false);
      await summary.click();
      await expect(session).toBeVisible();
    }
    async function refresh() {
      const before = reads;
      await button(area, 'Refresh').click();
      await expect.poll(() => reads).toBeGreaterThan(before);
      await openForm();
    }
    async function submit() {
      await confirm.check();
      await save.click();
      const saved = area.getByRole('status').filter({ hasText: 'Saved · Change dates' });
      await expect(saved).toHaveText('Saved · Change dates · ' + base.employee);
    }
    await openForm();
    return {
      area,
      details,
      session,
      deadline,
      reason,
      signature,
      confirm,
      save,
      refresh,
      submit,
      openForm,
    };
  }
  return { review, supervisors, oldSession, newSession, due, extension, writes, unrelated };
}

test('Skills progress · a session-only reschedule invalidates the other supervisor draft @unattended', async ({
  page,
  context,
}) => {
  const { review, supervisors, oldSession, newSession, due, extension, writes } =
    sessionReviewFixture();
  const other = await context.newPage();
  try {
    const a = await review(page, supervisors[0]);
    await expect(a.session).toHaveValue(oldSession);
    await a.deadline.fill(extension);
    await a.reason.fill('Extend the deadline only');
    await a.signature.fill('River Lee');
    await a.confirm.check();
    await a.refresh();
    await expect(a.session).toHaveValue(oldSession);
    await expect(a.deadline).toHaveValue(extension);
    await expect(a.reason).toHaveValue('Extend the deadline only');
    await expect(a.signature).toHaveValue('River Lee');
    await expect(a.confirm).not.toBeChecked();
    expect(writes).toEqual([]);

    const b = await review(other, supervisors[1]);
    await expect(b.session).toHaveValue(oldSession);
    await expect(b.deadline).toHaveValue(due);
    await expect(b.signature).toHaveValue('');
    await b.session.fill(newSession);
    await b.reason.fill('Move the session only');
    await b.signature.fill('Sam Reed');
    await b.submit();
    expect(writes).toEqual([
      {
        sid: supervisors[1],
        code: base.code,
        expected_version: '2',
        action: 'reschedule',
        planned_on: newSession,
        due_on: due,
        note: 'Move the session only',
        signature: { name: 'Sam Reed', ink: [] },
      },
    ]);

    await a.refresh();
    await expect(a.area).toContainText('Session ' + newSession + ' · Due ' + due);
    await expect(a.session).toHaveValue(newSession);
    await expect(a.deadline).toHaveValue(due);
    await expect(a.reason).toHaveValue('');
    await expect(
      a.area.getByText(
        'This assignment changed. Check the new dates and sign again if you still want to make a change.',
        { exact: true },
      ),
    ).toBeVisible();
    await expect(a.signature).toHaveValue('');
    await expect(a.confirm).not.toBeChecked();
    await a.deadline.fill(extension);
    await a.reason.fill('Extend the deadline after the move');
    await a.confirm.check();
    await expect(a.save).toBeDisabled();
    expect(writes).toHaveLength(1);
    await a.signature.fill('River Lee');
    await expect(a.confirm).not.toBeChecked();
    await a.submit();
    expect(writes).toHaveLength(2);
    expect(writes[1]).toEqual({
      sid: supervisors[0],
      code: base.code,
      expected_version: '3',
      action: 'reschedule',
      planned_on: newSession,
      due_on: extension,
      note: 'Extend the deadline after the move',
      signature: { name: 'River Lee', ink: [] },
    });
    await expect(a.area).toContainText('Session ' + newSession + ' · Due ' + extension);
  } finally {
    await other.close();
  }
});

test('Skills progress · a moved session requires a fresh trainer signature and cancellation retires only its draft @unattended', async ({
  page,
  context,
}) => {
  const { review, supervisors, oldSession, newSession, due, writes, unrelated } =
    sessionReviewFixture(true);
  const other = await context.newPage();
  try {
    // My account reads the workstation status when the window first loads.
    await page.addInitScript(() => {
      window.__employeeAccountFixture = ({ action }) => {
        if (action !== 'status') throw Error('Unexpected account action in Skills fixture');
        return { status: 'windows' };
      };
    });
    const a = await review(page, supervisors[0]);
    const b = await review(other, supervisors[1]);
    const lesson = a.area.locator('.skills-lesson');
    const note = lesson.getByRole('textbox', {
      name: 'What you saw or what to practice',
      exact: true,
    });
    const signature = lesson.getByLabel('Supervisor signature', { exact: true });
    const confirmed = lesson.getByRole('checkbox', { name: /I checked Jules Vale at level 3/ });
    const approve = button(lesson, 'Approve and record level');

    async function switchLearner(employee: string) {
      await button(a.area, 'Back').click();
      const table = a.area.getByRole('table', { name: 'Course assignments' });
      const action = employee === base.employee ? 'Check work' : 'Open';
      await button(table.getByRole('row').filter({ hasText: employee }), action).click();
      await a.openForm();
    }

    async function checkDrafts(count: 1 | 2) {
      await nav(page, 'Settings').click();
      await button(page, 'My account').click();
      const summary = page.getByRole('region', { name: 'This session' });
      const drafts = summary.getByRole('region', { name: 'Unsaved here' });
      const row = drafts.getByRole('listitem').filter({ hasText: 'Skills' });
      await expect(row.locator('span')).toHaveText(count === 2 ? 'Skills × 2' : 'Skills');
      await button(row, 'Return to skills').click();
      await expect(summary).toBeHidden();
    }

    // Keep an unrelated draft in the same authorized Skills workspace.
    const reason = 'Keep the other learner on the morning shift';
    await switchLearner(unrelated.employee);
    await a.reason.fill(reason);
    await switchLearner(base.employee);
    await expect(a.reason).toHaveValue('');
    await expect(a.session).toHaveValue(oldSession);
    await expect(lesson).toContainText('Answer · Inside');
    await note.fill('Saw the inside face on the original shift');
    await signature.fill('River Lee');
    await confirmed.check();
    await expect(approve).toBeEnabled();
    expect(writes).toEqual([]);

    await b.session.fill(newSession);
    await b.reason.fill('Move the session only');
    await b.signature.fill('Sam Reed');
    await b.submit();
    expect(writes).toEqual([
      {
        sid: supervisors[1],
        code: base.code,
        expected_version: '2',
        action: 'reschedule',
        planned_on: newSession,
        due_on: due,
        note: 'Move the session only',
        signature: { name: 'Sam Reed', ink: [] },
      },
    ]);

    await a.refresh();
    await expect(a.session).toHaveValue(newSession);
    await expect(a.deadline).toHaveValue(due);
    await expect(lesson).toContainText('Answer · Inside');
    await expect(confirmed).not.toBeChecked();
    // Continue to the cancellation assertions even if the old signature was restored.
    await expect.soft(signature).toHaveValue('');
    await expect.soft(note).toHaveValue('');
    await note.fill('Checked the sample after the session moved');
    await confirmed.check();
    await expect.soft(approve).toBeDisabled();
    await signature.fill('River J Lee');
    await expect(confirmed).not.toBeChecked();
    await confirmed.check();
    await expect(approve).toBeEnabled();
    await checkDrafts(2);
    await expect(note).toHaveValue('Checked the sample after the session moved');
    expect(writes).toHaveLength(1);

    await b.openForm();
    await b.details.getByLabel('Change this assignment').selectOption('cancel');
    await b.reason.fill('The station closed');
    await b.signature.fill('Sam Reed');
    await b.confirm.check();
    await button(b.details, 'Cancel assignment').click();
    await expect(button(b.area, 'Assign again')).toBeVisible();
    await button(a.area, 'Refresh').click();
    await expect(button(a.area, 'Assign again')).toBeVisible();
    await expect(approve).toHaveCount(0);
    await expect(signature).toHaveCount(0);
    await checkDrafts(1);
    await expect(button(a.area, 'Assign again')).toBeVisible();
    await switchLearner(unrelated.employee);
    await expect(a.reason).toHaveValue(reason);
    await checkDrafts(1);
    await a.openForm();
    await expect(a.reason).toHaveValue(reason);
    expect(writes).toHaveLength(2);
    expect(writes[1]).toEqual({
      sid: supervisors[1],
      code: base.code,
      expected_version: '3',
      action: 'cancel',
      note: 'The station closed',
      signature: { name: 'Sam Reed', ink: [] },
    });
  } finally {
    await other.close();
  }
});
