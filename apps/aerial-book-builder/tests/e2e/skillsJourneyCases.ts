import { expect, test, type Locator, type Page } from '@playwright/test';
import type { ExcelWorkbook } from '../../src/service/excelWorkbook';
import type { SkillsCourse } from '../../src/service/skillsClient';
import type {
  ProcedureResponse,
  SkillsMatricesQuery,
  SkillsMatrixDefinition,
  SkillCoverage,
} from '../../src/service/generated/types.gen';
import { pilotFor } from './pilotFixture';
import { button, nav } from './guideMovie';
import { attachPracticeDiagram, leanGuideHandler } from './leanGuideFixture';
import { skillsSignedFixture } from './skillsSignedFixture';

const field = (area: Locator, name: string) => area.getByLabel(name, { exact: true });
const textbox = (area: Locator, name: string) => area.getByRole('textbox', { name, exact: true });
const radio = (area: Locator, name: string) => area.getByRole('radio', { name, exact: true });
const select = (area: Locator, name: string) => area.getByRole('combobox', { name, exact: true });
const heading = (area: Locator, name: string) => area.getByRole('heading', { name, exact: true });
const team = [
  { id: '00018', name: 'Jules Vale', station: 'Bay 4', shift: 'Day' },
  { id: '00019', name: 'Robin Lake', station: 'Bay 5', shift: 'Night' },
];

async function enter(page: Page) {
  await page.setViewportSize({ width: 1230, height: 800 });
  await page.goto('/');
  await nav(page, 'Skills').click();
  return page.locator('.lean-area');
}

async function link(area: Locator, index: number, account: string) {
  const row = area.getByRole('row').filter({ hasText: team[index].name });
  await button(row, 'Link sign-in').click();
  await area
    .getByRole('combobox', { name: 'Companion sign-in', exact: true })
    .selectOption('S-1-5-21-1-2-3-' + account);
  await area.getByRole('checkbox', { name: /I checked that/ }).check();
  await button(area, 'Save person').click();
  await expect(button(row, 'Edit')).toBeVisible();
}

async function course(area: Locator, linkEmployee: boolean) {
  await button(area, 'People').click();
  await button(area, 'Import people').click();
  await field(area, 'Paste people').fill(
    [
      'Employee ID,Name,Station,Shift',
      ...team.map((p) => [p.id, p.name, p.station, p.shift].join(',')),
    ].join('\n'),
  );
  await button(area, 'Preview people').click();
  await button(area, 'Save 2 records').click();
  await expect(area.getByRole('row').filter({ hasText: team[1].name })).toBeVisible();
  if (linkEmployee) await link(area, 0, '1002');
  await button(area, 'Courses').click();
  await button(area, 'New course').click();
  await field(area, 'Course ID').fill('FIRST-CLIP');
  await field(area, 'Course title').fill('First clip inspection');
  await field(area, 'Minutes to finish').fill('12');
  await field(area, 'What will the employee learn?').fill(
    'Read the drawing and compare the first clip with the job card.',
  );
  await field(area, 'Section 1 name').fill('Start at the bench');
  const first = area.getByRole('group', { name: 'Training item 1.1', exact: true });
  await field(first, 'Skill ID').fill('GAUGE');
  await field(first, 'Skill name').fill('Measure the inside gap');
  await select(first, 'Target level').selectOption('3');
  await field(first, 'What to read or do').fill(
    'Measure the inside gap. The job card calls for 13 mm.',
  );
  return first;
}

async function witness(
  area: Locator,
  attendee: number,
  level: number,
  note: string,
  picture = false,
) {
  const { name, id } = team[attendee];
  await button(area, name + ' · ' + id + ' · Record observation').click();
  await expect(select(area, 'Observed level')).toHaveValue('');
  await expect(field(area, 'What did ' + name + ' demonstrate?')).toHaveValue('');
  await select(area, 'Observed level').selectOption(String(level));
  await field(area, 'Assessor name').fill('River Gray');
  await field(area, 'What did ' + name + ' demonstrate?').fill(note);
  if (picture) {
    await attachPracticeDiagram(area.locator('input[type="file"]'));
    await field(area, 'Image description').fill('Fixture alignment at the bench');
  }
  await field(area, 'Collect trainer and operator signatures').check();
  await expect(field(area, 'Trainer signature')).toHaveValue('');
  await field(area, 'Trainer signature').fill('River Gray');
  const submit = button(area, 'Record result for ' + name);
  await expect(submit).toBeDisabled();
  await field(area, 'Operator signature · ' + name).fill(name);
  await area.getByRole('checkbox', { name: /I observed/ }).check();
  await submit.click();
  await expect(submit).toHaveCount(0);
}

