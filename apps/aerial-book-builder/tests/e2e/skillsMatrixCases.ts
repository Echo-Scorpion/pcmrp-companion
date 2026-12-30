import { expect, test, type Page } from '@playwright/test';
import type {
  SkillsMatrixDefinition,
  SkillsMatrixEdition,
  SkillsMatrixSave,
  SkillsMatricesQuery,
} from '../../src/service/generated/types.gen';
import { button, home, nav } from './guideMovie';
import { pilotFor } from './pilotFixture';

const people = [
  { employee_id: 'E-18', employee: 'Eli Sample', station: 'Bay 4', shift: 'Day' },
  { employee_id: 'E-19', employee: 'Robin Sample', station: 'Bay 4', shift: 'Night' },
];
const gauge = { skill_id: 'GAUGE', skill: 'Inspect clip' };
const today = '2026-12-25';
const now = today + 'T12:00:00Z';
const supervisor = { sid: 'S-1-5-21-1-2-3-1005', name: 'Sam Supervisor' };

async function visit(page: Page, liveBoard = false) {
  const share = { version: 0, active: false, offline: false };
  const log: { id: string; raw: string }[] = [];
  const records = new Map<string, SkillsMatrixEdition[]>();
  const receipts = new Map<string, object>();
  const state = { level: 3, reads: 0, lose: false };
  await page.clock.install();
  await pilotFor(page, ['skills']);
  await page.exposeFunction('__leanService', (path: string, raw: string, id?: string) => {
    const query: SkillsMatricesQuery = JSON.parse(raw);
    const context = query.expected_context;
    const ok = (values: object) => ({
      status: 200,
      data: { contract: 'companion-v1', context, ...values },
    });
    const conflict = { status: 409, data: { error: 'stale_lean' } };
    if (liveBoard && path === '/lean/skills-boards' && !id) {
      const token = 'A'.repeat(32);
      return ok({
        version: String(share.version),
        can_manage: true,
        available: true,
        active: share.active && !share.offline,
        ...(share.active &&
          !share.offline && {
            token,
            url: 'https://matrices.example/posted/#matrix=' + token,
            names: 'initials',
            expires_at: '2030-01-05T00:00:00Z',
            qr: [
              '1111111010000111010111000110101111111',
              '1000001000100100100101100010101000001',
              '1011101001011011011001010011101011101',
              '1011101011101100001000010101001011101',
              '1011101011101010011000111111101011101',
              '1000001010101000010100000110101000001',
              '1111111010101010101010101010101111111',
              '0000000011100101100101011011000000000',
              '1000101111100000100110101100011111001',
              '1110010101111010001100000010101010010',
              '0110111010001111010101111111001100100',
              '0101010001001101111111110001100000110',
              '1011001110111000010011101000011100011',
              '0011110011101110100010010111100011001',
              '0110011101011111010011110001010111100',
              '1101110010111101111111011010100110100',
              '1011011101001100001000111100011111101',
              '1000000101111010100111000110101010010',
              '1111111100000000111010011011010100100',
              '0110100000110100010001010011100000110',
              '1000011100000011010111101000011100000',
              '1111100101111000110010110101110110001',
              '1000111101011111001001110001010111100',
              '0000110001011011000011010011100110100',
              '1110001111001011100110101101011111101',
              '1101110100110010001100000010101010000',
              '0011101000101011000100111001000100100',
              '0010100101011111110111010001110000110',
              '1110001011100010110011100000111110000',
              '0000000011100011001000110110100010001',
              '1111111011111011110011111000101010000',
              '1000001001100111111011011010100011100',
              '1011101011000101001110111100111111101',
              '1011101001101000110110000110111100001',
              '1011101001111110110011011001101000100',
              '1000001000000110011001110011110010110',
              '1111111010011001110111101001011100011',
            ],
          }),
      });
    }
    if (liveBoard && path === '/lean/skills-board' && id) {
      const command = JSON.parse(raw);
      if (command.expected_version !== String(share.version)) return conflict;
      expect(command.confirmed).toBe(true);
      if (command.days)
        expect(command).toMatchObject({ names: 'initials', days: 15, expected_matrix: '1' });
      share.active = !!command.days;
      return ok({
        reference: command.matrix_id,
        outcome: 'saved',
        revision: String(++share.version),
      });
    }
    const target = { ...people[0], ...gauge, level: 4 };
    const row = {
      target,
      version: '3',
      assessed_on: today,
      level: state.level,
      expires_on: '2027-01-05',
      gaps: state.level < 4 ? ['below_target'] : [],
      assessed_revision: null,
      current_revision: null,
      reverify_since: null,
    };
    if (path === '/lean/skills') return ok({ today, items: [row], next_offset: null });
    if (path === '/lean/skills-mine')
      return ok({ today, linked: false, targets: [], assignments: [] });
    if (path === '/lean/skill-history')
      return ok({
        today,
        events: [
          {
            version: '3',
            target,
            assessment: {
              kind: 'observed',
              level: state.level,
              evidence: 'Inspected first part',
              assessed_on: today,
            },
            recorded_at: now,
            recorded_by: context.actor_sid,
            recorded_by_name: 'River',
          },
        ],
        next_offset: null,
      });
    if (path === '/lean/skills-matrix' && id) {
      log.push({ id, raw });
      if (receipts.has(id)) return ok(receipts.get(id)!);
      const { expected_context, expected_version, ...submitted } = JSON.parse(
        raw,
      ) as SkillsMatrixSave;
      const previous = records.get(submitted.matrix_id) ?? [];
      if (Number(expected_version) !== previous.length) return conflict;
      const definition: SkillsMatrixDefinition = {
        ...submitted,
        copied_from: submitted.copied_from ?? previous.at(-1)?.definition.copied_from,
      };
      const version = String(previous.length + 1);
      const entry: SkillsMatrixEdition = {
        ...(liveBoard && { qr: ['001'.repeat(7)] }),
        definition,
        matrix_id: submitted.matrix_id,
        version,
        latest_version: version,
        supervisor_name: submitted.supervisor_sid === supervisor.sid ? supervisor.name : 'River',
        supervisor_active: true,
        recorded_at: now,
        recorded_by: expected_context.actor_sid,
        recorded_by_name: 'River',
      };
      records.set(entry.matrix_id, [...previous, entry]);
      const receipt = { outcome: 'saved', reference: submitted.matrix_id, revision: version };
      receipts.set(id, receipt);
      if (state.lose) {
        state.lose = false;
        return { status: 503, data: { error: 'capacity' } };
      }
      return ok(receipt);
    }
    if (path !== '/lean/skills-matrices' || id) throw new Error('Unexpected Skills route ' + path);
    state.reads++;
    const history = records.get(query.matrix_id ?? '') ?? [];
    const edition = query.version ? history[Number(query.version) - 1] : history.at(-1);
    const selected = edition ? { ...edition, latest_version: String(history.length) } : null;
    const items = [...records.values()]
      .map((history) => history.at(-1)!)
      .filter(
        ({ definition: d }) =>
          !!d.archived === !!query.archived &&
          d.name.toLowerCase().includes((query.search ?? '').toLowerCase()),
      )
      .map(({ definition: d, ...rest }) => ({
        ...rest,
        name: d.name,
        archived: !!d.archived,
        people_count: d.employees.length,
        skill_count: d.skills.length,
      }));
    const matrix = selected?.definition;
    const live =
      matrix && !matrix.archived && !query.edit && selected?.latest_version === selected?.version;
    return ok({
      today,
      checked_at: now,
      selected,
      next_offset: null,
      items: query.edit || selected ? [] : items,
      supervisors: query.edit ? [{ sid: context.actor_sid, name: 'River' }, supervisor] : [],
      people: people.filter((p) => query.edit || matrix?.employees.includes(p.employee_id)),
      choices: query.edit || matrix ? [gauge] : [],
      targets: live && matrix.employees.includes('E-18') ? [row] : [],
    });
  });
  await home(page);
  await nav(page, 'Skills').click();
  const area = page.locator('.lean-area');
  await button(area, 'Named matrices').click();
  async function create(format?: SkillsMatrixDefinition['display']) {
    await button(area, 'New matrix').click();
    await area.getByLabel('Matrix name').fill('Bay four');
    if (format)
      await area
        .getByRole('combobox', { name: 'Default display for this matrix and QR', exact: true })
        .selectOption(format);
    await area.getByLabel('Accountable supervisor').selectOption(supervisor.sid);
    await area.getByRole('checkbox', { name: /Eli Sample/ }).check();
    await area.getByRole('checkbox', { name: /Robin Sample/ }).check();
    await area.getByRole('checkbox', { name: /Inspect clip/ }).check();
    await area.getByLabel(/Level 3 ·/).fill('Inspect a clip without help');
    await button(area, 'Save matrix').click();
  }
  return { area, records, log, create, state, share };
}

