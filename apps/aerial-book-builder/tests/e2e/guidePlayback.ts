import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { guides } from '../../src/service/guides/library';
import { recording, recordingIds, timecode } from '../../src/service/guides/recordings';
import { visibleGuides } from '../../src/service/guides/guideVisibility';
import { pilotFor } from './pilotFixture';
import { screen } from './guideMovie';
import { checkCaptions, verifyCoursePlayback } from './guideCoursePlayback';
import { fps } from './guideFrames';

// Shared assertions for the complete packaged library and one detached development example.
// A smaller selection must still see the whole authorized catalog.
async function playCatalog(page: Page, info: TestInfo, ids: readonly string[]) {
  test.setTimeout(Math.max(180_000, ids.length * 10_000));
  await pilotFor(page);
  await page.goto('/');
  await expect(page.getByRole('status')).toHaveText('Connected');
  const menu = page.getByRole('navigation', { name: 'Workflows' });
  await expect(menu.getByRole('button', { name: 'Lead Times', exact: true })).toBeVisible();
  await page.keyboard.press('F1');
  const help = page.getByRole('dialog', { name: 'Documentation & Tutorials' });
  const videos = help.getByRole('button', { name: /^Videos/ });
  await expect(videos).toBeVisible();
  await page.screenshot({ path: info.outputPath('library.jpg') });
  await videos.click();
  const catalog = help.getByRole('listitem');
  await expect(catalog).toHaveCount(recordingIds.length);
  for (const id of ids) {
    await test.step('Playback and captions for ' + id, async () => {
      const guide = guides.find((entry) => entry.id === id)!;
      const clip = recording(id)!;
      const card = catalog.filter({ has: page.getByText(guide.title, { exact: true }) });
      await card.scrollIntoViewIfNeeded();
      const poster = card.locator('img');
      await expect
        .poll(() =>
          poster.evaluate((node: HTMLImageElement) => [node.naturalWidth, node.naturalHeight]),
        )
        .toEqual([screen.width, screen.height]);
      if (id === 'welcome') await page.screenshot({ path: info.outputPath('videos.jpg') });
      await card.getByRole('button').click();
      const player = help.getByRole('region', { name: 'Video tutorial', exact: true });
      const video = player.locator('video');
      await checkCaptions(video, clip);
      const step = player.getByRole('button', { name: 'Next video step', exact: true });
      await step.click();
      const caption = player.locator('.guide-caption bdi');
      await expect(caption).toBeVisible();
      await expect(caption).toHaveText(clip.chapters[1].text);
      if (id === 'find-part') await page.screenshot({ path: info.outputPath('playback.jpg') });
      // The written Learn Help steps repeat the title of the player control.
      if (id === 'learn-help')
        await expect(
          help.getByRole('list').getByText('Jump to a step', { exact: true }),
        ).toBeVisible();
      const jump = player.getByText('Jump to a step', { exact: true });
      await jump.click();
      const last = clip.chapters.at(-1)!;
      await player
        .getByRole('button', { name: timecode(last.start) + ' ' + last.text, exact: true })
        .click();
      await expect
        .poll(() => video.evaluate((node: HTMLVideoElement) => node.currentTime))
        .toBeCloseTo(last.start, 1);
      await expect(step).toBeDisabled();
      await expect(caption).toHaveText(last.text);
      // Seek inside the last frame, not just the start of the final caption.
      const end = clip.duration - 0.5 / fps;
      await video.evaluate((node: HTMLVideoElement, time) => {
        node.pause();
        node.currentTime = time;
      }, end);
      await expect
        .poll(() =>
          video.evaluate((node: HTMLVideoElement) => ({
            ready: !node.seeking && node.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA,
            time: Math.round(node.currentTime * 1000),
            width: node.videoWidth,
            height: node.videoHeight,
            fit: getComputedStyle(node).objectFit,
            error: node.error?.message,
          })),
        )
        .toEqual({
          ready: true,
          time: Math.round(end * 1000),
          ...screen,
          fit: 'contain',
          error: undefined,
        });
      await expect(caption).toHaveText(last.text);
      // Chromium can already report ended inside the final frame. Playing then
      // would restart the lesson, so play through the ending from two frames back.
      const leadIn = clip.duration - 2.5 / fps;
      await video.evaluate((node: HTMLVideoElement, time) => {
        node.currentTime = time;
      }, leadIn);
      await expect
        .poll(() =>
          video.evaluate((node: HTMLVideoElement) => ({
            ready: !node.seeking && node.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA,
            time: Math.round(node.currentTime * 1000),
            ended: node.ended,
            paused: node.paused,
            error: node.error?.message,
          })),
        )
        .toEqual({
          ready: true,
          time: Math.round(leadIn * 1000),
          ended: false,
          paused: true,
          error: undefined,
        });
      await video.evaluate((node: HTMLVideoElement) => node.play());
      await expect
        .poll(() =>
          video.evaluate((node: HTMLVideoElement) => ({
            ended: node.ended,
            paused: node.paused,
            time: node.currentTime,
            duration: node.duration,
            error: node.error?.message,
          })),
        )
        .toEqual({
          ended: true,
          paused: true,
          time: expect.closeTo(clip.duration, 1),
          duration: expect.closeTo(clip.duration, 1),
          error: undefined,
        });
      await expect(caption).toHaveText(last.text);
      await help.getByRole('button', { name: 'Back to guides' }).click();
      await expect(help.locator('video')).toHaveCount(0);
    });
  }
  await help.getByRole('button', { name: 'Close help' }).click();
  await expect(page.getByRole('status')).toHaveText('Connected');
}