test('Skills journey · review five local quiz proposals, stop a changed approval, then edit, remove and save @skills-walkthrough', async ({
  page,
}) => {
  await pilotFor(page, ['skills', 'procedures']);
  const colours = ['Blue', 'Red', 'Orange', 'Grey', 'Green'];
  const steps = colours.map((colour) => ({
    title: 'Fit ' + colour,
    instruction: 'Place the matching clip.',
    expected: colour + ' visible',
  }));
  const questions = steps.map(({ title, expected }, index) => ({
    step: index + 1,
    prompt: 'What is visible after ' + title + '?',
    choices: [expected, steps[(index + 1) % 5].expected, steps[(index + 2) % 5].expected],
    correct: 0,
  }));
  await page.addInitScript((drafts) => {
    Object.defineProperty(globalThis, 'LanguageModel', {
      configurable: true,
      value: {
        availability: async () => 'available',
        create: async () => ({
          prompt: async () => JSON.stringify({ questions: drafts }),
          destroy: () => {},
        }),
      },
    });
  }, questions);
  const base = leanGuideHandler();
  let held = false;
  const saved: SkillsCourse[] = [];
  await page.exposeFunction('__leanService', (path: string, raw: string, id?: string) => {
    const { expected_context: context, ...body } = JSON.parse(raw);
    const ok = (values: object) => ({
      status: 200,
      data: { contract: 'companion-v1', context, today: '2026-12-25', ...values },
    });
    if (path === '/lean/skills') return ok({ items: [], next_offset: null });
    if (path === '/lean/skills-mine') return ok({ targets: [], assignments: [], linked: false });
    if (path === '/lean/skills-courses') return ok({ catalog: [], selected: null, skills: [] });
    if (path === '/lean/skills-course' && id) {
      saved.push(body.course);
      return ok({ outcome: 'saved', revision: '1', reference: body.course.course_id });
    }
    if (path === '/lean/procedures' && !id) return base(path, raw);
    if (path === '/lean/procedure' && !id && body.procedure_id === 'INS-10') {
      const approved = base(path, raw).data as ProcedureResponse;
      return ok({ ...approved, held, content: { ...approved.content, steps } });
    }
    throw Error('Unexpected quiz route: ' + path);
  });
  const area = await enter(page);
  await button(area, 'Courses').click();
  await button(area, 'New course').click();
  await field(area, 'Course ID').fill('FIXTURE');
  await field(area, 'Course title').fill('Clip identification');
  await field(area, 'What will the employee learn?').fill('Fit the five sample clips in order.');
  const item = area.getByRole('group', { name: 'Training item 1.1', exact: true });
  await select(item, 'How to check').selectOption('quiz');
  await button(item, 'Link a procedure').click();
  await item.getByRole('button', { name: /INS-10/ }).click();
  await button(item, 'Use revision 3').click();
  await expect(button(item, 'Draft questions from steps')).toBeVisible();
  await button(item, 'Draft five questions with on-device AI').click();
  const review = item.getByRole('group', { name: /Review model questions/ });
  const choices = review.getByRole('checkbox');
  const add = button(review, 'Add selected questions to draft');
  await expect(choices).toHaveCount(5);
  await expect(add).toBeDisabled();
  for (const [n, question] of questions.entries()) {
    await expect(review).toContainText('Step ' + (n + 1) + ' · ' + steps[n].title);
    await review.getByRole('checkbox', { name: question.prompt, exact: true }).check();
  }
  held = true;
  await add.click();
  await expect(review).toContainText('The procedure or course changed.');
  await expect(textbox(item, 'Question 1')).toHaveValue('');
  expect(saved).toHaveLength(0);
  held = false;
  await add.click();
  await expect(review).toHaveCount(0);
  for (const [n, q] of questions.entries()) {
    await expect(textbox(item, 'Question ' + (n + 1))).toHaveValue(q.prompt);
    await expect(radio(item, 'Correct choice 1 for question ' + (n + 1))).toBeChecked();
  }
  const revised = 'What should remain visible after fitting the blue clip?';
  await textbox(item, 'Question 1').fill(revised);
  const last = item
    .locator('fieldset')
    .filter({ has: page.getByRole('textbox', { name: 'Question 5', exact: true }) });
  await button(last, 'Remove question').click();
  await expect(textbox(item, 'Question 5')).toHaveCount(0);
  await button(item, 'Add question').click();
  await textbox(item, 'Question 5').fill('Which colour belongs on the last clip?');
  await textbox(item, 'Choice 1 for question 5').fill('Blue');
  await textbox(item, 'Choice 2 for question 5').fill('Green');
  await radio(item, 'Correct choice 2 for question 5').check();
  expect(saved).toHaveLength(0);
  await button(area, 'Save course').click();
  await expect(area).toContainText('Clip identification · Revision 1 saved.');
  expect(saved).toHaveLength(1);
  const linked = saved[0].sections[0].items[0];
  expect(linked).toMatchObject({ procedure_id: 'INS-10', procedure_revision: '3', check: 'quiz' });
  expect(linked.questions).toHaveLength(5);
  expect(linked.questions[0]).toEqual({
    prompt: revised,
    choices: questions[0].choices,
    correct: 0,
  });
  expect(linked.questions[4]).toEqual({
    prompt: 'Which colour belongs on the last clip?',
    choices: ['Blue', 'Green'],
    correct: 1,
  });
  expect(linked.questions.some((q) => q.prompt === questions[4].prompt)).toBe(false);
});

