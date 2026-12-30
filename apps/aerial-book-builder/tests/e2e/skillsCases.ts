import { expect, test, type Page, type Locator } from '@playwright/test';
import { attachPracticeDiagram, registerLeanFixture } from './leanGuideFixture';
import { skillsSignedFixture } from './skillsSignedFixture';

const button = (where: Locator, name: string) => where.getByRole('button', { name, exact: true });
const label = (where: Locator, name: string) => where.getByLabel(name, { exact: true });
const choice = (where: Locator, name: string) => where.getByRole('combobox', { name, exact: true });

async function openSkills(page: Page, layout?: 'side' | 'top') {
  await page.goto('/');
  const menu = page.getByRole('navigation', { name: 'Workflows' });
  await expect(menu).toHaveAttribute('data-navigation', /^(top|side|drawer|compact)$/);
  const current = await menu.getAttribute('data-navigation');
  if (layout === 'side') expect(current).toMatch(/^(side|drawer)$/);
  if (layout === 'top') expect(current).toBe('top');
  if (current === 'drawer' && !(await button(menu, 'Skills').isVisible()))
    await button(menu, 'Open side menu').click();
  if (current === 'top') await button(menu, 'Production').click();
  await button(menu, 'Skills').press('Enter');
  return page.locator('.lean-area');
}
async function checkScreen(page: Page, area: Locator) {
  const size = await page.evaluate(() => ({
    width: document.documentElement.scrollWidth,
    viewport: innerWidth,
  }));
  expect(size.width).toBeLessThanOrEqual(size.viewport + 1);
  expect(
    await area.evaluate((element) => element.scrollWidth - element.clientWidth),
  ).toBeLessThanOrEqual(1);
}

