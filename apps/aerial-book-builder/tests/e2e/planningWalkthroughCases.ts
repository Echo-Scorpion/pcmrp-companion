import { expect, test, type Locator } from '@playwright/test';
import { pilotFor } from './pilotFixture';
import { registerPlanningGuide } from './planningGuideFixture';

// The published walkthrough uses the same order and native boundary as the
// in-app lessons. Keep the screenshots in Playwright output until reviewed.
test(
  'Eight frames and a late receipt @source-walkthrough',
  { annotation: { type: 'purchasing-enabled' } },
  async ({ page, baseURL }, info) => {
    expect(baseURL).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    const unexpected: string[] = [];
    await page.context().route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.origin === baseURL || url.protocol === 'data:') return route.continue();
      unexpected.push(url.origin);
      return route.abort();
    });
    page.on('pageerror', (error) => unexpected.push(error.message));
    await page.clock.setFixedTime(new Date('2027-01-04T14:54:00Z'));
    await pilotFor(page, ['planning']);
    await registerPlanningGuide(page);
    await page.goto('/');
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const comparison = page.getByRole('region', { name: 'Compared finish dates' });
    const capture = async (name: string, panel: Locator, gutter = 0) => {
      await page.mouse.move(0, 0);
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      await panel.scrollIntoViewIfNeeded();
      const bounds = await panel.boundingBox();
      if (!bounds) throw new Error('Missing walkthrough panel: ' + name);
      await page.screenshot({
        path: info.outputPath(name + '.png'),
        animations: 'disabled',
        clip: { ...bounds, x: bounds.x - gutter, width: bounds.width + 2 * gutter },
      });
    };

    await page
      .getByRole('navigation', { name: 'Workflows' })
      .getByRole('button', {
        name: 'Planning',
        exact: true,
      })
      .click();
    await page
      .getByRole('group', { name: 'Matching demand' })
      .getByRole('button')
      .filter({ hasText: 'FRAME' })
      .click();
    await button('Run comparison').click();
    await expect(comparison).toContainText('Make 3 EA');
    await expect(comparison).toContainText('Finite finishUnknown');
    await expect(page.locator('.pp-metrics')).toContainText('Stock applied5');
    await capture('frames', page.locator('.pp-workspace'));

    await comparison.getByRole('button', { name: 'Waiting on #2 SEAL' }).click();
    const receipt = page.locator('.pp-receipt').filter({ hasText: 'PO 812 / 1' });
    await expect(receipt).toContainText('6 EA applied here · 6 open · 0 unallocated');
    await expect(receipt).toContainText('2027-01-08');
    await expect(page.locator('.pp-evidence')).toContainText('3 days late');
    await capture('receipt', receipt.locator('..'), 18);

    await button('Work centers').click();
    await page.getByLabel('Center name', { exact: true }).fill('Frame bench');
    await page.getByLabel('Owner or team', { exact: true }).fill('Assembly');
    await button('Add work center').click();
    await button('Run comparison').click();
    await expect(comparison).toContainText('Finite finish2027-01-11');
    await expect(comparison).toContainText('5 days late');
    const load = page.getByRole('region', { name: 'Daily work center load' });
    await expect(load.getByRole('cell', { name: /2027-01-08 .* 1 selected/ })).toBeVisible();
    await capture('bench', comparison);
    await page.getByLabel('Week starting').fill('2027-01-06');
    await page.getByLabel('Week starting').blur();
    await expect(load.getByRole('cell', { name: /2027-01-11 .* 1 selected/ })).toBeVisible();
    await capture('capacity', load.locator('..'), 18);
    await button('Back to plan start').click();
    await button('Next week').click();
    await expect(load.getByRole('cell', { name: /2027-01-11 .* 1 selected/ })).toBeVisible();
    expect(unexpected).toEqual([]);
  },
);