if (process.env.COMPANION_SKILLS_HANDOFF === '1') {
  test('Skills handoff · read the displayed QR, require a staff trainer and refresh the same posted matrix @skills-walkthrough', async ({
    page,
    browser,
  }) => {
    const { verifyBoardHandoff } = await import('./skillsBoardHandoff');
    const { area, create, records, share, state, log } = await visit(page, true);
    state.level = 1;
    await create('percent');
    await expect(area.getByText('0 of 2 expectations met')).toBeVisible();
    const format = area.getByRole('combobox', { name: 'Show levels as', exact: true });
    await expect(format).toHaveValue('percent');
    const point = area
      .getByRole('table', { name: 'Team level coverage', exact: true })
      .getByRole('button', { name: /Eli Sample.*Inspect clip.*1 \/ 3.*Open training record/ });
    await expect(point.locator('strong')).toHaveText('25% / 75%');
    await expect(point).toContainText('Individual target 4');
    await format.selectOption('circles');
    const circles = point.locator('.skills-wheel');
    await expect(circles).toHaveCount(2);
    await expect(circles.nth(0)).toHaveCSS('background-image', /90deg/);
    await expect(circles.nth(1)).toHaveCSS('background-image', /270deg/);
    await format.selectOption('levels');
    await expect(point.locator('strong')).toHaveText('1 / 3');
    await expect(point).toHaveAttribute('data-status', 'gap');
    await expect(area.getByText('0 of 2 expectations met')).toBeVisible();
    expect(log).toHaveLength(1);
    expect(state.level).toBe(1);
    await area.getByText('Share a live matrix by QR code').click();
    await button(area, 'Set up live link').click();
    await area.getByLabel('Days of access').fill('15');
    await area.getByLabel('I reviewed the team and approve sharing these results.').check();
    await button(area, 'Share live matrix').click();
    await expect(button(area, 'Revoke live link')).toBeVisible();
    const [edition] = [...records.values()].flat();
    await verifyBoardHandoff(browser, area, edition, share, state);
  });
}