const python = process.env.COMPANION_SKILLS_PYTHON;
test('Skills journey · compare department goals and dated renewals to the dashboard and activity workbooks @skills-walkthrough', async ({
  page,
}) => {
  const today = '2026-12-25';
  const checked_at = today + 'T12:00:00Z';
  const gauge = { skill_id: 'GAUGE', skill: 'Measure the inside gap' };
  const people = team.map(({ id: employee_id, name: employee, station, shift }) => ({
    employee_id,
    employee,
    station,
    shift,
  }));
  const targets = people.map<SkillCoverage>((person, index) => ({
    version: '2',
    target: { ...person, ...gauge, level: 3 },
    level: 3,
    assessed_on: '2026-12-10',
    expires_on: index ? '2026-12-24' : today,
    planned_on: index ? '2026-12-23' : '2026-12-27',
    current_revision: null,
    assessed_revision: null,
    reverify_since: null,
    gaps: index ? ['expired'] : [],
  }));
  const supervisor_sid = 'S-1-5-21-1-2-3-1005';
  const definitions = ['Inspection', 'Assembly'].map<SkillsMatrixDefinition>((name, i) => ({
    matrix_id: name.toUpperCase(),
    name,
    supervisor_sid,
    employees: i ? ['00018'] : ['00018', '00019'],
    levels: ['Watch', 'Assist', 'Work', 'Coach'],
    skills: [{ ...gauge, level: i ? 4 : 3, minimum: i ? 1 : 2 }],
  }));
  let changed = false;
  await pilotFor(page, ['skills']);
  await page.exposeFunction('__leanService', (path: string, raw: string, id?: string) => {
    const query: SkillsMatricesQuery = JSON.parse(raw);
    const context = query.expected_context;
    const ok = (values: object) => ({
      status: 200,
      data: { contract: 'companion-v1', context, today, ...values },
    });
    if (id) throw Error('Unexpected write ' + path);
    if (path === '/lean/skills') return ok({ items: targets, next_offset: null });
    if (path === '/lean/skills-mine') return ok({ targets: [], assignments: [], linked: false });
    if (path !== '/lean/skills-matrices') throw Error('Unexpected read ' + path);
    const empty = {
      checked_at,
      selected: null,
      people: [],
      choices: [],
      supervisors: [],
      targets: [],
      items: [],
      next_offset: null,
    };
    if (query.analytics)
      return ok({
        ...empty,
        analytics: {
          since: '2026-11-26',
          expires_through: '2027-01-24',
          active_people: 2,
          recent_people: 1,
          assessments: 2,
          recent_assessments: 2,
          course_completions: 0,
          active_targets: 2,
          planned: 2,
          past_plan: 1,
          expired: 1,
          expiring: 1,
        },
      });
    const selected = definitions.filter((d) =>
      d.name.toLowerCase().includes((query.search ?? '').toLowerCase()),
    );
    const items = selected.map((d) => ({
      matrix_id: d.matrix_id,
      name: d.name,
      version: changed ? '3' : '2',
      archived: false,
      supervisor_active: true,
      supervisor_name: 'River Gray',
      skill_count: 1,
      people_count: d.employees.length,
      recorded_at: checked_at,
      recorded_by: supervisor_sid,
      recorded_by_name: 'River Gray',
    }));
    if (!query.dashboard) return ok({ ...empty, items });
    const members = new Set(selected.flatMap((d) => d.employees));
    return ok({
      ...empty,
      items,
      dashboard: selected,
      choices: [gauge],
      targets: targets.filter((row) => members.has(row.target.employee_id)),
      people: people.filter((p) => members.has(p.employee_id)),
    });
  });
  const area = await enter(page);
  await button(area, 'Named matrices').click();
  await button(area, 'Training dashboard').click();
  const dashboard = area.getByRole('table', { name: 'Training dashboard by matrix' });
  const row = (name: string) =>
    dashboard
      .getByRole('row')
      .filter({ has: button(page, name) })
      .getByRole('cell');
  await expect(row('Inspection')).toHaveText(['1 of 2', '1', '2', '1', '1', '1']);
  await expect(row('Assembly')).toHaveText(['0 of 1', '1', '1', '0', '0', '0']);
  const saved = () =>
    page.evaluate(() =>
      window.__inventoryRequests
        .filter((r) => r.method === 'service.export-excel')
        .map((r) => r.params as unknown as ExcelWorkbook),
    );
  async function book(index: number) {
    await button(area, 'Export Excel').click();
    await expect.poll(async () => (await saved()).length).toBe(index + 1);
    const report = (await saved())[index];
    expect(JSON.stringify(report)).not.toMatch(/Jules Vale|Robin Lake|00018|00019|S-1-5/);
    return report.sheets;
  }
  const [matrix, shortage, scope] = await book(0);
  expect(matrix.name).toBe('Dashboard');
  expect(matrix.rows.map((r) => r.slice(5, 14))).toEqual([
    [2, 1, 1, 2, 1, 2, 1, 1, 1],
    [1, 1, 0, 1, 1, 1, 0, 0, 0],
  ]);
  expect(shortage.rows.map((r) => r.slice(4))).toEqual([
    [3, 2, 1, 1],
    [4, 1, 0, 1],
  ]);
  expect(scope.rows).toContainEqual(['Matching matrices', 2]);

  await field(area, 'Find a matrix by name or code').fill('Assembly');
  await expect(dashboard.getByRole('rowheader')).toHaveCount(1);
  const [filtered, , filteredScope] = await book(1);
  expect(filtered.rows.map((row) => row[0])).toEqual(['ASSEMBLY']);
  expect(filteredScope.rows).toContainEqual(['Active matrix search', 'Assembly']);
  changed = true;
  await button(area, 'Export Excel').click();
  await expect(area).toContainText('The dashboard changed or is incomplete.');
  expect(await saved()).toHaveLength(2);
  await button(area, 'Training analytics').click();
  const account = area.getByRole('table', { name: 'Training activity' });
  const measure = (name: string) =>
    account
      .getByRole('row')
      .filter({ has: page.getByRole('rowheader', { name, exact: true }) })
      .getByRole('cell')
      .first();
  await expect(measure('All assessments')).toHaveText('2');
  await expect(measure('People added in 30 days')).toHaveText('1');
  await expect(measure('Expired')).toHaveText('1');
  await expect(measure('Expires in 30 days')).toHaveText('1');
  await expect(measure('Planned training')).toHaveText('2');
  await expect(measure('Past plan')).toHaveText('1');
  const [activity, dates] = await book(2);
  expect(activity.rows.map((row) => row.slice(0, 2))).toEqual(
    expect.arrayContaining([
      ['All assessments', 2],
      ['Active targets', 2],
      ['Planned training', 2],
      ['Expired', 1],
      ['Expires in 30 days', 1],
      ['People added in 30 days', 1],
    ]),
  );
  expect(dates.rows).toContainEqual(['Service day', today]);
  expect(dates.rows).toContainEqual(['Upcoming expiries through', '2027-01-24']);
});

