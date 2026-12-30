import { expect, test, type Page } from '@playwright/test';
import { openServiceWorkflow } from './serviceNavigation';
import './personalProfileCases';

type Mode = 'invite' | 'pending' | 'verified' | 'disabled' | 'company' | 'personal' | 'staged';

async function settings(page: Page, mode: Mode) {
  await page.addInitScript((scenario: Mode) => {
    const first = 'employee@example.invalid';
    const next = 'new@example.invalid';
    const previous = 'b'.repeat(32);
    const code = 'a'.repeat(32);
    let contact: string | null = scenario === 'pending' ? null : first;
    let revision = 2;
    let challenge: string | null = null;
    let originalId = '';
    let invites = 0;
    let checked = 0;
    let company = scenario === 'staged';
    if (scenario === 'staged')
      window.__companyPolicyFixture = { mode: 'optional', provider: 'Example workplace' };
    if (scenario === 'company')
      window.__companyPolicyFixture = { mode: 'required_mfa', provider: 'Example workplace' };
    window.__employeeAccountFixture = (params) => {
      if (scenario === 'company' || scenario === 'staged') {
        if (params.action === 'company-sign-in' && /^[0-9a-f-]{36}$/.test(params.attempt)) {
          company = true;
          return { status: 'signed_in' };
        }
        if (params.action === 'status') return { status: company ? 'company' : 'signed_out' };
        throw Error('Unexpected sign-in action');
      }
      if (params.action === 'sign-out')
        sessionStorage.setItem('synthetic-profile-signed-out', 'yes');
      return {
        status: sessionStorage.getItem('synthetic-profile-signed-out') ? 'signed_out' : 'windows',
      };
    };
    window.__personalReply = (params) => {
      if (scenario === 'staged' && params.path === '/profile/require-mfa') {
        const body = JSON.parse(params.body);
        if (
          !params.commandId ||
          !company ||
          checked < 3 ||
          body.expected_revision !== '7' ||
          body.recovery_confirmed !== true ||
          !body.expected_context?.actor_sid ||
          Object.keys(body).length !== 3 ||
          (originalId && params.commandId !== originalId)
        ) {
          return { status: 403, data: { error: 'forbidden' } };
        }
        if (!originalId) {
          originalId = params.commandId;
          // Server committed but the first reply did not prove it.
          return { data: { status: 'required_mfa', revision: '7' } };
        }
        return { data: { status: 'required_mfa', revision: '9' } };
      }
      if (params.path === '/profile/status') {
        let sign_in;
        if (JSON.parse(params.body).include_sign_in === true && !params.commandId) {
          checked++;
          if (scenario === 'staged' && company)
            sign_in = {
              method: 'company',
              mode: originalId ? 'required_mfa' : 'optional',
              mapped: true,
              readiness: {
                enabled: 5,
                mapped: 5,
                unassigned: 0,
                mapped_administrators: 2,
                inactive: 0,
              },
              ...(!originalId && {
                activation: { revision: '7', tested: checked === 1 ? 4 : 5, fresh: checked !== 2 },
              }),
            };
          if (scenario === 'company' && company)
            sign_in = {
              method: 'company',
              mode: 'required_mfa',
              mapped: true,
              readiness: {
                enabled: 5,
                mapped: checked === 1 ? 3 : 5,
                unassigned: checked === 1 ? 2 : 0,
                mapped_administrators: 1,
                inactive: checked === 1 ? 1 : 0,
              },
            };
          // Simulate an older service, a stale administrator response and recovery.
          if (scenario === 'personal' && checked > 1)
            sign_in = {
              method: 'windows',
              mode: 'optional',
              mapped: false,
              ...(checked === 2 && {
                readiness: {
                  enabled: 5,
                  mapped: 3,
                  unassigned: 2,
                  mapped_administrators: 1,
                  inactive: 1,
                },
              }),
            };
        }
        return {
          data: {
            ...(sign_in && { sign_in }),
            account_kind: 'windows',
            revision: String(revision),
            contact,
            pending_contact: contact ? null : first,
            mail_ready: scenario !== 'disabled',
            can_invite: scenario === 'invite',
            can_remove: !!contact && scenario !== 'disabled',
            removal_reason:
              scenario === 'disabled' ? 'last_admin' : contact ? null : 'verification_required',
          },
        };
      }
      if (params.path !== '/profile/change') return;
      const body = JSON.parse(params.body);
      const result = (status: string, challenge_id: string | null = null, http = 200) => ({
        status: http,
        data: { status, challenge_id },
      });
      if (
        body.expected_revision !== String(revision) ||
        !params.commandId ||
        scenario === 'disabled'
      )
        return result('stale_profile', null, 409);
      if (body.action === 'invite') {
        if (!originalId) {
          originalId = params.commandId;
          invites++;
          return { status: 503, data: { error: 'unavailable' } };
        }
        if (originalId !== params.commandId || invites !== 1)
          return result('changed_command', null, 409);
        return result('queued');
      }
      if (body.action === 'verify_contact' || body.action === 'request_removal') {
        if (body.action === 'verify_contact' && (contact ? body.email !== next : 'email' in body))
          return result('protected_user', null, 409);
        challenge = crypto.randomUUID();
        return result('queued', challenge);
      }
      if (!challenge || challenge !== body.challenge_id || body.code !== code)
        return result('invalid_proof', null, 409);
      if (body.action === 'confirm_contact') {
        if (contact && body.previous_code !== previous) return result('invalid_proof', null, 409);
        contact = contact ? next : first;
        challenge = null;
        revision++;
        return result('verified');
      }
      if (body.action === 'confirm_removal' && body.confirmation === 'REMOVE')
        return result('removed');
      return result('invalid_proof', null, 409);
    };
  }, mode);
  await page.goto('/');
  if (mode === 'company') {
    const signIn = page.getByRole('dialog', { name: 'Sign in to Companion' });
    await expect(signIn.getByText(/sign-in support/)).toBeVisible();
    await expect(signIn.getByLabel('Password', { exact: true })).toHaveCount(0);
    await signIn.getByRole('button', { name: 'Sign in with Example workplace' }).click();
    await expect(signIn).toHaveCount(0);
  }
  await openServiceWorkflow(page, 'Settings');
}

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
async function openProfile(page: Page) {
  await button(page, 'Navigation').click();
  await button(page, 'Review contact email and account removal').click();
}
async function changes(page: Page) {
  return page.evaluate(() =>
    window.__inventoryRequests
      .filter(({ params }) => params.path === '/profile/change')
      .map(({ params }) => JSON.parse(params.body).action),
  );
}

