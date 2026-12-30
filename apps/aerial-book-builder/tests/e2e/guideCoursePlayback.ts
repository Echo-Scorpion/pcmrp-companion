import { expect, test, type Locator, type Page } from '@playwright/test';
import { courses } from '../../src/service/guides/courses';
import { recording, timecode, type Recording } from '../../src/service/guides/recordings';
import { button, screen } from './guideMovie';
import { pilotFor } from './pilotFixture';
import { learnerPractice } from './guideLearnerCourse';

async function videos(page: Page) {
  await page.keyboard.press('F1');
  const help = page.getByRole('dialog', { name: 'Documentation & Tutorials' });
  await help.getByRole('button', { name: /^Videos/ }).press('Enter');
  return help;
}

export async function checkCaptions(video: Locator, film: Recording) {
  await expect(video).toBeVisible();
  await expect
    .poll(() => video.evaluate((node: HTMLVideoElement) => node.currentTime))
    .toBeGreaterThan(0.05);
  const metadata = await video.evaluate((node: HTMLVideoElement) => {
    node.pause();
    node.textTracks[0].mode = 'hidden';
    return {
      duration: node.duration,
      width: node.videoWidth,
      height: node.videoHeight,
      fit: getComputedStyle(node).objectFit,
      local: node.currentSrc.startsWith('blob:'),
    };
  });
  expect(metadata).toMatchObject({ ...screen, fit: 'contain', local: true });
  expect(metadata.duration).toBeCloseTo(film.duration, 1);
  await expect
    .poll(() => video.evaluate((node: HTMLVideoElement) => node.textTracks[0].cues?.length))
    .toBe(film.chapters.length);
  const cues = await video.evaluate((node: HTMLVideoElement) =>
    Array.from(node.textTracks[0].cues!, (cue) => ({
      start: cue.startTime,
      end: cue.endTime,
      text: (cue as VTTCue).getCueAsHTML().textContent,
    })),
  );
  expect(cues).toEqual(film.chapters);
}

async function checkFullScreenCaptions(video: Locator, film: Recording, cue: number) {
  const mode = () => video.evaluate((node: HTMLVideoElement) => node.textTracks[0].mode);
  for (const prior of ['disabled', 'hidden', 'showing'] as const) {
    await video.evaluate(async (node: HTMLVideoElement, prior) => {
      node.textTracks[0].mode = prior;
      await node.requestFullscreen();
    }, prior);
    await expect.poll(mode).toBe('showing');
    for (const { start, text } of film.chapters.slice(cue, cue + 2)) {
      await video.evaluate((node: HTMLVideoElement, time) => {
        node.currentTime = time;
      }, start + 0.1);
      await expect
        .poll(() =>
          video.evaluate((node: HTMLVideoElement) =>
            Array.from(
              node.textTracks[0].activeCues ?? [],
              (item) => (item as VTTCue).getCueAsHTML().textContent,
            ),
          ),
        )
        .toEqual([text]);
    }
    await video.evaluate(() => document.exitFullscreen());
    await expect.poll(mode).toBe(prior);
    await expect(video).toBeFocused();
  }
}

