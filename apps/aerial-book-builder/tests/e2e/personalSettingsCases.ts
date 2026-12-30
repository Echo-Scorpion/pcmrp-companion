import { expect, test, type Page } from '@playwright/test';
import { openServiceWorkflow } from './serviceNavigation';
import { printQueue } from '../../src/service/reportPrintTestFixtures';

const sender = { annotation: { type: 'submit-suggestions' } };
const administrator = { annotation: { type: 'signed-in-administrator' } };

test('Company access · require browser verification and clear on sign-out @unattended', sender, async ({page}) => {
  await page.addInitScript(()=>{
    let saved='signed_out';
    window.__companyPolicyFixture={mode:'required_mfa',provider:'Sample Workforce'};
    window.__employeeAccountFixture=({action,attempt})=>{
      if(action==='status') return {status:saved};
      if(action==='company-sign-in' && /^[a-f0-9-]{36}$/.test(attempt)){
        saved='company';
        window.__inventoryScenario.forbidden=false;
        return {status:'signed_in'};
      }
      if(action==='sign-out'){
        saved='signed_out';
        window.__inventoryScenario.forbidden=true;
        return {status:'signed_out'};
      }
      throw new Error('Unknown action');
    };
  });
  await page.goto('/');
  const start=page.getByRole('dialog',{name:'Sign in to Companion'});
  await expect(start.getByText(/second verification/)).toBeVisible();
  await expect(start.getByLabel('Password',{exact:true})).toHaveCount(0);
  await expect(start.getByText(/temporary password/)).toHaveCount(0);
  await start.getByRole('button',{name:'Sign in with Sample Workforce'}).click();
  await expect(start).toHaveCount(0);
  await openServiceWorkflow(page,'Settings');
  await page.getByRole('button',{name:'My account',exact:true}).click();
  const active=page.getByRole('dialog',{name:'Company account'});
  await expect(active.getByRole('heading',{name:/Company sign-in · This workstation/})).toBeVisible();
  await expect(active.getByText(/manage your password/i)).toBeVisible();
  await active.getByRole('button',{name:'Sign out', exact:true}).click();
  await expect(start.getByRole('button',{name:'Sign in with Sample Workforce'})).toBeVisible();
});

test('Company access · optional browser cancellation keeps ordinary sign-in available @unattended', sender, async ({page}) => {
  await page.addInitScript(()=>{
    window.__companyPolicyFixture={mode:'optional',provider:'Sample Workforce'};
    let cancel:()=>void;
    let request='';
    window.__employeeAccountFixture=({action,attempt})=>{
      if(action==='status') return {status:'signed_out'};
      if(action==='company-sign-in'){
        request=attempt;
        return new Promise<{status:string}>((_resolve,reject)=>{cancel=()=>reject(new Error('Company sign-in cancelled.'));});
      }
      if(action==='cancel-company' && request && attempt===request){cancel();return {status:'cancelling'};}
      throw new Error('Wrong action');
    };
  });
  await page.goto('/');
  const start=page.getByRole('dialog',{name:'Sign in to Companion'});
  await expect(start.getByLabel('Password',{exact:true})).toBeVisible();
  await start.getByLabel('Password',{exact:true}).fill('mock password');
  await start.getByRole('button',{name:'Sign in with Sample Workforce'}).click();
  await expect(start.getByRole('status')).toContainText('browser');
  await page.keyboard.press('Escape');
  await expect(start.getByRole('alert')).toHaveText('Company sign-in cancelled.');
  await expect(start.getByLabel('Password',{exact:true})).toHaveValue('');
  await expect(start.getByRole('button',{name:'Sign in',exact:true})).toBeEnabled();
});

