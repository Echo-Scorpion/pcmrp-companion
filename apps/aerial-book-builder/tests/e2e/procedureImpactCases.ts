import { expect, test, type Page } from '@playwright/test';
import { button, home, nav } from './guideMovie';
import { leanGuideHandler } from './leanGuideFixture';
import { pilotFor } from './pilotFixture';

const copyId = 'P' + '2'.repeat(24);
const title = 'Verify clip spacing';
const today = '2027-04-05';
const affected = {
  target: {
    employee: 'Ari Chen',
    employee_id: 'E-1',
    skill: 'Set the jig',
    level: 3,
    skill_id: 'JIG',
    station: 'Bay 4',
    shift: 'Morning',
    procedure_id: 'INS-10',
    archived: false,
  },
  version: '2',
  current_revision: '3',
  gaps: ['reverify'],
  level: 2,
  assessed_on: '2027-02-01',
  assessed_revision: '2',
};
const assignment = {
  employee: 'Ari Chen',
  employee_id: 'E-1',
  title: 'Start a shift at Bay 4',
  course_id: 'BAY-4',
  revision: '1',
  due_on: '2027-04-09',
  code: '0041A1B2C303',
};

async function openImpact(page: Page, conflicts = false) {
  const base = leanGuideHandler();
  const training = [affected];
  const courses = [assignment];
  if (conflicts) {
    training.unshift({ ...affected, target: { ...affected.target, employee_id: 'E-10' } });
    courses.unshift({ ...assignment, employee_id: 'E-10', code: '0041A1B2C304' });
  }
  const state = {
    training: true,
    moved: false,
    writes: [] as string[],
    paper: [] as string[],
    reads: 0,
    lookups: [] as object[],
  };
  await pilotFor(page, ['procedures', 'skills']);
  await page.exposeFunction('__leanService', (path: string, raw: string, cmd?: string) => {
    if (cmd) state.writes.push(path);
    const query = JSON.parse(raw);
    const reply = (data: object) => ({
      status: 200,
      data: { contract: 'companion-v1', context: query.expected_context, ...data },
    });
    if (path === '/lean/sop-impact') {
      state.reads++;
      return reply({
        procedure_id: 'INS-10',
        revision: state.moved ? '4' : '3',
        current: '3',
        status: 'approved',
        requires_reverification: true,
        now: '2027-04-05T13:30:00Z',
        more: [],
        parents: [
          {
            procedure_id: 'ASSEMBLY-2',
            title: 'Fit the panel',
            revision: '5',
            station: 'Bay 8',
            status: 'approved',
            references: ['2'],
          },
        ],
        copies: [
          {
            copy_id: copyId,
            procedure_id: 'INS-10',
            revision: '2',
            location: 'Bay 4 · Blue clipboard',
            language: 'en',
            status: 'placed',
          },
        ],
        tasks: [
          {
            task_id: 'T0022334455667788',
            revision: '1',
            station: 'Bay 4',
            due_on: '2027-04-04',
            due_at: '2027-04-04T14:00:00Z',
            zone: 'America/Chicago',
            worker: 'Morgan Lake',
            job: 'J-55',
            operation: 'Install',
            operation_id: 2,
            missed: true,
            was_started: false,
            held: false,
            recheck: false,
          },
        ],
        training: state.training ? training : null,
        courses: state.training ? courses : null,
      });
    }
    if (path === '/lean/skills-queue') return reply({ today, assignments: [] });
    if (path === '/lean/skills-report') {
      state.lookups.push(query);
      return reply({
        today,
        targets: training.filter((r) => r.target.employee_id === query.employee_id),
      });
    }
    if (path === '/lean/skill-history')
      return reply({
        today,
        next_offset: null,
        events: [
          {
            version: affected.version,
            target: affected.target,
            assessment: null,
            recorded_at: '2027-02-01T13:00:00Z',
            recorded_by: 'TRAINER',
            recorded_by_name: 'Alex',
          },
        ],
      });
    if (path === '/lean/skills-assignment') {
      state.lookups.push(query);
      return reply({
        today,
        assignment: {
          ...courses.find((a) => a.code === query.code),
          station: 'Bay 4',
          shift: 'Morning',
          version: '1',
          done: 0,
          total: 1,
          locked: 0,
          waiting: 0,
          archived: false,
          cancelled: false,
          skill_ids: ['JIG'],
        },
        course: {
          course_id: assignment.course_id,
          title: assignment.title,
          minutes: 15,
          levels: ['Observe', 'Assist', 'Perform', 'Train'],
          sections: [
            {
              title: 'First check',
              items: [
                {
                  skill_id: 'JIG',
                  skill: 'Set the jig',
                  level: 3,
                  procedure_id: 'INS-10',
                  procedure_revision: '2',
                  check: 'trainer',
                  questions: [],
                },
              ],
            },
          ],
        },
        results: [{ skill_id: 'JIG', state: 'open', score: null }],
        events: [],
        earlier_submissions: [],
        next_offset: null,
        own: false,
        blocked: { JIG: 'Check the new revision with your supervisor.' },
      });
    }
    if (path === '/lean/sop-copies') {
      state.paper.push(query.search);
      return reply({ items: [], next_offset: null });
    }
    return base(path, raw, cmd);
  });
  await home(page);
  if (conflicts) {
    await nav(page, 'Skills').click();
    await page.getByLabel('Employee, skill or SOP', { exact: true }).fill('E-10');
    await page.getByPlaceholder('All stations').fill('Bay 8');
    await button(page, 'Assignments').click();
    await page.getByLabel('Person, course, skill ID, station or shift').fill('E-10');
  }
  await nav(page, 'Procedures').click();
  await button(page, title).click();
  const trigger = button(page, 'Check who is affected');
  await expect(trigger).toBeVisible();
  expect(state.reads).toBe(0);
  await trigger.click();
  const dialog = page.getByRole('dialog', { name: 'Who needs to know?' });
  await expect(dialog.getByRole('button', { name: /Instructions 1/ })).toBeVisible();
  return { state, dialog, trigger };
}

