import { expect, test, type Page } from '@playwright/test';
import { openServiceWorkflow } from './serviceNavigation';
const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true });
const code = '6'.repeat(32);
test('Employee access · request, invitation and recovery work without forwarding private fields @unattended', async ({
  page,
}) => {
  await page.setViewportSize({ width: 550, height: 580 });
  await page.addInitScript(() => {
    window.__employeeAccountFixture = (params) => {
      const request = params.request as unknown as Record<string, string>;
      if (params.action === 'status') return { status: 'signed_out' };
      if (request.email !== 'new@example.invalid') throw Error('Wrong mailbox');
      if (params.action === 'request-code' && !request.code && !request.new_password) {
        if (request.action === 'join' && request.display_name !== 'Test employee')
          throw Error('Missing name');
        return { status: 'requested' };
      }
      if (params.action === 'use-code') {
        if (request.code !== '6'.repeat(32)) return { status: 'invalid' };
        if (request.action === 'join' && !request.new_password) return { status: 'waiting' };
        if (request.new_password === 'new practice phrase' && !request.display_name)
          return { status: request.action === 'activate' ? 'ready' : 'updated' };
      }
      throw Error('Unexpected request');
    };
  });
  await page.goto('/');
  for (const title of ['Request access', 'Use invitation', 'Forgot password?']) {
    await button(page, title).click();
    await page.getByLabel('Work email', { exact: true }).fill('new@example.invalid');
    if (title === 'Request access')
      await page.getByLabel('Your name', { exact: true }).fill('Test employee');
    if (title !== 'Use invitation') {
      await button(page, 'Request verification code').click();
      await expect(page.getByText(/If the address is eligible/)).toBeVisible();
    }
    await page.getByLabel('Verification code', { exact: true }).fill(code);
    if (title !== 'Request access') {
      await page.getByLabel('New password', { exact: true }).fill('new practice phrase');
      await page.getByLabel('Confirm new password', { exact: true }).fill('new practice phrase');
    }
    await button(
      page,
      title === 'Request access' ? 'Verify contact email' : 'Save password',
    ).click();
    await expect(page.getByRole('dialog')).toContainText(
      title === 'Request access'
        ? 'waiting for a manager'
        : title === 'Use invitation'
          ? 'username in your invitation'
          : 'Sign in again on each device',
    );
    await expect(page.locator('dialog input[type="password"]')).toHaveCount(0);
    await button(page, 'Back to sign-in').click();
    await expect(page.getByLabel('Password', { exact: true })).toHaveValue('');
    expect(
      await page.evaluate(
        () =>
          document.querySelector('dialog')!.scrollWidth <=
          document.querySelector('dialog')!.clientWidth + 1,
      ),
    ).toBe(true);
  }
  expect(
    await page.evaluate(() =>
      JSON.stringify([window.__inventoryRequests, window.localStorage, window.sessionStorage]),
    ),
  ).not.toMatch(/new practice phrase|66666666666666666666666666666666/);
});

