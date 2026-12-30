import { expect, type Page } from '@playwright/test';
import { button, nav, screen, type GuideMovie, type GuideStory } from './guideMovie';
import { certificatePractice } from './skillsCertificateCases';
import { courseLinkPractice } from './skillsStationCases';
import { signOnDevice } from './skillsWitnessCases';

async function deliver(film: GuideMovie, page: Page) {
  const { area, row, dialog, drafts, actions, active } = await courseLinkPractice(page);
  film.chapter('Share one private lesson');
  await film.click(nav(page, 'Skills'));
  await film.click(button(area, 'Assignments'));
  await expect(row).toContainText('Gauge check');
  await film.show(row);
  await film.click(button(row, 'Course link'));
  await expect(dialog).toContainText('Sample Learner');
  await film.click(button(dialog, 'Create link'));
  await film.show(button(dialog, 'Copy private link'));
  await expect(dialog).toContainText('Private link active until 1/7/2027');
  await film.click(button(dialog, 'Email'));
  const recipient = 'sample+team@example.invalid';
  await film.fill(dialog.getByLabel('Email address'), recipient);
  await film.click(button(dialog, 'Open draft'));
  await film.show(dialog.getByText(/Check the draft in your app/));
  // The fixture intercepts the entire native handoff. No mail or SMS leaves this process.
  expect(drafts).toEqual([{ channel: 'email', recipient }]);
  expect(active()).toBe(true);
  await film.click(button(dialog, 'Revoke'));
  await film.click(button(dialog, 'Revoke link'));
  await expect(dialog).toContainText('Access revoked');
  await film.show(button(dialog, 'Create link'));
  expect(actions).toHaveLength(2);
  expect(active()).toBe(false);
  await button(dialog, 'Close').click();
  await expect(row).toContainText('Gauge check');
}

async function fileCertificates(film: GuideMovie, page: Page) {
  const { area, item, attach, writes, read, files } = await certificatePractice(page);
  film.chapter('Check five certificate files');
  await film.click(nav(page, 'Skills'));
  await film.click(button(area, 'Upload certificates'));
  await film.show(button(area, 'Choose PDFs'), true);
  await area.locator('input[type=file]').setInputFiles(files);
  await film.show(item(0).getByText(/Sam · E-18/));
  await film.show(item(2).getByText('Duplicate PDF', { exact: true }));
  await film.show(item(3).getByText('Invalid PDF', { exact: true }));
  await film.show(item(4).getByText('Certificate already on file', { exact: true }));
  const review = async (i: number) => {
    const entry = item(i);
    await film.click(button(entry, 'Review PDF'));
    await film.show(entry.locator('canvas').first());
    await button(entry, 'Close').click();
    const reviewed = entry.getByRole('checkbox', { name: 'Reviewed' });
    await reviewed.check();
    await film.show(reviewed.locator('..'));
  };
  await review(0);
  film.chapter('Match and retry the right record');
  const second = item(1);
  await film.show(second.getByText('No match', { exact: true }));
  await film.click(button(second, 'Choose a training record'));
  await film.fill(second.getByRole('searchbox'), 'E-19');
  await film.click(second.getByRole('button', { name: /Sam.*E-19/ }));
  await expect(second).toContainText('Sam · E-19');
  await review(1);
  await expect(attach).toContainText('2');
  expect(writes).toHaveLength(0);
  await film.click(attach);
  await film.show(item(0).getByText('Attached', { exact: true }));
  await film.show(second.getByText(/Check the file and retry/));
  await expect(attach).toContainText('1');
  await film.click(attach);
  await film.show(second.getByText('Attached', { exact: true }));
  await expect(attach).toBeDisabled();
  expect(writes.map(({ upload }) => upload.employee_id)).toEqual(['E-18', 'E-19', 'E-19']);
  expect(writes[2].upload.upload_id).toBe(writes[1].upload.upload_id);
  await film.click(button(area, 'Back'));
  await film.click(area.getByRole('row').filter({ hasText: 'E-19' }).locator('.skills-cell'));
  await film.click(button(area, 'View certificate'));
  await film.show(area.locator('.cd-preview canvas').first());
  expect(read.at(-1)).toBe('E-19');
}

export const filmTrainingRecords: GuideStory = async (film, page) => {
  const context = page.context();
  const browser = context.browser();
  if (!browser) throw new Error('Recording the tablet requires a detached browser');
  await page.clock.setFixedTime(new Date('2026-12-24T17:00:00Z'));
  await deliver(film, page);
  const origin = new URL(page.url()).origin;
  const unexpected: string[] = [];
  // Isolate each example's account, fixture bindings and assessment state.
  for (const scene of ['sign', 'certificates']) {
    const view = await context.newPage();
    try {
      view.on('pageerror', (e) => unexpected.push(e.message));
      await view.route('**/*', async (route) => {
        const url = new URL(route.request().url());
        if (url.origin === origin || url.protocol === 'data:') return route.continue();
        unexpected.push(url.origin);
        return route.abort();
      });
      await view.clock.setFixedTime(new Date('2026-12-24T17:00:00Z'));
      if (scene === 'sign') await signOnDevice(view, browser, screen.width, film);
      else await fileCertificates(film, view);
    } finally {
      await view.close();
    }
  }
  expect(unexpected).toEqual([]);
};
