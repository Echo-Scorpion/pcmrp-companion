import { expect, type Page } from '@playwright/test';
import type { planningCaptions } from '../../src/service/guides/planningLessons';
import { button, home, nav, type GuideStories } from './guideMovie';
import { registerPlanningGuide } from './planningGuideFixture';

const order = (page: Page) =>
  page
    .getByRole('group', { name: 'Matching demand' })
    .getByRole('button')
    .filter({ hasText: 'FRAME' });
const comparison = (page: Page) => page.getByRole('region', { name: 'Compared finish dates' });
const load = (page: Page) => page.getByRole('region', { name: 'Daily work center load' });

export const planningStories: GuideStories<typeof planningCaptions> = {
  async 'overview-planning'(film, page) {
    await registerPlanningGuide(page);
    await home(page);
    await film.click(nav(page, 'Planning'));
    await film.click(order(page));
    await film.click(button(page, 'Run comparison'));
    await film.show(page.locator('.pp-metrics').filter({ hasText: 'Stock applied' }));
    await film.show(comparison(page));
    await film.click(button(comparison(page), 'Waiting on #2 SEAL'));
    await film.show(page.locator('.pp-receipt').filter({ hasText: 'PO 812 / 1' }));
  },
  async 'use-planning'(film, page) {
    await registerPlanningGuide(page);
    await home(page);
    await film.click(nav(page, 'Planning'));
    await film.click(order(page));
    await film.click(button(page, 'Run comparison'));
    await film.click(button(page, 'Work centers'));
    await film.fill(page.getByLabel('Center name', { exact: true }), 'Frame bench');
    await film.fill(page.getByLabel('Owner or team', { exact: true }), 'Assembly');
    await film.click(button(page, 'Add work center'));
    await film.click(button(page, 'Run comparison'));
    await film.show(comparison(page).filter({ hasText: '5 days late' }));
    await film.show(load(page).getByRole('cell', { name: /2027-01-08 .* 1 selected/ }));
    await film.click(button(page, 'Next week'));
    await film.show(load(page).getByRole('cell', { name: /2027-01-11 .* 1 selected/ }));
  },
  async 'receipt-planning'(film, page) {
    await registerPlanningGuide(page);
    await home(page);
    await film.click(nav(page, 'Planning'));
    await film.click(order(page));
    await film.click(button(page, 'Run comparison'));
    await film.click(button(comparison(page), 'Waiting on #2 SEAL'));
    await film.click(page.getByText('Test receipt', { exact: true }));
    await film.fill(page.getByLabel('Proposed receipt date', { exact: true }), '2027-01-04');
    await film.click(button(page, 'Stage receipt'));
    await film.click(button(page, 'Run comparison'));
    await film.show(
      comparison(page)
        .getByText('Forward finish', { exact: true })
        .locator('..')
        .filter({ hasText: '2027-01-05' }),
    );
    await film.click(button(page, 'Changes'));
    await film.show(
      page
        .getByRole('region', { name: 'Affected builds' })
        .getByRole('row')
        .filter({ hasText: 'SEAL' }),
    );
  },
  async 'save-planning'(film, page) {
    await registerPlanningGuide(page);
    await home(page);
    await film.click(nav(page, 'Planning'));
    await film.click(order(page));
    await film.click(button(page, 'Run comparison'));
    await film.click(button(page, 'Review & history'));
    await film.fill(page.getByLabel('Scenario name', { exact: true }), 'Frame arrival');
    await film.fill(
      page.getByLabel('Reason for this action', { exact: true }),
      'Confirm the bench calendar with Assembly',
    );
    await film.click(button(page, 'Save draft'));
    const recorded = page.locator('.pp-receipt').filter({ hasText: 'Revision 1' });
    await expect(recorded).toContainText('Devon Bell');
    await expect(recorded).not.toContainText('S-1-5-21-');
    await film.show(recorded);
    await film.click(button(page, 'Saved scenarios'));
    await film.click(
      page
        .getByRole('complementary', { name: 'Choose planning inputs' })
        .getByRole('button', { name: /Frame arrival/ }),
    );
    await film.show(page.getByText('Confirm the bench calendar with Assembly', { exact: true }));
  },
};