export function verifyOneGuidePlayback(id: string) {
  if (!recordingIds.some((name) => name === id)) throw Error('Unknown lesson ' + id);
  test(
    'Check lesson ' + id + ' @lesson-media',
    { annotation: [{ type: 'purchasing-enabled' }, { type: 'signed-in-administrator' }] },
    async ({ page }, info) => {
      await playCatalog(page, info, [id]);
    },
  );
}

export function verifyGuidePlayback() {
  verifyCoursePlayback();
  test(
    'Play every packaged walkthrough and seek its actual chapters @record-guide',
    // A buyer can exercise purchasing but cannot see the BOM editing course.
    // Keep the full-catalog check distinct from the restricted operator checks.
    { annotation: [{ type: 'purchasing-enabled' }, { type: 'signed-in-administrator' }] },
    async ({ page }, info) => {
      await playCatalog(page, info, recordingIds);
    },
  );

  test('Play core guides without disclosing pilot lessons after access loss @record-guide', async ({
    page,
  }) => {
    await pilotFor(page);
    await page.goto('/');
    await expect(page.getByRole('status')).toHaveText('Connected');
    const menu = page.getByRole('navigation', { name: 'Workflows' });
    await expect(menu.getByRole('button', { name: 'My Work', exact: true })).toBeVisible();
    await page.keyboard.press('F1');
    const help = page.getByRole('dialog', { name: 'Documentation & Tutorials' });
    await help.getByRole('button', { name: /^Videos/ }).click();
    const pilotTitle = guides.find((guide) => guide.id === 'overview-dispatch')!.title;
    await help.getByRole('listitem').filter({ hasText: pilotTitle }).getByRole('button').click();
    await expect(help.locator('video')).toBeVisible();
    // Connected can precede the first event read. Only a pending read can
    // deliver the refusal before the fixture cuts off subsequent requests.
    await page.waitForFunction(() =>
      window.__inventoryRequests.some((r) => r.method === 'service.stream.read'),
    );
    await page.evaluate(() => window.__inventoryRefuse(403));
    await expect(page.getByRole('status')).toHaveText('Access unavailable');
    await expect(help).toHaveCount(0);
    await expect(page.locator('video')).toHaveCount(0);
    await page.keyboard.press('F1');
    await help.getByRole('button', { name: /^Videos/ }).click();
    const titles = help.getByRole('listitem').locator('strong');
    const expected = visibleGuides([])
      .map((g) => g.title)
      .sort();
    await expect(titles).toHaveCount(expected.length);
    expect((await titles.allTextContents()).sort()).toEqual(expected);
    await test.step('Jump from a caption search into the matching clip', async () => {
      await help.getByRole('button', { name: 'All guides' }).click();
      const search = help.getByRole('searchbox');
      const match = recording('quote-cost')!.chapters[1];
      await search.fill('North quotes five per pack');
      await search.press('Enter');
      await help.getByRole('button', { name: 'Watch from ' + timecode(match.start) }).click();
      await expect(help.locator('video')).toBeVisible();
      await expect
        .poll(() => help.locator('video').evaluate((node: HTMLVideoElement) => node.currentTime))
        .toBeGreaterThanOrEqual(match.start);
      const caption = help
        .getByRole('region', { name: 'Video tutorial' })
        .locator('.guide-caption bdi');
      await expect(caption).toBeVisible();
      await expect(caption).toHaveText(match.text);
    });
    await help.getByRole('button', { name: 'Close help' }).click();
    await expect(page.getByRole('status')).toHaveText('Access unavailable');
  });
}
