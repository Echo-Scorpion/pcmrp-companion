import { expect, test, type Page } from '@playwright/test';
import type {
  SkillsMatrixDefinition,
  SkillsMatrixSave,
} from '../../src/service/generated/types.gen';
import { button, home, nav } from './guideMovie';
import { pilotFor } from './pilotFixture';
import { leanGuideHandler } from './leanGuideFixture';

const supervisor = { sid: 'S-1-5-21-1-2-3-1005', name: 'Sam Supervisor' };
const available = {
  employee_id: 'E-01',
  employee: 'Casey Sample',
  station: 'Bay 4',
  shift: 'Day',
  version: '1',
};
const skill = { skill_id: 'SPACER', skill: 'Check clip clearance' };
const today = '2026-12-25';

async function visit(page: Page, procedures = false) {
  await pilotFor(page, procedures ? ['skills', 'procedures'] : ['skills']);
  const base = leanGuideHandler();
  const state = {
    people: [available],
    writes: [] as SkillsMatrixSave[],
    stale: false,
    reads: [] as (string | undefined)[],
  };
  let saved: SkillsMatrixDefinition | undefined;
  let version = 0;
  await page.exposeFunction('__leanService', (path: string, raw: string, id?: string) => {
    const { expected_context: context, ...query } = JSON.parse(raw);
    const ok = (fields: object) => ({
      status: 200,
      data: { contract: 'companion-v1', context, today, ...fields },
    });
    const conflict = { status: 409, data: { error: 'stale_lean' } };
    if (path === '/lean/skills') return ok({ items: [], next_offset: null });
    if (path === '/lean/skills-mine') return ok({ linked: false, targets: [], assignments: [] });
    if (path === '/lean/skills-roster') return ok({ people: state.people, accounts: [] });
    if (procedures && path === '/lean/procedures') {
      if (!query.directory || query.show !== 'approved') return conflict;
      const listed = [
        { procedure_id: 'INS-10', title: 'Verify clip spacing', tags: ['Bench', 'Day'] },
        { procedure_id: 'INS-11', title: 'Find shim', tags: ['Stock'] },
        { procedure_id: 'INS-12', title: 'Check bench', tags: ['Bench'] },
      ];
      return ok({
        items: listed
          .slice(query.offset, query.offset + 2)
          .map((item) => ({ ...item, station: 'Bay 4', revision: '3', status: 'approved' })),
        next_offset: query.offset === 0 ? 2 : null,
      });
    }
    if (procedures && path === '/lean/procedure' && !id) {
      state.reads.push(query.revision);
      return base(path, raw);
    }
    if (procedures && path === '/lean/sop-my-feedback') return ok({ items: [], next_offset: null });
    if (path === '/lean/skills-matrix' && id) {
      const command = JSON.parse(raw) as SkillsMatrixSave;
      if (Number(command.expected_version) !== version || state.stale) return conflict;
      state.writes.push(command);
      const { clear_second_supervisor, new_people, ...definition } = query;
      delete definition.expected_version;
      if (
        saved?.second_supervisor_sid &&
        !definition.second_supervisor_sid &&
        !clear_second_supervisor
      )
        return conflict;
      for (const entry of new_people ?? []) {
        if (
          entry.account_sid !== undefined ||
          entry.archived !== undefined ||
          state.people.some((p) => p.employee_id === entry.employee_id)
        )
          return conflict;
        state.people.push({ ...entry, version: '1' });
      }
      saved = definition;
      return ok({ outcome: 'saved', reference: definition.matrix_id, revision: String(++version) });
    }
    if (path === '/lean/skills-matrices') {
      const active =
        saved && saved.matrix_id === query.matrix_id
          ? {
              definition: saved,
              matrix_id: saved.matrix_id,
              version: String(version),
              latest_version: String(version),
              recorded_by: context.actor_sid,
              recorded_by_name: 'River',
              recorded_at: today + 'T09:15:00Z',
              supervisor_active: true,
              supervisor_name: 'River',
              ...(saved.second_supervisor_sid && {
                second_supervisor_name: supervisor.name,
                second_supervisor_active: true,
              }),
            }
          : null;
      return ok({
        items: [],
        next_offset: null,
        selected: active,
        targets: [],
        checked_at: today + 'T09:15:01Z',
        supervisors: query.edit ? [{ sid: context.actor_sid, name: 'River' }, supervisor] : [],
        people: state.people.filter((p) => query.edit || saved?.employees.includes(p.employee_id)),
        choices:
          query.edit || active
            ? [
                skill,
                ...(active?.definition.skills ?? [])
                  .filter((item) => item.procedure_id)
                  .map(({ skill_id, skill, procedure_id }) => ({ skill_id, skill, procedure_id })),
              ]
            : [],
      });
    }
    throw Error('Unexpected team setup request ' + path);
  });
  await home(page);
  await nav(page, 'Skills').click();
  const area = page.locator('.lean-area');
  await button(area, 'Named matrices').click();
  await button(area, 'New matrix').click();
  await area.getByLabel('Matrix name').fill('Day operators');
  await area.getByRole('checkbox', { name: /Casey Sample/ }).check();
  await area.getByRole('checkbox', { name: /Check clip clearance/ }).check();
  return { area, state };
}

