import type { supplyCaptions } from '../../src/service/guides/supplyTutorials';
import { expect } from '@playwright/test';
import { button, home, nav, type GuideStories } from './guideMovie';
import { recordedOrder } from '../fixtures/receiverEvidence';
import { mockPurchaseOrders } from './purchaseOrderCases';
import { issued as splitExample } from './splitPromiseCases';
import { dateLockExample } from './purchasingDeliveryCases';
import { openQuoteExample } from './guideBuyer';

export const supplyStories: GuideStories<typeof supplyCaptions> = {
  async 'delivery-risk'(film, page) {
    await dateLockExample(page);
    await film.click(button(page, 'Delivery risks (1)'));
    const risks = page.getByRole('dialog', { name: 'Delivery risks' });
    await film.click(risks.getByRole('button', { name: 'Why this quantity for SEAL?' }));
    const dialog = page.getByRole('dialog', { name: 'Why this quantity?' });
    await expect(dialog).toContainText('No shortage');
    const dates = dialog.getByRole('table', { name: 'Delivery by demand' });
    await film.show(dates.getByRole('row', { name: /SO 101/ }));
    const late = dates.getByRole('row', { name: /SO 102/ });
    await expect(late).toContainText('PO 000202 · line 004');
    await film.show(late);
    await film.show(dates.getByRole('row', { name: /SO 103/ }));
    const line = dialog
      .getByRole('table', { name: 'Stock and purchase orders' })
      .getByRole('row', { name: /PO 000202 · line 004/ });
    await expect(line).toContainText('Eligible');
    await film.show(line);
  },
  async 'split-promise'(film, page) {
    const initialOrder = splitExample();
    const service = await mockPurchaseOrders(page, { initialOrder, supportsSplitPromises: true });
    await home(page);
    await nav(page, 'Purchase orders').click();
    await film.click(button(page, 'Record supplier confirmation'));
    const dialog = page.getByRole('dialog', { name: 'Supplier confirmation · PO 002071' });
    await film.fill(dialog.getByLabel('Supplier confirmation reference'), 'AC-10');
    await dialog.getByLabel('Acknowledged on').fill('2026-12-09');
    await film.fill(dialog.getByLabel('Promised delivery'), '2027-01-05');
    await film.click(button(dialog, 'Split delivery for 000071'));
    await expect(dialog.getByLabel('Delivery date 1 for 000071')).toHaveValue('2027-01-05');
    await film.fill(dialog.getByLabel('Stock quantity 1 for 000071'), '6');
    await dialog.getByLabel('Delivery date 2 for 000071').fill('2027-01-08');
    await film.fill(dialog.getByLabel('Stock quantity 2 for 000071'), '4');
    const summary = dialog.getByRole('status');
    await expect(summary).toContainText('10 of 10 EA scheduled · 4 EA late');
    await film.show(summary);
    await film.click(button(dialog, 'Save confirmation'));
    await expect(dialog).toBeHidden();
    expect(service.actions.at(-1)?.action).toBe('acknowledge');
    await film.show(page.getByRole('region', { name: 'Split delivery for 000071' }));
  },
  async 'order-filters'(film, page) {
    const initialOrder = recordedOrder();
    initialOrder.freight_summary = {
      approved: '12.00',
      assigned: '12.00',
      extra: '0.00',
      remaining: '0.00',
    };
    const service = await mockPurchaseOrders(page, { initialOrder });
    await home(page);
    await nav(page, 'Purchase orders').click();
    const heading = page.getByRole('heading', { name: 'PO 002071' });
    await expect(heading).toBeVisible();
    const search = page.getByRole('searchbox', { name: 'Find purchase orders' });
    await film.fill(search, '000071');
    await film.click(page.getByLabel('Awaiting supplier confirmation'));
    const freight = page.getByLabel('Freight to review');
    await film.click(freight);
    await film.show(page.getByRole('heading', { name: 'No matching orders' }));
    await film.click(freight);
    await expect(heading).toBeVisible();
    await freight.check();
    await expect(page.getByRole('heading', { name: 'No matching orders' })).toBeVisible();
    await film.click(button(page, 'Clear filters'));
    await expect(search).toHaveValue('');
    await expect(heading).toBeVisible();
    expect(service.actions).toHaveLength(0);
  },
  async 'po-precision'(film, page) {
    await openQuoteExample(page);
    await button(page, 'Create draft PO for North Supply').click();
    const packs = page.getByLabel('Order quantity for COMP');
    const feet = page.getByLabel('Order quantity for TUBE');
    const submit = button(page, 'Submit for approval');
    await film.fill(packs, '2000000');
    await film.show(page.getByText(/COMP.*Stock quantity.*10 million/i));
    await film.fill(packs, '2');
    await film.fill(feet, '1.0001');
    await expect(submit).toBeDisabled();
    await film.click(button(page, 'Save draft'));
    await film.show(page.getByText(/TUBE.*Purchase quantity.*three decimal/i));
    await film.fill(feet, '1.001');
    await expect(submit).toBeEnabled();
    await film.show(submit);
  },
  async 'po-blanket'(film, page) {
    await openQuoteExample(page);
    await button(page, 'Create draft PO for North Supply').click();
    await film.click(page.getByRole('checkbox', { name: 'Blanket agreement' }));
    await film.fill(page.getByLabel('Order quantity for COMP'), '10');
    await page.getByLabel('Payment terms').fill('Net 30');
    await page.getByLabel('Ship to').fill('Main building');
    await film.fill(page.getByLabel('Release through', { exact: true }), '2027-12-31');
    await film.fill(page.getByLabel('Contract reference', { exact: true }), 'B-740');
    await film.click(button(page, 'Submit for approval'));
    await expect(page.getByRole('button', { name: /issue to pc\/MRP/ })).toHaveCount(0);
    await film.click(button(page, 'Approve agreement'));
    await expect(page.getByRole('heading', { name: 'Agreement B-740' })).toBeVisible();
    await film.click(button(page, 'New release'));
    const dialog = page.getByRole('dialog', { name: 'Release from B-740' });
    await film.fill(dialog.getByLabel('Requested delivery'), '2027-02-08');
    await film.fill(dialog.getByLabel('Release quantity for COMP'), '3');
    await expect(dialog).toContainText('15 EA');
    await film.click(button(dialog, 'Create release draft'));
    await expect(page.getByRole('heading', { name: 'Draft 45' })).toBeVisible();
  },
  async replacements(film, page) {
    const initialOrder = recordedOrder();
    const debit = initialOrder.receipts.find((item) => item.debit_number)!;
    delete debit.replacement_order_id;
    debit.credit = { resolution: 'replacement_agreement', reference: 'NCR-9' };
    debit.replacement_open_quantity = '2';
    const service = await mockPurchaseOrders(page, {
      initialOrder,
      replacementMatches: () => ({
        debit_number: '000984',
        limited: false,
        deliveries: [
          {
            po_number: '002081',
            receiver_number: '000123',
            packing_slip: 'RET-27',
            stock_quantity: '1',
            received_date: '2026-12-14',
          },
        ],
      }),
    });
    await home(page);
    await nav(page, 'Purchase orders').click();
    await film.click(
      button(page.getByRole('navigation', { name: 'Purchase order views' }), 'Replacements'),
    );
    const row = page
      .getByRole('complementary', { name: 'Purchase order list' })
      .getByRole('button', { name: /002071/ });
    await expect(row).toContainText('2 EA still due');
    await film.click(row);
    const review = page.getByRole('region', { name: 'Receipt review 000071' });
    await expect(review).toContainText('No delivery linked');
    await film.click(button(page, 'Link delivery'));
    const dialog = page.getByRole('dialog', { name: 'Link replacement delivery' });
    const choices = dialog.getByRole('combobox', { name: 'Matching deliveries' });
    await choices.selectOption('002081-000123');
    await film.show(choices);
    await expect(dialog.getByLabel('Replacement PO')).toHaveValue('002081');
    await expect(dialog.getByLabel('Receiver number')).toHaveValue('000123');
    await film.show(dialog.getByLabel('Packing slip'));
    await film.show(button(dialog, 'Link verified delivery'));
    expect(service.actions).toHaveLength(0);
  },
};
