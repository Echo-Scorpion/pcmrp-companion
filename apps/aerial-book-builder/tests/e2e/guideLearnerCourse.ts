import { expect, type Page } from '@playwright/test';
import { button, home, nav, type GuideStory } from './guideMovie';
import { example, learnerCase, sid, today } from './guideLearnerFixture';

export async function learnerPractice(page: Page) {
  const state = learnerCase();
  await page.clock.setFixedTime(new Date(today + 'T14:00:00Z'));
  await page.exposeFunction('__leanService', state.handle);
  await page.addInitScript((account) => {
    document.addEventListener(
      'readystatechange',
      () => {
        window.__inventoryScenario.role = 'Operator';
        window.__inventoryScenario.permissions = {
          assign_part_types: false,
          manage_part_types: false,
          manage_users: false,
          submit_suggestions: false,
          purchasing: false,
        };
        window.__serviceContext = { actor_sid: account };
        window.__pilotSettings = {
          revision: '1',
          settings: [
            {
              system: 'skills',
              mode: 'pilot',
              revision: '1',
              members: [account],
              supervisors: [],
              changed_at: '2027-04-05T13:00:00Z',
              changed_by: 'S-1-5-21-1-2-3-1040',
            },
          ],
        };
      },
      { once: true },
    );
  }, sid);
  return state;
}

