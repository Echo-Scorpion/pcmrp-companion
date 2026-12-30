import { expect, test } from '@playwright/test';
import type { SaveProcedure } from '../../src/service/generated/types.gen';
import { button, home, nav } from './guideMovie';
import { attachPracticeDiagram, leanGuideHandler, practiceSop } from './leanGuideFixture';
import { pilotFor } from './pilotFixture';

export function procedureLayoutCases() {
  test('Instruction layouts · customize a prompt, correct a step and save a checked draft @unattended', async ({
    page,
  }, info) => {
    const lean = leanGuideHandler();
    const writes: string[] = [];
    const saves: SaveProcedure[] = [];
    await pilotFor(page, ['procedures']);
    await page.exposeFunction('__leanService', (path: string, raw: string, command?: string) => {
      if (command) writes.push(path);
      if (path === '/lean/save-procedure') saves.push(JSON.parse(raw) as SaveProcedure);
      return lean(path, raw, command);
    });
    await home(page);
    await nav(page, 'Procedures').click();
    const area = page.locator('.lean-area');
    await button(area, 'New procedure').click();
    await area.getByLabel('Procedure ID', { exact: true }).fill(practiceSop.procedure_id);
    await area.getByLabel('Title', { exact: true }).fill(practiceSop.title);
    await area.getByLabel('Station', { exact: true }).fill(practiceSop.station);
    await area.getByLabel('What changed?').fill(practiceSop.revision_note);
    const first = area.getByRole('region', { name: 'Step 1', exact: true });
    await first.getByLabel('Step title').fill(practiceSop.step.title);
    await first.getByLabel('Warning (optional)').fill(practiceSop.step.warning);
    await first.getByLabel('Instruction', { exact: true }).fill(practiceSop.step.instruction);
    await first.getByLabel('Expected result', { exact: true }).fill(practiceSop.step.expected);
    await attachPracticeDiagram(first.getByLabel('Photo', { exact: true }));
    await first.getByLabel('Image description').fill(practiceSop.alt);
    await first.getByLabel('Required check').selectOption('pass');

    await button(area, 'Use a layout').click();
    const layout = page.getByRole('dialog', { name: 'Step layout' });
    await layout.getByRole('combobox', { name: 'Layout' }).selectOption({ label: 'Inspection' });
    const prompt = layout.getByRole('textbox', { name: 'Detail heading 1', exact: true });
    await prompt.fill('Gauge');
    await prompt.press('Enter');
    await expect(layout).toBeVisible();
    await layout.screenshot({ path: info.outputPath('step-layout.png') });
    await button(layout, 'Add 1 step').click();
    const second = area.getByRole('region', { name: 'Step 2', exact: true });
    await expect(second.getByLabel('Step title')).toHaveValue('Inspection');
    await expect(second.getByLabel('Instruction', { exact: true })).toHaveValue('');
    await second
      .getByLabel('Instruction', { exact: true })
      .fill('Measure the gap at the blue marks.');
    await second
      .getByLabel('Expected result', { exact: true })
      .fill('The indicated gap is within the approved range.');
    await second.getByLabel('Gauge', { exact: true }).fill('G-3');
    await second.getByLabel('Acceptance criteria', { exact: true }).fill('2.9 to 3.1 mm');
    await second.getByLabel('Required check').selectOption('measure');
    await second.getByLabel('Minimum', { exact: true }).fill('2.9');
    await second.getByLabel('Maximum', { exact: true }).fill('3.1');
    await second.getByLabel(/Critical step/).check();
    await area
      .getByRole('navigation', { name: 'Step order' })
      .getByRole('button', { name: /Match the blue marks/ })
      .click();
    await expect(first.getByLabel('Image description')).toHaveValue(practiceSop.alt);
    await page.setViewportSize({ width: 780, height: 680 });
    await button(area, 'Check draft').click();
    const check = page.getByRole('dialog', { name: 'Draft check' });
    await expect(check).toContainText('Complete before saving');
    await expect(check).toContainText('Review before approval');
    await expect(check).toContainText('This step is critical.');
    await expect
      .poll(() => check.evaluate((node) => node.scrollWidth - node.clientWidth))
      .toBeLessThanOrEqual(1);
    await check.screenshot({ path: info.outputPath('draft-check.png') });
    await check.getByRole('button', { name: /Step 2.*measurement unit/i }).click();
    await expect(second.getByLabel('Unit', { exact: true })).toBeFocused();
    await second.getByLabel('Unit', { exact: true }).fill('mm');
    await second.getByLabel('Warning (optional)').fill('Stop if the fixture shifts.');
    // Open the check from the source. A translated warning must go to its own field.
    await button(area, 'Add language').click();
    const language = area.getByRole('combobox', { name: 'Translation language', exact: true });
    await language.fill('Espanol');
    await language.press('Enter');
    await expect(area.getByLabel('Translation code')).toHaveValue('es');
    await button(area, 'Source · English').click();
    await button(area, 'Check draft').click();
    await check.getByRole('button', { name: /Spanish.*Step 2.*Warning/ }).click();
    await expect(area.getByLabel('Warning', { exact: true }).nth(1)).toBeFocused();
    await button(area, 'Remove this translation').click();
    await button(area, 'Check draft').click();
    await expect(check).toContainText('No items found in these checks.');
    await button(check, 'Close').click();
    expect(writes).toEqual([]);
    await button(area, 'Save draft').click();
    await expect(area.getByText(/^Private draft revision\./)).toBeVisible();
    expect(writes).toEqual(['/lean/save-procedure']);
    expect(saves[0].content.steps).toMatchObject([
      {
        title: practiceSop.step.title,
        warning: practiceSop.step.warning,
        photo: { alt: practiceSop.alt },
        check: { kind: 'pass' },
      },
      {
        title: 'Inspection',
        critical: true,
        fields: [
          { label: 'Gauge', text: 'G-3' },
          { label: 'Acceptance criteria', text: '2.9 to 3.1 mm' },
        ],
        check: { kind: 'measure', unit: 'mm', minimum: '2.9', maximum: '3.1' },
      },
    ]);
    await expect(button(area, 'Approve revision')).toBeDisabled();
  });
}
