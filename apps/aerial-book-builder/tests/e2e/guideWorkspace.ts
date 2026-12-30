import type { workspaceCaptions } from '../../src/service/guides/workspaceCaptions';
import { expect, type Page } from '@playwright/test';
import { button, home, nav, type GuideStories } from './guideMovie';

async function users(page: Page) {
  await home(page);
  await nav(page, 'Settings').click();
  await button(page, 'Users').click();
}

export const workspaceStories: GuideStories<typeof workspaceCaptions> = {
  async connection(film, page) {
    await home(page);
    const status = page.getByRole('status');
    await film.show(status);
    await film.show(
      page
        .getByLabel('Current PCMRP source check')
        .or(page.getByText(/^Source captured /))
        .first(),
    );
    await film.click(button(page, 'Refresh'));
    await expect(status).toHaveText('Connected');
    await film.show(status);
  },
  async updates(film, page) {
    await home(page);
    await page.evaluate(() => {
      window.__desktopUpdateFixture = {
        channel: 'stable',
        state: 'current',
        checkedUtc: '2026-12-07T16:50:00.0000000Z',
        targetVersion: null,
      };
    });
    await film.click(page.getByRole('button', { name: /^Companion version / }));
    const dialog = page.getByRole('dialog', { name: 'Companion updates' });
    await film.show(dialog.getByText('Running version', { exact: true }));
    await film.show(dialog.getByText('Last check', { exact: true }));
    await film.click(button(dialog, 'Refresh status'));
    await film.click(button(dialog, "What's new"));
    const notes = page.getByRole('dialog', { name: "What's new" });
    await film.fill(notes.getByRole('searchbox', { name: 'Search changes' }), 'BOM & usage');
    await film.show(notes.getByRole('article', { name: 'Version 0.1.54' }));
  },
  async suggest(film, page) {
    await home(page);
    await film.click(button(page, 'Suggest an improvement'));
    const dialog = page.getByRole('dialog', { name: 'Suggest an improvement' });
    await film.fill(
      dialog.getByLabel('What would you like to improve?'),
      'While checking a part, I would like to pin the demand column.',
    );
    await film.click(button(dialog, 'Send suggestion'));
    await film.show(page.getByText('Suggestion sent.', { exact: true }));
  },
  async password(film, page) {
    await page.exposeFunction('__employeeAccountFixture', (params: { action: string }) => {
      if (params.action !== 'status') throw Error('The guide never submits credentials');
      return { status: 'employee' };
    });
    await home(page);
    await film.click(nav(page, 'Settings'));
    await film.click(button(page, 'My account'));
    const dialog = page.getByRole('dialog');
    await film.show(dialog.getByLabel('Current password'));
    await film.show(dialog.getByLabel('New password', { exact: true }));
    await film.show(button(dialog, 'Save password'));
  },
  async invite(film, page) {
    await home(page);
    await nav(page, 'Settings').click();
    await film.click(button(page, 'Users'));
    await film.click(button(page, 'Add employee'));
    await film.fill(page.getByLabel('Employee name', { exact: true }), 'Sample Trainee');
    await film.fill(page.getByLabel('Companion username', { exact: true }), 'sample.trainee');
    await film.show(button(page, 'Generate password'));
    await film.show(button(page, 'Create employee'));
  },
  async permissions(film, page) {
    await users(page);
    await film.click(button(page, 'Add employee'));
    await film.fill(page.getByLabel('Windows account', { exact: true }), 'pmil');
    await film.click(page.getByRole('button', { name: /Pat Miles/ }));
    const grant = page.getByLabel('Assign existing part types');
    await grant.check();
    await film.show(grant);
    await film.show(page.getByRole('checkbox', { name: 'Manage users', exact: true }));
    await film.show(button(page, 'Save access'));
  },
  async 'purchase-permissions'(film, page) {
    await users(page);
    await button(page, 'Add employee').click();
    await page.getByLabel('Windows account', { exact: true }).fill('pmil');
    await film.click(page.getByRole('button', { name: /Pat Miles/ }));
    await film.show(page.getByLabel('View supplier prices, quotes and purchase orders'));
    await film.click(page.getByLabel('Prepare quotes and purchase orders'));
    await film.click(page.getByLabel('Approve and issue purchase orders'));
    const receive = page.getByLabel('Receive and inspect purchase orders');
    await expect(receive).toBeChecked();
    await film.show(receive);
    await film.show(button(page, 'Save access'));
  },
  async printer(film, page) {
    await home(page);
    await nav(page, 'Settings').click();
    await film.click(button(page, 'Printing'));
    await film.click(button(page, 'Refresh printers'));
    await film.show(page.getByLabel('Book preferred printer'));
    await film.fill(page.getByLabel('Book default copies'), '2');
    await film.show(button(page, 'Save print preferences'));
  },
  async 'stock-detail'(film, page) {
    await home(page);
    await film.click(button(page, 'Find FAB-001 in Inventory'));
    const drawer = page.getByRole('complementary', { name: 'Part details' });
    await expect(drawer.getByText('Eligible stock', { exact: true })).toBeVisible();
    await film.show(drawer.locator('dl').filter({ hasText: 'Eligible stock' }));
    await film.show(drawer.getByText('To Make', { exact: true }));
    await film.click(button(drawer, 'Where this part is used'));
    await film.show(drawer.getByText('ASSEMBLY-1', { exact: true }));
  },
};