test(
  'Employee access · a verified request, grant review and lost reply stay together @unattended',
  { annotation: { type: 'signed-in-administrator' } },
  async ({ page }) => {
    await page.setViewportSize({ width: 825, height: 670 });
    await page.addInitScript(() => {
      let invited = false,
        first = '',
        withdrawn = false,
        directlyInvited = false,
        domain = true;
      const received_at = '2026-12-23T10:10:00Z';
      const candidate = {
        request_id: crypto.randomUUID(),
        received_at,
        email: 'learner@example.invalid',
        display_name: 'Practice employee',
      };
      const invitation = {
        ...candidate,
        request_id: crypto.randomUUID(),
        username: 'learner',
        expires_at: '2026-12-24T10:10:00Z',
      };
      const direct = {
        ...invitation,
        request_id: crypto.randomUUID(),
        username: 'fresh',
        display_name: 'Fresh employee',
        email: 'fresh@example.invalid',
      };
      window.__employeeAccountFixture = () => ({ status: 'windows' });
      window.__personalReply = (params) => {
        if (params.path === '/users/requests')
          return {
            data: {
              revision: domain ? '2' : '3',
              mail_ready: true,
              company_required: false,
              can_configure: true,
              domains: domain ? ['example.invalid'] : [],
              available_domains: ['example.invalid'],
              procedure_options: [
                {
                  site: 'Day shift',
                  tags: ['Paint', 'Welding'],
                  reviewed: 'b'.repeat(64),
                  pilot: true,
                },
                { site: 'Assembly', tags: ['Packing'], reviewed: '3'.repeat(64), pilot: false },
              ],
              requests: invited ? [] : [candidate],
              invitations: directlyInvited ? [direct] : invited && !withdrawn ? [invitation] : [],
              next_offset: null,
            },
          };
        if (params.path !== '/users/decide-request') return;
        const body = JSON.parse(params.body);
        if (!domain && body.action === 'invite' && !directlyInvited) {
          if (
            !params.commandId ||
            !body.expected_context?.actor_sid ||
            body.expected_revision !== '3' ||
            body.display_name !== 'Fresh employee' ||
            body.email !== 'fresh@example.invalid' ||
            body.username !== 'fresh' ||
            'temporary_password' in body ||
            'procedure_access' in body ||
            'request_id' in body ||
            body.purchase_limit?.amount !== '250.75' ||
            body.purchase_limit?.currency !== 'USD' ||
            Object.keys(body.permissions).length !== 10 ||
            !body.permissions.purchasing ||
            !body.permissions.approve_purchases ||
            Object.values(body.permissions).filter(Boolean).length !== 2
          )
            return { status: 403, data: {} };
          directlyInvited = true;
          return { data: { revision: '3', status: 'invited', sid: null } };
        }
        if (!body.expected_context.actor_sid || body.expected_revision !== '2' || !params.commandId)
          return { status: 403, data: {} };
        if (
          body.action === 'approve' &&
          body.request_id === candidate.request_id &&
          body.username === 'learner' &&
          !body.email &&
          !body.temporary_password &&
          body.procedure_access?.site === 'Day shift' &&
          body.procedure_access.reviewed === 'b'.repeat(64) &&
          JSON.stringify(body.procedure_access.tags) === '["Welding"]' &&
          !('pilot' in body.procedure_access) &&
          body.permissions.assign_part_types &&
          !body.permissions.manage_users &&
          Object.keys(body.permissions).length === 10
        ) {
          invited = true;
          if (!first) {
            first = params.commandId;
            return { data: {} };
          }
          if (first === params.commandId)
            return { data: { revision: '2', status: 'invited', sid: null } };
        }
        if (body.action === 'withdraw' && body.request_id === invitation.request_id && invited) {
          withdrawn = true;
          return { data: { revision: '2', status: 'withdrawn', sid: null } };
        }
        if (body.action === 'domains' && !body.domains.length && withdrawn) {
          domain = false;
          return { data: { revision: '3', status: 'configured', sid: null } };
        }
        return { status: 403, data: {} };
      };
    });
    await page.goto('/');
    await openServiceWorkflow(page, 'Settings');
    await button(page, 'Users').click();
    await button(page, 'Invite by email').click();
    await button(page, 'Access requests').click();
    await expect(page.getByText('Practice employee', { exact: true })).toBeVisible();
    await button(page, 'Review access').click();
    await expect(page.getByLabel('Companion username', { exact: true })).toHaveValue('learner');
    await expect(page.getByLabel('Work email', { exact: true })).toHaveAttribute('readonly', '');
    await page.getByLabel('Assign existing part types').check();
    const site = page.getByLabel('Procedure access by tag');
    await site.selectOption('Assembly');
    await page.getByLabel('Packing', { exact: true }).check();
    await site.selectOption('Day shift');
    await expect(page.getByLabel('Packing', { exact: true })).toHaveCount(0);
    await expect(button(page, 'Review invitation')).toBeDisabled();
    await expect(button(page, 'Review invitation')).toHaveAccessibleDescription(/procedure tag/);
    await page.getByLabel('Welding', { exact: true }).check();
    await button(page, 'Review invitation').click();
    await expect(page.getByText('Tagged instructions only', { exact: true })).toBeVisible();
    await expect(page.getByText('Welding', { exact: true })).toBeVisible();
    await expect(page.getByText(/adds the reader to the Procedures pilot/)).toBeVisible();
    await button(page, 'Edit invitation').click();
    await expect(page.getByLabel('Welding', { exact: true })).toBeChecked();
    await expect(page.getByLabel('Paint', { exact: true })).not.toBeChecked();
    await button(page, 'Review invitation').click();
    await button(page, 'Approve and invite').click();
    await button(page, 'Retry original request').click();
    await expect(page.getByText('Employee invitation queued.')).toBeVisible();
    await button(page, 'Withdraw invitation').click();
    await button(page, 'Withdraw invitation').click();
    await expect(page.getByText('Invitation withdrawn.')).toBeVisible();
    await button(page, 'Work domains').click();
    await page.getByLabel('example.invalid', { exact: true }).uncheck();
    await button(page, 'Save domains').click();
    await expect(page.getByText('Work domains saved.')).toBeVisible();
    await button(page, 'Invite a new employee').click();
    await page.getByLabel('Work email', { exact: true }).fill('fresh@example.invalid');
    await page.getByLabel('Employee name', { exact: true }).fill('Fresh employee');
    await expect(page.getByLabel('Companion username', { exact: true })).toHaveValue('fresh');
    await expect(page.getByText('Temporary password', { exact: true })).toHaveCount(0);
    await expect(site).toHaveValue('');
    await site.selectOption('Assembly');
    await page.getByLabel('Packing', { exact: true }).check();
    await site.selectOption('');
    await button(page, 'Review invitation').click();
    await expect(button(page, 'Send invitation')).toBeEnabled();
    await expect(page.getByText('Tagged instructions only', { exact: true })).toHaveCount(0);
    expect(
      await page.evaluate(
        () =>
          document.querySelector('dialog[open]')!.scrollWidth <=
          document.querySelector('dialog[open]')!.clientWidth + 1,
      ),
    ).toBe(true);
    await button(page, 'Edit invitation').click();
    const approve = page.getByLabel('Approve and issue purchase orders', { exact: true });
    await expect(approve).toBeDisabled();
    await page
      .getByLabel('View supplier prices, quotes and purchase orders', { exact: true })
      .check();
    await approve.check();
    await page.getByLabel('Limit purchase approvals', { exact: true }).check();
    await page.getByLabel('Maximum approval', { exact: true }).fill('250.755');
    await expect(button(page, 'Review invitation')).toBeDisabled();
    await page.getByLabel('Maximum approval', { exact: true }).fill('250.75');
    await button(page, 'Review invitation').click();
    await expect(page.getByText('250.75 USD', { exact: true })).toBeVisible();
    await button(page, 'Send invitation').focus();
    await page.keyboard.press('Enter');
    await expect(page.getByText('Employee invitation queued.')).toBeVisible();
    const pending = page.getByRole('article').filter({ hasText: 'fresh@example.invalid' });
    await expect(pending).toHaveCount(1);
    await expect(pending).toContainText('Fresh employee');
    await expect(pending.getByRole('button', { name: 'Withdraw invitation' })).toBeVisible();
  },
);