if (python) {
  test('Skills journey · a matrix-only procedure becomes one item and a changed class list stops both dated slips @skills-walkthrough', async ({
    page,
    context,
  }) => {
    const service = await skillsSignedFixture(python);
    try {
      await service.attach(page, 'supervisor', 'side');
      const area = await enter(page);
      await course(area, true);
      await button(area, 'Save course').click();
      await expect(button(area, 'Assign course')).toBeVisible();
      await button(area, 'Named matrices').click();
      await button(area, 'New matrix').click();
      const name = 'Inspection class';
      await field(area, 'Matrix name').fill(name);
      for (const p of team) await area.getByRole('checkbox', { name: new RegExp(p.name) }).check();
      await area.getByRole('checkbox', { name: /Measure the inside gap/ }).check();
      await button(area, 'Choose procedures by tag').click();
      await button(area, 'Select all matches (1)').click();
      await button(area, 'Add selected procedures (1)').click();
      await expect(area.getByRole('checkbox', { name: /Check left hole/ })).toBeChecked();
      await button(area, 'Save matrix').click();
      await expect(heading(area, name)).toBeVisible();

      // This supervisor has no training profile. Weekly consent belongs to the matrix owner.
      await button(area, 'All matrices').click();
      await field(area, 'Find a matrix by name or code').fill('not-a-matching-class');
      await expect(button(area, name)).toHaveCount(0);
      await button(area, 'Training reminders').click();
      const summary = area.getByRole('checkbox', {
        name: 'Email me a weekly training summary',
        exact: true,
      });
      await expect(summary).toBeVisible();
      await expect(summary).not.toBeChecked();
      await expect(area).not.toContainText('link your account to your training profile');
      await summary.check();
      const savePreference = button(area, 'Save alert preference');
      await expect(savePreference).toBeDisabled();
      await area.getByRole('checkbox', { name: /I want private alerts/ }).check();
      await savePreference.click();
      await expect(
        area.getByRole('status').filter({ hasText: 'Private alert preference saved.' }),
      ).toBeVisible();
      await button(area, 'Review training').click();
      const review = area.getByRole('table', { name: 'Training dashboard by matrix' });
      await expect(button(review, name)).toBeVisible();
      await button(area, 'All matrices').click();
      await expect(field(area, 'Find a matrix by name or code')).toHaveValue(
        'not-a-matching-class',
      );
      await field(area, 'Find a matrix by name or code').clear();
      await button(area, 'Training reminders').click();
      await expect(summary).toBeChecked();
      await summary.uncheck();
      await button(area, 'Turn training reminders off').click();
      await expect(area).toContainText('Training reminders turned off.');
      await button(area, 'Review training').click();
      await button(review, name).click();
      await expect(heading(area, name)).toBeVisible();

      async function findColumn(reopen = false) {
        await button(area, 'Courses').click();
        await button(area, 'Training items').click();
        const search = area.getByRole('searchbox', {
          name: 'Find a skill, procedure or course',
          exact: true,
        });
        if (reopen) {
          await expect(search).toHaveValue('INS-10');
          await button(area, 'Refresh items').click();
        } else {
          await search.fill('INS-10');
          await button(area, 'Search items').click();
        }
        const row = area
          .getByRole('table', { name: 'Training items' })
          .getByRole('row')
          .filter({ hasText: 'Check left hole' });
        await expect(row).toHaveCount(1);
        return row;
      }
      const column = await findColumn();
      await expect(column).toContainText('No active targets');
      await button(column, 'Set targets in matrix').click();
      await area.getByRole('button', { name: /Jules Vale.*Check left hole.*Set target/ }).click();
      await button(area, 'Save target').click();
      await expect(area).toContainText('Target saved · Jules Vale · Check left hole');
      const merged = await findColumn(true);
      await expect(merged.getByRole('cell', { name: '1', exact: true })).toHaveCount(1);
      await expect(button(merged, 'Review coverage')).toBeVisible();
      await expect(button(merged, 'Set targets in matrix')).toHaveCount(0);

      async function openClass(screen: Locator) {
        await button(screen, 'Named matrices').click();
        await button(
          screen.getByRole('table', { name: 'Saved matrices', exact: true }),
          name,
        ).click();
        await expect(heading(screen, name)).toBeVisible();
      }
      await openClass(area);
      await button(area, 'Assign a course to this matrix').click();
      const roster = area.getByRole('table', { name: 'Class roster' });
      const preview = button(area, 'Preview assignment');
      await expect(roster.getByRole('row').filter({ hasText: team[1].name })).toContainText(
        'Needs a sign-in or station slip',
      );
      await expect(preview).toBeDisabled();
      await button(area, 'Review matrix').click();
      await button(area, 'People').click();
      await link(area, 1, '1244');
      await openClass(area);
      const second = await context.newPage();
      await service.attach(second, 'supervisor', 'side');
      const editor = await enter(second);
      await openClass(editor);
      const prepare = async () => {
        await button(area, 'Assign a course to this matrix').click();
        await expect(roster.getByText('Account access', { exact: true })).toHaveCount(2);
        const deadline = await field(area, 'Due date (optional)').inputValue();
        const planned = new Date(deadline + 'T00:00:00Z');
        planned.setUTCDate(planned.getUTCDate() - 2);
        const date = planned.toISOString().slice(0, 10);
        await field(area, 'Training session (optional)').fill(date);
        await preview.click();
        await expect(area).toContainText('Session planned for ' + date);
        return { date, deadline };
      };
      await prepare();
      const issue = button(area, 'Assign to 2 people');
      async function editRoster(include: boolean, version: number) {
        await button(editor, 'Edit matrix').click();
        await editor.getByRole('checkbox', { name: /Robin Lake/ }).setChecked(include);
        await button(editor, 'Save matrix').click();
        await expect(
          editor.getByText('Version ' + version + ' of ' + version, { exact: true }),
        ).toBeVisible();
      }
      await editRoster(false, 2);
      await issue.click();
      await expect(area).toContainText(
        'The assignment changed. Check the people and targets, then preview again.',
      );
      await expect(area.locator('.skills-slip')).toHaveCount(0);
      await editRoster(true, 3);
      await button(area, 'Review matrix').click();
      await expect(area.getByText('Version 3 of 3', { exact: true })).toBeVisible();
      const { date, deadline } = await prepare();
      await issue.click();
      const slips = area.locator('.skills-slip');
      await expect(slips).toHaveCount(2);
      for (const { name: person } of team) {
        const slip = slips.filter({ hasText: person });
        await expect(slip).toContainText('Session · ' + date);
        await expect(slip).toContainText('Due ' + deadline);
      }
      const codes = await slips.locator('b').allTextContents();
      expect(new Set(codes).size).toBe(2);
      await button(area, 'View assignments').click();
      await expect(area).toContainText('0 of 2 assignments complete');
      await expect(
        area.getByRole('table', { name: 'Course assignments' }).getByRole('row'),
      ).toHaveCount(3);
    } finally {
      await service.close();
    }
  });

  test('Skills journey · two activities in one signed session keep four separate observations and proofs @skills-walkthrough', async ({
    page,
  }) => {
    const service = await skillsSignedFixture(python);
    try {
      await service.attach(page, 'supervisor', 'side');
      const area = await enter(page);
      await course(area, false);
      await button(area, 'Add section').click();
      await field(area, 'Section 2 name').fill('Compare the card');
      const second = area.getByRole('group', { name: 'Training item 2.1', exact: true });
      await field(second, 'Skill ID').fill('CARD');
      await field(second, 'Skill name').fill('Find the job card');
      await select(second, 'Target level').selectOption('2');
      await field(second, 'What to read or do').fill('Match the printed number to the tray.');
      await button(area, 'Save course').click();
      await expect(button(area, 'Assign course')).toBeVisible();
      await button(area, 'Groups & sessions').click();
      await button(area, 'New group').click();
      await field(area, 'Group ID').fill('BENCH');
      await field(area, 'Group name').fill('First shift practice');
      for (const { name } of team)
        await area.getByRole('checkbox', { name: new RegExp(name) }).check();
      await button(area, 'Save group').click();
      await button(area, 'Set group targets').click();
      await button(area, 'Preview targets').click();
      await button(area, 'Save 4 targets').click();
      await expect(area.getByText(/0 of 2 meet target/)).toHaveCount(2);
      await button(area, 'Observe GAUGE').click();
      const proof = [
        { person: 0, level: 3, skill: 'GAUGE', note: 'Measured the inside gap independently.' },
        { person: 1, level: 1, skill: 'GAUGE', note: 'Needed help holding the block square.' },
        {
          person: 1,
          level: 2,
          skill: 'CARD',
          note: 'Located the right job number on the first attempt.',
        },
        { person: 0, level: 1, skill: 'CARD', note: 'Needed a reminder to compare tray and card.' },
      ];
      await witness(area, 0, 3, proof[0].note, true);
      await witness(area, 1, 1, proof[1].note);
      await area
        .locator('summary')
        .filter({ hasText: /GAUGE · 2 of 2 recorded/ })
        .click();
      await button(area, 'Review session').click();
      await button(area, 'Edit session').click();
      await button(area, 'Review training items').click();
      await area.getByRole('checkbox', { name: /Find the job card/ }).check();
      await expect(area.getByText('Added activities')).toBeVisible();
      await field(area, 'Reason for editing the session').fill(
        'Record the job card exercise from this same class.',
      );
      await button(area, 'Save session changes').click();
      await expect(area.getByText('Session updated')).toBeVisible();
      await expect(heading(area, 'Results from all versions · 2')).toBeVisible();
      await expect(button(area, 'Observe GAUGE')).toHaveCount(0);
      await button(area, 'Observe CARD').click();
      await witness(area, 1, 2, proof[2].note);
      await expect(button(area, 'Robin Lake · 00019 · Recorded')).toBeDisabled();
      await witness(area, 0, 1, proof[3].note);
      await expect(heading(area, 'Results from all versions · 4')).toBeVisible();
      await expect(area.getByText('2 of 2 recorded', { exact: true })).toHaveCount(2);
      await button(area, 'Back to group').click();
      await expect(area.getByText(/1 of 2 meet target/)).toHaveCount(2);
      await button(area, 'Review session').click();
      for (const { person, level, skill, note } of proof) {
        const { name, id } = team[person];
        const row = area
          .locator('.lean-line')
          .filter({ has: area.page().getByText(note, { exact: true }) });
        await expect(row).toContainText(name + ' · ' + id + ' · Level ' + level);
        await expect(row).toContainText(' · ' + skill);
        const picture = person === 0 && skill === 'GAUGE';
        await button(row, picture ? 'View photo and signatures' : 'Check signatures').click();
        await expect(row.getByText('Signed · ' + name, { exact: true })).toBeVisible();
        await expect(row.getByText('Signed · River Gray', { exact: true })).toBeVisible();
        await expect(row.getByRole('img', { name: 'Fixture alignment at the bench' })).toHaveCount(
          picture ? 1 : 0,
        );
        await button(row, 'Hide evidence').click();
        await expect(area.getByText(/^Signed · /)).toHaveCount(0);
      }
    } finally {
      await service.close();
    }
  });

  test('Skills journey · a private retry keeps the missed score with the trainer and the successful result with the learner @skills-walkthrough', async ({
    page,
    context,
  }) => {
    const service = await skillsSignedFixture(python);
    try {
      const learner = await context.newPage();
      await service.attach(page, 'supervisor', 'side');
      await service.attach(learner, 'operator', 'side');
      const area = await enter(page);
      const item = await course(area, true);
      await select(area, 'Retries after a failed quiz').selectOption('0');
      await field(area, 'Show failed tries to employee').uncheck();
      await field(area, 'Require signature').uncheck();
      await field(area, 'Require photo').check();
      await select(area, 'Photo to request').selectOption('person');
      await area.locator('summary').filter({ hasText: 'Rename levels' }).click();
      await field(area, 'Level 3').fill('Works independently');
      await select(item, 'How to check').selectOption('quiz');
      await expect(
        field(item, 'Also require a Skills supervisor to check this item'),
      ).toBeChecked();
      await field(item, 'Question 1').fill('Which gap is on the job card?');
      await field(item, 'Choice 1 for question 1').fill('20 mm');
      await field(item, 'Choice 2 for question 1').fill('13 mm');
      await field(item, 'Correct choice 2 for question 1').check();
      await button(area, 'Save course').click();
      await button(area, 'Assign course').click();
      await expect(area.getByRole('checkbox', { name: /Robin Lake/ })).toBeDisabled();
      await area.getByRole('checkbox', { name: /Jules Vale/ }).check();
      await button(area, 'Preview assignment').click();
      await button(area, 'Assign to 1 person').click();
      await button(area, 'View assignments').click();
      await expect(area.getByText('0 of 1 assignments complete', { exact: true })).toBeVisible();

      const mine = await enter(learner);
      await expect(heading(mine, 'My training')).toBeVisible();
      await expect(button(mine, 'Groups & sessions')).toHaveCount(0);
      await expect(button(mine, 'Courses')).toHaveCount(0);
      await expect(mine).not.toContainText('Robin Lake');
      await button(mine, 'Start course').click();
      await expect(mine).toContainText('FIRST-CLIP · Revision 1 · 12 min');
      await expect(mine).toContainText('Level 3 · Works independently');
      await expect(mine).toContainText('1. Start at the bench');
      const noFailure = async () => {
        await expect(mine).not.toContainText(
          /Last score|Score · 0 of 1|Quiz failed|Correct choice ·|Answer · 20 mm/,
        );
        await expect(mine.getByRole('img', { name: 'Practice attachment one' })).toHaveCount(0);
        await expect(button(mine, 'Allow one more try')).toHaveCount(0);
      };
      async function answer(choice: string, caption: string) {
        await expect(mine).toContainText('You have 1 try left.');
        await expect(mine).toContainText('Add a photo of yourself');
        await expect(mine).toContainText('ask your trainer for another option');
        await expect(field(mine, 'Your signature')).toHaveCount(0);
        await mine.getByRole('radio', { name: choice, exact: true }).check();
        // A generated diagram exercises the private media path. No camera or portrait.
        await attachPracticeDiagram(mine.locator('input[type="file"]'));
        await field(mine, 'Image description').fill(caption);
        await mine.getByRole('checkbox', { name: /I reviewed this item/ }).check();
        await button(mine, 'Submit quiz').click();
      }
      await answer('20 mm', 'Practice attachment one');
      await expect(mine).toContainText('No attempts left.');
      await expect(button(mine, 'Submit quiz')).toHaveCount(0);
      await noFailure();
      await button(area, 'Refresh').click();
      await button(area, 'Needs coaching · 1').click();
      await button(area, 'Check work').click();
      const lesson = area.locator('.skills-lesson');
      await expect(lesson).toContainText('Score · 0 of 1');
      await expect(lesson).toContainText('Answer · 20 mm');
      await expect(lesson).toContainText('Correct choice · 13 mm');
      await expect(lesson).toContainText('Photo of the learner');
      await expect(lesson.getByRole('img', { name: 'Practice attachment one' })).toBeVisible();
      async function sign(note: string, action: string) {
        await field(lesson, 'What you saw or what to practice').fill(note);
        await field(lesson, 'Supervisor signature').fill('River Gray');
        await lesson.getByRole('checkbox', { name: /I checked/ }).check();
        await button(lesson, action).click();
      }
      const feedback = 'Check the inside gap on the job card again.';
      await sign(feedback, 'Allow one more try');
      await expect(area).toContainText('Saved · Allow one more try · Jules Vale');
      await button(mine, 'Refresh').click();
      await expect(mine).toContainText('Trainer note · ' + feedback);
      await noFailure();
      await answer('13 mm', 'Practice attachment two');
      await expect(mine).toContainText('Waiting for a trainer.');
      await expect(mine).toContainText('0 of 1 items complete');
      await noFailure();
      await button(area, 'Refresh').click();
      await expect(lesson.getByRole('img', { name: 'Practice attachment two' })).toBeVisible();
      await expect(lesson).toContainText('Answer · 13 mm');
      await sign('Measured the correct gap on the sample clip.', 'Approve and record level');
      await expect(area).toContainText('1 of 1 items complete');
      const history = area.locator('.skills-event');
      await expect(history.filter({ hasText: 'Quiz failed' })).toHaveCount(1);
      await expect(history.filter({ hasText: 'Another try allowed' })).toHaveCount(1);
      await expect(history.filter({ hasText: 'Level approved' })).toHaveCount(1);
      await button(mine, 'Refresh').click();
      await expect(mine).toContainText('1 of 1 items complete');
      await expect(mine).toContainText('Score · 1 of 1');
      await noFailure();
      await button(mine, 'Check my targets').click();
      await expect(mine).toContainText('1 of 1 assignments complete');
      await expect(heading(mine, 'Measure the inside gap · 3 / 3')).toBeVisible();
      await expect(mine).not.toContainText('Robin Lake');
      await button(mine, 'View record').click();
      await expect(mine).toContainText('FIRST-CLIP · Revision 1');
      await expect(mine).toContainText('Measured the correct gap on the sample clip.');
      await noFailure();
      await button(area, 'Back').click();
      await expect(area).toContainText('1 of 1 assignments complete');
      await expect(button(area, 'Needs coaching · 0')).toHaveAttribute('aria-pressed', 'true');
      await button(area, 'View assignments').click();
      await expect(select(area, 'Show')).toHaveValue('current');
      await expect(area.getByRole('row').filter({ hasText: 'Jules Vale' })).toContainText('1 / 1');
      await button(area, 'Courses').click();
      await expect(area).toContainText('1 of 1 assignments finished · 1 of 1 items complete');
      await button(area, 'Training items').click();
      const skill = area
        .getByRole('table', { name: 'Training items' })
        .getByRole('row')
        .filter({ hasText: 'Measure the inside gap' });
      await button(skill, 'Review coverage').click();
      await expect(field(area, 'Skill ID')).toHaveValue('GAUGE');
      await area.getByRole('button', { name: /^Matrix history ·/ }).click();
      const changes = area.getByRole('table', { name: 'Matrix changes', exact: true });
      const approval = changes.getByRole('row').filter({ hasText: 'Supervisor approved' });
      await expect(approval).toHaveCount(1);
      await expect(approval).toContainText('Jules Vale');
      await expect(approval).toContainText('GAUGE');
      await expect(approval).toContainText('3 / 3');
      await expect(approval).toContainText('First clip inspection · FIRST-CLIP v1');
      await expect(approval).toContainText('Quiz 1/1');
      await expect(approval).toContainText('Trainer · River Gray');
      await expect(changes).not.toContainText('Robin Lake');
      await button(area, 'Course records · 1').click();
      const result = area
        .getByRole('table', { name: 'Course records', exact: true })
        .getByRole('row')
        .filter({ hasText: 'Jules Vale' });
      await expect(result).toContainText('First clip inspection');
      await button(result, 'View evidence').click();
      await expect(area).toContainText('FIRST-CLIP · Revision 1');
      await expect(history.filter({ hasText: 'Level approved' })).toContainText(
        'Measured the correct gap on the sample clip.',
      );
      await expect(history.filter({ hasText: 'Quiz failed' })).toHaveCount(1);
    } finally {
      await service.close();
    }
  });
}

