import { expect } from '@playwright/test';
import { procedurePractice } from '../fixtures/courseProcedure';
import { button, nav, type GuideStory } from './guideMovie';
import { attachPracticeDiagram } from './leanGuideFixture';
import { operator, supervisor } from './taskGuideFixture';

export const filmProcedureCourse: GuideStory = async (film, page) => {
  const { signIn, writes } = await procedurePractice(page);
  const area = page.locator('.lean-area');
  const action = (name: string) => button(area, name);
  const exact = (text: string) => area.getByText(text, { exact: true });
  const field = (name: string) => area.getByLabel(name, { exact: true });
  const textBox = (name: string, scope = area) => scope.getByRole('textbox', { name, exact: true });
  const select = (name: string) => area.getByRole('combobox', { name, exact: true });
  const tick = (name: RegExp) => area.getByRole('checkbox', { name }).locator('..');
  const step = (number: number) =>
    area.getByRole('region', { name: 'Step ' + number, exact: true });
  const first = step(1);
  const second = step(2);
  const photo = 'Blue marks on the fixture and slide line up across the gap.';
  const warning = 'Stop and hold the clip if the reading is outside the limits.';
  const observation =
    'Fixture B. Jules lined up the marks, measured 13 mm and explained the 14.01 mm stop without help.';
  const failure = '14.01 mm between the inside faces. Clip 000054 set aside for review.';
  const fix = 'Verified rework on clip 000054. Ready for a fresh measurement.';
  const serial = field('Serial or batch (optional)');
  const result = field('Step 2 result (mm)');
  const history = area.locator('.task-entry');
  const failed = history.filter({ hasText: 'Failed check' });
  const performed = tick(/I performed this check for 2027-03-12 using revision 3/);
  await signIn('author');

  film.chapter('Find the missing detail');
  await film.click(nav(page, 'Procedures'));
  await film.fill(field('Find procedures'), 'INS-10');
  await film.click(action('Verify clip spacing'));
  await film.show(exact('INS-10 · Revision 2 · approved'));
  await film.show(exact('CLIP-24 · Inspect'));
  await film.show(exact('Check the bin label and measure the clip.'));
  await film.show(exact('The label reads CLIP-24. The gap is 12 to 14 mm.'));
  await film.click(action('Create revision'));
  await expect(field('Procedure ID')).toBeDisabled();
  await expect(field('Station')).toHaveValue('Bay 4');
  await film.show(field('Procedure ID'));

  film.chapter('Show the setup with a picture');
  await film.fill(first.getByLabel('Step title'), 'Match the clip and line up the marks');
  await film.fill(
    first.getByLabel('Warning (optional)'),
    'Stop if the bin label is missing or does not read CLIP-24.',
  );
  await film.fill(
    textBox('Instruction', first),
    'Check the bin label. Line up the blue mark on the slide with the blue mark on the fixture.',
  );
  await film.fill(
    textBox('Expected result', first),
    'The label reads CLIP-24. Both marks form one straight line.',
  );
  const picture = first.getByLabel('Photo', { exact: true });
  await film.show(picture.locator('..'));
  await attachPracticeDiagram(picture);
  await film.fill(first.getByLabel('Image description'), photo);
  const example = first.getByLabel('Example label');
  await example.selectOption('good');
  await film.show(example);
  await film.click(button(first, 'Key points'));
  await film.fill(
    textBox('Key points', first),
    'Look across the join. If one mark sits to the side, realign before measuring.',
  );

  film.chapter('Turn the limit into a required reading');
  await film.click(action('Add step'));
  await film.fill(second.getByLabel('Step title'), 'Measure the spacing');
  await film.fill(second.getByLabel('Warning (optional)'), warning);
  await film.fill(
    textBox('Instruction', second),
    'Measure between the two inside faces of the clip.',
  );
  await film.fill(textBox('Expected result', second), '12 to 14 mm, including both limits.');
  const required = second.getByLabel('Required check');
  await required.selectOption('measure');
  await film.show(required);
  await film.fill(second.getByLabel('Minimum'), '12');
  await film.fill(second.getByLabel('Maximum'), '14');
  await film.fill(second.getByLabel('Unit'), 'mm');
  await film.show(tick(/Require a photo of the result/));

  film.chapter('Send revision 3 to River');
  await film.fill(
    textBox('What changed?'),
    'Show the blue marks and require a reading between the inside faces. Limits stay at 12 to 14 mm.',
  );
  await expect(select('Required supervisor reviews')).toHaveValue('1');
  await film.show(select('Required supervisor reviews'));
  const reassess = tick(/Reassess linked skills after approval/);
  await expect(reassess.locator('input')).not.toBeChecked();
  await film.click(reassess);
  await film.click(tick(/Choose who must sign/));
  await select('Reviewer 1').selectOption(supervisor.sid);
  await film.show(select('Reviewer 1'));
  await film.click(action('Save draft'));
  await expect(exact('Draft revision 3 saved. Review before approval.')).toBeVisible();
  await expect(area.getByText(/^Private draft revision\./)).toContainText('0 of 1');
  await film.show(exact('INS-10 · Revision 3 · draft'));
  await film.show(exact('Revision 2 is current at the station.'));
  await expect(action('Approve revision')).toHaveCount(0);
  await expect(
    exact('Only the assigned supervisors can sign or return this revision.'),
  ).toBeVisible();
  await film.show(exact('River · Waiting'));

  film.chapter('Compare the two revisions');
  await signIn('reviewer');
  await film.click(nav(page, 'Procedures'));
  await film.click(action('Approvals'));
  await expect(action('Approvals')).toHaveAttribute('aria-pressed', 'true');
  await film.click(action('Verify clip spacing'));
  await film.show(exact('INS-10 · Revision 3 · draft'));
  const comparison = exact('Revision history and comparison');
  await film.click(comparison);
  await film.click(action('Compare with 2'));
  await expect(exact('Revision 2 → 3')).toBeVisible();
  await film.show(area.getByText(/Step 2 · Added/));
  await film.click(comparison);
  await film.click(action('Enlarge ' + photo));
  const dialog = page.getByRole('dialog', { name: photo });
  await film.show(dialog.getByRole('img', { name: photo, exact: true }));
  await film.click(button(dialog, 'Close'));

  film.chapter('Check the rule and release the instruction');
  const measure = area.locator('.sop-step:visible').filter({ hasText: 'Measure the spacing' });
  await film.show(measure.getByText(warning, { exact: true }));
  const requirement = measure.locator('.sop-requirement');
  await expect(requirement).toContainText(/12.*14 mm/);
  await film.show(requirement);
  await expect(action('Approve revision')).toBeDisabled();
  await film.click(tick(/I reviewed the English instruction for revision 3/));
  const review =
    'Checked the setup image, inside faces and both 12 and 14 mm limits against the practice specification.';
  await film.fill(textBox('Review note'), review);
  await film.show(action('Return for changes'));
  await film.click(action('Approve revision'));
  await film.show(exact('Approved revision 3 is now current.'));
  await expect(exact(review)).toBeVisible();
  await film.show(exact('INS-10 · Revision 3 · approved'));
  await film.click(action('Back'));

  film.chapter('Find the gap hidden by a full score');
  await film.click(nav(page, 'Skills'));
  await film.fill(field('Employee, skill or SOP'), 'INS-10');
  const matrix = area.getByRole('table', { name: 'Skills by employee and station' });
  await expect(matrix.getByRole('rowheader')).toContainText('E-18');
  await film.show(matrix.getByRole('rowheader'));
  const gap = matrix.getByRole('button', { name: /Re-verify/ });
  await expect(gap).toContainText('3 / 3');
  await film.click(gap);
  await film.show(exact('Target 3 · Independent'));
  await film.show(area.getByText(/Current revision 3 · Last assessment on revision 2/));
  await film.show(exact('Observed on fixture A.'));
  await expect(action('Review instruction')).toBeEnabled();
  await film.show(action('Review instruction'));

  film.chapter('Watch Jules do it without help');
  await select('Evidence type').selectOption('observed');
  await film.show(select('Evidence type'));
  await select('Assessed level').selectOption('3');
  await film.show(select('Assessed level'));
  await expect(field('Assessed on')).toHaveValue('2027-03-12');
  await film.show(field('Assessed on'));
  await film.fill(field('Trainer or provider (optional)'), supervisor.name);
  await film.fill(textBox('Training evidence'), observation);
  await expect(action('Record assessment')).toBeDisabled();
  await film.click(tick(/I verified this evidence against INS-10 revision 3/));
  await film.click(action('Record assessment'));
  await expect(exact('Assessment saved · Jules · Inspection · Level 3')).toBeVisible();
  await film.show(exact('1 of 1 targets met on this page'));
  await film.click(matrix.getByRole('button', { name: /Meets target/ }));
  await expect(exact('Observed on fixture A.')).toBeVisible();
  await expect(exact('INS-10 · Revision 3')).toBeVisible();
  await film.show(exact(observation));

  film.chapter('Choose the worker and the approved copy');
  await film.click(nav(page, 'Procedures'));
  await film.click(action('Track tasks'));
  await film.click(action('Assign task'));
  const approved = select('Approved procedure');
  await approved.selectOption('INS-10');
  await expect(approved.locator('option:checked')).toContainText('Revision 3');
  await film.show(approved);
  await select('Employee').selectOption(operator.sid);
  await film.show(select('Employee'));
  await expect(field('Station')).toHaveValue('Bay 4');
  await film.show(field('Station'));
  await film.fill(
    field('What to check on the card (optional)'),
    'Check the first clip before packing each day.',
  );

  film.chapter('Schedule three checks for job J-55');
  await select('Repeat').selectOption('daily');
  await film.show(select('Repeat'));
  await film.fill(field('First due date'), '2027-03-12');
  await film.fill(field('Repeat through'), '2027-03-14');
  await film.fill(field('Due time'), '09:00');
  await expect(select('Time zone')).toHaveValue('America/Chicago');
  await film.show(select('Time zone'));
  await film.show(area.getByText(/3 checks · Daily/));
  await film.fill(field('Job (optional)'), 'J-55');
  await expect(field('Operation (optional)')).toHaveValue('Inspect');
  await film.show(field('Operation (optional)'));
  await film.click(action('Assign task'));
  await expect(area.getByText(/^Task assigned\./)).toBeVisible();
  await expect(action('Start check')).toHaveCount(0);
  await film.show(exact('Only Jules can start and submit this check.'));

  film.chapter('Start the right check for the right clip');
  await signIn('worker');
  await expect(nav(page, 'Skills')).toHaveCount(0);
  await film.click(nav(page, 'Procedures'));
  await expect(action('New procedure')).toHaveCount(0);
  await film.click(action('Track tasks'));
  await expect(action('Assign task')).toHaveCount(0);
  await film.show(exact('Due soon'));
  await film.click(action('Open check'));
  const facts = area.locator('.task-facts');
  await expect(facts).toContainText(/Jules.*Bay 4/);
  await film.show(facts.getByText('J-55 · Inspect', { exact: true }));
  await film.show(facts.getByText('INS-10 · Revision 3', { exact: true }));
  await film.click(action('Start check'));
  await film.fill(serial, '000054');
  await film.show(area.getByRole('img', { name: photo, exact: true }));
  await film.click(action('Next step'));

  film.chapter('Keep the 14.01 mm failure');
  await expect(measure.getByText(warning, { exact: true })).toBeVisible();
  await film.show(requirement);
  await film.fill(result, '14.01');
  await expect(action('Record failure and hold')).toBeDisabled();
  await film.show(area.getByText(/^Stop and explain what failed/));
  await film.fill(textBox('Explain the failed check'), failure);
  await film.click(performed);
  await film.click(action('Record failure and hold'));
  await film.show(exact('Failed · On hold'));
  await expect(action('Resolve hold for recheck')).toHaveCount(0);
  await film.show(area.getByText(/Stop and contact your supervisor/));

  film.chapter('Resolve the hold without declaring a pass');
  await signIn('reviewer');
  await film.click(nav(page, 'Procedures'));
  await film.click(action('Track tasks'));
  await expect(area.locator('.task-row')).toContainText('J-55');
  await film.click(action('Review hold'));
  await expect(failed).toContainText('Serial 000054');
  await expect(failed).toContainText('Failed check · Jules');
  await expect(failed).toContainText(failure);
  await film.show(
    failed.locator(':scope > *').filter({ hasText: /Measure the spacing.*14\.01 mm/ }),
  );
  await film.fill(textBox('What did you fix or verify?'), fix);
  await film.click(action('Resolve hold for recheck'));
  await expect(failed).toContainText(fix);
  await film.show(area.getByText(/^Resolution saved\./));
  await expect(action('Start recheck')).toHaveCount(0);
  await film.show(exact('The hold is resolved. Keep the card red until this check passes.'));

  film.chapter('Measure the same clip again');
  await signIn('worker');
  await film.click(nav(page, 'Procedures'));
  await film.click(action('Track tasks'));
  await expect(exact('Check again')).toBeVisible();
  await film.click(action('Open check'));
  await expect(failed).toContainText('14.01 mm');
  await film.show(failed.getByText(fix, { exact: false }));
  await film.click(action('Start recheck'));
  await film.fill(serial, '000054');
  await film.click(action('All steps'));
  await expect(result).toHaveValue('');
  await film.fill(result, '12.50');
  await film.fill(
    textBox('Observation (optional)'),
    'Same clip after rework. Marks aligned and inside gap measured again.',
  );
  await film.click(performed);
  await film.click(action('Save completed check'));
  await expect(exact('Completed')).toBeVisible();
  await film.show(exact('The saved check passed. Show green for this date only.'));

  film.chapter('Prove what changed and what stayed');
  await film.click(action('Back'));
  await film.show(action('Completed 1'));
  await film.click(action('Failed 1'));
  await expect(area.locator('.task-row')).toContainText('Previously failed');
  await film.click(action('View evidence'));
  const passed = history.filter({ hasText: 'Passed · Jules' });
  await expect(passed).toContainText('Serial 000054');
  await film.show(passed.getByText(/12\.50 mm/));
  await expect(failed).toContainText('14.01 mm');
  await expect(failed).toContainText('Serial 000054');
  await expect(failed).toContainText(fix);
  await expect(failed).toContainText('River');
  await film.show(failed.getByText('Hold resolved', { exact: true }));
  await film.click(action('Back'));
  await film.click(action('Planned 2'));
  const planned = area.locator('.task-row');
  await expect(planned).toHaveCount(2);
  await expect(planned.first()).toContainText('Jules');
  await expect(planned.last()).toContainText('Jules');
  await film.show(planned.last());
  expect(writes).toEqual([
    'Morgan Park /lean/save-procedure',
    'River /lean/review-procedure',
    'River /lean/assess',
    'River /lean/task-assign',
    'Jules /lean/task-start',
    'Jules /lean/task-submit',
    'River /lean/resolve-record',
    'Jules /lean/task-start',
    'Jules /lean/task-submit',
  ]);
};
