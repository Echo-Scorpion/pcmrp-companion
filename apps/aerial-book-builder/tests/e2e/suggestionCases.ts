import { expect, test } from '@playwright/test';
import { openServiceWorkflow } from './serviceNavigation';

test(
  'suggestions box sends from the current screen and retries a lost reply once @unattended',
  { annotation: { type: 'submit-suggestions' } },
  async ({ page }) => {
    await page.goto('/');
    await openServiceWorkflow(page, 'Book Builder');
    const open = page.getByRole('button', { name: 'Suggest an improvement' });
    await expect(open).toBeVisible();
    await open.click();
    const dialog = page.getByRole('dialog', { name: 'Suggest an improvement' });
    const message = dialog.getByLabel('What would you like to improve?');
    await expect(message).toBeFocused();
    await message.fill('  ');
    await expect(dialog.getByRole('button', { name: 'Send suggestion' })).toBeDisabled();
    await message.fill('x'.repeat(4001));
    await expect(dialog.getByRole('alert')).toContainText('4,000');
    const text = 'Show the drawing revision in the book.\nKeep the existing part links.';
    await message.fill(text + '  ');
    await page.evaluate(() => {
      window.__inventoryScenario.loseSuggestionReply = true;
    });
    await dialog.getByRole('button', { name: 'Send suggestion' }).click();
    await expect(dialog.getByRole('alert')).toContainText('could not be confirmed');
    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(open).toBeFocused();
    await open.click();
    await expect(message).toHaveValue(text + '  ');
    await dialog.getByRole('button', { name: 'Retry sending' }).click();
    await expect(page.getByText('Suggestion sent.', { exact: true })).toBeVisible();
    await expect(dialog).toHaveCount(0);
    const attempts = await page.evaluate(() =>
      window.__inventoryRequests
        .filter((row) => row.params.path === '/suggestions/submit')
        .map((row) => row.params),
    );
    expect(attempts).toHaveLength(2);
    expect(attempts[0].commandId).toBe(attempts[1].commandId);
    expect(JSON.parse(attempts[1].body).message).toBe(
      'Book Builder · Companion 2.7.4 · Operator · From Inventory\n\n' + text,
    );
    await open.click();
    await expect(message).toHaveValue('');
    await message.press('Escape');
    await openServiceWorkflow(page, 'Settings');
    await expect(page.getByRole('button', { name: 'Suggestions', exact: true })).toHaveCount(0);
    expect(
      await page.evaluate(() =>
        window.__inventoryRequests.some((row) => row.params.path === '/suggestions/list'),
      ),
    ).toBe(false);
  },
);

test(
  'suggestions access is an independent employee grant @unattended',
  { annotation: { type: 'manage-users' } },
  async ({ page }) => {
    await page.goto('/');
    await openServiceWorkflow(page, 'Settings');
    await page.getByRole('button', { name: 'Users', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Suggest an improvement' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Suggestions', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: 'Add employee' }).click();
    const grant = page.getByRole('checkbox', { name: 'Send suggestions' });
    await expect(grant).not.toBeChecked();
    await page
      .getByRole('textbox', { name: 'Windows account', exact: true })
      .fill('SHOP\\Coworker');
    await grant.check();
    await page.getByRole('button', { name: 'Save access' }).click();
    const employee = page.getByRole('row').filter({ hasText: 'SHOP\\Coworker' });
    await expect(employee.getByText('Yes')).toHaveCount(1);
    await employee.getByRole('button', { name: /Edit access/ }).click();
    await expect(grant).toBeChecked();
    await expect(
      page.getByRole('checkbox', { name: 'Manage users', exact: true }),
    ).not.toBeChecked();
  },
);

