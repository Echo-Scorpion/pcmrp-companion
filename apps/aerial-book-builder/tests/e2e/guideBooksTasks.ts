import { expect, type Page } from '@playwright/test';
import type { booksTasksCaptions } from '../../src/service/guides/booksTasks';
import { openRetainedBook } from './bookChecklistCases';
import { withBookEvidence } from './bookReviewCases';
import { button, home, nav, type GuideStories } from './guideMovie';

// Keep the missing reference sheet separate from the drawing that changes in packet 1.
async function bookScenario(page: Page, showIssues = false) {
  await withBookEvidence(page);
  await page.addInitScript((issues) => {
    window.__bookMissingDrawings = ['REFERENCE-SHEET'];
    window.__bookChecks = (scope, numbers) => {
      if (scope !== 'sales' || numbers.join() !== 'SO1') return [];
      const ready = {
        sales_order: 'SO1',
        need_by: '2026-10-20',
        status: 'assembly' as const,
        missing_parts: [],
        missing_count: 0,
        short_parts: [],
        shortage_count: 0,
      };
      const selected = ['UTLN-TEST', 'UVI-TEST'].map((part_number) => ({ ...ready, part_number }));
      if (!issues) return selected;
      return [
        { ...selected[0], short_parts: ['COMP'], shortage_count: 1 },
        selected[1],
        {
          ...ready,
          part_number: 'UTLN-HELD',
          status: 'part',
          need_by: null,
          shortage_count: null,
        },
      ];
    };
  }, showIssues);
}

async function startBook(page: Page, showIssues = false) {
  await bookScenario(page, showIssues);
  await home(page);
  await nav(page, 'Book Builder').click();
  return page.getByRole('checkbox', { name: 'Select Sales Order SO1', exact: true });
}

