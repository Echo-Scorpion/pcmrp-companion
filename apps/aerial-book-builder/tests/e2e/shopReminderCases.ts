import { expect, test, type Page } from '@playwright/test';
import { button, home } from './guideMovie';
import { operator, supervisor, taskEmployee, taskFixture } from './taskGuideFixture';
import { learnerPractice } from './guideLearnerCourse';
import { example } from './guideLearnerFixture';

async function reminders(page: Page) {
  await button(page, 'Review my work').click();
  const dialog = page.getByRole('dialog', { name: 'Review my work' });
  const reminders = button(dialog, 'Shop reminders');
  if ((await reminders.getAttribute('aria-pressed')) !== 'true') await reminders.click();
  return dialog;
}

function unfinished() {
  const fixture = taskFixture();
  fixture.handle(
    '/lean/task-assign',
    JSON.stringify({
      expected_context: { actor_sid: supervisor.sid },
      task_id: 'T0123456789ABCDEF',
      procedure_id: 'INS-10',
      revision: '3',
      station: 'Bay 4',
      operation: 'Inspect',
      worker_sid: operator.sid,
      job: 'J-55',
      serial: '00054',
      instruction: 'Check the first clip before packing.',
      schedule: {
        zone: 'America/Chicago',
        first_on: '2027-03-12',
        due_time: '09:00',
        repeat: 'daily',
        through: '2027-03-14',
        every: 1,
        remind_minutes: 60,
      },
    }),
    'assigned-earlier',
  );
  return fixture;
}

test('Shop reminders · separate a missed check from late passes and reopen the right date without starting it @unattended', async ({
  page,
}, info) => {
  const fixture = unfinished();
  const query: Record<string, unknown>[] = [];
  await taskEmployee(page, operator);
  await page.exposeFunction('__leanService', (path: string, raw: string, id?: string) => {
    const response = fixture.handle(path, raw, id);
    if (path === '/lean/task-board' && response.status === 200) {
      query.push(JSON.parse(raw));
      const data = response.data as unknown as {
        items: Record<string, unknown>[];
        counts: { missed: number };
      };
      data.counts.missed = 5;
      data.items[0] = { ...data.items[0], missed: true, reminder: false };
    }
    return response;
  });
  await home(page);
  expect(query).toHaveLength(0);
  const dialog = await reminders(page);
  const check = dialog.getByRole('button', { name: /Verify clip spacing/ });
  await expect(check).toContainText('Missed · Not started');
  await expect(dialog.getByRole('heading', { name: /Scheduled checks/ })).toHaveText(
    'Scheduled checks 1',
  );
  await expect(dialog.getByText('Include my team')).toHaveCount(0);
  await expect(dialog.getByText('My training')).toHaveCount(0);
  expect(query[0]).toMatchObject({ mine: true, view: 'work', prioritize_missed: true });
  await page.setViewportSize({ width: 840, height: 660 });
  await expect
    .poll(() => dialog.evaluate((el) => el.scrollWidth - el.clientWidth))
    .toBeLessThanOrEqual(1);
  await page.screenshot({ path: info.outputPath('missed.png') });
  await check.click();
  await expect(button(page, 'Start check')).toBeVisible();
  await expect(
    page.locator('.lean-area').getByText('J-55', { exact: false }).first(),
  ).toBeVisible();
  expect(fixture.requests).toContain('/lean/task-detail');
  expect(fixture.requests).not.toContain('/lean/task-start');
  await reminders(page);
  fixture.revoke();
  await button(dialog, 'Refresh reminders').click();
  await expect(dialog.getByText(/Access changed/)).toBeVisible();
  await expect(check).toHaveCount(0);
});

test('Shop reminders · team checks are opt in and clear after access loss @unattended', async ({
  page,
}) => {
  const fixture = unfinished();
  await taskEmployee(page, supervisor);
  await page.exposeFunction('__leanService', fixture.handle);
  await home(page);
  const dialog = await reminders(page);
  await expect(dialog.getByText(/No checks due/)).toBeVisible();
  await dialog.getByLabel('Include my team').check();
  const check = dialog.getByRole('button', { name: /Verify clip spacing/ });
  await expect(check).toContainText('Jules');
  await dialog.getByLabel(/Show count on Review my work/).check();
  await expect(check).toBeVisible();
  await button(dialog, 'Close review').click();
  const indicator = page.locator('#shop-reminder-count');
  await page.setViewportSize({ width: 905, height: 665 });
  await expect(indicator).toBeVisible();
  await expect(indicator.locator('b')).toHaveText('1');
  await expect(indicator).toContainText('1 unfinished');
  await expect(page.getByText('Verify clip spacing', { exact: true })).toHaveCount(0);
  await button(page, 'Review my work').click();
  await expect(check).toBeVisible();
  fixture.revoke();
  await button(dialog, 'Refresh reminders').click();
  await expect(indicator).toHaveCount(0);
  await expect(dialog.getByText(/Access changed/)).toBeVisible();
});

test('Shop reminders · go from a private training date directly to an assigned lesson @unattended', async ({
  page,
}, info) => {
  const fixture = await learnerPractice(page);
  await page.emulateMedia({ colorScheme: 'light' });
  await home(page);
  const dialog = await reminders(page);
  const course = dialog.getByRole('button', { name: /Open lesson/ });
  await expect(course).toContainText(example.course);
  await expect(course).toContainText('Due Apr 9, 2027');
  await expect(dialog.getByText('Scheduled checks')).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('training.png') });
  await course.click();
  await expect(page.getByRole('navigation', { name: 'Course items' })).toBeVisible();
  await expect(page.getByText(/^KIT-8 · Revision 1/)).toContainText(example.code);
  expect(fixture.denied).toHaveLength(0);
  expect(fixture.submissions).toHaveLength(0);
});
