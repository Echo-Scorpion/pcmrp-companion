import { expect, type Locator } from '@playwright/test';
import type { timingCaptions } from '../../src/service/guides/timingLessons';
import { button, home, nav, type GuideStories } from './guideMovie';
import { registerTimingFixture } from './guideTimingFixture';

const part = (area: Locator, number: string) =>
  area.getByRole('button', { name: new RegExp('^Review ' + number + ' ') });
const cell = (area: Locator, reference: string, label: string) =>
  area
    .getByRole('row')
    .filter({ hasText: reference })
    .locator('td[data-label="' + label + '"]');

export const timingStories: GuideStories<typeof timingCaptions> = {
  async 'overview-lead-times'(film, page) {
    await registerTimingFixture(page);
    await home(page);
    await film.click(nav(page, 'Lead Times'));
    const area = page.getByRole('region', { name: 'Lead Times', exact: true });
    await film.click(part(area, 'FAB-001'));
    const values = area.locator('.lead-metrics');
    await expect(values).toContainText('Unpublished');
    await film.show(values);
    await film.click(button(area, 'pc/MRP history'));
    await film.show(area.getByText('Usability unverified', { exact: true }));
    await film.click(button(area, 'Builds'));
    await film.show(area.getByRole('row').filter({ hasText: 'FAB-002' }));
  },

  async 'use-lead-times'(film, page) {
    await registerTimingFixture(page);
    await home(page);
    await film.click(nav(page, 'Lead Times'));
    const area = page.getByRole('region', { name: 'Lead Times', exact: true });
    await film.fill(area.getByRole('searchbox', { name: 'Search lead times' }), '000731');
    await film.click(part(area, 'FAB-001'));
    await film.show(cell(area, '000731', 'Start'));
    await film.show(cell(area, '000731', 'Full arrival'));
    const clearance = cell(area, '000731', 'Full usable');
    await expect(clearance).toContainText('First usable in 4 days');
    await film.show(clearance);
    await film.show(cell(area, '000731', 'Arrival vs promise'));
    await film.show(cell(area, '000732', 'Stock quantity'));
    await film.show(cell(area, '000731', 'Estimate input'));
    const method = area.locator('.lead-method');
    await expect(method).toContainText('9 days');
    await film.show(method);
  },

  async 'publish-lead-times'(film, page) {
    await registerTimingFixture(page);
    await home(page);
    await film.click(nav(page, 'Lead Times'));
    const area = page.getByRole('region', { name: 'Lead Times', exact: true });
    await film.click(part(area, 'FAB-001'));
    const review = area.getByRole('region', { name: 'Scenario review' });
    const reason = review.getByLabel('Review reason');
    await film.show(review.getByText(/One scenario value applies/));
    await film.fill(reason, 'Checked three deliveries and the inspection delay.');
    await film.click(button(review, 'Publish 9 days for scenarios'));
    await film.show(area.getByText('Scenario value published. Inventory and MRP are unchanged.'));
    await film.click(area.locator('summary').filter({ hasText: 'Review history' }));
    await film.show(area.getByRole('listitem').filter({ hasText: 'A. Supervisor' }));
    await film.fill(reason, 'Later orders will use another destination.');
    await film.click(button(review, 'Withdraw scenario value'));
    await film.show(area.getByText('Scenario value withdrawn. Inventory and MRP are unchanged.'));
    await expect(area.locator('.lead-metrics')).toContainText('Unpublished');
    await expect(area.locator('summary').filter({ hasText: 'Review history' })).toContainText(
      'latest 2',
    );
  },

  async 'build-lead-times'(film, page) {
    await registerTimingFixture(page);
    await home(page);
    await film.click(nav(page, 'Lead Times'));
    const area = page.getByRole('region', { name: 'Lead Times', exact: true });
    await film.click(button(area, 'Builds'));
    await film.click(part(area, 'FAB-003'));
    await film.show(area.getByText(/No completed build sample yet/));
    await film.click(button(area, 'Back to builds'));
    await film.click(part(area, 'FAB-002'));
    const elapsed = cell(area, 'JOB-21', 'Elapsed');
    await expect(elapsed).toContainText('54 hours elapsed');
    await expect(elapsed).toContainText('1 hour active');
    await expect(elapsed).toContainText('Employee labor · 2 hours');
    await film.show(elapsed);
    await film.show(cell(area, 'JOB-21', 'Required'));
  },
};
