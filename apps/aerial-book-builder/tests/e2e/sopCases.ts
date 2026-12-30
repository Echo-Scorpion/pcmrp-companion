import { test, expect, type Page, type Locator } from '@playwright/test';
import { button, home, nav } from './guideMovie';
import { pilotFor } from './pilotFixture';
import { attachPracticeDiagram, practiceSop, registerLeanFixture } from './leanGuideFixture';
import { renderedPages } from './purchasingMrpCases';

async function open(page: Page) {
  await pilotFor(page, ['procedures']);
  await registerLeanFixture(page);
  await home(page);
  await nav(page, 'Procedures').click();
  return page.locator('.lean-area');
}

async function fits(area: Locator) {
  await expect
    .poll(() => area.evaluate((node) => node.scrollWidth - node.clientWidth))
    .toBeLessThanOrEqual(1);
}

test('SOP · keyboard editing, one-photo approval and bilingual batch paper @unattended', async ({
  page,
}) => {
  const area = await open(page);
  await button(area, 'Use light colors in Procedures').click();
  await expect(area.locator('[data-sop-colors]')).toHaveCSS('color-scheme', 'light');
  await button(area, 'Pictures').click();
  await expect(button(area, 'Verify clip spacing')).toBeVisible();
  await button(area, 'List').click();
  await button(area, 'New procedure').click();
  await area.getByLabel('Procedure ID', { exact: true }).fill(practiceSop.procedure_id);
  await area.getByLabel('Title', { exact: true }).fill(practiceSop.title);
  await area.getByLabel('Station', { exact: true }).fill(practiceSop.station);
  const step = area.getByRole('region', { name: 'Step 1', exact: true });
  await step.getByLabel('Step title').fill(practiceSop.step.title);
  await step.getByLabel('Warning (optional)').fill(practiceSop.step.warning);
  await step.getByLabel('Instruction', { exact: true }).fill(practiceSop.step.instruction);
  await step.getByLabel('Expected result').fill(practiceSop.step.expected);
  await attachPracticeDiagram(step.getByLabel('Photo', { exact: true }));
  await step.getByLabel('Image description').fill(practiceSop.alt);
  await step.getByLabel('Required check').selectOption('pass');
  await button(step, 'Key points').click();
  await step.getByPlaceholder('Keep the blue mark in view.').fill('Use the blue mark.');
  await step.getByLabel('Time per step (seconds)').fill('20');
  await button(area, 'Copy step').click();
  const second = area.getByRole('region', { name: 'Step 2', exact: true });
  await second.getByLabel('Step title').fill('Recheck the edge');
  const outline = area.getByRole('navigation', { name: 'Step order' });
  await outline.getByRole('button', { name: /Recheck the edge/ }).press('Alt+ArrowUp');
  await expect(step.getByLabel('Step title')).toHaveValue('Recheck the edge');
  await outline.getByRole('button', { name: /Recheck the edge/ }).press('Alt+ArrowDown');
  await button(second, 'Remove step').click();
  await button(second, 'Remove step and translations').click();
  await expect(step.getByLabel('Step title')).toHaveValue(practiceSop.step.title);
  await area.getByLabel('What changed?').fill(practiceSop.revision_note);
  await button(area, 'Save draft').click();
  await expect(area.getByText(/^Private draft revision\./)).toBeVisible();
  await expect(area.getByRole('img', { name: practiceSop.alt, exact: true })).toBeVisible();
  await button(area, 'Enlarge ' + practiceSop.alt).click();
  await expect(page.getByRole('dialog', { name: practiceSop.alt })).toBeVisible();
  await page.keyboard.press('Escape');
  await area.getByRole('checkbox', { name: /I reviewed the English instruction/ }).check();
  await area.getByLabel('Review note').fill('Checked the edge and photo.');
  await button(area, 'Approve revision').click();
  await expect(area.getByText('Approved revision 1 is now current.')).toBeVisible();
  await expect(area.getByText('Signed by · Robin Lane', { exact: true })).toBeVisible();
  await expect(area.getByText(/^Signed · Robin Lane · /)).toHaveCount(1);
  await button(area, 'Back').click();
  await button(area, 'Print several').click();
  await area.getByLabel('Select ' + practiceSop.title).check();
  await area.getByLabel('Select Verify clip spacing').check();
  await button(area, 'Preview selected').click();
  await area.getByLabel('Copies to print').selectOption('all');
  await area.getByText('Page setup', { exact: true }).click();
  await area.getByLabel('Letter paper').selectOption('landscape');
  await area.getByLabel('Steps per page').selectOption('1');
  await area.getByLabel('Watermark').fill('Training only');
  await area.getByLabel('Add cover sheet').check();
  await page.evaluate(() => {
    window.print = () => {
      const sheets = document.querySelector('body > .lean-paper');
      if (!sheets) throw new Error('Missing approved print document');
      const copy = sheets.cloneNode(true) as HTMLElement;
      copy.id = 'sop-copy';
      document.body.append(copy);
    };
  });
  await button(area, 'Print or save PDF').click();
  const print = page.locator('body > #sop-copy');
  await expect(print.locator('.sop-sheet')).toHaveCount(3);
  await expect(print.locator('.sop-sheet[lang="es"]')).toHaveCount(1);
  const pdf = await page.pdf({ preferCSSPageSize: true, format: 'Letter' });
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const pdfTask = getDocument({ data: Uint8Array.from(pdf), useSystemFonts: true });
  try {
    const doc = await pdfTask.promise;
    const paper = (await doc.getPage(1)).getViewport({ scale: 1 });
    expect(paper.width).toBeGreaterThan(paper.height);
  } finally {
    await pdfTask.destroy();
  }
  const pages = await renderedPages(pdf);
  expect(pages.length).toBeGreaterThanOrEqual(8);
  expect(pages.every((text) => text.includes('Training only') && text.includes('INS-'))).toBe(true);
  expect(pages.join(' ')).toContain('Use the blue mark.');
  expect(pages.join(' ')).toContain('12 a 14 mm');
});