test('Skills matrices · share current levels on a phone and stop an outdated print @unattended', async ({
  page,
}, info) => {
  const { area, create, share } = await visit(page, true);
  await create();
  await expect(area.getByText('1 of 2 expectations met')).toBeVisible();
  await area.getByText('Share a live matrix by QR code').click();
  await button(area, 'Set up live link').click();
  const allow = button(area, 'Share live matrix');
  await expect(allow).toBeDisabled();
  await area.getByLabel('Days of access').fill('15');
  await expect(area.getByLabel('Show people as')).toHaveValue('initials');
  await area.getByLabel('I reviewed the team and approve sharing these results.').check();
  await allow.click();
  await expect(button(area, 'Revoke live link')).toBeVisible();
  await page.evaluate(() => {
    window.print = () => sessionStorage.setItem('board-printed', 'yes');
  });
  await area
    .locator('details')
    .filter({ hasText: 'Share a live matrix by QR code' })
    .screenshot({ path: info.outputPath('live-board.png') });
  share.offline = true;
  await button(area, 'Print live matrix code').click();
  await expect(area.getByText(/This link has changed/)).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.getItem('board-printed'))).toBeNull();
  share.offline = false;
  await button(area, 'Revoke live link').click();
  await area.getByLabel('I want to remove access now.').check();
  await button(area, 'Stop sharing').click();
  await expect(area.getByText('The live link has been revoked.')).toBeVisible();
  await expect(button(area, 'Print live matrix code')).toHaveCount(0);
});

