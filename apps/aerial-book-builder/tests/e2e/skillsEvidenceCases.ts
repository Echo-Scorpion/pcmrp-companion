import { expect, test, type Page } from '@playwright/test';
import type {
  RecordAssessment,
  SkillsUpload,
  SkillsMatrixDefinition,
  SkillsTrainingItem,
} from '../../src/service/generated/types.gen';
import { button, home, nav } from './guideMovie';
import { pilotFor } from './pilotFixture';

// ReportLab QRCode, correction M, as emitted by scan_grid('MATRIX/BAY-4').
const grid = [
  '111111100010101111111',
  '100000101001001000001',
  '101110101010001011101',
  '101110101100101011101',
  '101110100110101011101',
  '100000100011001000001',
  '111111101010101111111',
  '000000001010000000000',
  '100000101101011001110',
  '011100011001111000001',
  '000110101100111010001',
  '110100001011100001101',
  '010010100111110011000',
  '000000001010100010011',
  '111111100101000010100',
  '100000100110001111000',
  '101110100101000101110',
  '101110100111111100100',
  '101110100101110001011',
  '100000100011111001001',
  '111111101110100011000',
];
const png =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const person = { employee_id: 'E-18', employee: 'Eli Sample', station: 'Bay 4', shift: 'Day' };
const profile = {
  ...person,
  version: '2',
  details: { clock_number: '0017', department: 'Inspection', tags: ['Relief'] },
  has_photo: true,
};
const skill = { skill_id: 'GAUGE', skill: 'Inspect clip' };
const target = { ...person, ...skill, level: 3 };
const today = '2026-12-25';
const now = today + 'T12:00:00Z';

