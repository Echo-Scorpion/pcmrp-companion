import { expect } from '@playwright/test';
import { button, nav, type GuideStory } from './guideMovie';
import { trainingPractice } from './guideTrainingFixture';

export const filmTrainingCourse: GuideStory = async (film, page) => {
  const { signIn, writes } = await trainingPractice(page);
  const area = page.locator('.lean-area');
  const action = (name: string) => button(area, name);
  const exact = (text: string) => area.getByText(text, { exact: true });
  const field = (name: string) => area.getByLabel(name, { exact: true });
  const textBox = (name: string, scope = area) => scope.getByRole('textbox', { name, exact: true });
  const choice = (name: string) => area.getByRole('combobox', { name, exact: true });
  const tick = (name: RegExp) => area.getByRole('checkbox', { name }).locator('..');
  const answer = (name: string) => area.getByRole('radio', { name, exact: true }).locator('..');
  const select = async (name: string, value: string) => {
    await choice(name).selectOption(value);
    await film.show(choice(name));
  };
  const rows = (name: string) => area.getByRole('table', { name, exact: true }).locator('tbody tr');
  const matrixRow = (hasText: string) => rows('Skills by employee and station').filter({ hasText });
  const team = rows('Station coverage').filter({ hasText: 'Kitting / Day' });
  const previewRow = (hasText: string) => rows('Targets to save').filter({ hasText });
  const queueRow = (hasText: string) => rows('Course assignments').filter({ hasText });
  const renewal = queueRow('Ari Chen').filter({ hasText: '2027-04-30' });
  const completed = queueRow('Ari Chen').filter({ hasText: '2027-04-09' });
  const original = rows('Course records')
    .filter({ hasText: 'Ari Chen' })
    .filter({ hasText: '2027-04-09' });
  const expiry = rows('Skills follow-up').filter({ hasText: 'Ari Chen' });
  const lesson = area.locator('.skills-lesson');
  const trainerNote = textBox('What you saw or what to practice', lesson);
  const trainerSignature = textBox('Supervisor signature', lesson);
  const history = area
    .locator('section')
    .filter({ has: page.getByRole('heading', { name: 'Course history', exact: true }) });
  const due = field('Due date (optional)');
  const session = field('Training session (optional)');
  const slips = area.locator('.lean-preview .skills-slip');
  const ariSlip = slips.filter({ hasText: 'Ari Chen' });
  const boSlip = slips.filter({ hasText: 'Bo Diaz' });
  const material =
    'Compare all four digits on the card and each bag, starting with the zero. Pick the exact match. Leave the other bag in the tray and tell your trainer.';
  const coaching =
    'We compared the labels side by side. Point to all four digits from left to right.';
  const observation =
    'Ari matched 0753 without help, left 0735 in the tray and told me about the mix-up.';

  await signIn('supervisor');
  film.chapter('Set a shift minimum');
  await film.click(nav(page, 'Skills'));
  await film.show(exact('2 of 2 targets met on this page'));
  await expect(matrixRow('Ari Chen')).toContainText('2 / 2');
  await expect(matrixRow('Nia Bell')).toContainText('3 / 3');
  await film.show(matrixRow('Ari Chen').getByRole('button'));
  await film.show(matrixRow('Nia Bell').getByRole('button'));
  await film.click(action('Coverage & history'));
  await film.click(action('By station & shift'));
  await film.click(button(team, 'Set minimum'));
  await film.fill(field('People needed'), '2');
  await expect(choice('Minimum level')).toHaveValue('3');
  await film.show(choice('Minimum level'));
  await film.click(action('Save minimum'));
  await expect(exact('Minimum saved · Kitting / Day · Match kit labels')).toBeVisible();
  await expect(team).toContainText('1 of 2 at level 3+');
  await film.show(team.getByRole('cell').filter({ hasText: '1 more needed' }));

  film.chapter('Create a course for the same skill');
  await film.click(action('Courses'));
  await film.click(action('New course'));
  await film.fill(field('Course ID'), 'KIT-7');
  await film.fill(field('Course title'), 'Pick the matching bag');
  await film.fill(
    textBox('What will the employee learn?'),
    'Choose the bag that matches a kit card. Show your trainer how you spot a mix-up.',
  );
  await select('Retries after a failed quiz', '0');
  await expect(field('Require signature')).toBeChecked();
  await film.show(tick(/Require signature/));
  await film.fill(field('Section 1 name'), 'At the kit table');
  // This picker resets as soon as it fills in the skill fields.
  await film.show(choice('Use an existing skill'));
  await choice('Use an existing skill').selectOption('PAIR');
  await expect(field('Skill ID')).toHaveValue('PAIR');
  await expect(field('Skill name')).toHaveValue('Match kit labels');
  await film.show(field('Skill name'));
  await select('Target level', '3');

  film.chapter('Write a quiz that also needs a trainer');
  await film.fill(textBox('What to read or do'), material);
  await select('How to check', 'quiz');
  await film.fill(field('Renew after (days)'), '30');
  await expect(tick(/Also require a Skills supervisor/).locator('input')).toBeChecked();
  await film.show(tick(/Also require a Skills supervisor/));
  await film.fill(textBox('Question 1'), 'The card reads 0412. Which bag goes in the kit?');
  await film.fill(field('Choice 1 for question 1'), 'Bag 0421');
  await film.fill(field('Choice 2 for question 1'), 'Bag 0412');
  await film.click(area.getByRole('radio', { name: 'Correct choice 2 for question 1' }));
  await film.click(action('Save course'));
  await film.show(area.getByText(/^Pick the matching bag · Revision 1 saved/));

  film.chapter('Assign training to a group');
  await film.click(action('Assign course'));
  await expect(choice('Course').locator('option:checked')).toHaveText(
    'Pick the matching bag · KIT-7 · Revision 1',
  );
  await film.show(choice('Course'));
  await film.fill(due, '2027-04-09');
  await film.fill(session, '2027-04-05');
  await expect(tick(/Set targets only/).locator('input')).not.toBeChecked();
  await film.show(tick(/Set targets only/));
  await select('Station', 'Kitting');
  await select('Shift', 'Day');
  await expect(tick(/Nia Bell/).locator('input')).toBeDisabled();
  await expect(tick(/Nia Bell/)).toContainText('Record only');
  await film.show(tick(/Nia Bell/));
  await film.click(action('Select all shown (2)'));
  await expect(tick(/Ari Chen/).locator('input')).toBeChecked();
  await expect(tick(/Bo Diaz/).locator('input')).toBeChecked();
  await film.show(exact('2 selected across all filters'));

  film.chapter('Check the targets and hand out slips');
  await film.click(action('Preview assignment'));
  await expect(rows('Targets to save')).toHaveCount(2);
  await expect(previewRow('Ari Chen')).toContainText('2027-04-09');
  await expect(previewRow('Ari Chen').getByRole('cell').nth(2)).toHaveText('2');
  await film.show(previewRow('Ari Chen').getByRole('cell').filter({ hasText: '2 → 3' }));
  await film.show(previewRow('Bo Diaz').getByRole('cell').filter({ hasText: '— → 3' }));
  await film.show(previewRow('Bo Diaz').getByRole('cell').filter({ hasText: '2027-04-09' }));
  await film.click(action('Assign to 2 people'));
  await film.show(
    exact('Assigned Pick the matching bag to 2 people. They can start from My training.'),
  );
  await expect(slips).toHaveCount(2);
  await expect(slips.getByRole('img')).toHaveCount(2);
  await expect(ariSlip).toContainText('Ari Chen · 00041');
  await expect(boSlip).toContainText('Bo Diaz · 00042');
  const ariCode = await ariSlip.locator('b').innerText();
  expect(ariCode).toMatch(/^TR\/[0-9A-F]{12}$/);
  await expect(boSlip.locator('b')).not.toHaveText(ariCode);
  await film.show(ariSlip);
  await film.show(boSlip);
  await film.click(action('View assignments'));
  await film.show(exact('0 of 2 assignments complete'));

  await signIn('learner');
  film.chapter('See what happens after a missed question');
  await film.click(nav(page, 'Skills'));
  await expect(area.getByRole('heading', { name: 'My training' })).toBeVisible();
  await expect(area.getByRole('navigation', { name: 'Skills tools' })).toHaveCount(0);
  await expect(area.getByText(/Bo Diaz/)).toHaveCount(0);
  await film.show(action('Start course'));
  await film.fill(field('Scan or type a training code'), ariCode);
  await film.click(action('Open slip'));
  await film.show(exact(material));
  await expect(exact('Get every question right. You have 1 try left.')).toBeVisible();
  await film.click(answer('Bag 0421'));
  await film.fill(
    textBox('Note for your trainer (optional)'),
    'I matched the first two digits. Is that enough?',
  );
  await film.fill(field('Your signature'), 'Ari Chen');
  await expect(action('Submit quiz')).toBeDisabled();
  await film.click(tick(/I reviewed this item/));
  await film.click(action('Submit quiz'));
  await film.show(lesson.getByText('Score · 0 of 1', { exact: true }));
  await expect(action('Submit quiz')).toHaveCount(0);
  await film.show(lesson.getByText(/^No attempts left/));

  await signIn('supervisor');
  film.chapter('Allow one more try after coaching');
  await film.click(nav(page, 'Skills'));
  await expect(matrixRow('Ari Chen')).toContainText('2 / 3');
  await film.click(action('Assignments'));
  await film.click(action('Needs coaching · 1'));
  await expect(rows('Course assignments')).toHaveCount(1);
  await film.click(button(queueRow('Ari Chen'), 'Check work'));
  await film.show(lesson.getByText('Answer · Bag 0421', { exact: true }));
  await film.show(lesson.getByText('Correct choice · Bag 0412', { exact: true }));
  await film.show(
    lesson.getByText('I matched the first two digits. Is that enough?', { exact: true }),
  );
  await expect(choice('Trainer decision')).toHaveValue('retry');
  await expect(action('Approve and record level')).toHaveCount(0);
  await film.show(choice('Trainer decision'));
  await film.fill(trainerNote, coaching);
  await film.fill(trainerSignature, 'Sam Reed');
  await film.click(tick(/I checked this change for Ari Chen/));
  await film.click(action('Allow one more try'));
  await film.show(exact('Saved · Allow one more try · Ari Chen'));

  await signIn('learner');
  film.chapter('Pass the quiz and ask for a check');
  await film.click(nav(page, 'Skills'));
  await film.click(action('Continue course'));
  await film.show(exact('Trainer note · ' + coaching));
  await film.show(exact('Get every question right. You have 1 try left.'));
  await expect(lesson.getByText(/Last score · 0 of 1/)).toBeVisible();
  await expect(field('Your signature')).toHaveValue('');
  await film.click(answer('Bag 0412'));
  await film.fill(field('Your signature'), 'Ari Chen');
  await film.click(tick(/I reviewed this item/));
  await film.click(action('Submit quiz'));
  await film.show(lesson.getByText('Score · 1 of 1', { exact: true }));
  await expect(exact('0 of 1 items complete')).toBeVisible();
  await film.show(lesson.getByText(/^Waiting for a trainer/));

  await signIn('supervisor');
  film.chapter('Check the demonstration before signing');
  await film.click(nav(page, 'Skills'));
  await expect(matrixRow('Ari Chen')).toContainText('2 / 3');
  await film.show(matrixRow('Ari Chen').getByRole('button'));
  await film.click(action('Assignments'));
  await film.click(action('Trainer checks · 1'));
  await film.click(button(queueRow('Ari Chen'), 'Check work'));
  await expect(lesson.getByText('Signed · Ari Chen', { exact: true })).toBeVisible();
  await film.show(lesson.getByText('Answer · Bag 0412', { exact: true }));
  await film.show(exact(material));
  await expect(choice('Trainer decision')).toHaveValue('approve');
  await film.show(choice('Trainer decision'));
  await film.fill(trainerNote, observation);
  await film.fill(trainerSignature, 'Sam Reed');
  await expect(action('Approve and record level')).toBeDisabled();
  await film.click(tick(/I checked Ari Chen at level 3 for Match kit labels/));
  await film.click(action('Approve and record level'));
  await expect(exact('1 of 1 items complete')).toBeVisible();
  await film.show(exact('Completed 2027-04-05 · Expires 2027-05-05'));

  film.chapter('Check staffing and find the next expiry');
  await film.click(action('Back'));
  await expect(choice('Show')).toHaveValue('review');
  await expect(action('Trainer checks · 0')).toHaveAttribute('aria-pressed', 'true');
  await expect(action('View assignments')).toBeVisible();
  await film.click(action('Trainer checks · 0'));
  await expect(exact('1 of 2 assignments complete')).toBeVisible();
  await select('Show', 'open');
  await expect(rows('Course assignments')).toHaveCount(1);
  await expect(queueRow('Bo Diaz')).toContainText('2027-04-09');
  await film.show(queueRow('Bo Diaz'));
  await film.click(action('Coverage & history'));
  await film.show(exact('2 of 3 active targets met'));
  await film.click(action('By station & shift'));
  await expect(team).toContainText('2 of 2 at level 3+');
  await film.show(team.getByRole('cell').filter({ hasText: 'Minimum met' }));
  await film.click(action('Expires in 30 days · 1'));
  await expect(expiry).toContainText('3 / 3');
  await film.show(expiry.getByRole('cell').filter({ hasText: '2027-05-05' }));

  film.chapter('Schedule a renewal');
  await film.click(button(expiry, 'Renew'));
  await expect(choice('Course')).toHaveValue('KIT-7');
  await film.show(choice('Course'));
  await expect(exact('1 selected across all filters')).toBeVisible();
  await expect(tick(/Ari Chen/).locator('input')).toBeChecked();
  await film.show(tick(/Ari Chen/));
  await film.fill(due, '2027-04-30');
  await film.fill(session, '2027-04-28');
  await film.click(action('Preview assignment'));
  await expect(rows('Targets to save')).toHaveCount(1);
  await expect(previewRow('Ari Chen')).toContainText('3 → 3');
  await film.show(
    previewRow('Ari Chen').getByRole('cell').filter({ hasText: 'Expires 2027-05-05' }),
  );
  await film.show(exact('2027-04-09 → 2027-04-30'));
  await film.click(action('Assign to 1 person'));
  await expect(slips).toHaveCount(1);
  await expect(ariSlip).toContainText('Session · 2027-04-28');
  await expect(ariSlip).toContainText('Due 2027-04-30');
  await expect(ariSlip.locator('b')).not.toHaveText(ariCode);
  await film.show(ariSlip);

  film.chapter('Reopen both quiz attempts');
  await film.click(action('View assignments'));
  await select('Show', 'current');
  await expect(rows('Course assignments')).toHaveCount(3);
  await expect(renewal).toContainText('Assigned');
  await expect(completed).toContainText('Complete');
  await film.show(renewal);
  await film.show(completed);
  await film.click(action('Coverage & history'));
  await film.click(action('Course records · 3'));
  await expect(original).toContainText('Complete');
  await film.click(button(original, 'View evidence'));
  await expect(area.getByText(ariCode, { exact: false })).toBeVisible();
  await expect(history.getByText('Signed · Ari Chen', { exact: true })).toHaveCount(2);
  await expect(history.getByText('Signed · Sam Reed', { exact: true })).toHaveCount(2);
  await film.show(history.getByText('Answer · Bag 0421', { exact: true }));
  await film.show(history.getByText(coaching, { exact: true }));
  await film.show(history.getByText('Answer · Bag 0412', { exact: true }));
  await film.show(history.getByText(observation, { exact: true }));
  await film.click(action('Back'));
  await film.click(action('Matrix'));
  await expect(matrixRow('Ari Chen')).toContainText('3 / 3');
  await expect(matrixRow('Ari Chen')).toContainText('Planned · 2027-04-28');
  await expect(matrixRow('Ari Chen')).toContainText('Renew by 2027-05-05');
  await expect(matrixRow('Bo Diaz')).toContainText('Not assessed');
  await expect(matrixRow('Nia Bell')).toContainText('3 / 3');
  await film.show(matrixRow('Ari Chen').getByRole('button'));
  expect(writes).toEqual([
    'Sam Reed /lean/skills-goal',
    'Sam Reed /lean/skills-course',
    'Sam Reed /lean/skills-assign',
    'Ari Chen /lean/skills-submit',
    'Sam Reed /lean/skills-check',
    'Ari Chen /lean/skills-submit',
    'Sam Reed /lean/skills-check',
    'Sam Reed /lean/skills-assign',
  ]);
};
