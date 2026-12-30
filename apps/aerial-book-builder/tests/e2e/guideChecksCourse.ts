import { expect } from '@playwright/test';
import { button, nav, type GuideStory } from './guideMovie';
import { checksPractice, readPrintedCard } from './guideChecksFixture';

export const filmChecksCourse: GuideStory = async (film, page) => {
  const { signIn, advance, writes } = await checksPractice(page);
  const area = page.locator('.lean-area');
  const action = (name: string) => button(area, name);
  const field = (name: string) => area.getByLabel(name, { exact: true });
  const exact = (text: string) => area.getByText(text, { exact: true });
  const select = (name: string) => area.getByRole('combobox', { name, exact: true });
  const textBox = (name: string) => area.getByRole('textbox', { name, exact: true });
  const rows = area.locator('.task-row');
  const friday = rows.filter({ hasText: /Jan 8, 2027/ });
  const facts = area.locator('.task-facts');
  const failed = area.locator('.task-entry').filter({ hasText: 'Failed check · Jules' });
  const passed = area.locator('.task-entry').filter({ hasText: 'Passed · Jules' });
  const performed = area.getByRole('checkbox', {
    name: /I performed this check for 2027-01-08 using revision 2/,
  });
  const tag = select('Step 1 result');
  const count = field('Step 2 result (trays)');
  const reminder = 'Check cart C-07 for four blue trays before packing.';
  const note = 'C-07 has three blue trays. Slot 4 is empty. Cart set aside at Pack 2.';
  const fix = 'Verified a replacement blue tray in slot 4 of C-07 at Pack 2.';
  const code = 'TASK/T0085216FE7284BA1';
  const procedures = nav(page, 'Procedures');

  film.chapter('Give Jules the cart check');
  await signIn('supervisor', '08:45');
  await film.click(procedures);
  await film.click(action('Track tasks'));
  await film.click(action('All dates 0'));
  await expect(exact('No matching checks')).toBeVisible();
  await film.click(action('Assign task'));
  await film.fill(field('Find an approved procedure'), 'PK-07');
  const instruction = select('Approved procedure');
  await instruction.selectOption('PK-07');
  await expect(instruction.locator('option:checked')).toHaveText(
    'Check the packing cart · PK-07 · Revision 2',
  );
  await film.show(instruction);
  await select('Employee').selectOption({ label: 'Jules' });
  await film.show(select('Employee'));
  await expect(field('Station')).toHaveValue('Pack 2');
  await film.show(field('Station'));
  await film.fill(field('What to check on the card (optional)'), reminder);

  film.chapter('Schedule three mornings across a weekend');
  const repeat = select('Repeat');
  await repeat.selectOption('daily');
  await film.show(repeat);
  await film.fill(field('First due date'), '2027-01-08');
  await film.fill(field('Repeat through'), '2027-01-12');
  await film.show(area.getByText(/^5 checks · Daily/));
  await repeat.selectOption('weekdays');
  await film.show(repeat);
  const preview = area.locator('.task-schedule-note');
  await expect(preview).toContainText('3 checks · Monday to Friday');
  const dates = preview.locator('p').first();
  await expect(dates).toHaveText('Jan 8, 2027 · 9:00 AM CST · Jan 11, 2027 · Jan 12, 2027');
  await film.show(dates);
  await film.fill(field('Due time'), '09:00');
  await expect(select('Time zone')).toHaveValue('America/Chicago');
  await film.show(select('Time zone'));
  const alert = select('Show “Due soon” on this board');
  await alert.selectOption('15');
  await film.show(alert);
  await expect(field('Job (optional)')).toHaveValue('');
  await film.show(field('Job (optional)'));
  await film.click(action('Assign task'));
  await film.show(area.getByText(/^Task assigned\./));
  await expect(facts).toContainText('Station audit');
  await film.show(facts.getByText(/^AUDIT-T0085216FE7284BA1 · Pack 2$/));

  film.chapter('Print one red and green card');
  await expect(action('Start check')).toHaveCount(0);
  await film.show(exact('Only Jules can start and submit this check.'));
  await film.click(action('Print Kamishibai card'));
  const scope = select('Card for');
  const red = area.locator('.lean-preview [data-face="red"]');
  const green = area.locator('.lean-preview [data-face="green"]');
  await expect(scope).toHaveValue('series');
  await film.show(scope);
  await expect(red).toContainText('TO DO');
  await expect(red).toContainText('Pack 2 · Usual worker Jules');
  await expect(red).toContainText('Jan 8, 2027 – Jan 12, 2027');
  await expect(red).toContainText(reminder);
  await film.show(red);
  await film.show(red.getByText(code, { exact: true }));
  await expect(green).toContainText('Turn back to red before the next check.');
  await film.show(green);
  await scope.selectOption('date');
  await film.show(scope);
  await film.show(red.getByText(code + '/2027-01-08', { exact: true }));
  await scope.selectOption('series');
  await film.show(scope);
  await select('Cut size').selectOption('small');
  await film.show(select('Cut size'));
  await film.show(area.getByText(/^Print on Letter at 100%/));
  await film.click(action('Print or save PDF'));
  const sheets = await readPrintedCard(page);
  expect(sheets.map((sheet) => sheet.face)).toEqual(['TO DO', 'DONE']);
  for (const sheet of sheets) {
    expect(sheet.code).toBe(code);
    expect(sheet.text).toContain(reminder);
    expect(sheet.text).toContain('PK-07 · Revision 2');
    expect(sheet.text).toContain('Pack 2 · Usual worker Jules');
    expect(sheet.text).toContain('Jan 8, 2027 – Jan 12, 2027');
  }
  expect(writes).toEqual(['River /lean/task-assign']);
  await film.show(red.locator('header'));

  film.chapter('Use the code to find Friday');
  await signIn('worker', '08:45');
  await film.click(procedures);
  await expect(action('New procedure')).toHaveCount(0);
  await film.click(action('Track tasks'));
  await expect(action('Assign task')).toHaveCount(0);
  await film.show(friday.getByText('Due soon', { exact: true }));
  await film.fill(field('Scan a task card or type its ID'), sheets[0].code);
  await film.click(action('Find task'));
  await film.show(area.getByText(/^Card T0085216FE7284BA1 · Check the date/));
  await expect(rows).toHaveCount(3);
  await expect(action('All dates 3')).toHaveAttribute('aria-pressed', 'true');
  await film.show(action('All dates 3'));
  await film.click(action('Today 1'));
  await expect(rows).toHaveCount(1);
  await expect(friday).toContainText('Pack 2 · Jules');
  await expect(friday).toContainText(/9:00\s+AM CST/);
  await film.show(friday);
  expect(writes).toEqual(['River /lean/task-assign']);

  film.chapter('Spot a missed deadline before starting');
  await advance('09:07');
  await film.click(action('Refresh'));
  await film.click(action('Missed 1'));
  await expect(friday.getByText('Missed', { exact: true })).toBeVisible();
  await film.show(action('Failed 0'));
  await film.click(button(friday, 'Open check'));
  await film.show(facts.locator('p').filter({ hasText: 'Jules · Pack 2' }));
  await film.show(facts.getByText('PK-07 · Revision 2', { exact: true }));
  await film.click(action('Start check'));
  await film.show(exact('In progress · Missed deadline'));

  film.chapter('Record the empty tray slot');
  await film.show(exact('Cart C-07 is at Pack 2.'));
  await tag.selectOption('pass');
  await film.show(tag);
  await expect(performed).toBeDisabled();
  await film.show(exact('1 required result left.'));
  await film.click(action('Next step'));
  await film.show(exact('One blue tray in each of the four slots.'));
  await film.fill(count, '3');
  await expect(action('Record failure and hold')).toBeDisabled();
  await film.show(area.getByText(/^Stop and explain what failed/));
  await film.fill(textBox('Explain the failed check'), note);
  await film.click(performed.locator('..'));
  await advance('09:09');
  await film.click(action('Record failure and hold'));
  await film.show(exact('Failed · On hold · Missed deadline'));
  await expect(action('Resolve hold for recheck')).toHaveCount(0);
  await film.show(area.getByText(/Stop and contact your supervisor/));

  film.chapter('Verify the fix as supervisor');
  await signIn('supervisor', '09:10');
  await film.click(procedures);
  await film.click(action('Track tasks'));
  await expect(select('Show')).toHaveValue('team');
  await film.click(action('Failed 1'));
  await expect(friday).toContainText('Pack 2 · Jules');
  await expect(friday).toContainText('Failed · On hold');
  await film.click(button(friday, 'Review hold'));
  await expect(failed).toContainText('Match the cart · pass');
  await film.show(
    failed.locator(':scope > *').filter({ hasText: 'Count the blue trays · 3 trays · Failed' }),
  );
  await film.show(failed.getByText(note, { exact: true }));
  await expect(action('Resolve hold for recheck')).toBeDisabled();
  await advance('09:15');
  await film.fill(textBox('What did you fix or verify?'), fix);
  await film.click(action('Resolve hold for recheck'));
  await film.show(area.getByText(/^Resolution saved\./));
  await expect(action('Start recheck')).toHaveCount(0);
  await film.show(exact('The hold is resolved. Keep the card red until this check passes.'));

  film.chapter('Count again before showing green');
  await signIn('worker', '09:18');
  await film.click(procedures);
  await film.click(action('Track tasks'));
  await expect(friday).toContainText('Check again');
  await expect(friday).toContainText('Missed deadline');
  await film.click(button(friday, 'Open check'));
  await film.show(failed.getByText(fix, { exact: false }));
  await film.click(action('Start recheck'));
  await film.click(action('All steps'));
  await expect(tag).toHaveValue('');
  await expect(count).toHaveValue('');
  await tag.selectOption('pass');
  await film.show(tag);
  await film.fill(count, '4');
  await film.click(performed.locator('..'));
  await advance('09:20');
  await film.click(action('Save completed check'));
  await film.show(exact('Completed late'));
  await film.show(exact('The saved check passed. Show green for this date only.'));

  film.chapter('Explain why one date appears three times');
  await signIn('supervisor', '09:21');
  await film.click(procedures);
  await film.click(action('Track tasks'));
  await expect(action('To do 0')).toBeVisible();
  await film.click(action('Missed 1'));
  await expect(friday).toContainText('Completed late');
  await film.click(action('Failed 1'));
  await expect(friday).toContainText('Previously failed');
  await film.click(action('Completed 1'));
  await expect(rows).toHaveCount(1);
  await film.click(button(friday, 'View evidence'));
  await expect(passed).toContainText(/9:20\s+AM CST/);
  await film.show(
    passed.locator(':scope > *').filter({ hasText: 'Count the blue trays · 4 trays' }),
  );
  await expect(failed).toContainText('3 trays · Failed');
  await expect(failed).toContainText(note);
  await expect(failed).toContainText(fix);
  await expect(failed).toContainText(/River · Jan 8, 2027 · 9:15\s+AM CST/);
  await film.show(failed);
  await film.click(action('Back'));
  await film.click(action('Planned 2'));
  await expect(rows).toHaveCount(2);
  await expect(rows).toContainText([
    /Pack 2 · Jules.*Jan 11, 2027/,
    /Pack 2 · Jules.*Jan 12, 2027/,
  ]);
  await film.show(area.getByRole('list', { name: 'Planned' }));
  expect(writes).toEqual([
    'River /lean/task-assign',
    'Jules /lean/task-start',
    'Jules /lean/task-submit',
    'River /lean/resolve-record',
    'Jules /lean/task-start',
    'Jules /lean/task-submit',
  ]);
};