test('Change follow-up · open the exact skill despite a namesake and saved filters @unattended', async ({
  page,
}) => {
  const { dialog, state } = await openImpact(page, true);
  await dialog.getByRole('button', { name: /Skills 2/ }).click();
  const row = dialog.getByRole('listitem').filter({ hasText: 'E-1 · JIG' });
  await button(row, 'Find employee · Ari Chen · Set the jig').click();
  await expect(page.getByRole('heading', { name: 'E-1 · Bay 4 / Morning · JIG' })).toBeVisible();
  await expect(button(page, 'Edit target')).toBeEnabled();
  expect(state.lookups.at(-1)).toMatchObject({
    employee_id: 'E-1',
    skill_id: 'JIG',
    procedure_id: 'INS-10',
  });
  expect(state.writes).toHaveLength(0);
});

test('Change follow-up · open the exact course assignment despite saved filters @unattended', async ({
  page,
}) => {
  const { dialog, state } = await openImpact(page, true);
  await dialog.getByRole('button', { name: /Courses 2/ }).click();
  const row = dialog.getByRole('listitem').filter({ hasText: 'TR/' + assignment.code });
  await button(row, 'Review assignment · Ari Chen · Start a shift at Bay 4').click();
  await expect(
    page.getByRole('heading', { name: 'Ari Chen · Start a shift at Bay 4' }),
  ).toBeVisible();
  await expect(page.getByText(/E-1 · BAY-4 · Revision 1 .*TR\/0041A1B2C303/)).toBeVisible();
  expect(state.lookups.at(-1)).toMatchObject({ code: assignment.code, review: true });
  expect(state.writes).toHaveLength(0);
});

test('Change follow-up · locate an affected person, check and exact paper without a write @unattended', async ({
  page,
}, info) => {
  const { dialog, state } = await openImpact(page);
  await expect(dialog).toContainText('ASSEMBLY-2');
  await dialog.getByRole('button', { name: /Checks 1/ }).click();
  await expect(dialog).toContainText('Missed · Not started');
  await expect(dialog).toContainText('Op 2');
  await dialog.getByRole('button', { name: /Courses 1/ }).click();
  await expect(dialog).toContainText('Start a shift at Bay 4');
  await dialog.getByRole('button', { name: /Skills 1/ }).click();
  await expect(dialog).toContainText('Recheck due now');
  await page.screenshot({ path: info.outputPath('people.png') });
  await page.setViewportSize({ width: 805, height: 645 });
  await dialog.getByRole('button', { name: /Paper copies 1/ }).click();
  await expect(dialog).toContainText('Posted at station');
  await expect
    .poll(() => dialog.evaluate((node) => node.scrollWidth - node.clientWidth))
    .toBeLessThanOrEqual(1);
  await page.screenshot({ path: info.outputPath('posted.png') });
  await dialog.getByRole('button', { name: /Find copy/ }).click();
  await expect(page.getByLabel('Find a paper copy')).toHaveValue(copyId);
  await expect.poll(() => state.paper.at(-1)).toBe(copyId);
  expect(state.writes).toHaveLength(0);
});

test('Change follow-up · remove a lost training scope and reject a changed revision @unattended', async ({
  page,
}) => {
  const { dialog, state, trigger } = await openImpact(page);
  await dialog.getByRole('button', { name: /Skills 1/ }).click();
  await expect(dialog).toContainText('Ari Chen');
  state.training = false;
  await button(dialog, 'Refresh').click();
  await expect(dialog).toContainText('Ask a Skills supervisor');
  await expect(dialog).not.toContainText('Ari Chen');
  await expect(dialog.getByRole('button', { name: /Skills 1/ })).toHaveCount(0);
  state.moved = true;
  await button(dialog, 'Refresh').click();
  await expect(dialog.getByRole('alert')).toContainText('instruction changed');
  await expect(dialog.getByRole('button', { name: /Checks 1/ })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
  expect(state.writes).toHaveLength(0);
});