test(
  'my account returns to two local drafts and clears the window on emergency sign-out @unattended',
  sender,
  async ({ page }) => {
    await page.addInitScript(() => {
      let signedIn = true;
      window.__employeeAccountFixture = ({ action }) => {
        if (action === 'status') return { status: signedIn ? 'employee' : 'signed_out' };
        if (action === 'sign-out') {
          signedIn = false;
          window.__inventoryScenario.forbidden = true;
          return { status: 'signed_out' };
        }
        if (action === 'sign-in') {
          signedIn = true;
          window.__serviceContext = { actor_sid: 'S-1-5-21-1-2-3-9002' };
          window.__inventoryScenario.forbidden = false;
          return { status: 'signed_in' };
        }
        throw new Error('Unexpected account action');
      };
    });
    await page.goto('/');
    const open = page.getByRole('button', { name: 'Suggest an improvement' });
    await open.click();
    const text = page.getByLabel('What would you like to improve?');
    await text.fill('A private submission');
    await page.getByRole('button', { name: 'Send suggestion' }).click();
    await expect(page.getByText('Suggestion sent.')).toBeVisible();
    await open.click();
    await text.fill('Unsent example');
    await page.keyboard.press('Escape');
    await openServiceWorkflow(page, 'Settings');
    await page.getByRole('button', { name: 'Printing', exact: true }).click();
    const copies = page.getByLabel('Report default copies');
    await copies.fill('6');
    await page.getByRole('button', { name: 'Navigation', exact: true }).click();
    const account = page.getByRole('button', { name: 'My account' });
    await account.click();
    const dialog = page.getByRole('dialog', { name: 'Change your password' });
    await expect(dialog).toContainText('Companion employee');
    await expect(dialog).toContainText('Last verified service role · Operator');
    await expect(dialog).toContainText('Unsaved here · 2');
    await expect(dialog).toContainText('Shared submissions · 1');
    await expect(dialog).not.toContainText('Unsent example');
    await expect(dialog).not.toContainText('A private submission');
    await dialog.getByRole('button', { name: 'Return to suggestion' }).click();
    await expect(text).toHaveValue('Unsent example');
    await page.keyboard.press('Escape');
    await account.click();
    await dialog.getByRole('button', { name: 'Return to printing' }).click();
    await expect(copies).toHaveValue('6');
    await account.click();
    await dialog.getByRole('button', { name: 'Sign out', exact: true }).click();
    const next = page.getByRole('dialog', { name: 'Sign in to Companion' });
    await expect(next).toContainText('temporary password');
    await expect(next).not.toContainText('Shared submissions');
    await next.getByLabel('Companion username').fill('second');
    await next.getByLabel('Password', { exact: true }).fill('Synthetic second session');
    await next.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(next).toHaveCount(0);
    await openServiceWorkflow(page, 'Settings');
    await account.click();
    await expect(dialog).toContainText('No tracked drafts or requests');
    await expect(dialog.getByRole('region', { name: 'Shared submissions' })).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Close' }).click();
    await open.click();
    await expect(text).toHaveValue('');
  },
);

test(
  'my account keeps access edits but drops a hidden temporary password @unattended',
  { annotation: [{ type: 'manage-users' }, { type: 'managed-employees' }] },
  async ({ page }) => {
    await page.setViewportSize({ width: 733, height: 532 });
    await page.addInitScript(() => {
      window.__employeeAccountFixture = () => ({ status: 'windows' });
    });
    await page.goto('/');
    await openServiceWorkflow(page, 'Settings');
    await page.getByRole('button', { name: 'Users', exact: true }).click();
    await page.getByRole('button', { name: 'Add employee' }).click();
    const name = page.getByLabel('Employee name', { exact: true });
    await name.fill('Example user');
    await page.getByLabel('Companion username', { exact: true }).fill('example');
    const secret = page.getByLabel('Temporary password', { exact: true });
    await secret.fill('Sample temporary value');
    await page.getByLabel('Assign existing part types').check();
    await page.getByRole('button', { name: 'Navigation', exact: true }).click();
    await page.getByRole('button', { name: 'My account' }).press('Enter');
    const summary = page.getByRole('region', { name: 'This session' });
    await expect(summary).toContainText('Unsaved here · 1');
    await expect(summary).not.toContainText('Example user');
    await expect(summary).not.toContainText('Sample temporary value');
    await summary.getByRole('button', { name: 'Return to users' }).press('Enter');
    await expect(name).toHaveValue('Example user');
    await expect(secret).toHaveValue('');
    await expect(page.getByLabel('Assign existing part types')).toBeChecked();
    await expect(page.getByRole('button', { name: 'Create employee' })).toBeDisabled();
  },
);

