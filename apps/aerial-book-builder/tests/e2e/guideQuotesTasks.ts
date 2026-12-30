import { expect } from '@playwright/test';
import type { quotesTasksCaptions } from '../../src/service/guides/quotesTasks';
import { button, home, nav, type GuideStories } from './guideMovie';
import { competingExample, followUpExample } from './guideQuotesFixtures';
import { openPlan, planningRows } from './purchasingMrpCases';
import { mockQuoteService } from './supplierQuoteCases';
import { catalog, loadCatalog } from './supplierTermsFixture';

export const quotesTasksStories: GuideStories<typeof quotesTasksCaptions> = {
  async 'quotes-task-revision'(film, page) {
    const quote = await mockQuoteService(page);
    const [row] = planningRows(1);
    const { partno } = row;
    const table = await openPlan(page, [row]);
    await loadCatalog(page, catalog(partno));
    await button(table, 'Suppliers for ' + partno).click();
    const terms = page.getByRole('dialog', { name: 'Supplier terms' });
    await terms.getByLabel('Supplier for this part').selectOption('V3');
    await button(terms, 'Request quote').click();
    await page.getByLabel('Listed suppliers').selectOption('V1');
    await expect(page.getByLabel('Requested quantity for ' + partno)).toHaveValue('7');
    await film.click(
      page.getByText('Response date, specifications and build needs', { exact: true }),
    );
    await film.fill(page.getByLabel('Response due'), '2027-01-08');
    await film.fill(page.getByLabel('Follow-up owner'), 'Buying desk');
    await film.fill(page.getByLabel('Document number for ' + partno), 'BR-01');
    await film.fill(page.getByLabel('Approved revision for ' + partno), 'C');
    await film.click(button(page, 'Add build date for ' + partno));
    await film.fill(page.getByLabel('Need by for ' + partno + ', build 1'), '2027-01-12');
    await film.fill(page.getByLabel('Stock needed for ' + partno + ', build 1'), '4');
    const save = button(page, 'Save quote request');
    await expect(save).toBeDisabled();
    await film.click(
      page.getByRole('checkbox', {
        name: /I reviewed this reference for Third Supply, First Supply/,
      }),
    );
    const preview = page.getByRole('region', { name: 'Quote request preview' });
    await expect(preview).toContainText('BR-01 · Rev C');
    await film.show(preview);
    await film.click(save);
    await expect(page.getByRole('heading', { name: 'RFQ 103' })).toBeVisible();
    expect(quote.request()?.lines[0].reviewed_for).toEqual(['V3', 'V1']);
    await film.click(button(page, 'Record reply for Third Supply, ' + partno));
    await film.fill(page.getByLabel('Quoted price'), '12');
    await film.fill(page.getByLabel('Quoted document for ' + partno), 'BR-01');
    await film.fill(page.getByLabel('Quoted revision for ' + partno), 'B');
    await film.click(button(page, 'Save reply'));
    await film.show(page.getByText('Check specification · award blocked', { exact: true }));
    await expect(page.getByRole('checkbox', { name: /Choose .* from Third Supply/ })).toHaveCount(
      0,
    );
  },

  async 'quotes-task-follow-up'(film, page) {
    const quote = await followUpExample(page);
    await home(page);
    await nav(page, 'Supplier Quotes').click();
    await film.click(page.getByRole('button', { name: /RFQ 22/ }));
    const follow = page.getByRole('region', { name: 'Supplier follow-up' });
    await expect(follow).toContainText('3 suppliers to follow up');
    await expect(follow).toContainText('Follow up on PIN');
    await expect(follow).toContainText('Overdue');
    await film.show(follow);
    await film.click(button(page, 'Reply history for Third Supply, 007'));
    const decline = page.getByRole('dialog', { name: 'Third Supply · 007 · RFQ 22' });
    await expect(decline.getByText('No response recorded.')).toBeVisible();
    await film.click(button(decline, 'Supplier declined'));
    await film.click(
      decline.getByRole('checkbox', { name: 'The supplier declined every part on this request' }),
    );
    await film.fill(
      decline.getByLabel('Evidence of supplier decline'),
      '12 Dec · Supplier declined both lines by phone',
    );
    await film.click(button(decline, 'Save decline'));
    await expect(follow).toContainText('2 suppliers to follow up');
    await expect(follow.getByRole('listitem').filter({ hasText: 'Third Supply' })).toContainText(
      '2 declined',
    );
    await expect(follow.getByRole('listitem').filter({ hasText: 'Second Supply' })).toContainText(
      'Awaiting reply',
    );
    await film.show(follow);
    await film.click(button(page, 'Reply history for First Supply, 007'));
    const log = page.getByRole('dialog', { name: 'First Supply · 007 · RFQ 22' });
    const history = log.getByRole('region', { name: 'Reply history' });
    await expect(history).toContainText('Recorded by Buying desk');
    await film.show(history);
    await film.click(button(log, 'Buyer counteroffer'));
    await film.fill(log.getByLabel('Proposed price'), '11');
    await film.fill(
      log.getByLabel('Counteroffer record'),
      '15 Dec · Asked for $11 per bracket by phone',
    );
    await film.click(button(log, 'Save counteroffer'));
    const bracket = page.getByRole('table', { name: 'Supplier replies for 007' });
    const first = bracket.getByRole('row').filter({ hasText: 'First Supply' });
    await expect(first).toContainText('Buyer proposed 11 USD');
    await expect(first).toContainText('12 USD');
    await film.show(first);
    expect(quote.request()?.replies[0].price).toBe('12');
    await film.click(button(page, 'Reply history for First Supply, 007'));
    await expect(history).toContainText('Buyer counteroffer on reply 1');
    await expect(history).toContainText('11.00 USD per unit');
    await expect(history).toContainText('12.00 USD per unit');
    await expect(history).toContainText('Asked for $11 per bracket by phone');
    await film.show(history);
  },

  async 'quotes-task-split'(film, page) {
    const { writes } = await competingExample(page, 'allocate');
    await home(page);
    await nav(page, 'Supplier Quotes').click();
    await film.click(page.getByRole('button', { name: /RFQ 24/ }));
    const bracket = page.getByRole('table', { name: 'Supplier replies for 007' });
    await film.click(button(bracket, 'Open RFQ 23 for 007'));
    await expect(page.getByRole('heading', { name: 'RFQ 23', exact: true })).toBeVisible();
    await expect(button(bracket, 'Open RFQ 24 for 007')).toBeVisible();
    await film.show(button(page, 'Related orders'));
    const first = bracket.getByRole('row').filter({ hasText: 'First Supply' });
    const second = bracket.getByRole('row').filter({ hasText: 'Second Supply' });
    await film.show(first.getByText('100.00 USD delivered', { exact: true }));
    await film.click(first.getByText('By need date', { exact: true }));
    await film.show(first.getByText('4 EA by 2027-01-12 · At risk', { exact: true }));
    await expect(first).toContainText('6 EA by 2027-01-20 · On time');
    await film.show(second.getByText('0 EA at risk', { exact: true }));
    await film.click(button(page, 'Split award for 007'));
    const split = page.getByRole('dialog', { name: 'Split award · 007' });
    await film.fill(split.getByLabel('Stock allocated to First Supply'), '6');
    await film.fill(split.getByLabel('Shipment freight for First Supply'), '3');
    const create = button(split, 'Create two draft POs');
    await expect(create).toBeDisabled();
    await film.show(split.getByText(/4 EA uncovered/));
    await film.fill(split.getByLabel('Stock allocated to Second Supply'), '4');
    await film.fill(split.getByLabel('Shipment freight for Second Supply'), '5');
    await expect(split).toContainText('63.00 USD');
    await expect(split).toContainText('53.00 USD');
    await film.show(split.getByText(/Full quantity allocated/));
    await film.click(create);
    await expect(button(split, 'Open draft 202 · First Supply')).toBeVisible();
    await expect(button(split, 'Open draft 201 · Second Supply')).toBeVisible();
    await film.show(split.getByText('Both drafts saved', { exact: true }));
    expect(writes).toHaveLength(1);
  },

  async 'quotes-task-refresh'(film, page) {
    const { issued, draft, writes } = await competingExample(page, 'revise');
    const original = structuredClone(issued);
    await home(page);
    await nav(page, 'Supplier Quotes').click();
    await page.getByRole('button', { name: /RFQ 24/ }).click();
    await film.click(button(page, 'Edit reply for Second Supply, 007'));
    await film.fill(page.getByLabel('Quoted price'), '10');
    await film.fill(page.getByLabel('Supplier quote reference'), 'B-02');
    await film.fill(page.getByLabel('Payment terms', { exact: true }), 'Net 15');
    await film.fill(page.getByLabel('Discount %'), '10');
    await film.fill(page.getByLabel('Tax %'), '5');
    await film.click(button(page, 'Save reply'));
    await expect(page.getByRole('table', { name: 'Supplier replies for 007' })).toContainText(
      'B-02',
    );
    await film.click(button(page, 'Related orders'));
    const other = page.getByRole('button', { name: /PO 002071.*First Supply/ });
    await expect(other).toContainText('6 allocated');
    await film.show(other);
    const four = page.getByRole('button', { name: /Draft 201.*Second Supply/ });
    await expect(four).toContainText('4 allocated');
    await film.click(four);
    await film.click(button(page, 'Check latest reply'));
    const review = page.getByRole('dialog', { name: 'Review split award reply' });
    await expect(review).toContainText('Net 30');
    await expect(review).toContainText('Net 15');
    await film.show(review.getByText('Delivered 42.80 USD', { exact: true }));
    await film.click(button(review, 'Use reply 2'));
    const quantity = page.getByLabel('Order quantity for 007');
    await expect(quantity).toHaveValue('4');
    await expect(quantity).not.toBeEditable();
    await film.show(quantity);
    const freight = page.getByLabel('Confirmed freight (USD)');
    await expect(freight).toHaveValue('5');
    await film.show(freight);
    expect(writes).toHaveLength(0);
    await film.click(button(page, 'Save draft'));
    await film.show(page.getByText('RFQ 24 · Reply 2', { exact: true }));
    await expect(other).toContainText('6 allocated');
    expect(writes).toHaveLength(1);
    expect(issued).toEqual(original);
    expect(draft.document.delivered_total).toBe('42.8');
  },
};
