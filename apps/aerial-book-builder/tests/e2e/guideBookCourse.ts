import { expect, type Page } from '@playwright/test';
import { prepareTrainingBook } from '../fixtures/courseBook';
import { button, home, nav, type GuideMovie, type GuideStory } from './guideMovie';

async function selectUnit(film: GuideMovie, page: Page) {
  film.chapter('Match the order to the aerial');
  await film.click(nav(page, 'Book Builder'));
  const scope = page.getByRole('combobox', { name: 'Select by', exact: true });
  await expect(scope).toHaveValue('sales');
  await film.show(scope);
  const search = page.getByRole('searchbox', { name: 'Find by order, customer or part' });
  await search.fill('SO1');
  const choice = page.locator('.order-choice').filter({ hasText: 'SO1' });
  await expect(page.locator('.order-choice')).toHaveCount(1);
  await film.show(search);
  const identity = choice.locator('.order-identity');
  await expect(identity).toContainText('2026-10-07');
  await film.show(identity);
  await film.click(choice.getByLabel('Line items for SO1'));
  await film.show(choice.getByRole('listitem').filter({ hasText: 'UTLN-TEST' }));
  await film.click(choice.getByRole('checkbox', { name: 'Select Sales Order SO1', exact: true }));
  const selected = page.getByLabel('Order or part numbers');
  await expect(selected).toHaveValue('SO1');
  await film.show(selected);
  const review = page.getByRole('region', { name: 'Reviewed units' });
  await film.show(review.getByRole('heading', { name: 'UTLN-TEST' }));
  await film.show(review.getByText(/Planning date 2026-10-08/));
}

async function checkShortages(film: GuideMovie, page: Page) {
  film.chapter('Find out why two parts are short');
  const readiness = page.getByRole('region', { name: 'Unit readiness' });
  const toggle = readiness.getByRole('button', { name: /Unit readiness/ });
  await expect(toggle).toContainText('1 needs attention');
  await film.click(toggle);
  await film.show(readiness.getByText(/Inventory for 2026-10-08/));
  const details = readiness.getByRole('region', { name: 'Selected unit details' });
  await expect(details).toContainText('Short in plan · ASSY-FRAME');
  await expect(details).toContainText('FAB-001');
  await film.show(details);
  await film.click(toggle);
  await film.click(button(page, 'Hide selection'));

  const parts = page.getByRole('region', { name: 'Book components' });
  const bill = parts.getByRole('table', { name: 'Book bill of materials' });
  await film.show(parts.getByText(/2 component rows.*2 short.*1 Work Order/));
  await film.click(button(parts, 'Collapse all'));
  const frame = bill.getByRole('row').filter({ hasText: 'Welded frame' });
  const brackets = bill.getByRole('row').filter({ hasText: 'Cut bracket' });
  await expect(brackets).toHaveCount(0);
  await expect(frame.locator('td.bom-number')).toHaveText(['2', '2', '1', '1']);
  await film.show(frame);
  await film.click(button(frame, 'View components of ASSY-FRAME'));
  await expect(brackets.locator('td.bom-number')).toHaveText(['2', '2', '1', '1']);
  await film.show(brackets);
  const force = frame.getByLabel('Force WO for ASSY-FRAME', { exact: true });
  await expect(force).not.toBeChecked();
  await film.show(force.locator('..'));
  await film.click(button(page, 'Force WO impact'));
  await film.show(page.getByText(/No forced Work Orders in this review/));
}

async function checkSections(film: GuideMovie, page: Page) {
  film.chapter('Catch a missing Shipout list');
  const options = button(page, 'Book options');
  const shipout = page.getByRole('checkbox', { name: 'Shipout', exact: true });
  const checklist = page.getByRole('checkbox', { name: 'Production checklist', exact: true });
  const check = button(page, 'Check sections');
  const sections = page.getByRole('region', { name: 'Section check' });
  const unit = sections.locator('summary').filter({ hasText: 'UTLN-TEST' });
  await film.click(options);
  await expect(checklist).toBeChecked();
  await film.show(checklist.locator('..'));
  await expect(shipout).toBeChecked();
  await film.click(shipout);
  await film.show(page.getByText('5 of 8 sections', { exact: true }));
  await film.click(options);
  await film.click(check);
  await expect(unit).toContainText('Missing Shipout');
  await film.click(sections.getByLabel('Departures only'));
  await film.click(unit);
  await film.show(sections.locator('.book-unit-choices'));
  await film.show(sections.getByLabel('Exception for UTLN-TEST'));
  await film.click(options);
  await expect(shipout).not.toBeChecked();
  await film.click(shipout);
  await expect(page.getByText('6 of 8 sections', { exact: true })).toBeVisible();
  await film.click(options);
  await film.click(check);
  await expect(unit).toContainText('Matches');
  await film.show(unit);
}

async function buildReviewCopy(film: GuideMovie, page: Page) {
  film.chapter('Build one review PDF and keep its job number');
  const build = button(page, 'Build PDF');
  const warning = page.getByLabel('I accept these warnings');
  const history = button(page, 'Book history');
  const current = page.getByRole('region', { name: 'Book history' }).locator('code');
  await film.show(page.getByText(/Missing drawings.*REFERENCE-SHEET/));
  await expect(build).toBeDisabled();
  await film.show(build);
  await film.click(warning);
  await expect(button(page, 'Print')).toBeEnabled();
  await film.show(button(page, 'Print'));
  await film.click(build);
  const pdf = page.getByRole('region', { name: 'Generated Book PDF' });
  await expect(pdf).toContainText('10 pages');
  await film.show(pdf);
  await film.click(history);
  await film.show(current);
  const id = await current.innerText();
  expect(id).toMatch(/^[0-9a-f]{32}$/);
  await film.click(history);
  return id;
}

