import { expect, test, type Page } from '@playwright/test';
import type { ProcedureResponse } from '../../src/service/generated/types.gen';
import { leanGuideHandler } from './leanGuideFixture';
import { registerConnectorFixture, exampleCode } from './connectorFixture';
import { pilotFor } from './pilotFixture';
import { button, home, nav } from './guideMovie';
import { openServiceWorkflow } from './serviceNavigation';

test('Agent connections · select four explicit scopes and change the selection before connecting @unattended', async ({
  page,
}) => {
  await pilotFor(page, ['agent-api', 'skills', 'procedures', 'kanban']);
  await registerConnectorFixture(page);
  await home(page);
  await nav(page, 'Agent connections').click();
  const panel = page.getByRole('region', { name: 'Agent connections', exact: true });
  const options = panel
    .getByRole('group', { name: 'Choose what this agent may read' })
    .getByRole('checkbox');
  await expect(options).toHaveCount(8);
  await expect(panel.locator('input:checked')).toHaveCount(0);
  const choices = [
    'Find approved procedures',
    'Read approved steps',
    'Check skills coverage',
    'View a released Kanban card',
  ];
  const inventory = panel.getByRole('checkbox', { name: /^Find inventory/ });
  for (const name of choices)
    await panel.getByRole('checkbox', { name: new RegExp('^' + name) }).check();
  await expect(inventory).toBeDisabled();
  await expect(panel.getByText('Choose up to four. 4 selected.')).toBeVisible();
  await expect(panel.getByText(/Clear one to choose another/)).toBeVisible();
  for (const name of choices)
    await panel.getByRole('checkbox', { name: new RegExp('^' + name) }).uncheck();
  await inventory.check();
  const code = panel.getByRole('textbox', { name: 'Process code' });
  await code.fill(exampleCode.toUpperCase());
  await button(panel, 'Allow for 10 minutes').click();
  await expect(panel.locator('.agent-last')).toContainText('FAB-001');
  await expect(panel.locator('.agent-last')).toContainText('A stock unit is unknown');
  await expect(button(panel, 'Disconnect')).toBeFocused();
  await button(panel, 'Disconnect').click();
  await expect(panel.getByRole('status')).toContainText('Access has ended');
  await expect(code).toBeFocused();
  const read = panel.getByRole('row').filter({ hasText: 'Find inventory' });
  await read.locator('summary').click();
  await expect(read.locator('details')).toContainText(/[0-9a-f]{64}/);
});

test('Agent connections · a process code with one extra character cannot approve a different code @unattended', async ({
  page,
}) => {
  await pilotFor(page, ['agent-api']);
  await registerConnectorFixture(page);
  await home(page);
  await nav(page, 'Agent connections').click();
  const panel = page.getByRole('region', { name: 'Agent connections', exact: true });
  const code = panel.getByRole('textbox', { name: 'Process code' });
  await panel.getByRole('checkbox', { name: 'Find inventory', exact: true }).check();
  const pasted = '4294967295-012345abcdef0';
  await code.fill(pasted);
  await expect(code).toHaveValue(pasted);
  await expect(code).toHaveAttribute('aria-invalid', 'true');
  await expect(code).toHaveAccessibleDescription(/Copy the whole code/);
  await expect(button(panel, 'Allow for 10 minutes')).toBeDisabled();
  await code.fill(exampleCode);
  await expect(code).toHaveAttribute('aria-invalid', 'false');
  await expect(button(panel, 'Allow for 10 minutes')).toBeEnabled();
});

