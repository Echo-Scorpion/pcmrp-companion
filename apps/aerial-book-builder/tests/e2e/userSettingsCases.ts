import { expect, test, type Page } from '@playwright/test';
import { planningRows } from './purchasingMrpCases';
import { openServiceWorkflow } from './serviceNavigation';

async function settings(page: Page) {
  await page.goto('/');
  await openServiceWorkflow(page, 'Settings');
}

export function userSettingsCases(nestedBook: (page: Page) => Promise<void>) {
  test(
    'a manager can grant receiving without purchase preparation or approval @unattended',
    { annotation: [{ type: 'manage-users' }, { type: 'purchasing-enabled' }] },
    async ({ page }) => {
      await settings(page);
      await page.getByRole('button', { name: 'Users', exact: true }).click();
      await page.getByRole('button', { name: 'Add employee' }).click();
      await page.getByLabel('Windows account', { exact: true }).fill('pmil');
      await page.getByRole('button', { name: /Pat Miles/ }).click();
      const access = page.getByRole('checkbox', {
        name: 'View supplier prices, quotes and purchase orders',
      });
      const prepare = page.getByRole('checkbox', { name: 'Prepare quotes and purchase orders' });
      const approve = page.getByRole('checkbox', { name: 'Approve and issue purchase orders' });
      const receive = page.getByRole('checkbox', { name: 'Receive and inspect purchase orders' });
      for (const grant of [access, prepare, approve, receive]) await expect(grant).toBeChecked();
      await prepare.uncheck();
      await approve.uncheck();
      const preview = page.getByRole('table', { name: 'Effective access' });
      const action = (label: string) => preview.getByRole('row').filter({ hasText: label });
      await expect(action('Receive and inspect')).toContainText('Gained');
      await expect(action('View supplier prices')).toContainText('Gained');
      await expect(action('Prepare quotes')).toContainText('No access');
      await expect(action('Approve and issue')).toContainText('No access');
      expect(
        await page.evaluate(() =>
          window.__inventoryRequests.some(({ params }) => params.path === '/users/save'),
        ),
      ).toBe(false);
      await page.getByRole('button', { name: 'Save access' }).click();
      await expect(page.getByText('User access saved.')).toBeVisible();
      await page.getByRole('button', { name: /Edit access for SHOP.*pmiles/ }).click();
      await expect(access).toBeChecked();
      await expect(prepare).not.toBeChecked();
      await expect(approve).not.toBeChecked();
      await expect(receive).toBeChecked();
      await access.uncheck();
      await expect(action('Receive and inspect')).toContainText('Lost');
      await expect(page.getByText(/Removing purchasing visibility/)).toBeVisible();
      for (const grant of [prepare, approve, receive]) {
        await expect(grant).toBeDisabled();
        await expect(grant).not.toBeChecked();
      }
    },
  );

  test(
    'employee purchase limits are optional and remain editable through Settings @unattended',
    { annotation: [{ type: 'manage-users' }, { type: 'purchasing-enabled' }] },
    async ({ page }) => {
      await settings(page);
      await page.getByRole('button', { name: 'Users', exact: true }).click();
      await page.getByRole('button', { name: 'Add employee' }).click();
      const account = page.getByLabel('Windows account', { exact: true });
      await account.fill('pmil');
      await page.getByRole('button', { name: /Pat Miles/ }).click();
      const specified = page.getByRole('checkbox', { name: 'Limit purchase approvals' });
      const save = page.getByRole('button', { name: 'Save access' });
      await expect(specified).not.toBeChecked();
      await specified.check();
      await expect(save).toBeDisabled();
      await page.getByLabel('Approval currency').fill('cad');
      await page.getByLabel('Maximum approval').fill('1200.098');
      await expect(save).toBeDisabled();
      await page.getByLabel('Maximum approval').fill('1200.50');
      const approval = page
        .getByRole('table', { name: 'Effective access' })
        .getByRole('row')
        .filter({ hasText: 'Approve and issue' });
      await expect(approval).toContainText('1200.50 CAD');
      await save.click();
      await expect(page.getByText('User access saved.')).toBeVisible();
      const edit = page.getByRole('button', { name: /Edit access for SHOP.*pmiles/ });
      await edit.click();
      await expect(page.getByLabel('Maximum approval')).toHaveValue('1200.50');
      await expect(page.getByLabel('Approval currency')).toHaveValue('CAD');
      await specified.uncheck();
      await expect(approval).toContainText('1200.50 CAD');
      await expect(approval).toContainText('No amount limit');
      await expect(approval).toContainText('Changed');
      await save.click();
      await expect(page.getByText('User access saved.')).toBeVisible();
      const sent = await page.evaluate(() =>
        window.__inventoryRequests
          .filter((r) => r.params.path === '/users/save')
          .map((r) => JSON.parse(r.params.body).purchase_limit),
      );
      expect(sent).toEqual([{ amount: '1200.50', currency: 'CAD' }, null]);
    },
  );
  test('an employee can cancel a queued sign-in without sending another password attempt @unattended', async ({ page }) => {
    let attempts = 0;
    await page.clock.install();
    await page.exposeFunction('__employeeAccountFixture', (params: Record<string, string>) => {
      if (params.action === 'status') return { status: 'signed_out' };
      if (params.action !== 'sign-in') throw new Error('Unexpected account action.');
      attempts++;
      return { status: 'sign_in_busy' };
    });
    await page.goto('/');
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Companion username').fill('avery');
    await dialog.getByLabel('Password', { exact: true }).fill('Synthetic test password');
    await dialog.getByRole('button', { name: 'Sign in', exact: true }).click();
    await dialog.getByRole('button', { name: 'Cancel sign-in' }).click();
    await expect(dialog).toHaveCount(0);
    const stoppedAt = attempts;
    expect(stoppedAt).toBeGreaterThan(0);
    await page.clock.fastForward(21_000);
    expect(attempts).toBe(stoppedAt);
    await page.getByRole('button', { name: 'Sign in to Companion', exact: true }).click();
    await expect(dialog.getByLabel('Password', { exact: true })).toHaveValue('');
  });

  test('employee activates, reopens Inventory and changes a personal password @unattended', async ({ page }) => {
    const temporary = 'First synthetic password';
    const personal = 'Second synthetic password';
    const replacement = 'Third synthetic password';
    let saved = 'signed_out';
    let activePassword = temporary;
    await page.exposeFunction('__employeeAccountFixture', (params: Record<string, string>) => {
      if (params.action === 'status') return { status: saved };
      if (params.action === 'sign-out') {
        saved = 'signed_out';
        return { status: saved };
      }
      if (params.action === 'sign-in' && params.username === 'avery' && params.password === activePassword) {
        if (activePassword === temporary) return { status: 'password_change_required' };
      } else if (params.action === 'activate' && params.username === 'avery' && params.temporary_password === temporary) {
        activePassword = params.new_password;
      } else if (params.action === 'change-password' && params.current_password === activePassword) {
        activePassword = params.new_password;
      } else {
        throw new Error('Check your username and password.');
      }
      saved = 'employee';
      return { status: 'signed_in' };
    });

    await page.goto('/');
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Companion username').fill('avery');
    await dialog.getByLabel('Password', { exact: true }).fill(temporary);
    await dialog.getByRole('button', { name: 'Sign in', exact: true }).click();
    await dialog.getByLabel('New password', { exact: true }).fill(personal);
    await dialog.getByLabel('Confirm new password').fill(personal);
    await dialog.getByRole('button', { name: 'Save password' }).click();
    await expect(dialog).toHaveCount(0);
    await page.reload();
    await expect(page.getByText('Boom mounting bracket', { exact: true }).first()).toBeVisible();
    await expect(dialog).toHaveCount(0);

    async function myAccount() {
      await openServiceWorkflow(page, 'Settings');
      await page.getByRole('button', { name: 'My account' }).click();
    }
    await myAccount();
    await dialog.getByLabel('Current password').fill(personal);
    await dialog.getByLabel('New password', { exact: true }).fill(replacement);
    await dialog.getByLabel('Confirm new password').fill(replacement);
    await dialog.getByRole('button', { name: 'Save password' }).click();
    await expect(dialog).toHaveCount(0);
    await myAccount();
    await dialog.getByRole('button', { name: 'Sign out' }).click();
    await dialog.getByLabel('Companion username').fill('avery');
    await dialog.getByLabel('Password', { exact: true }).fill(personal);
    await dialog.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(dialog.getByRole('alert')).toContainText('Check your username');
    await dialog.getByLabel('Password', { exact: true }).fill(replacement);
    await dialog.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByText('Boom mounting bracket', { exact: true }).first()).toBeVisible();
  });

  test('create an employee with a temporary password and issue a reset @unattended',
    { annotation: [{ type: 'manage-users' }, { type: 'managed-employees' }] },
    async ({ page }) => {
      await settings(page);
      await page.getByRole('button', { name: 'Users', exact: true }).click();
      await page.getByRole('button', { name: 'Add employee' }).click();
      const create = page.getByRole('button', { name: 'Create employee' });
      await expect(create).toBeDisabled();
      await expect(create).toHaveAccessibleDescription(/Enter the employee name/);
      await page.getByLabel('Employee name', {exact:true}).fill('Avery Example');
      await page.getByLabel('Companion username', {exact:true}).fill('a b');
      await expect(create).toHaveAccessibleDescription(/Start the username/);
      await page.getByLabel('Temporary password', {exact:true}).fill('short');
      await expect(create).toHaveAccessibleDescription(/at least 15 characters/);
      await create.scrollIntoViewIfNeeded();
      await page.screenshot({path: test.info().outputPath('employee-requirements.png')});
      await page.getByLabel('Companion username', {exact:true}).fill('avery');
      await page.getByRole('button', { name: 'Generate password' }).click();
      await expect(page.getByLabel('Temporary password', {exact:true})).toHaveValue(/^[A-Z2-9]{20}$/);
      await page.getByLabel('Assign existing part types').check();
      await expect(create).toBeEnabled();
      await expect(create).toHaveAccessibleDescription('');
      await create.click();
      const user = page.getByRole('row').filter({hasText:'Avery Example'});
      await expect(user).toBeVisible();
      await expect(user.getByText('avery', { exact: true })).toBeVisible();
      await expect(user.getByRole('rowheader')).toHaveAccessibleName('Avery Example avery');
      await expect(user).not.toContainText('Companion\\avery');
      await expect(
        page.getByRole('rowheader', { name: 'SHOP\\Current Your account', exact: true }),
      ).toBeVisible();
      const windows = page.getByRole('row').filter({ hasText: 'Companion\\Employee' });
      await windows.getByRole('button', { name: 'Edit access for Companion\\Employee', exact: true }).click();
      await expect(page.getByLabel('Windows account', { exact: true })).toHaveValue('Companion\\Employee');
      await page.getByRole('button', { name: 'Cancel', exact: true }).click();
      const edit = user.getByRole('button', { name: /Edit access/ });
      await expect(edit).toHaveAccessibleName('Edit access for avery');
      await edit.click();
      await expect(page.getByLabel('Companion account', { exact: true })).toHaveValue('avery');
      await page.getByRole('button', {name:'Issue a temporary password'}).click();
      await page.getByRole('button', {name:'Generate password'}).click();
      await page.getByRole('button', {name:'Reset password'}).click();
      await expect(page.getByText(/Temporary password issued/)).toBeVisible();
    });
  test(
    'employee picker finds Windows employees by display name or username and saves the chosen identity @unattended',
    { annotation: { type: 'manage-users' } },
    async ({ page }) => {
      await settings(page);
      await page.getByRole('button', { name: 'Users', exact: true }).click();
      await page.getByRole('button', { name: 'Add employee' }).click();
      const account = page.getByLabel('Windows account', { exact: true });
      const save = page.getByRole('button', { name: 'Save access' });
      const choices = page.getByRole('group', { name: 'Matching Windows accounts' });
      await expect(choices.getByRole('button')).toHaveCount(3);
      await expect(page.getByText('SHOP', { exact: true })).toBeVisible();
      await account.fill('Pat');
      await expect(choices.getByRole('button')).toHaveCount(2);
      await account.press('Enter');
      await expect(save).toBeDisabled();
      await account.fill('pmil');
      await expect(choices.getByRole('button')).toHaveCount(1);
      await account.press('ArrowDown');
      await expect(choices.getByRole('button', { name: /Pat Miles/ })).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(account).toHaveValue('SHOP\\pmiles');
      await expect(save).toBeEnabled();
      await expect(
        page.getByRole('checkbox', { name: 'Manage users', exact: true }),
      ).not.toBeChecked();
      expect(
        await page.evaluate(() =>
          window.__inventoryRequests.some((r) => r.params.path === '/users/save'),
        ),
      ).toBe(false);
      await save.click();
      await expect(page.getByText('User access saved.')).toBeVisible();
      const body = await page.evaluate(() =>
        JSON.parse(
          window.__inventoryRequests.find((r) => r.params.path === '/users/save')!.params.body,
        ),
      );
      expect(body).toMatchObject({
        account_name: 'SHOP\\pmiles',
        selected_sid: 'S-1-5-21-1-2-3-2011',
      });
    },
  );

  test(
    'employee picker distinguishes empty results and unavailable search and accepts a known domain account @unattended',
    { annotation: { type: 'manage-users' } },
    async ({ page }) => {
      await settings(page);
      await page.getByRole('button', { name: 'Users', exact: true }).click();
      await page.getByRole('button', { name: 'Add employee' }).click();
      const account = page.getByLabel('Windows account', { exact: true });
      await expect(page.getByRole('group', { name: 'Matching Windows accounts' })).toBeVisible();
      await account.fill('NoMatch');
      await expect(page.getByText('No matching accounts to add on this server.')).toBeVisible();
      await expect(
        page.getByText(/the employee needs a Windows sign-in this server recognizes/),
      ).toBeVisible();
      await expect(page.getByRole('button', { name: 'Save access' })).toBeDisabled();
      await page.getByRole('button', { name: 'Use SHOP\\NoMatch as the Windows username' }).click();
      await expect(account).toHaveValue('SHOP\\NoMatch');
      await page.evaluate(() => {
        window.__inventoryScenario.directoryUnavailable = true;
      });
      await account.fill('Other');
      await expect(page.getByText('Windows account search is unavailable.')).toBeVisible();
      await expect(page.getByText('No matching accounts to add on this server.')).toHaveCount(0);
      await page.evaluate(() => {
        window.__inventoryScenario.directoryUnavailable = false;
      });
      await page.getByRole('button', { name: 'Retry search' }).click();
      await expect(page.getByText('No matching accounts to add on this server.')).toBeVisible();
      await account.fill('CORP\\known.user');
      await page.getByRole('button', { name: /Known Employee/ }).click();
      await expect(account).toHaveValue('CORP\\known.user');
      await account.fill('CORP\\another.employee');
      await expect(
        page.getByText('No match returned. You can still save the full account you entered.'),
      ).toBeVisible();
      await page.getByRole('button', { name: 'Save access' }).click();
      await expect(page.getByText('User access saved.')).toBeVisible();
      const body = await page.evaluate(() =>
        JSON.parse(
          window.__inventoryRequests.find((r) => r.params.path === '/users/save')!.params.body,
        ),
      );
      expect(body.account_name).toBe('CORP\\another.employee');
      expect(body).not.toHaveProperty('selected_sid');
    },
  );

  test(
    'delegated user manager sets independent grants, disables a coworker and cannot edit self @unattended',
    { annotation: { type: 'manage-users' } },
    async ({ page }) => {
      await settings(page);
      await expect(page.getByRole('button', { name: 'Add part type' })).toHaveCount(0);
      await page.getByRole('button', { name: 'Users', exact: true }).click();
      const users = page.getByRole('region', { name: 'Users', exact: true });
      await expect(
        users.getByRole('row').filter({ hasText: 'Your account' }).getByRole('button'),
      ).toHaveCount(0);
      await users.getByRole('button', { name: 'Add employee' }).click();
      await users.getByRole('textbox', { name: 'Windows account' }).fill('SHOP\\Unknown');
      await users.getByRole('button', { name: 'Save access' }).click();
      await expect(users.getByRole('alert')).toContainText('could not find this Windows user');
      await users.getByRole('textbox', { name: 'Windows account' }).fill('SHOP\\Coworker');
      await users.getByLabel('Assign existing part types').check();
      await users.getByLabel('Add and remove part types').check();
      await users.getByRole('button', { name: 'Save access' }).click();
      const row = users.getByRole('row').filter({ hasText: 'SHOP\\Coworker' });
      await expect(row.getByText('Yes')).toHaveCount(2);
      await row.getByRole('button', { name: /Edit access/ }).click();
      await users.getByLabel('Assign existing part types').uncheck();
      await users.getByLabel('Manage users', { exact: true }).check();
      await users.getByRole('button', { name: 'Save access' }).click();
      await row.getByRole('button', { name: /Edit access/ }).click();
      await expect(users.getByLabel('Assign existing part types')).not.toBeChecked();
      await expect(users.getByLabel('Manage users', { exact: true })).toBeChecked();
      await users.getByLabel('Allow this employee to use Companion').uncheck();
      await users.getByRole('button', { name: 'Save access' }).click();
      await expect(row).toContainText('Disabled');
    },
  );

  test(
    'delegated catalog employee can create and remove types while saved definition and users stay protected @unattended',
    { annotation: { type: 'manage-part-types' } },
    async ({ page }) => {
      await settings(page);
      await expect(page.getByRole('button', { name: 'Users', exact: true })).toHaveCount(0);
      await page.getByRole('button', { name: 'Add part type' }).click();
      await page.getByLabel('Part Type name', { exact: true }).fill('QA CUT');
      await page.getByRole('button', { name: 'Create Part Type', exact: true }).click();
      await page.getByRole('button', { name: 'Edit QA CUT', exact: true }).click();
      await expect(page.getByLabel('Part Type name', { exact: true })).toBeDisabled();
      await expect(
        page.getByRole('button', { name: 'Save Part Type', exact: true }),
      ).toBeDisabled();
      await page.getByLabel('Show on Purchasing MRP', { exact: true }).uncheck();
      await page.getByLabel('Shortages action destination').selectOption('work-orders');
      await page.getByRole('button', { name: 'Save Part Type', exact: true }).click();
      await page.getByRole('button', { name: 'Edit QA CUT', exact: true }).click();
      await expect(page.getByLabel('Show on Purchasing MRP', { exact: true })).not.toBeChecked();
      await expect(page.getByLabel('Show on Production Shortages')).toBeChecked();
      await expect(page.getByLabel('Shortages action destination')).toHaveValue('work-orders');
      await page.getByRole('button', { name: 'Delete Part Type', exact: true }).click();
      await page.getByRole('button', { name: 'Confirm delete Part Type', exact: true }).click();
      await expect(page.getByRole('button', { name: 'Edit QA CUT', exact: true })).toHaveCount(0);
    },
  );

  test(
    'delegated assignment works in Inventory and exposes only existing types across Book, Work Orders and Purchasing @unattended',
    { annotation: { type: 'assign-part-types' } },
    async ({ page }) => {
      await page.goto('/');
      await page.evaluate(
        (rows) => {
          window.__purchasingFixture = { rows };
        },
        planningRows(2).map((row, index) => ({ ...row, partno: 'FAB-00' + (index + 1) })),
      );
      const badge = page.getByRole('button', { name: 'Change type for FAB-001', exact: true });
      await badge.click();
      const editor = page.getByRole('complementary', { name: 'Policy editor' });
      await expect(editor.getByLabel('Policy change', { exact: true })).toHaveCount(0);
      await expect(editor.getByRole('option', { name: 'Use PCMRP classification' })).toHaveCount(0);
      await editor.getByLabel('Part classification', { exact: true }).selectOption('FAB');
      await editor.getByRole('button', { name: 'Apply change', exact: true }).click();
      await expect(badge).toContainText('FAB');
      await openServiceWorkflow(page, 'Settings');
      await expect(page.getByRole('button', { name: 'Add part type', exact: true })).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Users', exact: true })).toHaveCount(0);
      await nestedBook(page);
      await openServiceWorkflow(page, 'Book Builder');
      await page.getByRole('checkbox', { name: 'Select Sales Order SO1' }).check();
      const tree = page.getByRole('region', { name: 'Book components' });
      await tree.getByRole('button', { name: /components of FAB-002/ }).click();
      await tree.getByRole('button', { name: 'Change type for FAB-001', exact: true }).click();
      const bookEditor = page.getByRole('dialog', { name: 'Edit part FAB-001', exact: true });
      await expect(bookEditor.getByLabel('Part classification', { exact: true })).toBeVisible();
      await expect(bookEditor.getByLabel('Policy change', { exact: true })).toHaveCount(0);
      await bookEditor.getByRole('button', { name: 'Close policy editor' }).click();
      await openServiceWorkflow(page, 'Work Orders');
      await page.getByRole('button', { name: 'Search assemblies', exact: true }).click();
      await page.getByRole('option', { name: /UTLN-TEST/ }).click();
      await page.getByRole('button', { name: 'Add', exact: true }).click();
      await page.getByRole('checkbox', { name: 'Select UTLN-TEST for part type change' }).check();
      const form = page.getByRole('form', { name: 'Assign selected part types' });
      await expect(form.getByRole('option', { name: 'Use PCMRP classification' })).toHaveCount(0);
      await expect(form.getByRole('option', { name: 'CNC Plasma' })).toBeAttached();
      await openServiceWorkflow(page, 'MRP');
      const purchase = page.getByRole('table', { name: 'Material requirements' });
      await purchase.getByRole('button', { name: 'Change type for FAB-001', exact: true }).click();
      const mrpEditor = page.getByRole('dialog', { name: 'Edit part FAB-001', exact: true });
      await expect(mrpEditor.getByLabel('Part classification', { exact: true })).toBeVisible();
      await expect(mrpEditor.getByLabel('Policy change', { exact: true })).toHaveCount(0);
    },
  );
}