test(
  'Account profile · company sign-in checks missing links without updating accounts @unattended',
  { annotation: { type: 'signed-in-administrator' } },
  async ({ page }) => {
    await page.setViewportSize({ width: 780, height: 610 });
    await settings(page, 'company');
    await button(page, 'Navigation').click();
    await button(page, 'Check sign-in and recovery').click();
    const check = page.getByRole('region', { name: 'Sign-in details' });
    await expect(check).toContainText('Required with multifactor authentication (MFA)');
    await expect(check).toContainText('Unassigned employees cannot sign in.');
    const admin = check.getByRole('region', { name: 'Administrator check' });
    await expect(admin.locator('dd')).toHaveText(['5', '3', '2', '1', '1']);
    await expect(admin).not.toContainText('example.invalid');
    await expect(admin).not.toContainText('S-1-');
    await expect(check.locator('input,a')).toHaveCount(0);
    await check.getByRole('button', { name: 'Check again' }).click();
    await expect(admin.locator('dd')).toHaveText(['5', '5', '0', '1', '0']);
    await expect(admin).not.toContainText('Unassigned employees cannot sign in.');
    await button(page, 'Close sign-in details').click();
    await expect(admin).toHaveCount(0);
    expect(await changes(page)).toEqual([]);
  },
);