export function skillsCases() {
  test(
    'a supervisor can still assess a changed procedure in the matrix @skills-walkthrough',
    { annotation: { type: 'signed-in-administrator' } },
    async ({ page }) => {
      await registerLeanFixture(page);
      await page.addInitScript(() => {
        const sid = 'S-1-5-21-1-2-3-1001';
        window.__pilotSettings = {
          revision: '1',
          settings: (['skills', 'procedures'] as const).map((system) => ({
            system,
            mode: 'everyone',
            revision: '1',
            members: [],
            supervisors: [sid],
            changed_by: sid,
            changed_at: '2026-12-24T00:00:00Z',
          })),
        };
      });
      const area = await openSkills(page);
      await area.getByRole('button', { name: /Re-verify/ }).click();
      await expect(
        area.getByText(/Current revision 3 · Last assessment on revision 2/),
      ).toBeVisible();
      await label(area, 'Training evidence').fill('Checked spacing independently on fixture B.');
      await area.getByRole('checkbox', { name: /I verified this evidence/ }).check();
      await button(area, 'Record assessment').click();
      await expect(
        area.getByText('1 of 1 targets met on this page', { exact: true }),
      ).toBeVisible();
      await area.getByRole('button', { name: /Meets target/ }).click();
      await expect(area.getByText('Observed on fixture A.', { exact: true })).toBeVisible();
    },
  );

  const python = process.env.COMPANION_SKILLS_PYTHON;
  if (!python) return;
  test('named group records separate observed levels and keeps original attendance @skills-walkthrough', async ({
    page,
  }) => {
    const service = await skillsSignedFixture(python);
    try {
      await service.attach(page, 'supervisor', 'side');
      await page.setViewportSize({ width: 1150, height: 800 });
      const area = await openSkills(page, 'side');
      await button(area, 'People').click();
      await button(area, 'Import people').click();
      await label(area, 'Paste people').fill(
        'Employee ID,Name,Station,Shift\n00018,Jules Vale,Bay 4,Day\n00019,Robin Lake,Bay 5,Night',
      );
      await button(area, 'Preview people').click();
      await button(area, 'Save 2 records').click();
      await expect(area.getByRole('row').filter({ hasText: 'Robin Lake' })).toBeVisible();
      await button(area, 'Courses').click();
      await button(area, 'New course').click();
      await label(area, 'Course ID').fill('GAUGING');
      await label(area, 'Course title').fill('Gauge setup');
      await label(area, 'What will the employee learn?').fill('Use a gauge on a sample clip.');
      const item = area.getByRole('group', { name: 'Training item 1.1', exact: true });
      await label(item, 'Skill ID').fill('GAUGE');
      await label(item, 'Skill name').fill('Check spacing');
      await choice(item, 'Target level').selectOption('3');
      await label(item, 'What to read or do').fill('Measure between the inside faces.');
      await choice(item, 'How to check').selectOption('trainer');
      await button(area, 'Save course').click();
      await expect(button(area, 'Assign course')).toBeVisible();
      await button(area, 'Groups & sessions').click();
      await button(area, 'New group').click();
      await label(area, 'Group ID').fill('GAUGES');
      await label(area, 'Group name').fill('Gauge team');
      await area.getByRole('checkbox', { name: /Jules Vale/ }).check();
      await area.getByRole('checkbox', { name: /Robin Lake/ }).check();
      await button(area, 'Save group').click();
      await button(area, 'Set group targets').click();
      const roster = area.getByRole('table', { name: 'Class roster' });
      await expect(roster).toContainText('Jules Vale · 00018');
      await expect(roster).toContainText('Robin Lake · 00019');
      await expect(roster.getByText('Targets only', { exact: true })).toHaveCount(2);
      await button(area, 'Preview targets').click();
      await button(area, 'Save 2 targets').click();
      await expect(area.getByText(/0 of 2 meet target/)).toBeVisible();
      await button(area, 'Observe GAUGE').click();
      for (const [name, id, level, note] of [
        ['Jules Vale', '00018', '3', 'Read 13 mm between the inside faces.'],
        ['Robin Lake', '00019', '1', 'Measured the outside. Repeat with coaching.'],
      ]) {
        await button(area, name + ' · ' + id + ' · Record observation').click();
        await expect(choice(area, 'Observed level')).toHaveValue('');
        await expect(label(area, 'Assessor name')).toHaveValue('');
        const evidence = label(area, 'What did ' + name + ' demonstrate?');
        await expect(evidence).toHaveValue('');
        await choice(area, 'Observed level').selectOption(level);
        await label(area, 'Assessor name').fill('River');
        await evidence.fill(note);
        const save = button(area, 'Record result for ' + name);
        await expect(save).toBeDisabled();
        await area.getByRole('checkbox', { name: /I observed/ }).check();
        await save.click();
      }
      await expect(area.getByText(/1 of 2 meet target/)).toBeVisible();
      await button(area, 'Edit membership').click();
      await area.getByRole('checkbox', { name: /Jules Vale/ }).uncheck();
      await button(area, 'Save group').click();
      await expect(area.getByText(/0 of 1 meet target/)).toBeVisible();
      await area
        .locator('summary')
        .filter({ hasText: /2 of 2 recorded/ })
        .click();
      const record = area.locator('details').filter({ hasText: 'Original roster 00018, 00019' });
      await expect(record.getByText('Jules Vale · 00018 · Level 3')).toBeVisible();
      await expect(record.getByText('Robin Lake · 00019 · Level 1')).toBeVisible();
      await expect(record.getByText('Measured the outside. Repeat with coaching.')).toBeVisible();
      await page.setViewportSize({ width: 830, height: 680 });
      await checkScreen(page, area);
    } finally {
      await service.close();
    }
  });
  test('signed course, private submissions, slips, evidence and export @skills-walkthrough', async ({
    page,
    context,
  }, info) => {
    const service = await skillsSignedFixture(python);
    try {
      const employee = await context.newPage();
      const peer = await context.newPage();
      await service.attach(page, 'supervisor', 'side');
      await service.attach(employee, 'operator', 'top');
      await service.attach(peer, 'peer', 'side');
      await page.setViewportSize({ width: 1230, height: 800 });
      await employee.setViewportSize({ width: 960, height: 700 });
      await peer.setViewportSize({ width: 830, height: 660 });
      const area = await openSkills(page, 'side');
      await button(area, 'People').click();
      await button(area, 'Import people').click();
      await label(area, 'Paste people').fill(
        'Employee ID,Name,Station,Shift\n00018,Jules Vale,Bay 4,Day\n00019,Robin Lake,Bay 4,Day',
      );
      await button(area, 'Preview people').click();
      await button(area, 'Save 2 records').click();
      for (const [person, suffix] of [
        ['Jules Vale', '1002'],
        ['Robin Lake', '1244'],
      ]) {
        const row = area.getByRole('row').filter({ hasText: person });
        await button(row, 'Link sign-in').click();
        await choice(area, 'Companion sign-in').selectOption('S-1-5-21-1-2-3-' + suffix);
        await area.getByRole('checkbox', { name: /I checked that/ }).check();
        await button(area, 'Save person').click();
        await expect(button(row, 'Edit')).toBeVisible();
      }
      await button(area, 'Courses').click();
      await button(area, 'New course').click();
      await label(area, 'Course ID').fill('BAY-4');
      await label(area, 'Course title').fill('Measure a clip');
      await label(area, 'What will the employee learn?').fill(
        'Find the right card. Check the space between the two marks.',
      );
      await label(area, 'Require photo').check();
      const purpose = area.getByRole('combobox', { name: 'Photo to request' });
      await expect(purpose).toHaveValue('work');
      await purpose.selectOption('person');
      await expect(area).toContainText('Offer an observed check');
      await label(area, 'Require photo').uncheck();
      await expect(purpose).toHaveCount(0);
      await label(area, 'Require photo').check();
      await expect(purpose).toHaveValue('work');
      const first = area.getByRole('group', { name: 'Training item 1.1', exact: true });
      await label(first, 'Skill ID').fill('CARD');
      await label(first, 'Skill name').fill('Find the job card');
      await choice(first, 'Target level').selectOption('1');
      await label(first, 'What to read or do').fill('Match the number on the bin to the job card.');
      await choice(first, 'How to check').selectOption('self');
      await button(area, 'Add section').click();
      await label(area, 'Section 2 name').fill('At the bench');
      const second = area.getByRole('group', { name: 'Training item 2.1', exact: true });
      await label(second, 'Skill ID').fill('GAUGE');
      await label(second, 'Skill name').fill('Measure the gap');
      await choice(second, 'Target level').selectOption('3');
      await label(second, 'What to read or do').fill(
        'Follow the approved steps and show the reading to your trainer.',
      );
      await choice(second, 'How to check').selectOption('quiz');
      await label(second, 'Renew after (days)').fill('30');
      await button(second, 'Link a procedure').click();
      await second.getByRole('button', { name: /INS-10/ }).click();
      await button(second, 'Use revision 1').click();
      await label(second, 'Question 1').fill('Which reading is in range?');
      await label(second, 'Choice 1 for question 1').fill('20 mm');
      await label(second, 'Choice 2 for question 1').fill('13 mm');
      await label(second, 'Correct choice 2 for question 1').check();
      await button(area, 'Save course').click();
      await button(area, 'Assign course').click();
      await button(area, 'Select all shown (2)').click();
      await button(area, 'Preview assignment').click();
      await expect(area.getByText(/Check 4 targets before saving/)).toBeVisible();
      await button(area, 'Assign to 2 people').click();
      const slips = area.locator('.skills-slip');
      await expect(slips).toHaveCount(2);
      const recipient = area.getByRole('combobox', { name: 'Link recipient' });
      await expect(button(area, 'Course link')).toBeDisabled();
      const robin = recipient.getByRole('option').filter({ hasText: 'Robin Lake' });
      await recipient.selectOption((await robin.getAttribute('value')) || '');
      await expect(button(area, 'Course link')).toBeEnabled();
      const code = await slips.filter({ hasText: 'Jules Vale' }).locator('b').innerText();
      expect(code).toMatch(/^TR\/[0-9A-F]{12}$/);
      await expect(slips.getByRole('img')).toHaveCount(2);
      await button(area, 'Print or save PDF').click();
      await expect.poll(() => page.evaluate(() => window.__leanPrintedSheets?.[0]?.length)).toBe(2);
      await checkScreen(page, area);
      await page.screenshot({ path: info.outputPath('slips.png') });
      await button(area, 'View assignments').click();

      const other = await openSkills(peer, 'side');
      await expect(other.getByRole('heading', { name: 'My training' })).toBeVisible();
      await expect(other.getByText(/Jules Vale/)).toHaveCount(0);
      await expect(button(other, 'People')).toHaveCount(0);
      const scan = label(other, 'Scan or type a training code');
      await scan.fill(code);
      await scan.press('Enter');
      await expect(other.getByText(/This record is unavailable/)).toBeVisible();
      await expect(other.getByText(/Jules Vale/)).toHaveCount(0);

      const mine = await openSkills(employee, 'top');
      await expect(mine.getByRole('heading', { name: 'My training' })).toBeVisible();
      await expect(mine.getByRole('navigation', { name: 'Skills tools' })).toHaveCount(0);
      await expect(mine.getByText(/Robin Lake/)).toHaveCount(0);
      await expect(button(mine, 'Start course')).toBeVisible();
      await checkScreen(employee, mine);
      await employee.screenshot({ path: info.outputPath('training.png') });
      await label(mine, 'Scan or type a training code').fill(code.toLowerCase());
      await label(mine, 'Scan or type a training code').press('Enter');
      async function submit(name: string) {
        await attachPracticeDiagram(mine.locator('input[type="file"]'));
        await label(mine, 'Image description').fill('Two marks on the clip');
        await label(mine, 'Your signature').fill('Jules Vale');
        await mine.getByRole('checkbox', { name: /I reviewed this item/ }).check();
        await button(mine, name).press('Enter');
      }
      await submit('Complete self-check');
      await expect(mine.getByText('1 of 2 items complete', { exact: true })).toBeVisible();
      await expect(mine.getByText(/Get every question right. You have 2 tries left/)).toBeVisible();
      await checkScreen(employee, mine);
      await employee.screenshot({ path: info.outputPath('lesson.png') });
      await mine.getByRole('radio', { name: '20 mm', exact: true }).check();
      await submit('Submit quiz');
      await expect(mine.getByText(/Last score · 0 of 1/)).toBeVisible();
      await expect(mine.getByText(/You have 1 try left/)).toBeVisible();
      await mine.getByRole('radio', { name: '13 mm', exact: true }).check();
      await submit('Submit quiz');
      await expect(mine.getByText(/^Waiting for a trainer\./)).toBeVisible();

      await button(area, 'Refresh').click();
      await button(area, 'Check work').click();
      await expect(area.getByText('Answer · 13 mm', { exact: true }).first()).toBeVisible();
      await expect(area.getByText('Photo of the work', { exact: true }).first()).toBeVisible();
      await expect(area.getByRole('img', { name: 'Two marks on the clip' }).first()).toBeVisible();
      await expect(area.getByText('Signed · Jules Vale', { exact: true }).first()).toBeVisible();
      await label(area, 'What you saw or what to practice').fill(
        'Held the gauge square. Read 13 mm without help.',
      );
      await label(area, 'Supervisor signature').last().fill('River Gray');
      await area.getByRole('checkbox', { name: /I checked Jules Vale/ }).check();
      await button(area, 'Approve and record level').click();
      await expect(area.getByText('2 of 2 items complete', { exact: true })).toBeVisible();
      await button(area, 'Back').click();
      await button(area, 'Coverage & history').click();
      await button(area, 'Expires in 30 days · 1').click();
      await expect(area.getByRole('rowheader', { name: /Jules Vale/ })).toBeVisible();
      await checkScreen(page, area);
      await page.screenshot({ path: info.outputPath('coverage.png') });
      await button(area, 'Export Excel').click();
      await expect(area.getByText('Excel workbook saved.')).toBeVisible();
      const workbook = await page.evaluate(
        () =>
          window.__inventoryRequests.findLast((r) => r.method === 'service.export-excel')?.params,
      );
      expect(workbook?.sheets).toHaveLength(6);
      expect(JSON.stringify(workbook)).toContain('Held the gauge square');
      expect(JSON.stringify(workbook)).toContain('00018');
      await info.attach('skills-workbook.json', {
        body: Buffer.from(JSON.stringify(workbook)),
        contentType: 'application/json',
      });
      await button(area, 'Matrix').click();
      await expect(
        area.getByText('2 of 4 targets met on this page', { exact: true }),
      ).toBeVisible();

      const reopened = await openSkills(employee, 'top');
      await expect(reopened.getByText('2 of 2 items complete', { exact: true })).toBeVisible();
      await expect(reopened.getByText(/Arrange a renewal before/)).toBeVisible();
      await expect(reopened.getByText(/Robin Lake/)).toHaveCount(0);
      await service.revoke();
      await button(reopened, 'Refresh').click();
      await expect(employee.getByText(/Access changed. This view has been cleared/)).toBeVisible();
      await expect(employee.getByText(/Measure a clip/)).toHaveCount(0);
    } finally {
      await service.close();
    }
  });
}