test('Skills progress · custom matrix terms stay with their levels after a rename @skills-walkthrough', async ({
  page,
}) => {
  const { area, state } = await visit(page);
  const terms = ['Watch a lead', 'Work in pairs', 'Run this station', 'Teach the team'];
  const target = area.getByRole('combobox', { name: /Required level for Check clip clearance/ });
  const label = (n: number) =>
    area.getByRole('textbox', { name: new RegExp('^Level ' + n + ' ·') });
  for (const [index, name] of terms.entries()) await label(index + 1).fill(name);
  await expect(target.getByRole('option')).toHaveText(terms.map((name, i) => i + 1 + ' · ' + name));
  await target.selectOption('4');
  await button(area, 'Save matrix').click();
  await area.getByText('Level guide and version details', { exact: true }).click();
  for (const [index, name] of terms.entries())
    await expect(area.locator('.sm-guide')).toContainText('Level ' + (index + 1) + ' · ' + name);
  await button(area, 'Edit matrix').click();
  await expect(target).toHaveValue('4');
  await label(4).fill('Coach a new starter');
  await expect(target.locator('option:checked')).toHaveText('4 · Coach a new starter');
  await expect(target).toHaveValue('4');
  await button(area, 'Save matrix').click();
  await expect(area.getByText('Version 2 of 2')).toBeVisible();
  expect(state.writes.map((entry) => entry.skills[0].level)).toEqual([4, 4]);
  expect(state.writes[0].levels).toEqual(terms);
  expect(state.writes[1].levels).toEqual([...terms.slice(0, 3), 'Coach a new starter']);
});

test('Skills setup · choose and deliberately remove a second supervisor @skills-walkthrough', async ({
  page,
}) => {
  const { area, state } = await visit(page);
  const second = area.getByLabel('Second supervisor (optional)');
  await expect(button(area, 'Choose procedures by tag')).toHaveCount(0);
  await second.selectOption(supervisor.sid);
  await button(area, 'Save matrix').click();
  await expect(area.getByText(/Second supervisor · Sam Supervisor/)).toBeVisible();
  await button(area, 'Edit matrix').click();
  await expect(second).toHaveValue(supervisor.sid);
  await second.selectOption('');
  await expect(area.getByText(/This version will remove the second supervisor/)).toBeVisible();
  await button(area, 'Save matrix').click();
  await expect(area.getByText('Version 2 of 2')).toBeVisible();
  expect(state.writes.length).toBe(2);
  expect(state.writes[0].second_supervisor_sid).toBe(supervisor.sid);
  expect(state.writes[1].clear_second_supervisor).toBe(true);
});

test('Skills setup · choose approved procedures by tag and open a column before training @skills-walkthrough', async ({
  page,
}) => {
  const { area, state } = await visit(page, true);
  await button(area, 'Choose procedures by tag').click();
  await area.getByRole('combobox', { name: 'Procedure tag', exact: true }).selectOption('Bench');
  await expect(area.getByRole('checkbox', { name: /Find shim/ })).toHaveCount(0);
  await button(area, 'Select all matches (2)').click();
  await button(area, 'Add selected procedures (2)').click();
  await expect(area.getByRole('checkbox', { name: /Verify clip spacing/ })).toBeChecked();
  await area.getByLabel('Required level for Verify clip spacing · INS-10').selectOption('4');
  await button(area, 'Save matrix').click();
  const heading = button(area, 'Open current procedure · Verify clip spacing · INS-10');
  await expect(heading).toBeVisible();
  expect(state.writes[0].skills).toEqual([
    { ...skill, level: 3 },
    { skill_id: 'INS-10', skill: 'Verify clip spacing', procedure_id: 'INS-10', level: 4 },
    { skill_id: 'INS-12', skill: 'Check bench', procedure_id: 'INS-12', level: 3 },
  ]);
  expect(state.reads).toHaveLength(0);
  await heading.click();
  await expect(page.locator('.lean-area')).toContainText('Match the clip');
  expect(state.reads).toContain('3');
  expect(state.writes).toHaveLength(1);
});