test(
  'Account profile · staged MFA requires recent checks and explicit consent and recovers a missed reply @unattended',
  { annotation: { type: 'signed-in-administrator' } },
  async ({ page }) => {
    await page.setViewportSize({ width: 780, height: 610 });
    await settings(page, 'staged');
    await button(page, 'Navigation').click();
    await button(page, 'Check sign-in and recovery').click();
    const check = page.getByRole('region', { name: 'Sign-in details' });
    const panel = check.getByRole('region', { name: 'Company MFA setup' });
    const apply = button(page, 'Require MFA for everyone');
    await expect(panel).toContainText('4 / 5');
    await expect(panel).toContainText('Each enabled employee');
    await expect(apply).toHaveCount(0);
    await check.getByRole('button', { name: 'Check again' }).click();
    await expect(panel).toContainText('Confirm this change within 5 minutes.');
    await expect(apply).toHaveCount(0);
    await check.getByRole('button', { name: 'Check again' }).click();
    await expect(apply).toBeDisabled();
    await panel.getByRole('checkbox', { name: /confirmed the recovery plan/ }).check();
    await expect(apply).toBeEnabled();
    const approvals = () =>
      page.evaluate(() =>
        window.__inventoryRequests
          .filter((row) => row.params.path === '/profile/require-mfa')
          .map((row) => row.params.commandId),
      );
    expect(await approvals()).toEqual([]);
    await apply.click();
    await expect(panel.getByRole('alert')).toContainText('The result is unknown');
    await expect(panel.getByRole('checkbox')).toBeDisabled();
    await button(page, 'Retry MFA request').click();
    await expect(check).toContainText('Required with multifactor authentication (MFA)');
    await expect(panel).toHaveCount(0);
    await check.getByRole('button', { name: 'Check again' }).click();
    await expect(check).toContainText('Required with multifactor authentication (MFA)');
    const attempts = await approvals();
    expect(attempts).toHaveLength(2);
    expect(attempts[0]).toBeTruthy();
    expect(attempts[1]).toBe(attempts[0]);
    expect(await changes(page)).toEqual([]);
  },
);

test('Account profile · unavailable and wrong-role details stay private until a current employee reply @unattended', async ({
  page,
}) => {
  await settings(page, 'personal');
  await button(page, 'Navigation').click();
  await button(page, 'Check sign-in and recovery').click();
  const check = page.getByRole('region', { name: 'Sign-in details' });
  const retry = check.getByRole('button', { name: 'Check again' });
  await expect(check.getByRole('alert')).toContainText('Sign-in details are unavailable.');
  await retry.click();
  await expect(check.getByRole('alert')).toContainText('Sign-in details are unavailable.');
  await expect(check).not.toContainText('Administrator check');
  await retry.click();
  await expect(check).toContainText('Not linked to company sign-in');
  await expect(check).toContainText('Windows account');
  await expect(check).not.toContainText('Unassigned');
  await button(page, 'Review contact email and account removal').click();
  await expect(check).toHaveCount(0);
  await expect(page.getByLabel('New contact email')).toBeVisible();
  expect(await changes(page)).toEqual([]);
});

test(
  'Account profile · review invitation and retry an interrupted reply without a second invitation @unattended',
  { annotation: { type: 'signed-in-administrator' } },
  async ({ page }) => {
    await settings(page, 'invite');
    await button(page, 'Users').click();
    await button(page, 'Invite by email').click();
    await page.getByLabel('Employee to invite').selectOption('S-1-5-21-1-2-3-2009');
    await page.getByLabel('Invitation email').fill('employee@example.invalid');
    await button(page, 'Review invitation').click();
    await expect(page.getByText(/Queue an invitation for/)).toBeVisible();
    expect(await changes(page)).toEqual([]);
    await button(page, 'Queue email invitation').click();
    await button(page, 'Retry original invitation').click();
    await expect(page.getByText(/Invitation queued for private delivery/)).toBeVisible();
    const writes = await page.evaluate(() =>
      window.__inventoryRequests
        .filter(({ params }) => params.commandId)
        .map(({ params }) => ({
          path: params.path,
          id: params.commandId,
          fields: Object.keys(JSON.parse(params.body)).sort(),
        })),
    );
    expect(writes).toHaveLength(2);
    expect(writes[0]).toEqual(writes[1]);
    expect(writes[0]).toMatchObject({
      path: '/profile/change',
      fields: [
        'action',
        'email',
        'expected_context',
        'expected_revision',
        'target_revision',
        'target_sid',
      ],
    });
  },
);

