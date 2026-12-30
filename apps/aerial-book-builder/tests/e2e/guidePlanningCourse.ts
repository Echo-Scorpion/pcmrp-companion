import { expect } from '@playwright/test';
import { plateScenario } from '../fixtures/coursePlanning';
import { button, home, nav, type GuideStory } from './guideMovie';
import { registerSalesGuide } from './guideSalesFixture';

export const filmPlanningCourse: GuideStory = async (film, page) => {
  const { reply, history } = plateScenario();
  await page.clock.setFixedTime(new Date('2027-01-04T14:54:00Z'));
  await page.exposeFunction('__planningService', reply);
  await registerSalesGuide(page, 'blanket');
  await home(page);
  const comparison = page.getByRole('region', { name: 'Compared finish dates' });
  const compare = button(page, 'Run comparison');
  const part = button(comparison, 'Waiting on #2 INSERT');
  const metrics = page.locator('.pp-metrics');
  const receipt = page.locator('.pp-receipt').filter({ hasText: 'PO 000812 · Line 001' });
  const calendar = button(page, 'Work centers');
  const center = page.getByLabel('Center name', { exact: true });
  const owner = page.getByLabel('Owner or team');
  const add = button(page, 'Add work center');
  const load = page.getByRole('region', { name: 'Daily work center load' });
  const changes = button(page, 'Changes');
  const review = button(page, 'Review & history');
  const reason = page.getByLabel('Reason for this action');
  const field = (name: string) => comparison.getByText(name, { exact: true }).locator('..');

  film.chapter('Find the ten plates due Friday');
  await film.click(nav(page, 'Sales Orders'));
  await film.click(button(page, 'Companion orders'));
  await film.click(button(page, 'CS-000015'));
  const sales = page.getByRole('region', { name: 'Delivery schedule' });
  await film.show(sales.getByText('Blanket · 40 unreleased', { exact: true }));
  const release = sales.getByRole('row').filter({ hasText: 'Release 1' });
  await expect(release).toContainText('10 to planning');
  await expect(release).toContainText('2027-01-08');
  await film.show(release);
  await film.click(nav(page, 'Planning'));
  await film.show(page.getByText('Planning day 2027-01-04'));
  const checkedAt = page.locator('.pp-notes time');
  await expect(checkedAt).toHaveAttribute('datetime', '2027-01-04T14:45:00Z');
  await film.show(checkedAt);
  await film.fill(page.getByLabel('Order, job or part'), 'CS-000015');
  await film.click(button(page, 'Find'));
  const matches = page.getByRole('group', { name: 'Matching demand' }).getByRole('button');
  await expect(matches).toHaveCount(2);
  await film.click(matches.filter({ hasText: 'FAB-002' }));

  film.chapter('Work out what the shop must make');
  await film.show(page.locator('.pp-fields').filter({ hasText: 'Test required date' }));
  await film.click(compare);
  await expect(comparison).toContainText('Make 3 EA');
  await film.show(metrics.getByText('Eligible on hand').locator('..').filter({ hasText: '12' }));
  await film.show(metrics.getByText('Safety stock').locator('..').filter({ hasText: '5' }));
  await expect(metrics).toContainText('Stock applied7');
  await film.show(metrics.getByText('Short here').locator('..').filter({ hasText: '3' }));
  await film.show(page.getByText('Part override · 2 working days'));
  await film.show(field('Latest start').filter({ hasText: '2027-01-07' }));
  await film.show(field('Finite finish').filter({ hasText: 'Unknown' }));
  await film.click(part);
  await expect(metrics).toContainText('Required6 EA');
  await expect(page.locator('.pp-materials .pp-source').first()).toContainText(
    'Pilot sales CS-000015',
  );
  const sourceIds = page.locator('.pp-evidence .pp-source-ids');
  await expect(sourceIds).not.toHaveAttribute('open');
  await expect(sourceIds.locator('code').first()).toContainText('sales:');
  await film.show(metrics.getByText('Open supply').locator('..').filter({ hasText: '6' }));
  await expect(receipt).toContainText('6 EA applied here · 6 open · 0 unallocated');
  await film.show(receipt.filter({ hasText: '2027-01-07' }));

  film.chapter('Put the closure on the calendar');
  await film.click(calendar);
  await film.fill(center, 'Bench A');
  await film.fill(owner, 'Assembly');
  await film.show(page.getByLabel('Jobs per day'));
  await film.show(page.getByRole('group', { name: 'Working days' }));
  await film.fill(page.getByLabel('Closed on'), '2027-01-07');
  await film.click(button(page, 'Add closure'));
  const assign = page.getByLabel('Assign all unassigned jobs to this center');
  await expect(assign).toBeChecked();
  await film.show(assign.locator('..'));
  await film.click(add);
  await film.show(page.getByText(/^Edits pending/));
  await film.click(compare);
  await expect(comparison).toContainText('2027-01-11');
  await film.show(field('Finite finish').filter({ hasText: '3 days late' }));
  await film.show(load.getByRole('cell', { name: /2027-01-07 .* Bench A .* Closed/ }));
  await film.show(load.getByRole('cell', { name: /2027-01-08 .* Bench A .* 1 selected/ }));
  await film.click(button(page, 'Next week'));
  await film.show(load.getByRole('cell', { name: /2027-01-11 .* Bench A .* 1 selected/ }));

  film.chapter('Test an earlier delivery');
  await film.click(part);
  await film.show(page.locator('.pp-evidence').getByText(/^Need by 2027-01-06/));
  await film.click(receipt.getByText('Test receipt', { exact: true }));
  const quantity = receipt.getByLabel('Proposed quantity (EA)');
  await expect(quantity).toHaveValue('6');
  await film.show(quantity);
  const proposed = receipt.getByLabel('Proposed receipt date');
  await expect(proposed).toHaveValue('2027-01-06');
  await film.show(proposed);
  await film.click(button(receipt, 'Stage receipt'));
  await film.click(compare);
  await film.show(field('Finite finish').filter({ hasText: '2027-01-08' }));
  await film.click(changes);
  const row = page
    .getByRole('region', { name: 'Affected builds' })
    .getByRole('row')
    .filter({ hasText: 'INSERT' });
  await expect(row).toContainText('2027-01-06');
  await film.show(row);
  await film.click(review);
  await film.show(page.getByText(/^Before firming · Remove proposed/));

  film.chapter('Try a second bench with the original receipt');
  await film.click(changes);
  await film.click(button(page, 'Remove proposal'));
  await film.click(calendar);
  await film.click(button(page, 'New work center'));
  await film.fill(center, 'Bench B');
  await film.fill(owner, 'Assembly');
  await film.click(add);
  const job = page.getByLabel('Work center for #1 FAB-002');
  await expect(job).toHaveValue('Bench A');
  await job.selectOption('Bench B');
  await film.show(job);
  await film.click(compare);
  await expect(load.getByRole('row')).toContainText(['Center', 'Bench B']);
  await film.show(field('Finite finish').filter({ hasText: 'On time' }));
  await film.show(load.getByRole('cell', { name: /2027-01-07 .* Bench B .* 0 firm, 1 selected/ }));
  await film.show(load.getByRole('cell', { name: /2027-01-08 .* Bench B .* 0 firm, 1 selected/ }));
  await film.click(part);
  await film.show(receipt.filter({ hasText: 'Available 2027-01-07' }));

  film.chapter('Save, review and reserve the two days');
  await film.click(review);
  await expect(page.getByText(/^Before firming/)).toHaveCount(0);
  await film.fill(page.getByLabel('Scenario name'), 'CS-000015 on Bench B');
  await film.fill(reason, 'Bench A closed January 7. Keep the Thursday delivery.');
  await film.click(button(page, 'Save draft'));
  await film.show(page.getByText('Draft · Revision 1', { exact: true }));
  await film.fill(reason, 'Checked ten released plates, six inserts and both bench calendars.');
  await film.click(button(page, 'Mark reviewed'));
  await film.show(page.getByText('Reviewed · Revision 2', { exact: true }));
  await film.fill(reason, 'Reserve Bench B for FAB-002 on January 7 and 8.');
  await film.click(button(page, 'Firm pilot schedule'));
  await film.show(page.getByText(/^Confirm to reserve the listed/));
  await film.click(button(page, 'Confirm · Firm pilot schedule'));
  await expect(page.getByText('Firm · Revision 3', { exact: true })).toBeVisible();
  await film.show(page.getByText(/^Planning reference .*stays booked/));
  await film.click(button(page, 'Saved scenarios'));
  const saved = page
    .getByRole('complementary', { name: 'Choose planning inputs' })
    .getByRole('button', { name: /CS-000015 on Bench B/ });
  await expect(saved).toContainText('Firm · Revision 3');
  await film.click(saved);
  await film.show(
    page
      .locator('.pp-receipt')
      .filter({ hasText: 'Reserve Bench B for FAB-002 on January 7 and 8.' }),
  );
  await film.click(calendar);
  const slots = page.getByText('2 slots · Bench B', { exact: true });
  await film.click(slots);
  await expect(slots.locator('..')).toContainText('2027-01-07, 2027-01-08');
  await film.show(slots.locator('..'));
  expect(history.map((entry) => entry.action)).toEqual(['firm', 'review', 'save']);
};