export function verifyCoursePlayback() {
  test('Play the personal Skills course offline with only learner access @record-guide @course-media', async ({
    page,
  }) => {
    const practice = await learnerPractice(page);
    await page.goto('/');
    await expect(page.getByRole('status')).toHaveText('Connected');
    const help = await videos(page);
    await help.getByRole('combobox', { name: 'Filter guides by page' }).selectOption('skills');
    const results = help.getByRole('listitem');
    await expect(results).toHaveCount(1);
    await expect(results).toContainText('Complete your training and check your result');
    await results.getByRole('button').press('Enter');
    await checkCaptions(help.locator('video'), recording('course-learner')!);
    expect(practice.submissions).toEqual([]);
    expect(practice.denied).toEqual([]);
  });
  // One context per course prevents a previously opened movie or permission
  // from making the next course pass. A single recording can also be checked alone.
  for (const guide of courses)
    test(
      'Play offline course chapters by keyboard and verify every caption · ' +
        guide.id +
        ' @record-guide @course-media',
      { annotation: [{ type: 'purchasing-enabled' }, { type: 'signed-in-administrator' }] },
      async ({ page, baseURL }, info) => {
        test.setTimeout(180_000);
        const external: string[] = [];
        await page.context().route('**/*', async (route) => {
          const url = new URL(route.request().url());
          if (url.origin === baseURL || url.protocol === 'data:') return route.continue();
          external.push(url.origin);
          await route.abort();
        });
        await pilotFor(page);
        await page.emulateMedia({ colorScheme: 'dark' });
        await page.goto('/');
        await expect(page.getByRole('status')).toHaveText('Connected');
        await expect(page.getByRole('navigation', { name: 'Workflows' })).toHaveAttribute(
          'data-navigation',
          'side',
        );
        const help = await videos(page);
        await test.step(guide.title, async () => {
          const film = recording(guide.id)!;
          const card = help.getByRole('listitem').filter({ hasText: guide.title });
          await card.scrollIntoViewIfNeeded();
          await expect
            .poll(() =>
              card
                .locator('img')
                .evaluate((poster: HTMLImageElement) => [
                  poster.naturalWidth,
                  poster.naturalHeight,
                ]),
            )
            .toEqual([screen.width, screen.height]);
          await card.getByRole('button').press('Enter');
          const video = help.locator('video');
          await checkCaptions(video, film);
          if (guide.id === 'course-training-records') {
            await checkFullScreenCaptions(video, film, guide.course.chapters[1].cue);
          }
          if (guide.id === 'course-buying') {
            const [first, second] = guide.course.chapters;
            await help.getByText('Jump to a step', { exact: true }).press('Enter');
            const search = help.getByRole('searchbox', { name: 'Find a video step' });
            await search.fill('Step 0');
            await expect(help.getByText(/No step found/)).toBeVisible();
            await search.press('Escape');
            await expect(search).toHaveValue('');
            await expect(search).toBeFocused();
            await search.fill(first.title);
            await expect(help.locator('.guide-transcript li')).toHaveCount(1);
            const target = film.chapters[second.cue];
            await search.fill('Step ' + (second.cue + 1));
            const line = help.locator('.guide-transcript li');
            await expect(line).toHaveAttribute('value', String(second.cue + 1));
            await expect(line).toContainText(target.text);
            await search.fill(timecode(target.start + 1));
            await expect(line).toContainText(target.text);
            await search.press('Enter');
            await expect(video).toBeFocused();
            await expect(help.locator('.guide-caption')).toContainText(target.text);
            await expect
              .poll(() => video.evaluate((el: HTMLVideoElement) => el.currentTime))
              .toBeCloseTo(target.start, 1);
            await help.getByText('Jump to a step', { exact: true }).press('Enter');
            await search.fill('');
            await help.getByText('Jump to a step', { exact: true }).press('Enter');
          }
          for (const { title, cue } of guide.course.chapters) {
            const { text, start } = film.chapters[cue];
            await help.getByText('Jump to a step', { exact: true }).press('Enter');
            await button(help, timecode(start) + ' ' + text).press('Enter');
            await expect
              .poll(
                () =>
                  video.evaluate((node: HTMLVideoElement) =>
                    node.seeking ? null : node.currentTime,
                  ),
                { message: title },
              )
              .toBeCloseTo(start, 1);
            await expect(help.locator('.guide-caption')).toContainText(text);
            await expect(video).toBeInViewport();
          }
          await page.screenshot({ path: info.outputPath(guide.id + '-player.jpg') });
          await button(help, 'Back to guides').press('Enter');
          await expect(video).toHaveCount(0);
        });
        expect(external).toEqual([]);
      },
    );

  test(
    'Close a course when only approval access changes @record-guide @course-media',
    { annotation: { type: 'purchasing-enabled' } },
    async ({ page }, info) => {
      test.setTimeout(120_000);
      await page.clock.install();
      await pilotFor(page);
      await page.setViewportSize({ width: 1080, height: 650 });
      await page.emulateMedia({ colorScheme: 'light' });
      await page.addInitScript(() => localStorage.setItem('companion.navigation.v1', 'top'));
      await page.goto('/');
      await expect(page.getByRole('status')).toHaveText('Connected');
      await expect(page.getByRole('navigation', { name: 'Workflows' })).toHaveAttribute(
        'data-navigation',
        'top',
      );
      const help = await videos(page);
      const card = (id: string) =>
        help.getByRole('listitem').filter({
          hasText: courses.find((guide) => guide.id === id)!.title,
        });
      await expect(card('course-bom-excel')).toHaveCount(0);
      await card('course-buying').getByRole('button').press('Enter');
      const video = help.locator('video');
      await expect(video).toBeVisible();
      await expect(video).toBeInViewport();
      await expect
        .poll(() => help.evaluate((el) => el.scrollWidth - el.clientWidth))
        .toBeLessThanOrEqual(1);
      await page.screenshot({ path: info.outputPath('course-narrow.jpg') });
      await page.evaluate(() => {
        window.__inventoryScenario.permissions.approve_purchases = false;
      });
      await page.clock.fastForward(31_000);
      await expect(help).toHaveCount(0);
      await expect(page.locator('video')).toHaveCount(0);
      await videos(page);
      await expect(card('course-buying')).toHaveCount(0);
      await expect(card('course-planning')).toHaveCount(1);
      await expect(card('course-book')).toHaveCount(1);
      await card('course-planning').getByRole('button').press('Enter');
      await expect(video).toBeVisible();
      await page.waitForFunction(() =>
        window.__inventoryRequests.some((r) => r.method === 'service.stream.read'),
      );
      await page.evaluate(() => window.__inventoryRefuse(403));
      await expect(page.getByRole('status')).toHaveText('Access unavailable');
      await expect(help).toHaveCount(0);
      await expect(page.locator('video')).toHaveCount(0);
      await videos(page);
      await expect(card('course-planning')).toHaveCount(0);
      await expect(card('course-buying')).toHaveCount(0);
      await card('course-book').getByRole('button').press('Enter');
      await expect(video).toBeVisible();
    },
  );
}