test('SOP · narrow top menu, failed measurement, activity workbook and access loss @unattended', async ({
  page,
}) => {
  await page.clock.install();
  await pilotFor(page, ['procedures']);
  await registerLeanFixture(page);
  await page.addInitScript(() => {
    window.__personalSettings = { default_menu: 'top', menu_revision: '1' };
  });
  await page.setViewportSize({ width: 800, height: 600 });
  await page.goto('/');
  await nav(page, 'Production').click();
  await nav(page, 'Procedures').click();
  const area = page.locator('.lean-area');
  const scan = area.getByLabel('Scan station code or enter procedure ID');
  await scan.fill('SOP/INS-10');
  await scan.press('Enter');
  await area.getByLabel('Job', { exact: true }).fill('J55');
  await button(area, 'Next step').click();
  await area.getByLabel('Step 2 result (mm)').fill('14.2');
  await area.getByLabel('Explain the failed check').fill('Set the part aside.');
  await area.getByRole('checkbox', { name: /I performed these steps/ }).check();
  await fits(area);
  await button(area, 'Record checks and hold').click();
  await expect(area.getByText(/^Hold on this operation\./)).toBeVisible();
  await expect(area.getByLabel('Step 2 result (mm)')).toBeDisabled();
  await button(area, 'Activity and holds').click();
  await expect(area.getByText(/^Open hold ·/)).toBeVisible();
  await area.getByText('Recorded results (1)').click();
  await expect(area.getByText(/14.2 mm/)).toBeVisible();
  await button(area, 'Export Excel').click();
  await expect(area.getByText('Excel workbook saved.')).toBeVisible();
  const workbook = await page.evaluate(
    () => window.__inventoryRequests.find((r) => r.method === 'service.export-excel')?.params,
  );
  expect(workbook).toMatchObject({
    sheets: [{ name: 'Activity' }, { name: 'Checks' }, { name: 'Selection' }],
  });
  expect(JSON.stringify(workbook)).toContain('14.2');
  await page.setViewportSize({ width: 540, height: 480 });
  await fits(area);
  await page.evaluate(() => {
    window.__pilotSettings!.settings = [];
    window.__pilotSettings!.revision = '2';
  });
  await page.clock.fastForward(31_000);
  await expect(area).toHaveCount(0);
  await expect(page.getByText('Set the part aside.')).toHaveCount(0);
});