test('printer checks isolate a lost Book feature and require a deliberate alternative @unattended', async ({
  page,
}) => {
  await page.setViewportSize({ width: 733, height: 532 });
  await page.goto('/');
  async function printing() {
    await openServiceWorkflow(page, 'Settings');
    await page.getByRole('button', { name: 'Printing', exact: true }).click();
  }
  await printing();
  const save = page.getByRole('button', { name: 'Save print preferences' });
  const refresh = page.getByRole('button', { name: 'Refresh printers' });
  const book = page.getByRole('group', { name: 'Books', exact: true });
  const finishing = page.getByLabel('Book default finishing');
  const paper = page.getByLabel('Book paper to check');
  const bookCopies = page.getByLabel('Book default copies');
  const reportCopies = page.getByLabel('Report default copies');
  await page.getByLabel('Book preferred printer').selectOption(printQueue);
  await page.getByLabel('Report preferred printer').selectOption(printQueue);
  await finishing.selectOption('StapleTopLeft');
  await paper.selectOption('Letter');
  await expect(book).toContainText('Stapling reported');
  await save.click();
  await expect(page.getByText('Print preferences saved on this workstation.')).toBeVisible();
  await page.reload();
  await page.evaluate(() => {
    window.__printerFeatures = 'no-staple';
  });
  await printing();
  await expect(book.getByRole('alert')).toContainText('stapling');
  await expect(finishing).toHaveValue('StapleTopLeft');
  await expect(paper).toHaveValue('Letter');
  await reportCopies.fill('2');
  await save.click();
  await expect(page.getByText('Print preferences saved on this workstation.')).toBeVisible();
  await bookCopies.fill('3');
  await expect(save).toBeDisabled();
  await expect(page.getByLabel('Report preferred printer')).toHaveValue(printQueue);
  await finishing.selectOption('');
  await paper.selectOption('Legal');
  await expect(book.getByRole('alert')).toContainText('Legal paper');
  await expect(save).toBeDisabled();
  await paper.selectOption('A4');
  await save.click();
  await expect(page.getByText('Print preferences saved on this workstation.')).toBeVisible();
  await page.evaluate(() => {
    window.__printerFeatures = 'unknown';
  });
  await refresh.click();
  await finishing.selectOption('StapleTopLeft');
  const confirm = book.getByRole('checkbox', { name: /I checked the Book/ });
  await expect(confirm).toBeVisible();
  await expect(save).toBeDisabled();
  await confirm.check();
  await expect(save).toBeEnabled();
  await refresh.click();
  await expect(confirm).not.toBeChecked();
  await expect(save).toBeDisabled();
  await page.evaluate(() => {
    window.__printerFeatures = 'removed';
  });
  await refresh.click();
  await expect(book.getByRole('alert')).toContainText('queue is unavailable');
  await expect(save).toBeDisabled();
  await page.getByLabel('Book preferred printer').selectOption('');
  await save.click();
  await expect(reportCopies).toHaveValue('2');
  await expect(page.getByLabel('Report preferred printer')).toHaveValue(printQueue);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const checks = await page.evaluate(() =>
    window.__inventoryRequests.filter((r) => r.method.includes('.print.')),
  );
  expect(checks.some((r) => r.method.endsWith('.submit'))).toBe(false);
  expect(
    checks
      .filter((r) => r.method.endsWith('.capabilities'))
      .every((r) => Object.keys(r.params).join() === 'printer_name'),
  ).toBe(true);
});

