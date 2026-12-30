import { writeFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { button, home, nav } from './guideMovie';
import { attachPracticeDiagram } from './leanGuideFixture';
import { renderedPages } from './purchasingMrpCases';
import { operator, supervisor, taskEmployee, taskFixture } from './taskGuideFixture';

async function printCard(page: Page, name: string) {
  await page.evaluate(() => {
    window.print = () => {
      const paper = document.querySelector('body > .lean-paper');
      if (!paper) throw new Error('No verified print document');
      const copy = document.createElement('template');
      copy.id = 'task-pages';
      copy.content.append(paper.cloneNode(true));
      document.body.append(copy);
    };
  });
  await button(page, 'Print or save PDF').click();
  const copy = page.locator('template#task-pages');
  await expect(copy).toHaveCount(1);
  await expect(page.locator('body > .lean-paper')).toHaveCount(0);
  await copy.evaluate((node) => {
    if (!(node instanceof HTMLTemplateElement)) throw new Error('Missing page snapshot');
    document.body.append(node.content);
    node.remove();
  });
  try {
    const pdf = await page.pdf({
      path: test.info().outputPath(name + '.pdf'),
      format: 'Letter',
      preferCSSPageSize: true,
      printBackground: true,
    });
    const pages = await renderedPages(pdf);
    expect(pages).toHaveLength(2);
    expect(pages[0]).toContain('TO DO');
    expect(pages[1]).toContain('DONE');
    for (const text of pages) {
      for (const label of ['Verify clip spacing', 'Bay 4', 'Jules', 'Revision 3', 'J-55', 'TASK/'])
        expect(text).toContain(label);
      expect(text).not.toMatch(/Connected|Back to task|Print or save PDF/);
    }
  } finally {
    await page
      .locator('body > .lean-paper')
      .evaluateAll((nodes) => nodes.forEach((node) => node.remove()));
  }
}

async function checkWidth(page: Page) {
  const size = await page
    .locator('.lean-area')
    .evaluate((node) => node.scrollWidth - node.clientWidth);
  expect(size).toBeLessThanOrEqual(1);
}

test('Track tasks · return to a check and remove hidden restrictions by keyboard @unattended', async ({
  page,
}) => {
  const fixture = taskFixture();
  const queries: Record<string, unknown>[] = [];
  await page.exposeFunction('__leanService', (path: string, raw: string, commandId?: string) => {
    if (path === '/lean/task-board') queries.push(JSON.parse(raw));
    return fixture.handle(path, raw, commandId);
  });
  await taskEmployee(page, supervisor);
  await page.setViewportSize({ width: 1280, height: 800 });
  await home(page);
  await nav(page, 'Procedures').click();
  const area = page.locator('.lean-area');
  await button(area, 'Track tasks').click();
  await button(area, 'Assign task').press('Enter');
  await area
    .getByRole('combobox', { name: 'Approved procedure', exact: true })
    .selectOption('INS-10');
  await area.getByRole('combobox', { name: 'Employee', exact: true }).selectOption(operator.sid);
  await expect(area.locator('.task-summary')).toContainText('Jules');
  await area.getByLabel('Due date', { exact: true }).fill('2027-03-14');
  await area.getByLabel('Due time', { exact: true }).fill('02:30');
  await expect(area.locator('.task-schedule-note')).toContainText('3:30 AM CDT');
  await area.getByLabel('Due date', { exact: true }).fill('2027-03-12');
  await area.getByLabel('Due time', { exact: true }).fill('09:00');
  await button(area, 'Assign task').press('Enter');
  await expect(area.getByText(/Task assigned\./)).toBeVisible();
  await button(area, 'Back').press('Enter');
  await button(area, 'Show all tasks').press('Enter');
  await page.setViewportSize({ width: 880, height: 690 });
  const board = area.getByRole('region', { name: 'Task board' });
  const check = button(board, 'View task');
  await expect(check).toHaveAccessibleDescription(/Verify clip spacing.*Bay 4.*Jules/);
  await check.press('Enter');
  await expect(area.getByText('Task details', { exact: true })).toBeVisible();
  await button(area, 'Back').press('Enter');
  await expect(check).toBeFocused();
  await board.getByRole('combobox', { name: 'Sort by' }).selectOption('missed');
  await button(board, 'More filters').press('Enter');
  await board.getByRole('combobox', { name: 'Employee', exact: true }).selectOption(operator.sid);
  await board.getByLabel('Station', { exact: true }).fill('Bay 4');
  await board.getByLabel('Due from').fill('2027-03-13');
  await board.getByLabel('Due through').fill('2027-03-12');
  await expect(board.getByText('Choose a start date on or before the end date.')).toBeVisible();
  await button(board, 'Hide filters').press('Enter');
  const filters = board.getByRole('group', { name: 'Filters', exact: true });
  await expect(filters.getByRole('button')).toHaveCount(4);
  await filters.getByRole('button', { name: /Remove · Due from/ }).press('Enter');
  await expect(button(board, 'More filters')).toBeFocused();
  await expect(filters.getByRole('button')).toHaveCount(3);
  await expect(check).toBeVisible();
  expect(queries.at(-1)).toMatchObject({
    view: 'work',
    worker_sid: operator.sid,
    station: 'Bay 4',
    to_on: '2027-03-12',
    prioritize_missed: true,
    offset: 0,
  });
  expect(queries.at(-1)).not.toHaveProperty('from_on');
  await checkWidth(page);
  const scope = board.getByRole('combobox', { name: 'Show', exact: true });
  await scope.selectOption('mine');
  await expect(filters.getByRole('button', { name: /Jules/ })).toHaveCount(0);
  await button(board, 'Reset').press('Enter');
  await expect(scope).toHaveValue('mine');
  await expect(filters).toHaveCount(0);
  await expect(board.getByText('No open checks in this view')).toBeVisible();
  expect(queries.at(-1)).toMatchObject({ view: 'work', mine: true });
  expect(
    fixture.requests.filter((path) => /task-(start|assign|change|submit)$/.test(path)),
  ).toEqual(['/lean/task-assign']);
});

test('Track tasks · quick completion from assignment through signed history by keyboard @unattended', async ({
  page,
  context,
}) => {
  const fixture = taskFixture({ simpleTask: true });
  const openTasks = async (screen: Page, person: typeof operator) => {
    await screen.exposeFunction('__leanService', fixture.handle);
    await taskEmployee(screen, person);
    await screen.setViewportSize({ width: 1100, height: 720 });
    await home(screen);
    await nav(screen, 'Procedures').press('Enter');
    const area = screen.locator('.lean-area');
    await button(area, 'Track tasks').press('Enter');
    return area;
  };
  const lead = await openTasks(page, supervisor);
  await button(lead, 'Assign task').press('Enter');
  const picker = lead.getByRole('combobox', { name: 'Approved procedure', exact: true });
  const allow = lead.getByRole('checkbox', { name: 'Allow quick completion' });
  await picker.selectOption('INS-20');
  await expect(allow).not.toBeChecked();
  await allow.press('Space');
  await expect(allow).toBeChecked();
  await picker.selectOption('INS-10');
  await expect(allow).toHaveCount(0);
  await picker.selectOption('INS-20');
  await expect(allow).not.toBeChecked();
  await allow.press('Space');
  await lead.getByRole('combobox', { name: 'Employee', exact: true }).selectOption(operator.sid);
  await lead.getByLabel('Serial or batch (optional)').fill('000042');
  await button(lead, 'Assign task').press('Enter');
  await expect(lead.getByText(/Task assigned\./)).toBeVisible();
  await expect(button(lead, 'I completed this task')).toHaveCount(0);
  const worker = await context.newPage();
  const floor = await openTasks(worker, operator);
  await button(floor, 'Open check').press('Enter');
  await expect(floor.getByRole('heading', { name: 'Return the gauge to its case' })).toBeVisible();
  await expect(floor.getByText(/Serial 000042/)).toBeVisible();
  const complete = button(floor, 'I completed this task');
  await expect(complete).toBeVisible();
  await button(floor, 'Start check').focus();
  await worker.keyboard.press('Shift+Tab');
  await expect(complete).toBeFocused();
  await checkWidth(worker);
  await worker.keyboard.press('Enter');
  await expect(floor.getByText('Recorded', { exact: true })).toBeVisible();
  await expect(floor.getByText('Completed', { exact: true })).toBeVisible();
  await expect(complete).toHaveCount(0);
  await button(lead, 'Refresh').press('Enter');
  for (const area of [floor, lead]) {
    const history = area.locator('.task-history');
    await expect(
      history.getByRole('heading', { name: /Passed · Jules · Quick completion/ }),
    ).toBeVisible();
    await expect(history.getByText(/Serial 000042 · en · R1/)).toBeVisible();
    await expect(history.locator('article')).toHaveCount(1);
  }
  expect(
    fixture.requests.filter((path) => /task-(start|assign|change|submit)$/.test(path)),
  ).toEqual(['/lean/task-assign', '/lean/task-submit']);
});

test('Track tasks · assign a recurring check, print, hold and recheck across two employees @unattended', async ({
  page,
  context,
}) => {
  test.setTimeout(180_000);
  const fixture = taskFixture({ proofRequired: true });
  await page.exposeFunction('__leanService', fixture.handle);
  await taskEmployee(page, supervisor);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.emulateMedia({ colorScheme: 'dark' });
  await home(page);
  await nav(page, 'Procedures').click();
  const lead = page.locator('.lean-area');
  await button(lead, 'Track tasks').click();
  await button(lead, 'Assign task').click();
  await lead
    .getByRole('combobox', { name: 'Approved procedure', exact: true })
    .selectOption('INS-10');
  await lead.getByRole('combobox', { name: 'Employee', exact: true }).selectOption(operator.sid);
  await expect(lead.getByLabel('Station', { exact: true })).toHaveValue('Bay 4');
  await lead.getByRole('combobox', { name: 'Repeat', exact: true }).selectOption('daily');
  await lead.getByLabel('First due date').fill('2027-03-12');
  await lead.getByLabel('Repeat through').fill('2027-03-14');
  await lead.getByLabel('Due time', { exact: true }).fill('09:00');
  await lead.getByLabel('Job (optional)').fill('J-55');
  await lead.getByLabel('What to check on the card').fill('Check the first clip before packing.');
  await expect(lead.getByText(/3 checks · Daily/)).toBeVisible();
  await checkWidth(page);
  await button(lead, 'Assign task').click();
  await expect(lead.getByText('Task assigned.', { exact: false })).toBeVisible();
  await expect(button(lead, 'Start check')).toHaveCount(0);
  await button(lead, 'Print Kamishibai card').click();
  await printCard(page, 'series');
  await lead.getByLabel('Card for').selectOption('date');
  await lead.getByLabel('Cut size').selectOption('small');
  const code = await lead.locator('svg.lean-qr').first().getAttribute('aria-label');
  expect(code).toMatch(/^TASK\/T[0-9A-F]{16}\/2027-03-12$/);
  await printCard(page, 'date');
  await button(lead, 'Back to task').click();

  const worker = await context.newPage();
  await taskEmployee(worker, operator, true);
  await worker.exposeFunction('__leanService', fixture.handle);
  await worker.setViewportSize({ width: 1100, height: 720 });
  await worker.emulateMedia({ colorScheme: 'light' });
  await worker.goto('/');
  await expect(worker.getByRole('navigation', { name: 'Workflows' })).toHaveAttribute(
    'data-navigation',
    'top',
  );
  await nav(worker, 'Production').click();
  await nav(worker, 'Procedures').click();
  const floor = worker.locator('.lean-area');
  await expect(button(floor, 'New procedure')).toHaveCount(0);
  const scan = floor.getByLabel('Scan station code or enter procedure ID');
  const writes = () => fixture.requests.filter((p) => /task-(start|submit|assign|change)$/.test(p));
  await scan.fill(code!);
  await scan.press('Enter');
  await expect(button(floor, 'Start check')).toBeVisible();
  expect(writes()).toEqual(['/lean/task-assign']);
  await button(floor, 'Back').click();
  await expect(button(floor, 'Assign task')).toHaveCount(0);
  await floor.getByRole('button', { name: 'Today 1' }).click();
  await expect(floor.getByText('Due soon', { exact: true })).toBeVisible();
  await worker.setViewportSize({ width: 880, height: 690 });
  await checkWidth(worker);
  await button(floor, 'Open check').click();
  await button(floor, 'Start check').click();
  await floor.getByLabel('Serial or batch (optional)').fill('000054');
  await button(floor, 'Next step').click();
  await floor.getByLabel('Step 2 result (mm)').fill('14.01');
  await expect(button(floor, 'Record failure and hold')).toBeDisabled();
  await floor.getByLabel('Explain the failed check').fill('Loose fixture at the left edge.');
  await expect(floor.getByLabel(/I performed this check/)).toBeDisabled();
  const resultPhoto = floor.getByLabel('Result photo', { exact: true });
  await attachPracticeDiagram(resultPhoto);
  await floor.getByLabel('Photo description', { exact: true }).fill('Gauge at 14.01');
  await floor.locator('.sop-observation summary').click();
  await floor
    .getByRole('textbox', { name: 'Comment · Step 2' })
    .fill('Set aside the measured clip');
  await attachPracticeDiagram(floor.getByLabel('Original evidence image', { exact: true }));
  await floor.getByLabel('Image description').fill('Loose fixture');
  await button(floor, 'Clear unfinished results').click();
  await expect(button(floor, 'Record failure and hold')).toBeDisabled();
  await button(floor, 'Keep results').click();
  await expect(floor.getByLabel('Step 2 result (mm)')).toHaveValue('14.01');
  await expect(floor.getByLabel('Image description')).toHaveValue('Loose fixture');
  await floor.getByLabel(/I performed this check/).check();
  await checkWidth(worker);
  await button(floor, 'Record failure and hold').click();
  await expect(floor.getByText('Failed · On hold', { exact: true })).toBeVisible();
  await expect(button(floor, 'Resolve hold for recheck')).toHaveCount(0);
  await button(lead, 'Refresh').click();
  await expect(lead.getByRole('img', { name: 'Loose fixture' })).toBeVisible();
  await expect(lead.getByText('Set aside the measured clip', { exact: true })).toBeVisible();
  await expect(lead.getByRole('img', { name: 'Gauge at 14.01', exact: true })).toBeVisible();
  await lead.getByLabel('What did you fix or verify?').fill('Tightened and verified the fixture.');
  await button(lead, 'Resolve hold for recheck').click();
  await expect(lead.getByText(/Resolution saved/)).toBeVisible();
  await button(floor, 'Refresh').click();
  await button(floor, 'Start recheck').click();
  await floor.getByLabel('Serial or batch (optional)').fill('000054');
  await button(floor, 'All steps').click();
  await expect(floor.getByLabel('Step 2 result (mm)')).toHaveValue('');
  await floor.getByLabel('Step 2 result (mm)').fill('12.50');
  await expect(floor.getByLabel(/I performed this check/)).toBeDisabled();
  await attachPracticeDiagram(resultPhoto);
  await floor.getByLabel('Photo description', { exact: true }).fill('Gauge at 12.50');
  await floor.getByLabel(/I performed this check/).check();
  await button(floor, 'Save completed check').click();
  await expect(floor.getByText('Completed', { exact: true })).toBeVisible();
  await worker.reload();
  await nav(worker, 'Production').click();
  await nav(worker, 'Procedures').click();
  await button(floor, 'Track tasks').click();
  await floor.getByRole('button', { name: 'Failed 1' }).click();
  await button(floor, 'View evidence').click();
  await expect(floor.getByText(/Tightened and verified/)).toBeVisible();
  await expect(floor.getByText(/12.50 mm/)).toBeVisible();
  await button(lead, 'Back').click();
  await lead.getByRole('button', { name: 'Completed 1' }).click();
  await button(lead, 'Export Excel').click();
  await expect(page.getByText('Excel workbook saved.')).toBeVisible();
  const book = await page.evaluate(
    () => window.__inventoryRequests.find((r) => r.method === 'service.export-excel')?.params,
  );
  expect(book?.sheets).toMatchObject([{ name: 'Tasks' }, { name: 'Activity' }, { name: 'Checks' }]);
  for (const text of [
    'J-55',
    '000054',
    'Loose fixture',
    'Gauge at 14.01',
    'Set aside the measured clip',
    'Gauge at 12.50',
    '14.01',
    '12.50',
    'Tightened and verified',
  ])
    expect(JSON.stringify(book)).toContain(text);
  const output = test.info().outputPath('task-workbook.json');
  await writeFile(output, JSON.stringify(book));
  await test.info().attach('task-workbook', { path: output, contentType: 'application/json' });
  fixture.revoke();
  await button(floor, 'Refresh').click();
  await expect(floor.getByText(/Access changed/)).toBeVisible();
  await expect(floor.getByText(/Loose fixture/)).toHaveCount(0);
});

test('Track tasks · assign a one-time station audit from an approved procedure and cancel with a reason @unattended', async ({
  page,
}) => {
  const fixture = taskFixture();
  await page.exposeFunction('__leanService', fixture.handle);
  await taskEmployee(page, supervisor);
  await page.setViewportSize({ width: 1280, height: 800 });
  await home(page);
  await nav(page, 'Procedures').click();
  await page.setViewportSize({ width: 960, height: 700 });
  const area = page.locator('.lean-area');
  await button(area, 'Verify clip spacing').click();
  await button(area, 'Assign task').click();
  await expect(area.getByRole('combobox', { name: 'Approved procedure' })).toHaveCount(0);
  await expect(area.getByRole('combobox', { name: 'Repeat', exact: true })).toHaveValue('once');
  await expect(area.getByLabel('Due date')).toHaveValue('2027-03-12');
  await expect(area.getByLabel('Due time', { exact: true })).toHaveValue('09:00');
  await expect(area.getByLabel('Repeat through')).toHaveCount(0);
  await expect(area.getByLabel('Station', { exact: true })).toHaveValue('Bay 4');
  await expect(area.getByLabel('Job (optional)')).toHaveValue('');
  await expect(button(area, 'Assign task')).toBeDisabled();
  await area.getByRole('combobox', { name: 'Employee', exact: true }).selectOption(operator.sid);
  await area.getByLabel('Due time', { exact: true }).fill('08:15');
  await expect(area.getByText(/may already be missed/)).toBeVisible();
  await area.getByLabel('Due time', { exact: true }).fill('09:00');
  await checkWidth(page);
  await button(area, 'Assign task').press('Enter');
  await expect(area.getByText('Station audit', { exact: false })).toBeVisible();
  await expect(area.getByText(/AUDIT-T0123456789ABCDEF/)).toBeVisible();
  await area.getByText('Hand off or cancel work').click();
  await area.getByRole('combobox', { name: 'Change', exact: true }).selectOption('cancel');
  await expect(button(area, 'Cancel this check')).toBeDisabled();
  await area.getByLabel('Why are you changing it?').fill('The line is closed for repairs.');
  await button(area, 'Cancel this check').click();
  await expect(area.getByText('The line is closed for repairs.')).toBeVisible();
  await expect(button(area, 'Print Kamishibai card')).toHaveCount(0);
  await button(area, 'Back').click();
  await area.getByRole('button', { name: 'Cancelled 1' }).click();
  await expect(area.getByText('Cancelled', { exact: true })).toBeVisible();
  expect(
    fixture.requests.filter((path) => /task-(start|assign|change|submit)$/.test(path)),
  ).toEqual(['/lean/task-assign', '/lean/task-change']);
});

test('Track tasks · a refused save and a lost receipt cannot complete a check twice @unattended', async ({
  page,
}) => {
  const fixture = taskFixture();
  const assignment = fixture.handle(
    '/lean/task-assign',
    JSON.stringify({
      expected_context: { actor_sid: supervisor.sid },
      worker_sid: operator.sid,
      procedure_id: 'INS-10',
      station: 'Bay 4',
      job: null,
      operation: 'Inspect',
      revision: '3',
      serial: null,
      instruction: null,
      schedule: {
        repeat: 'once',
        every: 1,
        first_on: '2027-03-12',
        through: null,
        due_time: '09:00',
        zone: 'America/Chicago',
        remind_minutes: 45,
      },
    }),
    'assign',
  );
  expect(assignment).toMatchObject({ status: 200, data: { outcome: 'saved' } });
  const attempts: { raw: string; id?: string }[] = [];
  let original: ReturnType<typeof fixture.handle> | undefined;
  await page.exposeFunction('__leanService', (path: string, raw: string, id?: string) => {
    if (path !== '/lean/task-submit') return fixture.handle(path, raw, id);
    attempts.push({ raw, id });
    if (attempts.length === 1) return { status: 409, data: { error: 'task_changed' } };
    if (!original) {
      original = fixture.handle(path, raw, id);
      throw new Error('Dropped synthetic receipt after saving');
    }
    if (id === attempts[1].id && raw === attempts[1].raw) return original;
    return { status: 409, data: { error: 'task_changed' } };
  });
  await taskEmployee(page, operator);
  await page.setViewportSize({ width: 1280, height: 720 });
  await home(page);
  const area = page.locator('.lean-area');
  const enter = async () => {
    await nav(page, 'Procedures').click();
    await button(area, 'Track tasks').click();
  };
  await enter();
  await button(area, 'Open check').click();
  await button(area, 'Start check').click();
  await button(area, 'Next step').click();
  const result = area.getByLabel('Step 2 result (mm)');
  await result.fill('12.50');
  const confirm = area.getByLabel(/I performed this check/);
  await confirm.check();
  const send = button(area, 'Save completed check');
  const passed = area.getByText(/Checks passed and saved|The saved check passed|^Completed$/);
  await send.click();
  await expect(area.getByText(/This task changed/)).toBeVisible();
  await expect(result).toHaveValue('12.50');
  await expect(passed).toHaveCount(0);
  await button(area, 'Back').click();
  await expect(area.getByRole('button', { name: 'Completed 0' })).toBeVisible();
  await button(area, 'Resume check').click();
  await button(area, 'Next step').click();
  await expect(result).toHaveValue('12.50');
  await expect(passed).toHaveCount(0);
  await expect(confirm).not.toBeChecked();
  await confirm.check();
  await send.click();
  await expect(area.getByRole('heading', { name: 'Verify the original save' })).toBeVisible();
  expect(original).toMatchObject({ status: 200, data: { outcome: 'recorded' } });
  await expect(send).toHaveCount(0);
  await expect(passed).toHaveCount(0);
  await nav(page, 'Inventory').click();
  await nav(page, 'Procedures').click();
  await expect(passed).toHaveCount(0);
  await button(area, 'Verify original save').click();
  await expect(area.getByRole('heading', { name: 'Save confirmed' })).toBeVisible();
  expect(attempts).toHaveLength(3);
  expect(attempts[1].id).toBeTruthy();
  expect(attempts[2]).toEqual(attempts[1]);
  expect(fixture.requests.filter((p) => p === '/lean/task-submit')).toHaveLength(1);
  await button(area, 'Continue').click();
  await page.reload();
  await enter();
  await area.getByRole('button', { name: 'Completed 1' }).click();
  await button(area, 'View evidence').click();
  await expect(area.getByText('Completed', { exact: true })).toBeVisible();
  await expect(area.getByText(/12.50 mm/)).toHaveCount(1);
  expect(attempts).toHaveLength(3);
  expect(
    fixture.requests.filter((p) => p.startsWith('/lean/skills') || p.includes('assessment')),
  ).toEqual([]);
});