export const filmLearnerCourse: GuideStory = async (film, page) => {
  const state = await learnerPractice(page);
  await home(page);
  const area = page.locator('.lean-area');
  const action = (name: string) => button(area, name);
  const exact = (text: string) => area.getByText(text, { exact: true });
  const heading = (name: string) => area.getByRole('heading', { name, exact: true });
  const scan = area.getByLabel('Scan or type a training code', { exact: true });
  const items = area.getByRole('navigation', { name: 'Course items' });
  const item = (name: string) => items.getByRole('button').filter({ hasText: name });
  const lesson = area.locator('.skills-lesson');
  const question = (index: number) => lesson.locator('.skills-question legend').nth(index);
  const answer = (name: string) => lesson.getByRole('radio', { name, exact: true }).locator('..');
  const signature = lesson.getByLabel('Your signature', { exact: true });
  const confirm = lesson.getByRole('checkbox', { name: /I reviewed this item/ }).locator('..');
  const note = lesson.getByRole('textbox', { name: 'Note for your trainer (optional)' });
  const history = area
    .locator('section')
    .filter({ has: page.getByRole('heading', { name: 'Course history', exact: true }) });

  film.chapter('Find your assignment');
  await film.click(nav(page, 'Skills'));
  await expect(area.getByRole('navigation', { name: 'Skills tools' })).toHaveCount(0);
  await film.show(heading('My training'));
  await film.show(heading(example.course));
  await film.show(exact('Training session · 2027-04-05'));
  await film.show(exact('Due 2027-04-09'));
  await film.show(exact('0 of 2 items complete'));
  await film.show(heading('Prepare the tray · — / 1'));
  await film.show(heading('Match kit labels · — / 3'));
  await film.show(action('Start course'));

  film.chapter('Fix a short slip code');
  await film.show(action('Scan code'));
  await film.fill(scan, example.code.slice(0, -1));
  await film.click(action('Open slip'));
  expect(state.submissions).toHaveLength(0);
  await film.show(exact('Enter the 12 letters and numbers under the QR code.'));
  await film.fill(scan, example.code);
  await film.click(action('Open slip'));
  await expect(area.getByText(/^KIT-8 · Revision 1/)).toContainText(example.code);
  await film.show(area.getByText(/^KIT-8 · Revision 1/));
  await film.show(items);

  film.chapter('Sign the tray self-check');
  await film.show(item('Prepare the tray'));
  await film.show(exact(example.tray));
  await film.fill(note, example.setup);
  await film.fill(signature, example.name);
  await expect(action('Complete self-check')).toBeDisabled();
  await film.show(exact('Finishing records level 1 on your training record.'));
  await film.click(confirm);
  await film.click(action('Complete self-check'));
  await film.show(exact('Prepare the tray completed. Your level is on the matrix.'));
  await expect(item('Match kit labels')).toHaveAttribute('aria-pressed', 'true');
  await film.show(exact('1 of 2 items complete'));

  film.chapter('Try the two questions');
  await film.show(lesson.getByText(/^Level 3 · Independent/));
  await film.show(exact(example.labels));
  await film.show(exact('Get every question right. You have 1 try left.'));
  await film.show(question(0));
  await film.click(answer('Bag 0421'));
  await film.show(question(1));
  await film.click(answer('Keep it outside and tell my trainer'));
  await film.fill(note, example.question);
  await film.fill(signature, example.name);
  await film.show(exact('A Skills supervisor must check your work before the level counts.'));
  await film.click(confirm);
  await film.click(action('Submit quiz'));

  film.chapter('Ask for coaching after a miss');
  await film.show(lesson.getByText('Score · 1 of 2', { exact: true }));
  await expect(action('Submit quiz')).toHaveCount(0);
  await film.show(lesson.getByText(/^No attempts left/));
  await expect(item('Match kit labels')).toContainText('Needs coaching');
  await film.show(item('Match kit labels'));
  await film.show(history.getByText(/^Quiz failed · Match kit labels/));
  await film.show(history.getByText(example.question, { exact: true }));
  await film.click(action('Back'));
  await film.show(heading('Prepare the tray · 1 / 1'));
  await film.show(heading('Match kit labels · — / 3'));
  await film.click(action('View result'));
  await film.show(lesson.getByText(/^No attempts left/));

  film.chapter('Read the note and try again');
  state.coach();
  await film.click(action('Refresh'));
  await film.show(exact('Trainer note · ' + example.coaching));
  await film.show(lesson.getByText(/^Last score · 1 of 2/));
  await expect(signature).toHaveValue('');
  await expect(lesson.getByRole('radio', { checked: true })).toHaveCount(0);
  await film.show(exact('Get every question right. You have 1 try left.'));
  await film.click(action('Back'));
  await film.click(action('Continue course'));
  await film.show(question(0));
  await film.click(answer('Bag 0412'));
  await film.click(answer('Keep it outside and tell my trainer'));
  await film.fill(note, example.retry);
  await film.fill(signature, example.name);
  await film.click(confirm);
  await film.click(action('Submit quiz'));

  film.chapter('Show the trainer your work');
  await film.show(lesson.getByText('Score · 2 of 2', { exact: true }));
  await film.show(exact('1 of 2 items complete'));
  await expect(item('Match kit labels')).toContainText('Trainer check');
  await expect(action('Submit quiz')).toHaveCount(0);
  await film.show(item('Match kit labels'));
  await film.show(
    lesson.getByText('Waiting for a trainer. Show your work to a Skills supervisor.', {
      exact: true,
    }),
  );
  await film.click(action('Back'));
  await film.show(exact('1 waiting for a trainer. Show your work to a Skills supervisor.'));
  await film.show(heading('Match kit labels · — / 3'));

  film.chapter('Verify the level and reopen the record');
  state.approve();
  await film.click(action('Refresh'));
  await expect(exact('1 of 1 assignments complete')).toBeVisible();
  await film.show(exact('2 of 2 items complete'));
  await film.show(heading('Match kit labels · 3 / 3'));
  await film.show(exact('Meets target · Checked 2027-04-05 · Expires 2027-05-05'));
  await film.show(exact('Arrange a renewal before 2027-05-05.'));
  await film.click(action('View record'));
  await expect(area.getByText(/^KIT-8 · Revision 1/)).toContainText(example.code);
  await film.show(area.getByText(/^KIT-8 · Revision 1/));
  await film.click(item('Match kit labels'));
  await film.show(exact('Completed 2027-04-05 · Expires 2027-05-05'));
  await film.show(history.getByText(example.observed, { exact: true }));
  await film.show(history.getByText('Score · 2 of 2', { exact: true }));
  await film.show(history.getByText(example.coaching, { exact: true }));
  await film.show(history.getByText('Score · 1 of 2', { exact: true }));
  await film.click(action('Check my targets'));
  await film.show(area.getByText(/^No courses are waiting for you/));
  await expect(heading('Match kit labels · 3 / 3')).toBeVisible();
  await expect(action('View record')).toBeVisible();
  await expect(area.getByRole('navigation', { name: 'Skills tools' })).toHaveCount(0);
  expect(state.denied).toEqual([]);
  expect(
    state.submissions.map(({ skill_id, expected_version, answers, note }) => [
      skill_id,
      expected_version,
      answers,
      note,
    ]),
  ).toEqual([
    ['TRAY', '1', [], example.setup],
    ['PAIR', '2', [0, 0], example.question],
    ['PAIR', '4', [1, 0], example.retry],
  ]);
};