async function visit(page: Page, matrixOnly = false) {
  const state: {
    upload?: SkillsUpload;
    record?: RecordAssessment;
    wrong: boolean;
    files: unknown[];
    matrices: number;
    plan?: string;
    restored?: boolean;
    writes: string[];
  } = { wrong: false, files: [], matrices: 0, writes: [] };
  const supervisor = { sid: 'S-1-5-21-1-2-3-1005', name: 'Sam Supervisor' };
  const requirement = matrixOnly
    ? { skill_id: 'LIFT-22', procedure_id: 'LIFT-22', skill: 'Forklift equipment check' }
    : skill;
  let definition: SkillsMatrixDefinition = {
    matrix_id: 'BAY-4',
    name: 'First shift at Bay 4',
    supervisor_sid: supervisor.sid,
    employees: ['E-18'],
    skills: [{ ...requirement, level: 3, minimum: 1 }],
    levels: ['Observe', 'With help', 'Independently', 'Train others'],
    display: 'quadrants',
    require_signatures: true,
    archived: false,
  };
  let matrixVersion = 1;
  await pilotFor(page, matrixOnly ? ['skills', 'procedures'] : ['skills']);
  await page.exposeFunction('__leanService', (path: string, raw: string, id?: string) => {
    const { expected_context: context, ...query } = JSON.parse(raw);
    const ok = (values: object) => ({
      status: 200,
      data: { contract: 'companion-v1', context, ...values },
    });
    const conflict = { status: 409, data: { error: 'stale_lean' } };
    const assessment = state.record?.assessment;
    const version = assessment || state.plan ? '2' : '1';
    const row = {
      target: { ...target, planned_on: state.plan },
      planned_on: state.plan,
      version,
      assessed_on: assessment ? today : null,
      level: assessment?.level ?? null,
      expires_on: null,
      current_revision: null,
      assessed_revision: null,
      reverify_since: null,
      gaps: assessment ? [] : ['unassessed'],
      require_signatures: true,
    };
    if (id) state.writes.push(path);
    if (path === '/lean/skills') return ok({ today, items: [row], next_offset: null });
    if (path === '/lean/skills-mine')
      return ok({ today, targets: [], assignments: [], linked: false });
    if (path === '/lean/skills-roster')
      return ok({
        people: [{ ...profile, archived: false, active_access: false, account_sid: null }],
        accounts: [],
      });
    if (path === '/lean/skill-history')
      return ok({
        today,
        next_offset: null,
        events: [
          {
            version,
            target: row.target,
            assessment: assessment ?? null,
            has_signatures: !!assessment?.signatures,
            recorded_at: now,
            recorded_by: context.actor_sid,
            recorded_by_name: 'River',
          },
        ],
      });
    if (path === '/lean/save-target' && id) {
      if (
        query.expected_version !== version ||
        query.target.employee_id !== 'E-18' ||
        query.target.skill_id !== 'GAUGE'
      )
        return conflict;
      state.plan = query.target.planned_on;
      return ok({ outcome: 'saved', reference: 'E-18/GAUGE', revision: '2' });
    }
    if (path === '/lean/skills-upload' && id) {
      if (
        query.employee_id !== 'E-18' ||
        query.skill_id !== 'GAUGE' ||
        query.expected_version !== version ||
        query.data_base64 !== png
      )
        return conflict;
      state.upload = JSON.parse(raw);
      return ok({
        reference: query.upload_id,
        outcome: 'saved',
        revision: String(query.file.byte_length),
      });
    }
    if (path === '/lean/assess' && id) {
      if (
        !state.upload ||
        query.expected_version !== version ||
        query.upload_id !== state.upload.upload_id ||
        query.assessment.certificate?.sha256 !== state.upload.file.sha256
      )
        return conflict;
      state.record = JSON.parse(raw);
      return ok({ outcome: 'assessed', reference: 'E-18/GAUGE', revision: '2' });
    }
    if (path === '/lean/skills-file') {
      state.files.push(query);
      if (query.employee_id !== 'E-18' || query.version !== '2') return conflict;
      if (!query.skill_id)
        return ok({
          employee_id: 'E-18',
          skill_id: null,
          version: '2',
          photo: { mime: 'image/png', data: png, alt: 'Training portrait' },
        });
      if (query.skill_id !== 'GAUGE' || !state.record || !state.upload) return conflict;
      return ok({
        employee_id: state.wrong ? 'E-19' : 'E-18',
        skill_id: 'GAUGE',
        version: '2',
        offset: 0,
        data_base64: state.upload.data_base64,
        file: state.upload.file,
      });
    }
    if (path === '/lean/skills-matrix' && id) {
      if (
        query.expected_version !== String(matrixVersion) ||
        !!definition.archived !== !!query.restore
      )
        return conflict;
      if (query.restore) state.restored = true;
      definition = { ...definition, archived: !!query.archived, display: query.display };
      return ok({
        reference: definition.matrix_id,
        revision: String(++matrixVersion),
        outcome: 'saved',
      });
    }
    if (path === '/lean/skills-courses')
      return ok({ today, catalog: [], selected: null, skills: [] });
    if (path === '/lean/skills-report')
      return ok({ today, targets: [row], assignments: [], history: [], activity: [], goals: [] });
    if (path !== '/lean/skills-matrices') throw new Error('Unexpected route ' + path);
    const empty = {
      today,
      checked_at: now,
      next_offset: null,
      items: [],
      selected: null,
      supervisors: [],
      people: [],
      choices: [],
      targets: [],
    };
    if (query.analytics)
      return ok({
        ...empty,
        analytics: {
          since: '2026-11-26',
          expires_through: '2027-01-24',
          active_people: 1,
          recent_people: 1,
          assessments: 0,
          recent_assessments: 0,
          course_completions: 0,
          active_targets: 1,
          planned: state.plan ? 1 : 0,
          past_plan: 0,
          expired: 0,
          expiring: 0,
        },
      });
    if (query.training_items) {
      const permit: SkillsTrainingItem = {
        ...skill,
        procedure_id: null,
        course_id: null,
        revision: null,
        procedure_revision: null,
        title: null,
        level: null,
        check: null,
        trainer_check: null,
        renew_days: null,
        active_targets: 1,
      };
      const lesson: SkillsTrainingItem = {
        ...permit,
        skill_id: 'CARD',
        skill: 'Find job card',
        course_id: 'BAY-9',
        title: 'Find the right job',
        revision: '3',
        level: 2,
        check: 'trainer',
        trainer_check: false,
        procedure_id: 'INS-10',
        procedure_revision: '2',
        renew_days: 90,
        active_targets: 0,
      };
      const list: SkillsTrainingItem[] = [permit, lesson];
      if (matrixOnly)
        list.push({ ...permit, ...requirement, matrix_id: 'BAY-4', active_targets: 0 });
      const items = list.filter(
        (item) =>
          (!query.item_kind || !!item.procedure_id === (query.item_kind === 'linked')) &&
          (!query.search || item.skill.includes(query.search)),
      );
      return ok({ ...empty, training_items: items });
    }
    if (query.matrix_id) state.matrices++;
    const selected = query.matrix_id === definition.matrix_id;
    const details = selected || query.dashboard;
    const current = String(matrixVersion);
    const stamp = {
      matrix_id: definition.matrix_id,
      version: current,
      recorded_at: now,
      recorded_by: context.actor_sid,
      recorded_by_name: 'River',
      supervisor_name: supervisor.name,
      supervisor_active: true,
    };
    return ok({
      ...empty,
      ...(details
        ? {
            people: [profile],
            choices: [requirement],
            targets: matrixOnly || definition.archived || query.edit ? [] : [row],
          }
        : {}),
      ...(query.edit ? { supervisors: [supervisor] } : {}),
      ...(query.dashboard ? { dashboard: [definition] } : {}),
      items: selected
        ? []
        : [
            {
              ...stamp,
              name: definition.name,
              archived: definition.archived,
              people_count: 1,
              skill_count: 1,
            },
          ],
      selected: selected
        ? {
            ...stamp,
            definition,
            latest_version: current,
            ...(!definition.archived && !query.edit ? { qr: grid } : {}),
          }
        : null,
    });
  });
  await home(page);
  await nav(page, 'Skills').click();
  const area = page.locator('.lean-area');
  return { area, state };
}