test(
  'Employee access · all 51 requests are reachable and a failed page change leaves an honest retry @unattended',
  { annotation: { type: 'signed-in-administrator' } },
  async ({ page }) => {
    await page.setViewportSize({ width: 820, height: 620 });
    await page.addInitScript(() => {
      const queue = Array.from({ length: 51 }, (_, index) => ({
        request_id: crypto.randomUUID(),
        received_at: '2026-12-23T10:10:00Z',
        email: 'person-' + (index + 1) + '@example.invalid',
        display_name: 'New employee ' + (index + 1),
      }));
      let secondPageViewed = false;
      let interruption = true;
      window.__employeeAccountFixture = () => ({ status: 'windows' });
      window.__personalReply = (params) => {
        if (params.path !== '/users/requests') return;
        const { offset } = JSON.parse(params.body);
        if (offset !== 0 && offset !== 50) return { status: 422, data: {} };
        if (offset === 50) secondPageViewed = true;
        if (offset === 0 && secondPageViewed && interruption) {
          interruption = false;
          return { status: 403, data: {} };
        }
        return {
          data: {
            revision: '7',
            mail_ready: true,
            company_required: false,
            can_configure: true,
            domains: ['example.invalid'],
            available_domains: ['example.invalid'],
            requests: queue.slice(offset, offset + 50),
            invitations: [],
            next_offset: offset === 0 ? 50 : null,
          },
        };
      };
    });
    await page.goto('/');
    await openServiceWorkflow(page, 'Settings');
    await button(page, 'Users').click();
    await button(page, 'Invite by email').click();
    const dialog = page.getByRole('dialog', { name: 'Invite by email' });
    await dialog.getByRole('button', { name: 'Access requests' }).click();
    const rows = dialog.getByRole('article');
    const next = dialog.getByRole('button', { name: 'Next', exact: true });
    const previous = dialog.getByRole('button', { name: 'Previous', exact: true });
    await expect(rows).toHaveCount(50);
    await expect(rows.first()).toContainText('person-1@example.invalid');
    await expect(rows.last()).toContainText('person-50@example.invalid');
    await expect(previous).toBeDisabled();
    await next.press('Enter');
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText('person-51@example.invalid');
    await expect(next).toBeDisabled();
    await previous.click();
    await expect(rows).toHaveCount(0);
    await expect(dialog).not.toContainText('person-51@example.invalid');
    const failure = dialog.getByRole('alert').filter({ hasText: /unavailable/ });
    await expect(failure).toBeVisible();
    await failure.getByRole('button', { name: 'Refresh' }).press('Enter');
    await expect(rows).toHaveCount(50);
    await expect(rows.first()).toContainText('person-1@example.invalid');
    await expect(previous).toBeDisabled();
  },
);