test(
  'suggestions inbox lets the administrator page and copy suggestions @unattended',
  { annotation: { type: 'signed-in-administrator' } },
  async ({ page, context }) => {
    await page.goto('/');
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], {
      origin: new URL(page.url()).origin,
    });
    const openBox = page.getByRole('button', { name: 'Suggest an improvement' });
    await expect(openBox).toBeVisible();
    const nav = page.getByRole('navigation', { name: 'Workflows' });
    for (const width of [320, 375, 459, 460, 541, 801, 1021, 1101, 1280]) {
      await page.setViewportSize({ width, height: 700 });
      // Wait for the matchMedia change to switch the menu before checking its controls.
      await expect(nav).toHaveAttribute('data-navigation', width < 1100 ? 'drawer' : 'side');
      await expect(openBox).toBeInViewport({ ratio: 1 });
      const clipped = await nav.getByRole('button').evaluateAll((buttons) =>
        buttons.flatMap((button) => {
          const rect = button.getBoundingClientRect();
          const hit = document.elementFromPoint(rect.right - 2, rect.top + rect.height / 2);
          if (rect.left >= 0 && rect.right <= innerWidth && button.contains(hit)) return [];
          return [
            {
              button: button.getAttribute('aria-label') ?? button.textContent,
              left: rect.left,
              right: rect.right,
              obstruction: hit?.getAttribute('class'),
            },
          ];
        }),
      );
      expect(clipped, 'Workflow navigation at ' + width + 'px').toEqual([]);
    }
    await openServiceWorkflow(page, 'Settings');
    await page.getByRole('button', { name: 'Suggestions', exact: true }).click();
    const inbox = page.getByRole('region', { name: 'Suggestions inbox' });
    const entries = inbox.getByRole('listitem');
    await expect(entries).toHaveCount(25);
    await expect(entries.first()).toContainText('Suggestion #26');
    await expect(entries.first()).toContainText('SHOP\\Employee');
    await inbox.getByRole('button', { name: 'Copy suggestion 26', exact: true }).click();
    await expect(inbox.getByRole('status')).toHaveText('Suggestion copied.');
    expect((await page.evaluate(() => navigator.clipboard.readText())).replace(/\r\n/g, '\n')).toBe(
      'Companion suggestion #26\nSuggestion line 26\nSecond line.',
    );
    await inbox.getByRole('button', { name: 'Copy page' }).click();
    await expect(inbox.getByRole('status')).toHaveText('25 suggestions copied.');
    expect(
      (await page.evaluate(() => navigator.clipboard.readText())).replace(/\r\n/g, '\n'),
    ).toContain('Companion suggestion #2\n');
    await inbox.getByRole('button', { name: 'Older' }).click();
    await expect(entries).toHaveCount(1);
    await expect(entries.first()).toContainText('Suggestion #1');
    await expect(inbox.getByRole('button', { name: 'Older' })).toBeDisabled();
    await inbox.getByRole('button', { name: 'Newer' }).click();
    await expect(entries).toHaveCount(25);
    await page.evaluate(() => {
      Object.defineProperty(navigator.clipboard, 'writeText', {
        value: async () => {
          throw new Error('Clipboard unavailable');
        },
      });
    });
    await inbox.getByRole('button', { name: 'Copy suggestion 26', exact: true }).click();
    const fallback = inbox.getByRole('textbox', { name: /Press Ctrl\+C/ });
    await expect(fallback).toBeFocused();
    expect(await fallback.inputValue()).toContain('Suggestion line 26\nSecond line.');
    await inbox.getByRole('button', { name: 'Close copy text' }).click();
    await page.getByRole('button', { name: 'Suggest an improvement' }).click();
    const dialog = page.getByRole('dialog', { name: 'Suggest an improvement' });
    await dialog.getByRole('textbox').fill('Show submitted suggestions in this list.');
    await dialog.getByRole('button', { name: 'Send suggestion' }).click();
    await expect(entries.first()).toContainText('Show submitted suggestions in this list.');
  },
);

test(
  'suggestions stay hidden on an older service and employee saves keep their supported grants @unattended',
  { annotation: [{ type: 'signed-in-administrator' }, { type: 'legacy-permissions' }] },
  async ({ page }) => {
    await page.goto('/');
    await openServiceWorkflow(page, 'Settings');
    await page.getByRole('button', { name: 'Users', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Suggest an improvement' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Suggestions', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: 'Add employee' }).click();
    await expect(page.getByRole('checkbox', { name: 'Send suggestions' })).toHaveCount(0);
    await expect(page.getByPlaceholder('Search by employee name or username')).toHaveCount(0);
    expect(
      await page.evaluate(() =>
        window.__inventoryRequests.some((r) => r.params.path === '/users/search-accounts'),
      ),
    ).toBe(false);
    await page
      .getByRole('textbox', { name: 'Windows account', exact: true })
      .fill('SHOP\\Coworker');
    await page.getByLabel('Assign existing part types').check();
    await page.getByRole('button', { name: 'Save access' }).click();
    await expect(page.getByText('User access saved.')).toBeVisible();
    const save = await page.evaluate(() =>
      JSON.parse(
        window.__inventoryRequests.find((row) => row.params.path === '/users/save')!.params.body,
      ),
    );
    expect(save.permissions).toEqual({
      assign_part_types: true,
      manage_part_types: false,
      manage_users: false,
    });
  },
);

test(
  'suggestions box closes when the service revokes submission access @unattended',
  { annotation: { type: 'submit-suggestions' } },
  async ({ page }) => {
    await page.goto('/');
    const open = page.getByRole('button', { name: 'Suggest an improvement' });
    await open.click();
    const dialog = page.getByRole('dialog', { name: 'Suggest an improvement' });
    await dialog.getByRole('textbox').fill('An unsent suggestion.');
    await page.evaluate(() => {
      window.__inventoryScenario.permissions.submit_suggestions = false;
    });
    await dialog.getByRole('button', { name: 'Send suggestion' }).click();
    await expect(open).toHaveCount(0);
    await expect(dialog).toHaveCount(0);
    await expect(page.getByText('Suggestion sent.', { exact: true })).toHaveCount(0);
  },
);