test('printer checks revalidate Report finishing before any submission @unattended', async ({
  page,
}) => {
  await page.goto('/');
  await openServiceWorkflow(page, 'Settings');
  await page.getByRole('button', { name: 'Printing', exact: true }).click();
  await page.getByLabel('Report preferred printer').selectOption(printQueue);
  await page.getByLabel('Report default finishing').selectOption('StapleDualLeft');
  await page.getByLabel('Report paper to check').selectOption('A4');
  await page.getByRole('button', { name: 'Save print preferences' }).click();
  await expect(page.getByText('Print preferences saved on this workstation.')).toBeVisible();
  await page.evaluate(() => {
    window.__printerFeatures = 'no-staple';
  });
  await openServiceWorkflow(page, 'Production Reports');
  await page.getByRole('textbox', { name: 'Sales Orders', exact: true }).fill('SO1');
  await page.getByRole('button', { name: 'Print report', exact: true }).click();
  const panel = page.getByRole('region', { name: 'Print verified Report' });
  const send = panel.getByRole('button', { name: 'Send to printer', exact: true });
  await expect(panel.getByLabel('Report stapling')).toHaveValue('StapleDualLeft');
  await expect(panel.getByLabel('Report paper to check')).toHaveValue('A4');
  await expect(panel.getByRole('alert')).toContainText('stapling');
  await panel.getByRole('checkbox', { name: /This queue accepts direct PDF/ }).check();
  await expect(send).toBeDisabled();
  await page.evaluate(() => {
    window.__printerFeatures = 'unknown';
  });
  await panel.getByRole('button', { name: 'Check printer again' }).click();
  const confirm = panel.getByRole('checkbox', { name: /I checked the Report/ });
  await expect(confirm).toBeVisible();
  await expect(send).toBeDisabled();
  await confirm.check();
  await expect(send).toBeEnabled();
  await panel.getByLabel('Report copies').fill('2');
  await expect(send).toBeDisabled();
  await confirm.check();
  await expect(send).toBeEnabled();
  // The printer can change even while a person has the form open.
  await page.evaluate(() => {
    window.__printerFeatures = 'no-staple';
  });
  await send.click();
  await expect(panel.getByRole('alert')).toContainText('stapling');
  await expect(send).toBeDisabled();
  expect(
    await page.evaluate(() =>
      window.__inventoryRequests.some((r) => r.method.endsWith('.print.submit')),
    ),
  ).toBe(false);
});

test(
  'part type preview checks a named sample and permissions without saving @unattended',
  administrator,
  async ({ page }) => {
    await page.setViewportSize({ width: 960, height: 700 });
    await page.addInitScript(() => {
      window.__quoteDestination = true;
    });
    await page.goto('/');
    await openServiceWorkflow(page, 'Settings');
    await page.getByRole('button', { name: 'Add part type', exact: true }).click();
    await page.getByLabel('Part Type name', { exact: true }).fill('New machining');
    await page.getByLabel('Make or buy').selectOption('make');
    await page.getByLabel('Creates work orders').check();
    await page.getByLabel('Registry default lead days').fill('7');
    await page.getByText('Try this rule on a sample part', { exact: true }).click();
    const preview = page.getByRole('region', { name: 'Part type preview' });
    await preview.getByLabel('Sample part number').fill('TEST-001');
    await preview.getByLabel('Sample part number').press('Enter');
    await expect(preview).toContainText('TEST-001 · NEW MACHINING');
    await preview.getByLabel('Sample structure').selectOption('part-bom');
    await expect(preview).toContainText('Eligible for a Book work order');
    await expect(preview).toContainText('Shown in production orders');
    await expect(preview).toContainText('Open Work Orders');
    await expect(preview.getByRole('alert')).toContainText('assemblies only');
    await preview.getByLabel('Sample structure').selectOption('assembly');
    await expect(preview.getByRole('alert')).toHaveCount(0);
    await expect(preview).toContainText('7 days');
    await page.getByLabel('Show in production orders').uncheck();
    await page.getByLabel('Shortages action destination').selectOption('quotes');
    await expect(preview).toContainText('Hidden from production orders');
    await expect(preview.getByRole('alert')).toContainText('Purchasing access');
    await preview.getByLabel('Preview permissions').selectOption('buyer');
    await expect(preview).toContainText('Prepare a supplier quote');
    await page.getByLabel('Show on Production Shortages').uncheck();
    await expect(preview).toContainText('No row or action');
    await expect(preview).not.toContainText('Prepare a supplier quote');
    await expect(page.getByRole('button', { name: 'Create Part Type', exact: true })).toBeEnabled();
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    expect(
      await page.evaluate(() =>
        window.__inventoryRequests.some(({ params }) => !!params.commandId),
      ),
    ).toBe(false);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  },
);