test('Skills matrices · follow results to evidence, revise, copy and archive without copying achievements @skills-walkthrough', async ({
  page,
}) => {
  const { area, records, log, create } = await visit(page);
  await create();
  await expect(area.getByText('1 of 2 expectations met')).toBeVisible();
  await expect(area.getByText(/Supervisor · Sam Supervisor/)).toBeVisible();
  await area.getByRole('button', { name: /Eli Sample.*Open training record/ }).click();
  await expect(area.getByRole('heading', { name: 'Eli Sample · Inspect clip' })).toBeVisible();
  await expect(area.getByText('Inspected first part')).toBeVisible();
  await button(area, 'Back').click();
  await area.getByRole('button', { name: /Robin Sample.*Set target/ }).click();
  await expect(area.getByLabel('Employee ID', { exact: true })).toHaveValue('E-19');
  await expect(area.getByLabel('Skill ID', { exact: true })).toHaveValue('GAUGE');
  await expect(area.getByRole('combobox', { name: 'Target level', exact: true })).toHaveValue('3');
  await button(area, 'Cancel').click();
  await button(area, 'Edit matrix').click();
  await area.getByLabel(/Required level for Inspect clip/).selectOption('4');
  await button(area, 'Save matrix').click();
  await expect(area.getByText('0 of 2 expectations met')).toBeVisible();
  await button(area, 'Previous version').click();
  await expect(area.getByText('Version 1 of 2')).toBeVisible();
  await expect(area.getByText(/Inspect a clip without help/)).toBeVisible();
  await expect(area.getByRole('table', { name: 'Team level coverage' })).toHaveCount(0);
  await button(area, 'Current matrix').click();
  await button(area, 'Copy matrix').click();
  await area.getByLabel('Matrix name').fill('Evening turn');
  await button(area, 'Save matrix').click();
  await expect(area.getByRole('heading', { name: 'Evening turn' })).toBeVisible();
  await button(area, 'Archive matrix').click();
  await button(area, 'Confirm archive').click();
  await expect(area.getByRole('heading', { name: 'Evening turn · Archived' })).toBeVisible();
  await button(area, 'All matrices').click();
  await expect(button(area, 'Bay four')).toBeVisible();
  await area.getByLabel('Show matrices').selectOption('archived');
  await expect(button(area, 'Evening turn')).toBeVisible();
  await expect(button(area, 'Bay four')).toHaveCount(0);
  const [first, second] = [...records.values()];
  expect([first.length, second.length]).toEqual([2, 2]);
  expect(second[1].definition.copied_from).toEqual({ matrix_id: first[0].matrix_id, version: '2' });
  expect(log).toHaveLength(4);
  expect(JSON.stringify(log)).not.toMatch(/achieved|assessed_on|evidence|expires_on/);
});

test('Skills matrices · preserve unsaved edits on a version conflict and review the latest definition @skills-walkthrough', async ({
  page,
}) => {
  const { area, records, log, create } = await visit(page);
  await create();
  await button(area, 'Edit matrix').click();
  const name = area.getByLabel('Matrix name');
  await name.fill('My draft');
  const history = [...records.values()][0];
  history.push({
    ...history[0],
    version: '2',
    latest_version: '2',
    definition: { ...history[0].definition, name: 'Another supervisor’s changes' },
  });
  await button(area, 'Save matrix').click();
  await expect(area.getByRole('alert')).toContainText('Someone changed this record');
  await expect(name).toHaveValue('My draft');
  await button(area, 'Refresh choices').click();
  await expect(area.getByText(/Your draft cannot replace/)).toBeVisible();
  await expect(name).toHaveValue('My draft');
  await expect(button(area, 'Save matrix')).toBeDisabled();
  await button(area, 'Discard draft and view current matrix').click();
  await expect(area.getByRole('heading', { name: 'Another supervisor’s changes' })).toBeVisible();
  expect(log).toHaveLength(2);
  expect(history).toHaveLength(2);
});

test('Skills matrices · verify a lost save, refresh only while visible and clear on supervisor access loss @skills-walkthrough', async ({
  page,
}) => {
  const { area, log, create, state } = await visit(page);
  state.lose = true;
  await create();
  await button(area, 'Verify original save').click();
  await expect(area.getByRole('heading', { name: 'Save confirmed' })).toBeVisible();
  await button(area, 'Continue').click();
  expect(log).toHaveLength(2);
  expect(log[1]).toEqual(log[0]);
  await button(area, 'Named matrices').click();
  await button(area, 'Bay four').click();
  await expect(area.getByText('1 of 2 expectations met')).toBeVisible();
  state.level = 2;
  await page.clock.fastForward(61_000);
  await expect(area.getByText('0 of 2 expectations met')).toBeVisible();
  async function visible(state: 'hidden' | 'visible') {
    await page.evaluate((value) => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value });
      document.dispatchEvent(new Event('visibilitychange'));
    }, state);
  }
  await visible('hidden');
  const before = state.reads;
  await page.clock.fastForward(121_000);
  expect(state.reads).toBe(before);
  state.level = 4;
  await visible('visible');
  await expect(area.getByText('1 of 2 expectations met')).toBeVisible();
  await page.evaluate(() => {
    const settings = window.__pilotSettings!;
    settings.settings[0].supervisors = [];
    settings.revision = '2';
  });
  await page.clock.fastForward(31_000);
  await expect(area.getByRole('heading', { name: 'My training' })).toBeVisible();
  await expect(button(area, 'Named matrices')).toHaveCount(0);
  await expect(area).not.toContainText(/Bay four|Robin Sample|Sam Supervisor/);
});