test('Agent connections · cancel by keyboard and verify one lost revocation at its warning @unattended', async ({
  page,
}) => {
  await pilotFor(page, ['agent-api']);
  await registerConnectorFixture(page, { existingApproval: true, loseRevokeReply: true });
  await home(page);
  await nav(page, 'Agent connections').click();
  const panel = page.getByRole('region', { name: 'Agent connections', exact: true });
  const revoke = button(panel, 'Revoke access for Jordan Lee');
  await revoke.click();
  await expect(button(panel, 'Cancel')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(revoke).toBeFocused();
  await page.keyboard.press('Enter');
  await button(panel, 'Confirm revocation').click();
  const warning = panel.getByRole('region', { name: 'Check revocation' });
  await expect(warning.getByRole('heading')).toBeFocused();
  await expect(button(warning.getByRole('alert'), 'End an agent connection')).toBeVisible();
  await expect(button(panel, 'Allow for 10 minutes')).toHaveCount(0);
  await button(warning, 'Retry revocation').click();
  await expect(panel.getByRole('status')).toHaveText('Access revoked.');
  await expect(panel.getByRole('heading', { name: 'Your active approvals' })).toBeFocused();
  await expect(panel.getByText('No active approvals.')).toBeVisible();
  await expect(panel.getByRole('row').filter({ hasText: 'Revoke access' })).toHaveCount(1);
});

test('Agent connections · hidden modules stay unavailable even with a process code @unattended', async ({
  page,
}) => {
  await pilotFor(page, ['agent-api']);
  await registerConnectorFixture(page);
  await home(page);
  await nav(page, 'Agent connections').click();
  const panel = page.getByRole('region', { name: 'Agent connections', exact: true });
  await panel.getByRole('textbox', { name: 'Process code' }).fill(exampleCode);
  await expect(
    panel.getByRole('group', { name: 'Choose what this agent may read' }).getByRole('checkbox'),
  ).toHaveCount(4);
  await expect(panel.getByText('Find approved procedures')).toHaveCount(0);
  await expect(button(panel, 'Allow for 10 minutes')).toBeDisabled();
});

test('Integration API · read the reference and all four proposed changes without giving access @unattended', async ({
  page,
}) => {
  await pilotFor(page);
  await home(page);
  await openServiceWorkflow(page, 'Settings');
  await button(page, 'Integration API').click();
  const panel = page.getByRole('region', { name: 'Integration API', exact: true });
  await expect(panel.getByText('Connect and check permissions')).toBeVisible();
  await expect(panel.locator('details')).toHaveCount(66);
  await panel.locator('summary').filter({ hasText: 'procedure_steps' }).click();
  await expect(panel.getByText(/"procedure_id":"GAUGE"/)).toBeVisible();
  await panel.locator('summary').filter({ hasText: 'Propose a procedure' }).click();
  await expect(panel.getByText('/lean/save-procedure', { exact: true })).toBeVisible();
  const examples = panel
    .getByRole('region', { name: 'Review a change', exact: true })
    .locator('pre code');
  await expect(examples).toHaveCount(4);
  for (const example of await examples.allTextContents()) expect(JSON.parse(example)).toBeTruthy();
  const revision = panel.getByRole('region', { name: 'Update an existing record', exact: true });
  await expect(revision).toContainText('prepare_revision');
  await expect(revision).toContainText('submit_reviewed_revision');
  const changes = revision.locator('details');
  await expect(changes).toHaveCount(3);
  for (const [index, action] of ['revise_step', 'update_profile', 'update_card'].entries()) {
    const item = changes.nth(index);
    await item.locator('summary').click();
    const sample = item.locator('pre code');
    await expect(sample).toBeVisible();
    expect(JSON.parse(await sample.innerText())).toMatchObject({ action });
  }
  const steps = panel.getByRole('region', { name: 'Review procedure steps', exact: true });
  await expect(steps).toContainText('prepare_procedure_batch');
  await expect(steps.locator('details')).toHaveCount(3);
  for (const [index, operation] of ['insert', 'move', 'remove'].entries()) {
    const example = steps.locator('details').nth(index);
    await example.locator('summary').click();
    await expect(example.locator('pre code')).toBeVisible();
    expect(JSON.parse(await example.locator('pre code').innerText())).toMatchObject({
      action: 'edit_steps',
      fields: { edit: { operation } },
    });
  }
  const archive = panel.getByRole('region', { name: 'Procedure archive', exact: true });
  await archive.locator('summary').click();
  await expect(archive.getByText('/lean/sop-set-archived', { exact: true })).toBeVisible();
  expect(JSON.parse(await archive.locator('pre code').innerText())).toMatchObject({
    action: 'set_procedure_archived',
    fields: { revision: '2', expected_version: '0', archived: true },
  });
  const courses = panel.getByRole('region', { name: 'Courses and assignments', exact: true });
  await expect(courses).toContainText('/lean/skills-plan');
  await expect(courses).toContainText('/lean/skills-assign');
  const actions = ['create_course', 'revise_course', 'assign_course', 'set_course_archived'];
  await expect(courses.locator('details')).toHaveCount(actions.length);
  for (const [index, action] of actions.entries()) {
    const step = courses.locator('details').nth(index);
    await step.locator('summary').click();
    const sample = step.locator('pre code');
    await expect(sample).toBeVisible();
    const record = JSON.parse(await sample.innerText());
    expect(record).toMatchObject({ action, fields: { course_id: 'DEMO-INSPECT' } });
    if (action === 'assign_course') {
      expect(record.fields).toMatchObject({
        revision: '2',
        employees: ['DEMO-E7'],
        station_pass: false,
      });
      expect(record.fields).not.toHaveProperty('preview');
      await expect(step).toContainText('signed preview');
    }
  }
  for (const [topic, actions] of [
    ['Procedure layout and step details', ['edit_procedure', 'edit_step_details']],
    [
      'Skills records and course sections',
      [
        'define_skill',
        'define_skill',
        'amend_person',
        'record_training',
        'record_training',
        'edit_course_sections',
      ],
    ],
    [
      'Kanban settings and retirement',
      ['configure_card', 'configure_card', 'set_card_retired', 'set_card_retired'],
    ],
  ] as const) {
    const section = panel.getByRole('region', { name: topic, exact: true });
    await expect(section.locator('details')).toHaveCount(actions.length);
    for (const [index, action] of actions.entries()) {
      const record = section.locator('details').nth(index);
      await record.locator('summary').click();
      const sample = record.locator('pre code');
      await expect(sample).toBeVisible();
      expect(JSON.parse(await sample.innerText())).toMatchObject({ action });
    }
  }
  const search = panel.getByRole('searchbox', { name: 'Find a method or example' });
  await search.fill('training_records');
  // The shared search uses _ for one character, including the space in the course archive example.
  await expect(panel.getByRole('status')).toHaveText('2 matches');
  await expect(panel.getByRole('button', { name: 'Archive or restore a course' })).toBeVisible();
  await search.fill('training\\_records');
  await expect(panel.getByRole('status')).toHaveText('1 match');
  const result = panel.getByRole('button', { name: /training_records/ });
  await result.click();
  await expect(panel.getByText('/lean/skills-register', { exact: true })).toBeVisible();
  await expect(panel.locator('summary').filter({ hasText: 'training_records' })).toBeFocused();
  await search.fill('configure_card & DEMO-BIN-07');
  await expect(panel.getByRole('status')).toHaveText('2 matches');
  await search.fill('unknown_code');
  await expect(panel.getByRole('status')).toContainText('No matches');
  await search.clear();
  await expect(panel.getByRole('status')).toHaveCount(0);
  await expect(panel.getByRole('button')).toHaveCount(0);
  await expect(panel.getByRole('heading', { name: 'Recover a missing response' })).toBeVisible();
});

type Consent = 'current' | 'revoked' | 'changed';

async function agentInstruction(
  page: Page,
  procedure: 'find_procedures' | 'procedure_steps',
  {
    consent = () => 'current',
    history = false,
    viaDrawer = false,
    detail = (data) => data,
  }: {
    history?: boolean;
    viaDrawer?: boolean;
    consent?: () => Consent | Promise<Consent>;
    detail?: (
      data: ProcedureResponse,
      revision: string,
    ) => ProcedureResponse | Promise<ProcedureResponse>;
  } = {},
) {
  const calls: string[] = [];
  const base = leanGuideHandler();
  await pilotFor(page, ['agent-api', 'procedures']);
  await registerConnectorFixture(page, { procedure });
  await page.exposeFunction('__procedureConsent', () => {
    calls.push('consent');
    return consent();
  });
  await page.exposeFunction(
    '__leanService',
    async (path: string, raw: string, command?: string) => {
      if (command) calls.push('unexpected write ' + path);
      const response = base(path, raw, command);
      if (path !== '/lean/procedure') return response;
      const { procedure_id, revision, require_current_approval, check_library_holds } =
        JSON.parse(raw);
      const strict = history && calls.some((call) => call.startsWith('INS-')) ? undefined : true;
      if (require_current_approval !== strict || check_library_holds !== undefined)
        calls.push('incorrect approval check');
      calls.push(procedure_id + '/' + revision);
      return {
        ...response,
        data: await detail(response.data as unknown as ProcedureResponse, revision),
      };
    },
  );
  if (viaDrawer) {
    await page.setViewportSize({ width: 961, height: 577 });
    await page.goto('/');
    await expect(page.getByRole('status')).toHaveText('Connected');
    await expect(page.getByRole('navigation', { name: 'Workflows' })).toHaveAttribute(
      'data-navigation',
      'drawer',
    );
    await nav(page, 'Open side menu').click();
  } else {
    await home(page);
  }
  await nav(page, 'Agent connections').click();
  const panel = page.getByRole('region', { name: 'Agent connections', exact: true });
  const label =
    procedure === 'find_procedures' ? 'Find approved procedures' : 'Read approved steps';
  await panel.getByRole('checkbox', { name: label, exact: true }).check();
  await panel.getByRole('textbox', { name: 'Process code' }).fill(exampleCode);
  await button(panel, 'Allow for 10 minutes').click();
  const open = panel.getByRole('button', { name: /Open INS-10 · Revision 3/ });
  await expect(open).toBeVisible();
  return { panel, open, calls };
}

for (const tool of ['find_procedures', 'procedure_steps'] as const) {
  test(`Agent instructions · ${tool} opens the selected release and Back ends access @unattended`, async ({
    page,
  }) => {
    const { panel, open, calls } = await agentInstruction(page, tool, {
      viaDrawer: true,
      detail: (data) => ({
        ...data,
        latest: { ...data.selected, revision: '4', status: 'draft', approvals: 0 },
      }),
    });
    if (tool === 'find_procedures') {
      await expect(panel.getByRole('button', { name: /Open INS-19 · Revision 1/ })).toBeVisible();
      await expect(panel.getByText(/More matches available/)).toBeVisible();
    }
    expect(calls).toEqual([]);
    await open.scrollIntoViewIfNeeded();
    await expect(open).toBeInViewport({ ratio: 0.95 });
    expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await open.focus();
    await page.keyboard.press('Enter');
    await expect(
      page.getByRole('heading', { name: 'Verify clip spacing', exact: true }),
    ).toBeVisible();
    await expect(page.getByText('Agent excerpt only')).toHaveCount(0);
    expect(calls).toEqual(['consent', 'INS-10/3']);
    if (tool === 'find_procedures') await button(page.locator('.lean-heading'), 'Back').click();
    else await page.getByTitle('Back to previous screen', { exact: true }).click();
    await expect(panel.getByText('No active approvals.', { exact: true })).toBeVisible();
    await expect(open).toHaveCount(0);
    await expect(panel.getByText(/Last answer/)).toHaveCount(0);
  });
}

for (const state of ['revoked', 'changed'] as const) {
  test(`Agent instructions · ${state} access clears the answer before opening @unattended`, async ({
    page,
  }) => {
    const { panel, open, calls } = await agentInstruction(page, 'find_procedures', {
      consent: () => state,
    });
    await open.click();
    await expect(panel.getByText('No active approvals.', { exact: true })).toBeVisible();
    await expect(panel.getByText(/Last answer/)).toHaveCount(0);
    expect(calls).toEqual(['consent']);
  });
}

test('Agent instructions · disconnect during a consent check ignores the late grant @unattended', async ({
  page,
}) => {
  let finish!: (result: Consent) => void;
  const pending = new Promise<Consent>((resolve) => {
    finish = resolve;
  });
  const { panel, open, calls } = await agentInstruction(page, 'procedure_steps', {
    consent: () => pending,
  });
  await open.click();
  await expect.poll(() => calls).toEqual(['consent']);
  await button(panel, 'Disconnect').click();
  finish('current');
  await expect(panel.getByText('No active approvals.', { exact: true })).toBeVisible();
  await expect(open).toHaveCount(0);
  expect(calls).toEqual(['consent']);
});

for (const reason of ['new release', 'no approval', 'held', 'draft', 'wrong id'] as const) {
  test(`Agent instructions · no stale contents for ${reason} @unattended`, async ({ page }) => {
    const { open, calls } = await agentInstruction(page, 'procedure_steps', {
      detail: (data) => {
        if (reason === 'new release')
          return { ...data, current: { ...data.selected, revision: '4' } };
        if (reason === 'no approval') return { ...data, current: null };
        if (reason === 'held') return { ...data, held: true };
        if (reason === 'draft') return { ...data, selected: { ...data.selected, status: 'draft' } };
        return { ...data, current: { ...data.selected, procedure_id: 'INS-19' } };
      },
    });
    await open.click();
    await expect(
      page.getByText(
        'This instruction is no longer available for this answer. Check Procedures for the current approval.',
      ),
    ).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Verify clip spacing' })).toHaveCount(0);
    expect(calls).toEqual(['consent', 'INS-10/3']);
  });
}

test('Agent instructions · Back suppresses a delayed instruction @unattended', async ({ page }) => {
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const { panel, open, calls } = await agentInstruction(page, 'find_procedures', {
    detail: async (data) => {
      await pending;
      return data;
    },
  });
  await open.click();
  await expect.poll(() => calls).toEqual(['consent', 'INS-10/3']);
  await button(page.locator('.lean-heading'), 'Back').click();
  finish();
  await expect(panel.getByText('No active approvals.', { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Verify clip spacing' })).toHaveCount(0);
  await expect(open).toHaveCount(0);
});

test('Agent instructions · explicit history stays readable after a new approval @unattended', async ({
  page,
}) => {
  let released = false;
  const { open, calls } = await agentInstruction(page, 'find_procedures', {
    history: true,
    detail: (data, revision) => {
      const two = { ...data.selected, revision: '2' };
      const four = { ...data.selected, revision: '4' };
      const current = released ? four : data.selected;
      return {
        ...data,
        current,
        latest: current,
        selected: revision === '2' ? two : data.selected,
        content: { ...data.content, title: 'Check for revision ' + revision },
        history: [...(released ? [four] : []), data.selected, two],
      };
    },
  });
  await open.click();
  const title = (revision: string) =>
    page.getByRole('heading', { name: 'Check for revision ' + revision, exact: true });
  const history = page.locator('summary').filter({ hasText: 'Revision history and comparison' });
  await expect(title('3')).toBeVisible();
  await history.click();
  await page.getByRole('button', { name: 'Open revision 2', exact: true }).click();
  await expect(title('2')).toBeVisible();
  released = true;
  await history.click();
  await page.getByRole('button', { name: 'Open revision 3', exact: true }).click();
  await expect(title('3')).toBeVisible();
  await expect(
    page.getByText('Earlier revision. Revision 4 is current at the station.', { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText('This instruction is no longer available for this answer.', { exact: false }),
  ).toHaveCount(0);
  expect(calls).toEqual(['consent', 'INS-10/3', 'INS-10/2', 'INS-10/3']);
});

test('Agent instructions · closing the native pipe cancels a pending link before revocation completes @unattended', async ({
  page,
}) => {
  let close!: () => void;
  let grant!: (result: Consent) => void;
  let finish!: () => void;
  let stopping = false;
  const pipe = new Promise<void>((resolve) => {
    close = resolve;
  });
  const pending = new Promise<Consent>((resolve) => {
    grant = resolve;
  });
  const revocation = new Promise<void>((resolve) => {
    finish = resolve;
  });
  await page.exposeFunction('__beforeNext', () => pipe);
  await page.exposeFunction('__beforeRevoke', () => {
    stopping = true;
    return revocation;
  });
  const { panel, open, calls } = await agentInstruction(page, 'procedure_steps', {
    consent: () => pending,
  });
  try {
    await open.click();
    await expect.poll(() => calls).toEqual(['consent']);
    close();
    await expect.poll(() => stopping).toBe(true);
    await expect(open).toHaveCount(0);
    grant('current');
    await expect(panel.getByText(/Last answer/)).toHaveCount(0);
  } finally {
    close();
    grant('current');
    finish();
  }
  await expect(panel.getByText('No active approvals.', { exact: true })).toBeVisible();
  expect(calls).toEqual(['consent']);
});

test('Agent instructions · refreshing a link after a new approval clears the previous steps @unattended', async ({
  page,
}) => {
  let released = false;
  const { open, calls } = await agentInstruction(page, 'procedure_steps', {
    detail: (data) => (released ? { ...data, current: { ...data.selected, revision: '4' } } : data),
  });
  await open.click();
  const title = page.getByRole('heading', { name: 'Verify clip spacing', exact: true });
  await expect(title).toBeVisible();
  released = true;
  await button(page.locator('.lean-heading'), 'Refresh').click();
  await expect(
    page.getByText('This instruction is no longer available for this answer.', { exact: false }),
  ).toBeVisible();
  await expect(title).toHaveCount(0);
  expect(calls).toEqual(['consent', 'INS-10/3', 'INS-10/3']);
});