test('Employee access · correct an expired recovery code on the same screen without keeping private fields @unattended', async ({
  page,
}) => {
  await page.setViewportSize({ width: 540, height: 610 });
  await page.addInitScript(() => {
    let requested = false;
    window.__employeeAccountFixture = (params) => {
      if (params.action === 'status') return { status: 'signed_out' };
      const submission = params.request as unknown as Record<string, string>;
      if (submission.email !== 'new@example.invalid' || submission.action !== 'recover')
        throw Error('Unexpected recipient');
      if (params.action === 'request-code') {
        if (requested || Object.keys(submission).length !== 2)
          throw Error('Request contained a previous code or password');
        requested = true;
        return { status: 'requested' };
      }
      if (params.action !== 'use-code' || submission.new_password !== 'example replacement phrase')
        throw Error('Unexpected confirmation');
      if (!requested && submission.code === 'a'.repeat(32)) return { status: 'invalid' };
      if (requested && submission.code === 'b'.repeat(32)) return { status: 'updated' };
      throw Error('Unexpected code');
    };
  });
  await page.goto('/');
  await button(page, 'Forgot password?').click();
  const email = page.getByLabel('Work email', { exact: true });
  await email.fill('new@example.invalid');
  await button(page, 'I have a code').press('Enter');
  const proof = page.getByLabel('Verification code', { exact: true });
  const draft = page.getByLabel('New password', { exact: true });
  const confirmation = page.getByLabel('Confirm new password', { exact: true });
  async function submitCode(value: string) {
    await proof.fill(value);
    await draft.fill('example replacement phrase');
    await confirmation.fill('example replacement phrase');
    await confirmation.press('Enter');
  }
  await submitCode('a'.repeat(32));
  await expect(page.getByRole('alert').filter({ hasText: 'code expired' })).toBeVisible();
  await expect(proof).toHaveValue('');
  await expect(draft).toHaveValue('');
  await expect(confirmation).toHaveValue('');
  await expect(proof).toBeFocused();
  await button(page, 'Request verification code').press('Enter');
  await expect(page.getByText(/If the address is eligible/)).toBeVisible();
  await expect(email).toHaveValue('new@example.invalid');
  await expect(proof).toBeFocused();
  await submitCode('b'.repeat(32));
  await expect(page.getByRole('dialog')).toContainText('Sign in again on each device');
  await expect(page.locator('dialog input[type="password"]')).toHaveCount(0);
  await expect(button(page, 'Back to sign-in')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByLabel('Password', { exact: true })).toHaveValue('');
});
