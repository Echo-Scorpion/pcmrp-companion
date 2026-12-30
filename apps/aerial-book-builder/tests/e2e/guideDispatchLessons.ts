import type { dispatchCaptions } from '../../src/service/guides/dispatchLessons';
import { button, home, nav, type GuideStories } from './guideMovie';
import { guideJobId, registerDispatchFixture } from './dispatchFixture';

export const dispatchStories: GuideStories<typeof dispatchCaptions> = {
  async 'overview-dispatch'(film, page) {
    await registerDispatchFixture(page);
    await home(page);
    await film.click(nav(page, 'My Work'));
    await film.fill(page.getByLabel('Traveler ID', { exact: true }), guideJobId);
    await film.click(button(page, 'Open job'));
    await film.show(page.getByRole('region', { name: 'Job overview' }));
    await film.show(page.getByText('Check both mounting holes.', { exact: true }));
    await film.click(page.getByText(/^Released BOM and routing/));
    await film.show(page.getByText('16 EA', { exact: true }));
    await film.show(button(page, 'Print traveler'));
  },
  async 'use-dispatch'(film, page) {
    await registerDispatchFixture(page);
    await home(page);
    await film.click(nav(page, 'My Work'));
    await film.click(button(page, guideJobId));
    await film.click(button(page, 'Start operation'));
    const good = page.getByLabel('Good', { exact: true });
    await film.fill(good, '5');
    await film.click(button(page, 'Record quantities'));
    await film.show(page.locator('dl > div').filter({ hasText: /Still needed\s*3$/ }));
    await film.fill(page.getByLabel('Reason for scrap, rework, pause or block'), 'Break');
    await film.click(button(page, 'Pause my clock'));
    await film.click(button(page, 'Resume operation'));
    await film.fill(good, '3');
    await film.click(button(page, 'Finish operation'));
    await film.show(page.getByRole('heading', { name: 'Awaiting supervisor approval' }));
  },
  async 'release-dispatch'(film, page) {
    await registerDispatchFixture(page, 'release');
    await home(page);
    await film.click(nav(page, 'My Work'));
    await film.click(button(page, 'New release'));
    await film.click(button(page, 'Select SO-7024 KIT-08'));
    await film.fill(page.getByLabel('Build date for BOM'), '2026-10-14');
    await film.click(button(page, 'Review BOM'));
    await film.show(page.getByText('16 EA', { exact: true }));
    await film.fill(
      page
        .getByRole('region', { name: 'My Work content' })
        .getByLabel('Work center', { exact: true }),
      'Bench 2',
    );
    await film.click(page.getByRole('checkbox', { name: 'Casey Reed', exact: true }));
    await film.fill(page.getByLabel('Operation instruction'), 'Check both mounting holes.');
    await film.click(button(page, 'Release to workers'));
    await film.show(
      page.getByRole('region', { name: 'Job overview' }).getByText(guideJobId, { exact: true }),
    );
  },
  async 'review-dispatch'(film, page) {
    await registerDispatchFixture(page, 'review');
    await home(page);
    await film.click(nav(page, 'My Work'));
    await film.click(button(page, 'All workers'));
    await film.click(button(page, guideJobId));
    await film.show(
      page
        .getByRole('heading', { name: 'Correction 4 awaiting review' })
        .locator('..')
        .getByText('Entry 3 → 00:20:00 worked', { exact: true }),
    );
    await film.click(page.getByText('Labor sessions and history', { exact: true }));
    await film.show(
      page
        .getByRole('region', { name: 'Closed labor sessions' })
        .getByText('00:30:00', { exact: true }),
    );
    await film.fill(page.getByLabel('Decision reason'), 'Confirmed break with station lead');
    await film.click(button(page, 'Accept correction'));
    await film.show(page.locator('dl > div').filter({ hasText: /Total labor\s*00:20:00$/ }));
    await film.click(button(page, 'Approve completion'));
    await film.show(
      page.getByRole('region', { name: 'Job overview' }).getByText('Approved', { exact: true }),
    );
  },
};