test('Skills setup · keep header-like IDs from both entry paths in one reviewed draft @skills-walkthrough', async ({
  page,
}) => {
  const { area, state } = await visit(page);
  const table = area.getByRole('table', { name: 'Preview people' });
  await button(area, 'Add a person').click();
  await area.getByLabel('Employee ID', { exact: true }).fill('ID');
  await area.getByLabel('Employee name', { exact: true }).fill('Name');
  await area.getByLabel('Station', { exact: true }).fill('Station');
  await area.getByLabel('Shift', { exact: true }).fill('Shift');
  await button(area, 'Preview people').click();
  await expect(table.getByRole('rowheader', { name: 'ID', exact: true })).toBeVisible();
  await button(area, 'Add to matrix draft').click();

  await button(area, 'Import people from CSV').click();
  await area
    .getByLabel('Paste people')
    .fill('EMPLOYEE_ID,"Day, Sky",Bench,Day\n003,Ari Hall,Bay,Night');
  await button(area, 'Preview people').click();
  await expect(table.getByRole('rowheader', { name: 'EMPLOYEE_ID', exact: true })).toBeVisible();
  await expect(table.getByRole('cell', { name: 'Day, Sky', exact: true })).toBeVisible();
  if (process.env.COMPANION_LEAN_VISUAL)
    await page.screenshot({ path: test.info().outputPath('review-roster.png') });
  await button(area, 'Add to matrix draft').click();
  expect(state.writes).toHaveLength(0);
  await button(area, 'Save matrix').click();
  await expect(area.getByText('Version 1 of 1')).toBeVisible();
  expect(state.writes).toHaveLength(1);
  expect(state.writes[0].employees).toEqual(['E-01', 'ID', 'EMPLOYEE_ID', '003']);
  expect(state.writes[0].new_people?.map((row) => row.employee_id)).toEqual([
    'ID',
    'EMPLOYEE_ID',
    '003',
  ]);
});

test('Skills setup · add people from CSV without a partial roster save @skills-walkthrough', async ({
  page,
}) => {
  const { area, state } = await visit(page);
  await button(area, 'Import people from CSV').click();
  await area.getByLabel('Paste people').fill('E-01,Wrong person,Bay 4,Day');
  await button(area, 'Preview people').click();
  await expect(area.getByText(/Check the existing name/)).toBeVisible();
  const data =
    'Employee ID,Name,Station,Shift,Clock number,Department,Tags\nE-01,Casey Sample,Bay 4,Day,,,\nE-02,Pat Sample,Bay 5,Day,0012,Inspection,Lift|Prep';
  await area
    .locator('input[type=file]')
    .setInputFiles({ name: 'team.csv', mimeType: 'text/csv', buffer: Buffer.from(data) });
  await expect(area.getByLabel('Paste people')).toHaveValue(data);
  await button(area, 'Preview people').click();
  const preview = area.getByRole('table', { name: 'Preview people' });
  await expect(preview).toContainText('Already selected');
  await expect(preview).toContainText('New training record');
  await button(area, 'Add to matrix draft').click();
  await expect(area.getByRole('checkbox', { name: /Pat Sample/ })).toBeChecked();
  await expect(area.getByLabel('Matrix name')).toHaveValue('Day operators');
  expect(state.writes).toHaveLength(0);
  state.stale = true;
  await button(area, 'Save matrix').click();
  await expect(area.getByText(/Someone changed this record/)).toBeVisible();
  expect(state.people).toHaveLength(1);
  await expect(area.getByRole('checkbox', { name: /Pat Sample/ })).toBeChecked();
  state.stale = false;
  await button(area, 'Save matrix').click();
  await expect(area.getByText('Version 1 of 1')).toBeVisible();
  expect(state.people).toHaveLength(2);
  expect(state.writes[0].employees).toEqual(['E-01', 'E-02']);
  expect(state.writes[0].new_people).toEqual([
    {
      employee_id: 'E-02',
      employee: 'Pat Sample',
      station: 'Bay 5',
      shift: 'Day',
      details: { clock_number: '0012', department: 'Inspection', tags: ['Lift', 'Prep'] },
    },
  ]);
});
