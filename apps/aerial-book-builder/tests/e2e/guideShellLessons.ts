import { expect } from '@playwright/test';
import type { shellCaptions } from '../../src/service/guides/shellLessons';
import { button, home, nav, type GuideStories } from './guideMovie';
import { enableSystemsFixture } from './optionalSystemsCases';

export const shellStories: GuideStories<typeof shellCaptions> = {
  async 'quick-access'(film, page) {
    await home(page);
    await film.click(nav(page, 'Quick access'));
    const lookup = page.getByRole('dialog', { name: 'Quick access' });
    await film.fill(lookup.getByRole('searchbox'), 'SO1');
    await film.click(lookup.getByRole('button', { name: /Open sales order.*SO1/ }));
    const picker = page.getByRole('searchbox', { name: /Find by order/ });
    await expect(picker).toHaveValue('SO1');
    await film.show(picker);
    await film.click(nav(page, 'Back'));
    await expect(page.getByRole('textbox', { name: 'Search inventory' })).toBeVisible();
  },
  async 'pin-work'(film, page) {
    await enableSystemsFixture(page);
    await home(page);
    await film.click(nav(page, 'Quick access'));
    const dialog = page.getByRole('dialog', { name: 'Quick access' });
    await film.click(button(dialog, 'Pin Inventory'));
    const timer = button(dialog, 'Refresh attention counts');
    await expect(timer).toHaveText(/Checked/);
    await film.show(timer);
    await film.show(button(dialog, 'Inventory'));
    await film.click(button(dialog, 'Remove Inventory'));
    await expect(dialog.getByText('Shortcut removed.')).toBeVisible();
  },
  async 'rollout-systems'(film, page) {
    await enableSystemsFixture(page);
    await home(page);
    await film.click(nav(page, 'Settings'));
    await film.click(button(page, 'Systems'));
    const panel = page.getByRole('region', { name: 'Company systems' });
    await film.show(panel.getByRole('heading', { name: 'My Work', exact: true }));
    await film.click(panel.getByLabel('Selected employees', { exact: true }));
    await film.click(panel.getByRole('checkbox', { name: /Access for .*Employee/ }));
    await film.click(button(panel, 'Save access'));
    await film.show(panel.getByText(/My Work saved/));
  },
  async 'excel-preview'(film, page) {
    await home(page);
    await film.fill(page.getByRole('textbox', { name: 'Search inventory' }), 'FAB-205');
    await expect(page.getByText('Test bracket 205', { exact: true }).first()).toBeVisible();
    await film.click(button(page, 'Choose rows and columns · Preview Excel totals'));
    const preview = page.getByRole('dialog', { name: 'Preview Inventory' });
    await film.show(preview.getByText('1 row', { exact: true }));
    await film.click(button(preview, 'Cancel'));
  },
};
