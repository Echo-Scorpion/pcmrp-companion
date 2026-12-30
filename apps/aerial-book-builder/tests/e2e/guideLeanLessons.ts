import { expect } from '@playwright/test';
import type { leanCaptions } from '../../src/service/guides/leanLessons';
import { button, home, nav, type GuideStories } from './guideMovie';
import {
  attachPracticeDiagram,
  capturePracticeLabels,
  practiceBin,
  practiceSop,
  registerLeanFixture,
} from './leanGuideFixture';

export const leanStories: GuideStories<typeof leanCaptions> = {
  async 'overview-kanban'(film, page) {
    await registerLeanFixture(page);
    await home(page);
    await film.click(nav(page, 'Kanban'));
    const area = page.locator('.lean-area');
    await film.show(button(area, 'BIN-24'));
    await film.click(area.getByRole('checkbox', { name: 'Select BIN-24', exact: true }));
    await film.click(button(area, 'Preview selected (1)'));
    await film.show(area.getByRole('combobox', { name: 'Template' }));
    await film.show(area.getByRole('img', { name: 'KB/BIN-24/2' }).first());
    await film.show(button(area, 'Print or save PDF'));
  },
  async 'setup-kanban'(film, page) {
    await registerLeanFixture(page);
    await capturePracticeLabels(page);
    await home(page);
    const sheets = () => page.evaluate(() => window.__leanPrintedSheets);
    expect(await sheets()).toEqual([]);
    await film.click(nav(page, 'Kanban'));
    const area = page.locator('.lean-area');
    await button(area, 'BIN-24').waitFor();
    await film.click(button(area, 'New card'));
    await film.fill(area.getByLabel('Card ID', { exact: true }), practiceBin.card_id);
    await area.getByLabel('Part number', { exact: true }).fill(practiceBin.part_number);
    await area
      .getByRole('textbox', { name: 'Destination area', exact: true })
      .fill(practiceBin.area);
    await area.getByLabel('Bin', { exact: true }).fill(practiceBin.bin);
    await film.show(area.locator('section.lean-panel').filter({ hasText: 'Part and destination' }));
    await expect(area.getByLabel('Stock unit')).toHaveValue(practiceBin.stock_unit);
    await expect(area.getByRole('combobox', { name: 'Supply action', exact: true })).toHaveValue(
      practiceBin.source_kind,
    );
    await area.getByLabel('When this many remain').fill(practiceBin.trigger);
    await area.getByLabel('Replenish this many').fill(practiceBin.refill);
    await area.getByRole('textbox', { name: 'Source area', exact: true }).fill(practiceBin.source);
    await film.show(area.locator('section.lean-panel').filter({ hasText: 'When to replenish' }));
    await film.click(button(area, 'Save card'));
    await area.getByText(/^Version 1 saved\./).waitFor();
    await film.click(button(area, 'Preview labels'));
    const code = 'KB/BIN-25/1';
    const symbols = area.getByRole('img', { name: code, exact: true });
    await expect(symbols).toHaveCount(2);
    await film.show(symbols.first());
    const print = button(area, 'Print or save PDF');
    const pair = ['Pull card · Single bin · ' + code, 'Bin label · Single bin · ' + code];
    await film.click(print);
    await expect.poll(sheets).toEqual([pair]);
    const template = area.getByRole('combobox', { name: 'Template' });
    await template.selectOption('bin');
    await expect(symbols).toHaveCount(1);
    await film.show(template);
    await film.click(print);
    await expect.poll(sheets).toEqual([pair, [pair[1]]]);
    await film.show(button(area, 'Confirm labels placed'));
  },
  async 'use-kanban'(film, page) {
    await registerLeanFixture(page);
    await home(page);
    await film.click(nav(page, 'Kanban'));
    const area = page.locator('.lean-area');
    const scanner = area.getByLabel('Scan code or enter card ID');
    await film.fill(scanner, 'KB/BIN-24/2');
    await film.click(button(area, 'Open card'));
    await film.click(button(area, 'Request refill · 40 EA'));
    await film.show(area.getByRole('heading', { name: 'Requested', exact: true }));
    await film.click(button(area, 'Back'));
    await film.fill(scanner, 'KB/BIN-24/2');
    await film.click(button(area, 'Open card'));
    await film.show(area.getByText('BIN-24/2/1', { exact: true }));
    await film.click(button(area, 'Mark reordered'));
    await area.getByRole('heading', { name: 'Reordered', exact: true }).waitFor();
    await expect(area.getByLabel('Amount placed now (EA)', { exact: true })).toHaveValue('');
    await film.click(button(area, 'Confirm bin refilled'));
    await film.show(area.getByRole('heading', { name: 'Refilled', exact: true }));
    await expect(area.getByText('Sam Penn', { exact: true })).toHaveCount(3);
  },
  async 'overview-procedures'(film, page) {
    await registerLeanFixture(page);
    await home(page);
    await film.click(nav(page, 'Procedures'));
    const area = page.locator('.lean-area');
    await film.click(button(area, 'Verify clip spacing'));
    await film.show(area.getByRole('combobox', { name: 'Language' }));
    await film.click(button(area, 'All steps'));
    await film.show(area.getByRole('heading', { name: 'Measure the spacing' }));
    await film.click(button(area, 'Print preview'));
    await film.show(button(area, 'Print or save PDF'));
  },
  async 'setup-procedures'(film, page) {
    await registerLeanFixture(page);
    await home(page);
    await film.click(nav(page, 'Procedures'));
    const area = page.locator('.lean-area');
    await button(area, 'Verify clip spacing').waitFor();
    await film.click(button(area, 'New procedure'));
    await area.getByLabel('Procedure ID', { exact: true }).fill(practiceSop.procedure_id);
    await area.getByLabel('Title', { exact: true }).fill(practiceSop.title);
    await area.getByLabel('Station', { exact: true }).fill(practiceSop.station);
    await expect(area.getByLabel('Source language code')).toHaveValue(practiceSop.language);
    await film.show(area.locator('section.lean-panel').filter({ hasText: 'Instruction and use' }));
    const step = area.getByRole('region', { name: 'Step 1', exact: true });
    await step.getByLabel('Step title').fill(practiceSop.step.title);
    await step.getByLabel('Warning (optional)').fill(practiceSop.step.warning);
    await step.getByLabel('Instruction', { exact: true }).fill(practiceSop.step.instruction);
    await film.fill(step.getByLabel('Expected result'), practiceSop.step.expected);
    await attachPracticeDiagram(step.getByLabel('Photo', { exact: true }));
    await step.getByLabel('Image description').fill(practiceSop.alt);
    await film.show(step.locator('.lean-photo-field'));
    const check = step.getByRole('combobox', { name: 'Required check' });
    await check.selectOption('pass');
    await film.show(check);
    await area.getByLabel('What changed?').fill(practiceSop.revision_note);
    await expect(area.getByLabel('Required supervisor reviews')).toHaveValue('1');
    await film.show(
      area.locator('section.lean-panel').filter({ hasText: 'Revision and approval' }),
    );
    await film.click(button(area, 'Save draft'));
    await area.getByText('Draft revision 1 saved. Review before approval.').waitFor();
    await expect(area.getByText(/^Private draft revision\./)).toBeVisible();
    await film.show(area.getByRole('img', { name: practiceSop.alt, exact: true }));
    await film.click(
      area.getByRole('checkbox', { name: /I reviewed the English instruction for revision 1/ }),
    );
    await area.getByLabel('Review note').fill('Photo and pass criterion checked at Bay 4.');
    await film.click(button(area, 'Approve revision'));
    await area.getByRole('heading', { name: 'Record work · Revision 1' }).waitFor();
    await film.show(area.getByText('Approved revision 1 is now current.', { exact: true }));
    await expect(area.getByText('Signed by · Robin Lane', { exact: true })).toBeVisible();
  },
  async 'use-procedures'(film, page) {
    await registerLeanFixture(page);
    await home(page);
    await film.click(nav(page, 'Procedures'));
    const area = page.locator('.lean-area');
    await film.fill(area.getByLabel('Scan station code or enter procedure ID'), 'SOP/INS-10');
    await film.click(button(area, 'Open procedure'));
    await film.fill(area.getByLabel('Job', { exact: true }), 'J55');
    await film.click(button(area, 'Next step'));
    await film.fill(area.getByLabel('Step 2 result (mm)'), '14.2');
    await film.fill(
      area.getByLabel('Explain the failed check'),
      '14.2 mm. Clip set aside for review.',
    );
    await film.click(area.getByRole('checkbox', { name: /I performed these steps/ }));
    await film.click(button(area, 'Record checks and hold'));
    await film.show(area.getByText(/^Hold on this operation\./));
    await film.click(button(area, 'Activity and holds'));
    await film.show(area.getByText(/^Open hold ·/));
    await expect(area.getByText('Casey Stone', { exact: true })).toBeVisible();
  },
  async 'overview-skills'(film, page) {
    await registerLeanFixture(page);
    await home(page);
    await film.click(nav(page, 'Skills'));
    const area = page.locator('.lean-area');
    await film.show(area.getByRole('table', { name: 'Skills by employee and station' }));
    await film.click(area.getByRole('button', { name: /Re-verify/ }));
    await film.show(area.getByText(/Current revision 3 · Last assessment on revision 2/));
    await film.show(area.getByText('Observed on fixture A.', { exact: true }));
    await expect(area.getByText('Morgan Park', { exact: true })).toHaveCount(2);
    await film.show(button(area, 'Review instruction'));
  },
  async 'setup-skills'(film, page) {
    await registerLeanFixture(page);
    await home(page);
    await film.click(nav(page, 'Skills'));
    const area = page.locator('.lean-area');
    await film.click(button(area, 'Set target'));
    await film.fill(area.getByLabel('Employee ID', { exact: true }), 'E-19');
    await film.fill(area.getByLabel('Employee name', { exact: true }), 'Practice Operator');
    await film.fill(area.getByLabel('Station', { exact: true }), 'Bay 4');
    await film.fill(area.getByLabel('Shift', { exact: true }), 'Day');
    await film.fill(area.getByLabel('Skill ID', { exact: true }), 'GAUGE');
    await film.fill(area.getByLabel('Skill name', { exact: true }), 'Inspection');
    await film.show(area.getByRole('combobox', { name: 'Target level' }));
    await film.fill(area.getByLabel('Approved SOP ID (optional)'), 'INS-10');
    await film.click(button(area, 'Save target'));
    await film.show(area.getByRole('button', { name: /Not assessed/ }));
  },
  async 'use-skills'(film, page) {
    await registerLeanFixture(page);
    await home(page);
    await film.click(nav(page, 'Skills'));
    const area = page.locator('.lean-area');
    await film.click(area.getByRole('button', { name: /Re-verify/ }));
    await film.show(area.getByRole('combobox', { name: 'Assessed level' }));
    await film.fill(
      area.getByRole('textbox', { name: 'Training evidence', exact: true }),
      'Checked spacing independently on fixture B.',
    );
    await film.click(area.getByRole('checkbox', { name: /I verified this evidence/ }));
    await film.click(button(area, 'Record assessment'));
    await film.show(area.getByText('1 of 1 targets met on this page', { exact: true }));
    await film.click(area.getByRole('button', { name: /Meets target/ }));
    await film.show(area.getByText('Observed on fixture A.', { exact: true }));
  },
};