test('Skills queue · a cleared coaching list offers only the matching progress and a direct return @unattended', async ({
  page,
}) => {
  await pilotFor(page, ['skills']);
  const base = leanGuideHandler();
  const assignments = team.map(({ name, id, station, shift }, index) => ({
    employee_id: id,
    employee: name,
    station,
    shift,
    archived: false,
    cancelled: false,
    code: index ? '112233AABBCC' : 'AABBCC112233',
    version: '1',
    course_id: 'QA',
    title: 'Gauge check',
    revision: '2',
    due_on: null,
    planned_on: null,
    assigned_at: '2026-12-22',
    updated_at: '2026-12-24',
    done: index === 0 ? 1 : 0,
    waiting: 0,
    total: 1,
    locked: index,
    skill_ids: ['GAUGE'],
  }));
  await page.exposeFunction('__leanService', (path: string, raw: string, id?: string) => {
    const { expected_context: context } = JSON.parse(raw);
    const ok = (values: object) => ({
      status: 200,
      data: { contract: 'companion-v1', context, today: '2026-12-25', ...values },
    });
    if (path === '/lean/skills-mine') return ok({ assignments: [], targets: [], linked: false });
    if (path === '/lean/skills-queue') return ok({ assignments });
    return base(path, raw, id);
  });
  const area = await enter(page);
  await button(area, 'Assignments').click();
  const search = area.getByRole('searchbox', {
    name: 'Person, course, skill ID, station or shift',
  });
  await expect(area).toContainText('1 of 2 assignments complete');
  await button(area, 'Needs coaching · 1').click();
  await expect(area).toContainText('0 of 1 assignments complete');
  await area.getByRole('checkbox', { name: 'Print Robin Lake Gauge check' }).check();
  await search.fill('Jules');
  await expect(button(area, 'Needs coaching · 0')).toHaveAttribute('aria-pressed', 'true');
  await expect(area).toContainText('1 of 1 assignments complete');
  await expect(area.getByRole('button', { name: /^Print selected/ })).toHaveCount(0);
  await expect(area).not.toContainText('Robin Lake');
  await expect(area).not.toContainText('No assignments match');
  await area.screenshot({ path: test.info().outputPath('coaching-complete.png') });
  await expect(area.getByRole('status').filter({ hasText: 'Current and complete' })).toContainText(
    '1 of 1 assignments complete',
  );
  await button(area, 'View assignments').press('Enter');
  await expect(select(area, 'Show')).toBeFocused();
  await expect(search).toHaveValue('Jules');
  await expect(select(area, 'Show')).toHaveValue('current');
  await expect(
    area.getByRole('checkbox', { name: 'Print Jules Vale Gauge check' }),
  ).not.toBeChecked();
  await search.fill('no matching employee');
  await expect(area).not.toContainText('assignments complete');
  await expect(button(area, 'View assignments')).toHaveCount(0);
  await button(area, 'Clear search').click();
  await expect(search).toBeFocused();
  await expect(area).toContainText('1 of 2 assignments complete');
  await expect(
    area.getByRole('checkbox', { name: 'Print Robin Lake Gauge check' }),
  ).not.toBeChecked();
});