test('private settings offer a new computer default without overriding this computer @unattended', async ({
  page,
}) => {
  await page.addInitScript(() => {
    const saved = sessionStorage.getItem('synthetic-default');
    window.__personalSettings = saved
      ? JSON.parse(saved)
      : { default_menu: null, menu_revision: null };
    window.__personalReply = (params) => {
      if (params.path !== '/users/navigation') return;
      const command = JSON.parse(params.body);
      const revision = String(Number(window.__personalSettings!.menu_revision ?? 0) + 1);
      if (command.expected_revision !== window.__personalSettings!.menu_revision)
        return { data: { error: 'stale_menu' }, status: 409 };
      window.__personalSettings = { default_menu: command.layout, menu_revision: revision };
      sessionStorage.setItem('synthetic-default', JSON.stringify(window.__personalSettings));
      return { data: { revision } };
    };
  });
  await page.goto('/');
  const nav = page.getByRole('navigation', { name: 'Workflows' });
  const open = async () => {
    await openServiceWorkflow(page, 'Settings');
    await page.getByRole('button', { name: 'Navigation', exact: true }).click();
  };
  const top = page.getByRole('checkbox', { name: 'Use Top Menus' });
  await open();
  await top.check();
  const save = page.getByRole('button', { name: 'Save as my default' });
  await save.click();
  await expect(page.getByText('Saved default · Top menus')).toBeVisible();
  const calls = await page.evaluate(() =>
    window.__inventoryRequests
      .filter(({ params }) => params.path === '/users/navigation')
      .map(({ params }) => JSON.parse(params.body)),
  );
  expect(calls).toHaveLength(1);
  expect(Object.keys(calls[0]).sort()).toEqual(['expected_context', 'expected_revision', 'layout']);
  expect(calls[0]).toMatchObject({ layout: 'top', expected_revision: null });
  await top.uncheck();
  await page.reload();
  await expect(nav).toHaveAttribute('data-navigation', 'side');
  await open();
  await expect(top).not.toBeChecked();
  await page.getByRole('button', { name: 'Use my default here' }).click();
  await expect(nav).toHaveAttribute('data-navigation', 'top');
  await page.evaluate(() => {
    for (const key of Object.keys(localStorage))
      if (key.startsWith('companion.navigation.v2/service/')) localStorage.removeItem(key);
  });
  await page.reload();
  await expect(nav).toHaveAttribute('data-navigation', 'top');
  await open();
  await expect(top).toBeChecked();
  await page.getByRole('button', { name: 'Clear my default' }).click();
  await expect(page.getByText('No saved default')).toBeVisible();
  await expect(nav).toHaveAttribute('data-navigation', 'top');
});

test('private settings keep practice isolated from a saved default @unattended', async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.__serviceContext = { practice: true };
    window.__personalSettings = { default_menu: 'top', menu_revision: '1' };
  });
  await page.goto('/');
  await expect(page.getByRole('navigation', { name: 'Workflows' })).toHaveAttribute(
    'data-navigation',
    'side',
  );
  await openServiceWorkflow(page, 'Settings');
  await page.getByRole('button', { name: 'Navigation', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Save as my default' })).toHaveCount(0);
  await page.getByRole('checkbox', { name: 'Use Top Menus' }).check();
  expect(
    await page.evaluate(() =>
      window.__inventoryRequests.some(({ params }) => params.path === '/users/navigation'),
    ),
  ).toBe(false);
});

function submitted(page: Page) {
  return page.evaluate(() =>
    window.__inventoryRequests
      .filter((row) => row.params.path === '/suggestions/submit')
      .map((row) => ({ id: row.params.commandId, message: JSON.parse(row.params.body).message })),
  );
}