async function inspectChecklist(film: GuideMovie, page: Page) {
  film.chapter('Check the checklist and the audit sheet');
  const list = page.getByRole('region', { name: 'Production checklists' });
  await expect(list).toContainText('Pages 4–5');
  await film.show(list.getByRole('listitem').filter({ hasText: 'UTLN-TEST' }));
  await film.click(button(list, 'Preview checklist for UTLN-TEST'));
  const preview = page.getByRole('dialog', { name: 'Production checklist preview' });
  const sheet = (number: number) =>
    preview.getByRole('img', { name: 'Book, page ' + number + ' of 10' });
  await expect(sheet(4)).toBeVisible();
  await film.show(preview.getByText('Checklist and any audit sheets on pages 4–5.'));
  const fit = preview.getByLabel('Zoom');
  await fit.selectOption('page');
  await expect(sheet(4)).toBeVisible();
  await film.show(fit);
  await film.show(sheet(4));
  await film.click(button(preview, 'Next page'));
  await film.show(sheet(5));
  const paper = preview.getByRole('region', { name: 'PDF pages' });
  await paper.focus();
  await film.show(paper);
  await paper.press('PageDown');
  await film.show(preview.getByText('Outside the selected checklist.'));
  await film.show(sheet(6));
  await film.click(button(preview, 'Return to checklist'));
  await expect(sheet(4)).toBeVisible();
  await film.click(button(preview, 'Close'));
}

async function recoverOriginal(film: GuideMovie, page: Page, id: string) {
  film.chapter('Check a drawing change and recover the original');
  await film.click(button(page, 'Compare with current'));
  const changes = page.getByRole('region', { name: 'Book comparison' });
  await film.show(changes.getByText(/1 drawing change.*0 quantity changes/));
  const row = changes
    .getByRole('region', { name: 'Changed Book inputs' })
    .locator('.book-inspect-diff')
    .filter({ hasText: 'ASSY-FRAME [010]' });
  await film.show(row);
  await film.click(row.locator('.book-digest summary').last());
  const preparation = changes.getByText(/New preparation/);
  await expect(preparation).not.toContainText(id);
  await film.show(preparation);
  await film.click(button(changes, 'Open new review'));
  const warning = page.getByLabel('I accept these warnings');
  await expect(warning).not.toBeChecked();
  await expect(button(page, 'Build PDF')).toBeDisabled();
  await film.show(warning.locator('..'));

  await film.click(button(page, 'Book history'));
  const history = page.getByRole('region', { name: 'Book history' });
  await film.fill(history.getByLabel('Reopen a Book job'), id);
  await film.click(button(history, 'Open job'));
  const pdf = page.getByRole('region', { name: 'Generated Book PDF' });
  await expect(pdf).toContainText('10 pages');
  await expect(history.locator('code')).toHaveText(id);
  await film.show(history.locator('code'));
  await film.click(button(pdf, 'Save PDF'));
  await film.show(page.getByText('Saved the Book PDF.', { exact: true }));

  const evidence = await page.evaluate(() => {
    const calls = window.__inventoryRequests;
    const saves = calls.filter(({ method }) => method === 'service.books.save');
    const original = window.__bookPreview!.originals[0].artifact;
    return {
      generated: calls
        .filter(({ params }) => params.path === '/books/generate')
        .map(({ params }) => params.commandId.replaceAll('-', '')),
      sheets: calls
        .filter(({ params }) => params.path === '/books/pdf-content')
        .map(({ params }) => JSON.parse(params.body).sha256),
      saved: saves.map(({ params }) => params),
      printing: calls.some(({ method }) => method === 'service.books.print.submit'),
      original,
    };
  });
  expect(evidence.generated).toEqual([id]);
  expect(evidence.sheets).toContain(evidence.original.sha256);
  expect(evidence.saved).toMatchObject([{ job_id: id, artifact: evidence.original }]);
  expect(evidence.printing).toBe(false);
}

export const filmBookCourse: GuideStory = async (film, page) => {
  await page.clock.setFixedTime(new Date('2026-10-08T17:00:00Z'));
  await prepareTrainingBook(page);
  await home(page);
  await page.evaluate(() => {
    window.__reportScenario.cancelSave = false;
    window.__inventoryScenario.orderLines = [
      {
        sales_order: 'SO1',
        customer: 'Demo Equipment',
        part_number: 'UTLN-TEST',
        description: 'Aerial with welded frame',
      },
      {
        sales_order: 'SO2',
        customer: 'Demo Equipment',
        part_number: 'UTLN-OTHER',
        description: 'Second aerial',
      },
    ];
  });
  await selectUnit(film, page);
  await checkShortages(film, page);
  await checkSections(film, page);
  const original = await buildReviewCopy(film, page);
  await inspectChecklist(film, page);
  await recoverOriginal(film, page, original);
};