test('Account profile · review initial contact then prove both mailboxes before replacement @unattended', async ({
  page,
}) => {
  await settings(page, 'pending');
  await openProfile(page);
  await expect(page.getByText(/Administrator invitation/)).toContainText(
    'employee@example.invalid',
  );
  await expect(button(page, 'Request removal code')).toBeDisabled();
  expect(await changes(page)).toEqual([]);
  await button(page, 'Request verification code').click();
  const first = page.getByLabel('Verification code', { exact: true });
  await expect(first).toHaveAttribute('type', 'password');
  await first.fill('a'.repeat(32));
  await button(page, 'Verify contact email').click();
  await expect(page.getByText(/Verified contact ·/)).toContainText('employee@example.invalid');
  await page.getByLabel(/^New contact email/).fill('new@example.invalid');
  await button(page, 'Request both verification codes').click();
  await page.getByLabel('Code from your current address').fill('c'.repeat(32));
  await page.getByLabel('Code from your new address').fill('a'.repeat(32));
  await button(page, 'Verify contact email').click();
  await expect(page.getByText(/Check the codes/)).toBeVisible();
  await expect(page.getByLabel('Code from your current address')).toHaveValue('');
  await expect(page.getByText(/Verified contact ·/)).toContainText('employee@example.invalid');
  await page.getByLabel('Code from your current address').fill('b'.repeat(32));
  await page.getByLabel('Code from your new address').fill('a'.repeat(32));
  await button(page, 'Verify contact email').click();
  await expect(page.getByText(/Verified contact ·/)).toContainText('new@example.invalid');
  expect(page.url()).not.toContain('example.invalid');
});

test('Account profile · Windows removal requires fresh proof and the exact confirmation before local sign-out @unattended', async ({
  page,
}) => {
  await settings(page, 'verified');
  await openProfile(page);
  await expect(page.getByText(/Windows account and Windows sign-in stay unchanged/)).toBeVisible();
  await button(page, 'Request removal code').click();
  await page.getByLabel('Removal code').fill('a'.repeat(32));
  await page.getByLabel('Type REMOVE to confirm permanent removal').fill('remove');
  await button(page, 'Permanently remove my Companion account').click();
  expect(await changes(page)).toEqual(['request_removal']);
  await page.getByLabel('Type REMOVE to confirm permanent removal').fill('REMOVE');
  await button(page, 'Permanently remove my Companion account').click();
  await expect
    .poll(() => page.evaluate(() => sessionStorage.getItem('synthetic-profile-signed-out')))
    .toBe('yes');
});

test(
  'Account profile · unprovisioned private mail and the last administrator stay protected @unattended',
  { annotation: { type: 'signed-in-administrator' } },
  async ({ page }) => {
    await settings(page, 'disabled');
    await openProfile(page);
    await expect(page.getByText(/Email is unavailable/)).toBeVisible();
    await expect(page.getByText(/Another active administrator is required/)).toBeVisible();
    await expect(button(page, 'Request removal code')).toBeDisabled();
    await button(page, 'Users').click();
    await button(page, 'Invite by email').click();
    await expect(page.getByText(/Email invitations are unavailable/)).toBeVisible();
    await expect(button(page, 'Review invitation')).toBeDisabled();
    expect(await changes(page)).toEqual([]);
  },
);