test(
  'private settings preview is optional and retained only for its draft @unattended',
  sender,
  async ({ page }) => {
    await page.goto('/');
    await openServiceWorkflow(page, 'Book Builder');
    const open = page.getByRole('button', { name: 'Suggest an improvement' });
    await open.click();
    const dialog = page.getByRole('dialog', { name: 'Suggest an improvement' });
    const include = dialog.getByLabel('Include screen details');
    const message = dialog.getByLabel('What would you like to improve?');
    const send = dialog.getByRole('button', { name: 'Send suggestion' });
    await expect(include).toBeChecked();
    await expect(dialog).toContainText(
      'Book Builder · Companion 2.7.4 · Operator · From Inventory',
    );
    await expect(dialog).toContainText('signed-in account');
    await dialog.getByLabel('What were you doing?').selectOption('edit');
    await expect(send).toBeDisabled();
    await message.fill('x'.repeat(4000));
    await expect(send).toBeDisabled();
    await include.uncheck();
    await expect(send).toBeEnabled();
    await message.fill('A shorter suggestion');
    await send.click();
    await expect(dialog).not.toBeVisible();
    expect((await submitted(page))[0].message).toBe('A shorter suggestion');
    await open.click();
    await expect(include).toBeChecked();
    await dialog.getByLabel('What were you doing?').selectOption('print');
    await message.fill('Keep my place.');
    await page.screenshot({ path: test.info().outputPath('suggestion-preview.png') });
    await page.keyboard.press('Escape');
    await openServiceWorkflow(page, 'Settings');
    await open.click();
    await expect(dialog).toContainText(
      'Included above your message · Book Builder · Companion 2.7.4',
    );
    await page.evaluate(() => {
      window.__inventoryScenario.loseSuggestionReply = true;
    });
    await send.click();
    await expect(include).toBeDisabled();
    await dialog.getByRole('button', { name: 'Retry sending' }).click();
    await expect(dialog).not.toBeVisible();
    const calls = await submitted(page);
    expect(calls).toHaveLength(3);
    expect(calls[1].message).toBe(
      'Book Builder · Companion 2.7.4 · Operator · From Inventory · Printing or exporting\n\nKeep my place.',
    );
    expect(calls[1]).toEqual(calls[2]);
    await open.click();
    await expect(include).toBeChecked();
    await expect(dialog).toContainText(
      'Settings, Part types · Companion 2.7.4 · Operator · From Book Builder',
    );
    await expect(dialog.getByRole('button', { name: 'My suggestions' })).toHaveCount(0);
  },
);

test(
  'private settings show only allowlisted work details from an employee draft @unattended',
  {
    annotation: [
      { type: 'submit-suggestions' },
      { type: 'managed-employees' },
      { type: 'manage-users' },
    ],
  },
  async ({ page }) => {
    await page.goto('/');
    await openServiceWorkflow(page, 'Settings');
    await page.getByRole('button', { name: 'Users', exact: true }).click();
    await page.getByRole('button', { name: 'Add employee' }).click();
    await page.getByLabel('Employee name', { exact: true }).fill('Do not include this example');
    await page.getByLabel('Companion username', { exact: true }).fill('example.private');
    await page.getByRole('button', { name: 'Suggest an improvement' }).click();
    const dialog = page.getByRole('dialog', { name: 'Suggest an improvement' });
    await expect(dialog).toContainText('Settings, Users');
    await expect(dialog).toContainText('Draft open');
    await expect(dialog).not.toContainText('example.private');
    await dialog.getByLabel('What would you like to improve?').fill('Clarify this step.');
    await dialog.getByRole('button', { name: 'Send suggestion' }).click();
    await expect(dialog).not.toBeVisible();
    const calls = await submitted(page);
    expect(calls).toHaveLength(1);
    expect(calls[0].message).toBe(
      'Settings, Users · Companion 2.7.4 · Operator · From Inventory · Draft open\n\nClarify this step.',
    );
  },
);