test('Skills evidence · find equipment before any assignment and open the right matrix for its first target @skills-walkthrough', async ({
  page,
}) => {
  const { area, state } = await visit(page, true);
  await button(area, 'Courses').click();
  await button(area, 'Training items').click();
  await area.getByRole('searchbox', { name: 'Find a skill, procedure or course' }).fill('Forklift');
  await button(area, 'Search items').click();
  const table = area.getByRole('table', { name: 'Training items' });
  await expect(table).toContainText('Forklift equipment check');
  await expect(table).not.toContainText('Find job card');
  await expect(button(table, 'Change material')).toHaveCount(0);
  await button(table, 'Set targets in matrix').click();
  await expect(area.getByRole('heading', { name: 'First shift at Bay 4' })).toBeVisible();
  await expect(
    area.getByRole('button', { name: /Eli Sample.*Forklift equipment check.*Set target/ }),
  ).toBeVisible();
  expect(state.matrices).toBeGreaterThan(0);
  expect(state.writes).toEqual([]);
});

test('Skills evidence · scan a private matrix label, witness a certificate and verify the original @skills-walkthrough', async ({
  page,
}) => {
  const { area, state } = await visit(page);
  await button(area, 'Named matrices').click();
  await button(area, 'Training dashboard').click();
  await expect(area.getByTitle('Export the full training dashboard')).toBeEnabled();
  const dashboard = area.getByRole('table', { name: 'Training dashboard by matrix' });
  await expect(dashboard).toContainText('0 of 1');
  await button(dashboard, 'First shift at Bay 4').click();
  await area.getByText('Print a station QR code', { exact: true }).click();
  const slip = area.locator('.lean-preview .sm-slip');
  await expect(slip).toContainText('MATRIX/BAY-4');
  await expect(slip).not.toContainText(/Eli Sample|E-18|0017|Inspection|Sam Supervisor|GAUGE/);
  const qr = await slip.getByRole('img', { name: 'Skills matrix MATRIX/BAY-4' }).screenshot();
  await button(area, 'All matrices').click();
  const before = state.matrices;
  await button(area, 'Scan code').click();
  const dialog = area.getByRole('dialog', { name: 'Scan code' });
  await dialog
    .getByLabel('QR photo')
    .setInputFiles({ name: 'bay.png', mimeType: 'image/png', buffer: qr });
  await expect(dialog).toContainText('MATRIX/BAY-4');
  await button(dialog, 'Use code').click();
  await expect(area.getByLabel('Scan or type a matrix code')).toHaveValue('MATRIX/BAY-4');
  expect(state.matrices).toBe(before);
  await button(area, 'Open matrix').click();
  const mode = area.getByLabel('Show levels as');
  await expect(mode).toHaveValue('circles');
  const entry = area.getByRole('button', { name: /Eli Sample.*Open training record/ });
  await mode.selectOption('percent');
  await expect(entry).toContainText('75%');
  await mode.selectOption('levels');
  await expect(entry).toContainText('— / 3');
  await entry.click();
  await area.getByLabel('Assessed level').selectOption('3');
  await area.getByLabel('Evidence type').selectOption('certificate');
  await area.getByLabel('Training evidence').fill('External inspection permit');
  await area.getByLabel('Attach external certificate').setInputFiles({
    name: 'permit.png',
    mimeType: 'image/png',
    buffer: Buffer.from(png, 'base64'),
  });
  await expect(area.getByText(/permit.png · PNG/)).toBeVisible();
  const trainer = area.getByRole('textbox', { name: 'Trainer signature', exact: true });
  const operator = area.getByRole('textbox', {
    name: 'Operator signature · Eli Sample',
    exact: true,
  });
  await trainer.fill('Sam Trainer');
  await operator.fill('Eli Sample');
  await area.getByLabel('Trainer or provider').fill('External trainer');
  await expect(trainer).toHaveValue('');
  await expect(operator).toHaveValue('');
  await trainer.fill('Sam Trainer');
  await operator.fill('Eli Sample');
  await area.getByRole('checkbox', { name: /I verified this evidence/ }).check();
  expect(state.writes).toEqual([]);
  await button(area, 'Record assessment').click();
  await expect(area.getByText('1 of 1 expectations met')).toBeVisible();
  expect(state.writes).toEqual(['/lean/skills-upload', '/lean/assess']);
  expect(state.record?.assessment.signatures).toMatchObject({
    trainer: { name: 'Sam Trainer' },
    operator: { name: 'Eli Sample' },
  });
  expect(JSON.stringify(state.record)).not.toContain(png);
  await entry.click();
  await expect(area.getByText('Signed · Sam Trainer')).toBeVisible();
  await expect(area.getByText('Signed · Eli Sample')).toBeVisible();
  expect(state.files).toEqual([]);
  await page.evaluate(() => {
    document.addEventListener(
      'click',
      (event) => {
        if (event.target instanceof HTMLAnchorElement && event.target.download) {
          event.preventDefault();
          document.body.dataset.trainingDownload = event.target.download;
        }
      },
      true,
    );
  });
  state.wrong = true;
  await button(area, 'Download certificate').click();
  await expect(area.getByText(/does not match this training record/)).toBeVisible();
  await expect(page.locator('body')).not.toHaveAttribute('data-training-download', /.+/);
  state.wrong = false;
  await button(area, 'Download certificate').click();
  await expect(page.locator('body')).toHaveAttribute(
    'data-training-download',
    'Training_certificate_GAUGE_V2.png',
  );
  expect(state.files).toEqual(
    Array(2).fill({ employee_id: 'E-18', skill_id: 'GAUGE', version: '2', offset: 0 }),
  );
});