export const booksTasksStories: GuideStories<typeof booksTasksCaptions> = {
  async 'books-task-readiness'(film, page) {
    const order = await startBook(page, true);
    await film.click(order);
    const readiness = page.getByRole('region', { name: 'Unit readiness' });
    const toggle = readiness.getByRole('button', { name: /Unit readiness/ });
    await expect(toggle).toContainText('2 need attention');
    await film.click(toggle);
    await film.click(readiness.getByLabel('Needs attention only'));
    const units = readiness.getByRole('region', { name: 'Selected unit details' });
    await expect(units).not.toContainText('UVI-TEST');
    const short = units.locator('.book-check-line').filter({ hasText: 'UTLN-TEST' });
    const held = units.locator('.book-check-line').filter({ hasText: 'UTLN-HELD' });
    await expect(short).toContainText('Short in plan · COMP');
    await film.show(short);
    await expect(held).toContainText('Still a Part');
    await expect(held).toContainText('Availability unknown');
    await film.show(held);
    await film.click(toggle);
    await expect(order).toBeChecked();
    const review = page.getByRole('region', { name: 'Reviewed units' });
    const print = button(page, 'Print');
    await expect(print).toBeDisabled();
    await film.show(review.getByText(/Missing drawings.*REFERENCE-SHEET/));
    await film.click(review.getByLabel('I accept these warnings'));
    await expect(print).toBeEnabled();
    await expect(toggle).toContainText('2 need attention');
    await film.show(print);
  },

  async 'books-task-packet-choices'(film, page) {
    const order = await startBook(page);
    await order.check();
    const force = page.getByRole('checkbox', { name: 'Force WO for ASSY-FRAME', exact: true });
    await force.check();
    const check = button(page, 'Check sections');
    await check.click();
    const sections = page.getByRole('region', { name: 'Section check' });
    const unit = sections.locator('summary').filter({ hasText: 'UTLN-TEST' });
    await expect(unit).toContainText('Matches');
    await unit.click();
    await film.click(button(sections, 'Use as my usual set'));
    await expect(sections).toContainText('My usual set for UTLN');
    await film.click(button(page, 'Book options'));
    const shipout = page.getByRole('checkbox', { name: 'Shipout', exact: true });
    await expect(shipout).toBeChecked();
    await film.click(shipout);
    await film.click(check);
    await expect(unit).toContainText('Missing Shipout');
    await film.click(unit);
    await expect(sections).toContainText('My usual set for UTLN');
    await film.show(sections.locator('.book-unit-choices').filter({ visible: true }));
    await film.fill(
      sections.getByLabel('Exception for UTLN-TEST'),
      'The kit list is in the first binder.',
    );
    await film.click(button(sections, 'Save exception'));
    await expect(unit).toContainText('Exception saved');
    await film.show(unit);
    await expect(force).toBeChecked();
    await film.click(button(page, 'Force WO impact'));
    const paths = page.getByRole('region', { name: 'Forced packet paths' });
    const left = paths.locator('.book-check-line').filter({ hasText: 'LEFT [020]' });
    const right = paths.locator('.book-check-line').filter({ hasText: 'RIGHT [030]' });
    await expect(left).toContainText('Already needed');
    await expect(left).toContainText('Net need 2');
    await film.show(left);
    await expect(right).toContainText('Added by Force WO');
    await expect(right).toContainText('Net need 0');
    await film.show(right);
  },

  async 'books-task-checklist-draft'(film, page) {
    const order = await startBook(page);
    await order.check();
    await film.click(button(page, 'Checklist preview'));
    const panel = page.getByRole('region', { name: 'Checklist revisions' });
    const utln = panel.getByRole('group', { name: 'UTLN source' });
    const uvi = panel.getByRole('group', { name: 'UVI source' });
    await expect(utln.getByLabel('Assign draft to UTLN')).toBeChecked();
    await expect(utln).toContainText('Audit');
    await film.show(utln);
    await expect(uvi.getByLabel('Assign draft to UVI')).not.toBeChecked();
    await expect(uvi).toContainText('Retains UVI Checklist');
    await film.show(uvi);
    const revision = panel.getByLabel('Draft revision', { exact: true });
    await film.fill(revision, 'D1');
    await film.fill(
      panel.getByLabel('Proposed checks'),
      'Match the sample label.\nRecord the fixture ID.',
    );
    await film.click(button(panel, 'Full page'));
    const full = page.getByRole('dialog', { name: 'Full draft sample' });
    const sample = full.getByRole('article', { name: 'Draft checklist sample' });
    await expect(sample).toContainText('UTLN-TEST');
    await expect(sample).toContainText('Rev D1');
    await expect(sample).toContainText('Record the fixture ID.');
    await film.show(sample);
    await film.click(button(full, 'Close'));
    await film.click(button(panel, 'Save local revision'));
    await expect(revision).toHaveAttribute('readonly', '');
    await film.show(button(panel, 'Copy to new draft'));
  },

  async 'books-task-compare'(film, page) {
    await bookScenario(page);
    const list = await openRetainedBook(page, 'pdf', 'Scanned page', [1, 2, 1, 1]);
    await expect(list).toContainText('Pages 2–3');
    await film.click(button(list, 'Preview checklist for UTLN-TEST'));
    const preview = page.getByRole('dialog', { name: 'Production checklist preview' });
    const sheet = preview.getByRole('img');
    await expect(sheet).toHaveAccessibleName('Book, page 2 of 5');
    await film.show(preview.getByText('Checklist and any audit sheets on pages 2–3.'));
    await film.click(button(preview, 'Next page'));
    await expect(sheet).toHaveAccessibleName('Book, page 3 of 5');
    await film.show(button(preview, 'Return to checklist'));
    await film.click(button(preview, 'Close'));
    await film.click(button(page, 'Compare with current'));
    const changes = page.getByRole('region', { name: 'Book comparison' });
    await film.show(changes.getByText(/1 changed packet · 3 unchanged packets/));
    const rows = changes.getByRole('region', { name: 'Changed Book inputs' });
    await film.show(rows.locator('.book-inspect-diff').filter({ hasText: 'Drawing 1' }));
    const quantity = rows.locator('.book-inspect-diff').filter({ hasText: 'BUY-BOLT' });
    await expect(quantity).toContainText('2 required');
    await expect(quantity).toContainText('6 required');
    await film.show(quantity);
    const pdf = page.getByRole('region', { name: 'Generated Book PDF' });
    await film.show(button(pdf, 'Open PDF'));
    await film.click(button(changes, 'Open new review'));
    const warning = page.getByLabel('I accept these warnings');
    await expect(warning).not.toBeChecked();
    await expect(button(page, 'Print')).toBeDisabled();
    await film.show(warning);
  },
};