test(
  'private settings history pages only my suggestions and clears a mismatched response @unattended',
  sender,
  async ({ page }) => {
    await page.addInitScript(() => {
      window.__personalSettings = { default_menu: null, menu_revision: null };
      let count = 0;
      window.__personalReply = (params) => {
        if (params.path !== '/suggestions/mine') return;
        const body = JSON.parse(params.body);
        const submitted_at = '2026-12-10T18:00:00Z';
        const older = !!body.before_id;
        return {
          data: {
            ...(count++ >= 2 && {
              context: { ...body.expected_context, actor_sid: 'S-1-5-21-1-2-3-9001' },
            }),
            suggestions: [
              {
                suggestion_id: older ? '3' : '9',
                message: older ? 'My old idea' : 'A clipped edge',
                submitted_at,
                history: older
                  ? []
                  : [
                      { state: 'resolved', updated_at: submitted_at, reply: 'The edge is fixed.' },
                      { state: 'reviewing', updated_at: submitted_at, reply: null },
                    ],
              },
            ],
            next_before_id: older ? null : '9',
          },
        };
      };
    });
    await page.goto('/');
    await page.getByRole('button', { name: 'Suggest an improvement' }).click();
    const dialog = page.getByRole('dialog', { name: 'Suggest an improvement' });
    await dialog.getByLabel('What would you like to improve?').fill('Unsent draft');
    await dialog.getByRole('button', { name: 'My suggestions' }).click();
    await expect(dialog).toContainText('A clipped edge');
    await expect(dialog).toContainText('The edge is fixed.');
    await expect(dialog).toContainText('Reviewing');
    await dialog.getByRole('button', { name: 'Older' }).click();
    await expect(dialog).toContainText('My old idea');
    await expect(dialog).toContainText('Received');
    await dialog.getByRole('button', { name: 'Newer' }).click();
    await expect(dialog.getByRole('alert')).toContainText('sign-in');
    await expect(dialog).not.toContainText('My old idea');
    await expect(dialog).not.toContainText('A clipped edge');
    await dialog.getByRole('button', { name: 'Back to suggestion' }).click();
    await expect(dialog.getByLabel('What would you like to improve?')).toHaveValue('Unsent draft');
    const requests = await page.evaluate(() =>
      window.__inventoryRequests
        .filter(({ params }) => params.path?.startsWith('/suggestions/'))
        .map((row) => row.params),
    );
    expect(requests.map((r) => r.path)).toEqual(Array(3).fill('/suggestions/mine'));
    expect(JSON.parse(requests[1].body).before_id).toBe('9');
  },
);

test(
  'private settings track separate review outcomes and preserve legacy resolved history @unattended',
  administrator,
  async ({ page }) => {
    await page.addInitScript(() => {
      window.__personalSettings = { default_menu: null, menu_revision: null };
      window.__employeeAccountFixture = () => ({ status: 'windows' });
      let state = 'resolved';
      let revision = 1;
      window.__personalReply = (params) => {
        if (params.path === '/suggestions/review') {
          const body = JSON.parse(params.body);
          if (body.expected_revision !== String(revision))
            return { status: 409, data: { error: 'stale_suggestion' } };
          state = body.state;
          return { data: { revision: String(++revision) } };
        }
        if (params.path === '/suggestions/list')
          return {
            data: {
              supports_outcomes: true,
              next_before_id: null,
              suggestions: [
                {
                  suggestion_id: '15',
                  submitted_at: '2026-12-10T18:00:00Z',
                  submitted_by: 'Fixture',
                  message: 'More room in the preview',
                  review: {
                    state,
                    revision: String(revision),
                    updated_at: '2026-12-11T18:00:00Z',
                    linked_to: null,
                    linked_count: 0,
                    internal_note: null,
                    reply: null,
                  },
                },
              ],
            },
          };
      };
    });
    await page.goto('/');
    await openServiceWorkflow(page, 'Settings');
    await page.getByRole('button', { name: 'Suggestions', exact: true }).click();
    const list = page.getByRole('list', { name: 'Employee suggestions' });
    await expect(list.getByText('Resolved', { exact: true })).toBeVisible();
    for (const label of ['In progress', 'Complete', 'Not doing']) {
      await list.getByRole('button', { name: 'Review suggestion #15' }).click();
      await list.getByLabel('Review status').selectOption({ label });
      await list.getByRole('button', { name: 'Save review' }).click();
      await expect(list.getByText(label, { exact: true })).toBeVisible();
    }
  },
);

