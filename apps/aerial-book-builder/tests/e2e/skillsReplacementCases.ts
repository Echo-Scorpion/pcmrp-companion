import { expect, test } from '@playwright/test';
import type { SkillsAssignment, SkillsPlan } from '../../src/service/skillsClient';
import { button, home, nav } from './guideMovie';
import { pilotFor } from './pilotFixture';

const today = '2027-04-05';
const course = {
  course_id: 'BAY-4',
  title: 'Set the stop',
  minutes: 12,
  archived: false,
  sections: [
    {
      title: 'Set up',
      items: [
        {
          skill_id: 'STOP',
          skill: 'Check the stop',
          level: 2,
          procedure_id: 'INS-10',
          procedure_revision: '3',
        },
      ],
    },
  ],
};
const learner = (
  employee_id: string,
  employee: string,
  code: string,
  done: number,
): SkillsAssignment => ({
  employee_id,
  employee,
  code,
  done,
  title: course.title,
  course_id: course.course_id,
  archived: false,
  revision: '1',
  version: '3',
  cancelled: false,
  station: 'Bay 4',
  shift: 'Day',
  total: 1,
  skill_ids: ['STOP'],
  waiting: done ? 0 : 1,
  locked: 0,
  due_on: null,
  planned_on: null,
  assigned_at: today,
  updated_at: today,
});
const assignments = [
  learner('018', 'Jules Vale', 'ABCD12345670', 1),
  learner('019', 'Robin Lake', 'ABCD12345671', 0),
  { ...learner('020', 'Sam Reed', 'ABCD12345672', 0), archived: true },
];
const reason = 'New stop and guard on the left fixture.';

test('Skills reviews every selected learner before replacing an edition and verifies a lost receipt @unattended', async ({
  page,
}) => {
  await pilotFor(page, ['skills', 'procedures']);
  const writes: { command: string; body: string }[] = [];
  await page.exposeFunction('__leanService', (path: string, body: string, command: string) => {
    const request = JSON.parse(body);
    const reply = (data: object) => ({
      status: 200,
      data: { contract: 'companion-v1', context: request.expected_context, today, ...data },
    });
    if (path === '/lean/skills') return reply({ items: [], next_offset: null });
    if (path === '/lean/skills-courses')
      return reply({
        catalog: [
          {
            ...course,
            revision: '2',
            assignments: 2,
            completed: 1,
            waiting: 1,
            items: 1,
            done: 1,
            assigned_items: 2,
          },
        ],
        selected: request.course_id === course.course_id ? { revision: '2', course } : null,
        skills: [],
      });
    if (
      path === '/lean/skills-queue' &&
      request.impact_revision === '2' &&
      request.course_id === course.course_id
    )
      return reply({
        assignments,
        impact: assignments.map((a, index) => ({
          code: a.code,
          problems: a.archived ? ['Training record archived.'] : [],
          changes:
            index === 0
              ? [
                  {
                    skill_id: 'STOP',
                    procedure_id: 'INS-10',
                    previous_revision: '1',
                    required_since: '2',
                    current_revision: '3',
                  },
                ]
              : [],
        })),
      });
    if (path === '/lean/skills-plan' || path === '/lean/skills-assign') {
      const plan = request as SkillsPlan;
      if (
        plan.course_id !== 'BAY-4' ||
        plan.revision !== '2' ||
        plan.targets_only ||
        plan.employees.join() !== '018,019' ||
        plan.replacement?.signature.name !== 'River' ||
        plan.replacement.note !== reason ||
        plan.replacement.previous.length !== 2 ||
        plan.replacement.previous.some(
          (prior, index) =>
            prior.code !== assignments[index].code ||
            prior.expected_version !== '3' ||
            prior.employee_id !== assignments[index].employee_id,
        )
      )
        throw new Error('Unexpected reassignment');
      if (path === '/lean/skills-plan')
        return reply({
          preview: 'a'.repeat(64),
          problems: [],
          targets: assignments.slice(0, 2).map((a) => ({
            target: { ...a, ...course.sections[0].items[0], due_on: plan.due_on },
            previous_level: 2,
            previous_due_on: null,
            achieved_level: a.done ? 2 : null,
            expires_on: null,
            version: '2',
          })),
        });
      if (!command || request.preview !== 'a'.repeat(64))
        throw new Error('Missing preview or command identity');
      writes.push({ command, body });
      if (writes.length === 1) return { status: 503, data: { error: 'capacity' } };
      return reply({ outcome: 'saved', reference: 'DDDD12345671,DDDD12345672', revision: '2' });
    }
    throw new Error('Unexpected Skills action ' + path);
  });
  await home(page);
  await nav(page, 'Skills').click();
  const area = page.locator('.lean-area');
  await button(area, 'Courses').click();
  await button(area, 'Affected learners').click();
  await expect(area.getByText('Required since revision 2')).toBeVisible();
  await expect(area.getByRole('checkbox', { name: 'Select Sam Reed · 020' })).toBeDisabled();
  await expect(button(area, 'Preview reassignment')).toBeDisabled();
  await area.getByRole('checkbox', { name: 'Select Jules Vale · 018' }).press('Space');
  await area.getByLabel('Show learners').selectOption('edition');
  await area.getByRole('checkbox', { name: 'Select Robin Lake · 019' }).check();
  await area.getByLabel('Reason for reassignment').fill(reason);
  await area.getByLabel('Supervisor signature').fill('River');
  await button(area, 'Preview reassignment').click();
  const review = area.getByRole('region', { name: 'Assignments to replace' });
  await expect(review).toContainText('Jules Vale');
  await expect(review).toContainText('Robin Lake');
  await expect(review).not.toContainText('Sam Reed');
  await expect(review).toContainText('Keep completion and reassign');
  await expect(review).toContainText('Close and replace');
  await expect(button(area, 'Reassign 2 learners')).toBeDisabled();
  expect(writes).toHaveLength(0);
  await area.getByRole('checkbox', { name: /I checked each learner/ }).check();
  await button(area, 'Reassign 2 learners').click();
  await expect(area.getByText('Reassign BAY-4 · Revision 2 · 2 learners')).toBeVisible();
  await button(area, 'Verify original save').click();
  await expect(area.getByText('Save confirmed')).toBeVisible();
  await expect(area.getByRole('status')).toContainText('DDDD12345671,DDDD12345672');
  expect(writes).toHaveLength(2);
  expect(writes[1]).toEqual(writes[0]);
});