test('Skills evidence · restore a matrix and open its saved format by the same code @skills-walkthrough', async ({
  page,
}) => {
  const { area, state } = await visit(page);
  await button(area, 'Named matrices').click();
  const lookup = area.getByLabel('Scan or type a matrix code');
  await lookup.fill('SOP/INS-10');
  await expect(button(area, 'Open matrix')).toBeDisabled();
  await lookup.fill('BAY-4');
  await button(area, 'Open matrix').click();
  await button(area, 'Archive matrix').click();
  await button(area, 'Confirm archive').click();
  await expect(area.getByText('Print a station QR code', { exact: true })).toHaveCount(0);
  await button(area, 'Restore matrix').click();
  await area.getByLabel('Default display for this matrix and QR').selectOption('percent');
  await button(area, 'Confirm restore').click();
  await expect(area.getByText('Version 3 of 3')).toBeVisible();
  await button(area, 'All matrices').click();
  await lookup.fill('MATRIX/BAY-4');
  await button(area, 'Open matrix').click();
  await expect(area.getByLabel('Show levels as')).toHaveValue('percent');
  expect(state.restored).toBe(true);
  expect(state.writes).toEqual(['/lean/skills-matrix', '/lean/skills-matrix']);
});

test('Skills evidence · find an employee by department, reveal a portrait and review a training item @skills-walkthrough', async ({
  page,
}) => {
  const { area, state } = await visit(page);
  await button(area, 'People').click();
  await area.getByLabel('Find a person, station or shift').fill('Inspection');
  await expect(area.getByText('Clock 0017')).toBeVisible();
  expect(state.files).toEqual([]);
  await button(area, 'View photo of Eli Sample · E-18').click();
  await expect(area.getByRole('img', { name: 'Training portrait' })).toBeVisible();
  await button(area, 'Hide photo of Eli Sample · E-18').click();
  await expect(area.getByRole('img', { name: 'Training portrait' })).toHaveCount(0);
  expect(state.files).toEqual([{ employee_id: 'E-18', version: '2' }]);
  await button(area, 'Courses').click();
  await button(area, 'Training items').click();
  const table = area.getByRole('table', { name: 'Training items' });
  await expect(table).toContainText('Inspect clip');
  await expect(table).toContainText('No active targets');
  await area.getByLabel('Item type').selectOption('linked');
  await expect(table).not.toContainText('Inspect clip');
  await expect(table).toContainText('INS-10');
  await area.getByLabel('Item type').selectOption('other');
  await expect(table).toContainText('No course');
  await button(table, 'Review coverage').click();
  await expect(area.getByLabel('Skill ID', { exact: true })).toHaveValue('GAUGE');
  expect(state.writes).toEqual([]);
});

test('Skills evidence · plan an individual check and see it once in account totals @skills-walkthrough', async ({
  page,
}) => {
  const { area, state } = await visit(page);
  await button(area, 'Named matrices').click();
  await button(area, 'First shift at Bay 4').click();
  await area.getByRole('button', { name: /Eli Sample.*Open training record/ }).click();
  await button(area, 'Edit target').click();
  await area.getByLabel('Individual training date').fill('2026-12-27');
  await button(area, 'Save target').click();
  await expect(area.getByText(/Training planned 2026-12-27/)).toBeVisible();
  await expect(area.getByText('0 of 1 expectations met')).toBeVisible();
  await button(area, 'All matrices').click();
  await button(area, 'Training analytics').click();
  const table = area.getByRole('table', { name: 'Training activity' });
  await expect(
    table
      .getByRole('row', { name: /Planned training/ })
      .getByRole('cell')
      .first(),
  ).toHaveText('1');
  await expect(
    table
      .getByRole('row', { name: /All assessments/ })
      .getByRole('cell')
      .first(),
  ).toHaveText('0');
  await expect(table).not.toContainText('Eli Sample');
  expect(state.writes).toEqual(['/lean/save-target']);
});