test(
  'private settings review separates the private note and retries one linked status @unattended',
  administrator,
  async ({ page }) => {
    await page.addInitScript(() => {
      window.__personalSettings = { default_menu: null, menu_revision: null };
      let saved = false;
      window.__employeeAccountFixture = () => ({ status: 'windows' });
      window.__personalReply = (params) => {
        if (params.path === '/suggestions/review') {
          if (!saved) {
            saved = true;
            throw new Error('Dropped response');
          }
          return { data: { revision: '1' } };
        }
        if (params.path === '/suggestions/list') {
          return {
            data: {
              suggestions: [
                {
                  suggestion_id: '12',
                  submitted_at: '2026-12-10T18:00:00Z',
                  submitted_by: 'Fixture',
                  message: 'A clipped edge',
                  review: {
                    state: saved ? 'reviewing' : 'received',
                    revision: saved ? '1' : null,
                    updated_at: saved ? '2026-12-11T18:00:00Z' : null,
                    linked_to: saved ? '7' : null,
                    linked_count: 0,
                    internal_note: saved ? 'Check all templates' : null,
                    reply: saved ? 'Thanks for the example' : null,
                  },
                },
              ],
              next_before_id: null,
            },
          };
        }
      };
    });
    await page.goto('/');
    await openServiceWorkflow(page, 'Settings');
    await page.getByRole('button', { name: 'Suggestions', exact: true }).click();
    await page.getByRole('button', { name: 'Review suggestion #12' }).click();
    await expect(page.getByLabel('Review status').locator('option[value="not_doing"]')).toHaveCount(
      0,
    );
    await page.getByLabel('Review status').selectOption('linked');
    const save = page.getByRole('button', { name: 'Save review' });
    await page.getByLabel('Follow suggestion number').fill('12');
    await expect(save).toBeDisabled();
    await page.getByLabel('Follow suggestion number').fill('7');
    await page.getByLabel('Private administrator note').fill('Check all templates');
    await page.getByLabel('Reply to this sender').fill('Thanks for the example');
    await page.getByRole('button', { name: 'Suggest an improvement' }).click();
    await page.getByLabel('What would you like to improve?').fill('A different suggestion');
    await page.getByRole('button', { name: 'Send suggestion' }).click();
    await expect(page.getByText('Suggestion sent.')).toBeVisible();
    await expect(page.getByLabel('Private administrator note')).toHaveValue('Check all templates');
    await save.click();
    await expect(page.getByLabel('Reply to this sender')).toBeDisabled();
    await page.getByRole('button', { name: 'Navigation', exact: true }).click();
    await page.getByRole('button', { name: 'My account' }).click();
    const summary = page.getByRole('region', { name: 'This session' });
    await expect(summary).toContainText('Windows account');
    await expect(summary).toContainText('Last verified service role · Administrator');
    await expect(summary).toContainText('Awaiting confirmation · 1');
    await expect(summary).not.toContainText('Check all templates');
    await summary.getByRole('button', { name: 'Return to suggestion review' }).click();
    await expect(page.getByLabel('Reply to this sender')).toHaveValue('Thanks for the example');
    await page.getByRole('button', { name: 'Retry review' }).click();
    await expect(page.getByText(/Reviewing · Follows #7/)).toBeVisible();
    const requests = await page.evaluate(() =>
      window.__inventoryRequests
        .filter(({ params }) => params.path === '/suggestions/review')
        .map((row) => row.params),
    );
    expect(requests).toHaveLength(2);
    expect(requests[0].commandId).toBe(requests[1].commandId);
    expect(requests[0].body).toBe(requests[1].body);
    expect(JSON.parse(requests[0].body)).toMatchObject({
      suggestion_id: '12',
      state: 'linked',
      linked_to: '7',
      expected_revision: null,
      internal_note: 'Check all templates',
      reply: 'Thanks for the example',
    });
  },
);

test('My account stays in Settings at compact top menu widths @unattended', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('companion.navigation.v1', 'top');
    window.__employeeAccountFixture = () => ({ status: 'employee' });
  });
  await page.setViewportSize({ width: 733, height: 532 });
  await page.goto('/');
  const nav = page.getByRole('navigation', { name: 'Workflows' });
  const account = page.getByRole('button', { name: 'My account', exact: true });
  const inNavigation = nav.getByRole('button', { name: 'My account', includeHidden: true });
  await expect(nav).toBeVisible();
  await expect(inNavigation).toHaveCount(0);
  await openServiceWorkflow(page, 'Settings');
  await expect(account).toBeVisible();
  for (const width of [800, 733, 375]) {
    await page.setViewportSize({ width, height: 600 });
    await expect(inNavigation).toHaveCount(0);
    await expect(account).toBeEnabled();
  }
  const dialog = page.getByRole('dialog', { name: 'Change your password' });
  for (const exit of ['Escape', 'Close']) {
    await account.press('Enter');
    await expect(dialog).toBeVisible();
    if (exit === 'Escape') await page.keyboard.press('Escape');
    else await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(account).toBeFocused();
  }
});
