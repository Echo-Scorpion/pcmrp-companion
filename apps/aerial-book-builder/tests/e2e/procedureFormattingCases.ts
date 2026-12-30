import { expect, test, type Locator } from '@playwright/test';
import { button, home, nav } from './guideMovie';
import { attachPracticeDiagram, practiceSop, registerLeanFixture } from './leanGuideFixture';
import { pilotFor } from './pilotFixture';
import { renderedPages } from './purchasingMrpCases';

async function checkWording(copy: Locator) {
  await expect(copy.locator('.sop-warning')).toContainText(practiceSop.step.warning);
  const body = copy.locator('.sop-copy');
  await expect(body.locator('strong em')).toHaveText(['Set the gauge.', 'Read 12 mm.']);
  await expect(body.locator('.sop-expected em')).toHaveText('12 mm');
  await expect(body.locator('strong').last()).toHaveText('Use <a href="file:///local">G-3</a>.');
  await expect(body.locator('a')).toHaveCount(0);
  await expect(body).toContainText('• Set the gauge.');
  await expect(body).toContainText('• Read 12 mm.');
}

test('SOP formatting · keyboard, review and approved paper retain exact text @unattended', async ({
  page,
}) => {
  await pilotFor(page, ['procedures']);
  await registerLeanFixture(page);
  await home(page);
  await nav(page, 'Procedures').click();
  const area = page.locator('.lean-area');
  await button(area, 'New procedure').click();
  await area.getByLabel('Procedure ID', { exact: true }).fill(practiceSop.procedure_id);
  await area.getByLabel('Title', { exact: true }).fill(practiceSop.title);
  await area.getByLabel('Station', { exact: true }).fill(practiceSop.station);
  const step = area.getByRole('region', { name: 'Step 1', exact: true });
  await step.getByLabel('Step title').fill(practiceSop.step.title);
  await step.getByLabel('Warning (optional)').fill(practiceSop.step.warning);
  const instruction = step.getByLabel('Instruction', { exact: true });
  await instruction.fill('Set the gauge.\nRead 12 mm.');
  await instruction.press('Control+a');
  await instruction.press('Control+b');
  await instruction.press('Control+i');
  await button(step, 'Bullets').click();
  await expect(instruction).toHaveValue('• Set the gauge.\n• Read 12 mm.');
  const expected = step.getByLabel('Expected result');
  await expected.fill('12 mm');
  const expectedField = step
    .locator('.sop-text-field')
    .filter({ has: page.getByLabel('Expected result') });
  await button(expectedField, 'Format').click();
  await expected.selectText();
  await button(expectedField, 'Italic').click();
  await expect(expectedField.locator('.sop-text-preview em')).toHaveText('12 mm');
  await button(expectedField, 'Clear').click();
  await expect(expectedField.locator('.sop-text-preview em')).toHaveCount(0);
  await expected.press('Control+a');
  await expected.press('Control+i');
  await button(step, 'Key points').click();
  const detail = step.getByPlaceholder('Keep the blue mark in view.');
  await detail.fill('Use <a href="file:///local">G-3</a>.');
  await detail.press('Control+a');
  await detail.press('Control+b');
  await expect(step.locator('.sop-text-preview a')).toHaveCount(0);
  await page.setViewportSize({ width: 780, height: 680 });
  await expect
    .poll(() => area.evaluate((node) => node.scrollWidth - node.clientWidth))
    .toBeLessThanOrEqual(1);
  if (process.env.COMPANION_LEAN_VISUAL === '1')
    await expectedField.screenshot({ path: test.info().outputPath('expected-format.png') });
  await attachPracticeDiagram(step.getByLabel('Photo', { exact: true }));
  await step.getByLabel('Image description').fill(practiceSop.alt);
  await step.getByLabel('Required check').selectOption('pass');
  await area.getByLabel('What changed?').fill(practiceSop.revision_note);
  await button(area, 'Save draft').click();
  await expect(area.getByText(/^Private draft revision\./)).toBeVisible();
  await checkWording(area.locator('.sop-step'));
  await expect(button(area, 'Print preview')).toHaveCount(0);
  await area.getByRole('checkbox', { name: /I reviewed the English instruction/ }).check();
  await area.getByLabel('Review note').fill('Checked the quantity and warning.');
  await button(area, 'Approve revision').click();
  await button(area, 'Print preview').click();
  await checkWording(area.locator('.sop-preview .sop-step'));
  await page.evaluate(() => {
    window.print = () => {
      const copy = document.querySelector('body > .lean-paper')!.cloneNode(true) as HTMLElement;
      copy.id = 'formatted-sop';
      document.body.append(copy);
    };
  });
  await button(area, 'Print or save PDF').click();
  await checkWording(page.locator('#formatted-sop .sop-step'));
  const pages = await renderedPages(await page.pdf({ preferCSSPageSize: true, format: 'Letter' }));
  const text = pages.join(' ').replace(/\s+/g, ' ');
  expect(text).toContain(practiceSop.step.warning);
  expect(text).toContain('Read 12 mm.');
  expect(text).toContain('G-3');
});
