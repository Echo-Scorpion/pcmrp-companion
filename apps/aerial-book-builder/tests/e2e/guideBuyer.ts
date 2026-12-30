import type { buyerCaptions } from '../../src/service/guides/buyerCaptions';
import { expect, type Page } from '@playwright/test';
import { button, home, nav, type GuideStories } from './guideMovie';
import { mockPurchaseOrders } from './purchaseOrderCases';
import { mockQuoteService } from './supplierQuoteCases';
import { catalog, loadCatalog } from './supplierTermsFixture';
import { openPlan, planningRows } from './purchasingMrpCases';
import { recordedOrder } from '../fixtures/receiverEvidence';
import { issued as splitExample } from './splitPromiseCases';

export async function openQuoteExample(page: Page) {
  await mockPurchaseOrders(page);
  await home(page);
  await nav(page, 'Supplier Quotes').click();
  await page.getByRole('button', { name: /RFQ 103/ }).click();
  return page.getByRole('table', { name: 'Supplier replies for COMP' });
}

export const buyerStories: GuideStories<typeof buyerCaptions> = {
  async 'plan-list'(film, page) {
    const rows = planningRows(16);
    const table = await openPlan(page, rows);
    await film.show(page.getByRole('group', { name: 'Planning source' }));
    await film.click(button(page, 'PURCHASED'));
    await film.fill(page.getByRole('searchbox', { name: 'Search shortages' }), rows[0].partno);
    await film.click(table.getByRole('checkbox', { name: new RegExp('Select ' + rows[0].partno) }));
    await expect(button(page, 'Print')).toBeEnabled();
    await film.show(button(page, 'Print'));
  },
  async quote(film, page) {
    await mockQuoteService(page);
    const rows = planningRows(2).map((row, i) => ({ ...row, partno: 'FAB-00' + (i + 1) }));
    const table = await openPlan(page, rows);
    const { partno } = rows[1];
    await loadCatalog(page, catalog(partno));
    await film.click(button(table, 'Find ' + partno + ' in Inventory'));
    await film.click(button(page, 'Request quote for ' + partno));
    await film.fill(page.getByLabel('Requested quantity for ' + partno), '5');
    const supplier = page.getByLabel('Listed suppliers');
    await supplier.selectOption('V1');
    await film.show(page.getByRole('region', { name: 'Suppliers to ask' }));
    await expect(button(page, 'Save quote request')).toBeEnabled();
    await film.click(button(page, 'Save quote request'));
    await film.show(page.getByRole('heading', { name: 'RFQ 103' }));
  },
  async 'quote-cost'(film, page) {
    const table = await openQuoteExample(page);
    await film.show(table);
    await film.show(table.getByRole('row').filter({ hasText: 'North Supply' }));
    await film.show(table.getByRole('row').filter({ hasText: 'Central Tool' }));
    await film.show(page.getByRole('table', { name: 'Quoted totals by supplier and currency' }));
  },
  async 'po-charges'(film, page) {
    const table = await openQuoteExample(page);
    await film.click(table.getByRole('checkbox', { name: 'Choose COMP from North Supply' }));
    await film.click(button(page, 'Create draft PO for North Supply'));
    await film.show(page.getByLabel('Order quantity for COMP'));
    await film.fill(page.getByLabel(/Confirmed freight/), '8.00');
    await film.show(button(page, 'Save draft'));
  },
  async 'po-change'(film, page) {
    await mockPurchaseOrders(page, { initialOrder: splitExample() });
    await home(page);
    await nav(page, 'Purchase orders').click();
    await film.show(page.getByRole('heading', { name: 'PO 002071' }));
    await film.show(button(page, 'Repeat as draft'));
    await film.click(button(page, 'Revise order'));
    const dialog = page.getByRole('dialog', { name: 'Start revision' });
    await film.fill(dialog.getByLabel('Reason'), 'Supplier moved the first shipment to January 8.');
    await film.show(button(dialog, 'Start revision'));
  },
  async 'po-delivery'(film, page) {
    const service = await mockPurchaseOrders(page, {
      initialOrder: recordedOrder(),
      lostReceipt: (order) => order,
    });
    await home(page);
    await nav(page, 'Purchase orders').click();
    await button(page, 'Receive 000071').click();
    const receipt = page.getByRole('dialog', { name: 'Receive 000071' });
    await receipt.getByLabel('Quantity received').fill('3');
    const slip = receipt.getByLabel('Packing slip');
    await slip.fill('S-095');
    await receipt.getByLabel('Received date').fill('2026-12-14');
    await receipt.getByLabel('Hold for inspection').check();
    await button(receipt, 'Receive into inspection').click();
    await film.show(receipt.getByRole('alert').filter({ hasText: 'Do not post it again' }));
    await film.show(slip);
    await film.click(button(receipt, 'Help with a lost reply'));
    const help = page.getByRole('dialog', { name: 'Documentation & Tutorials' });
    await film.show(help.getByRole('heading', { name: 'Check the original order' }));
    await film.click(button(help, 'Return to task'));
    await film.show(button(receipt, 'Check order'));
    expect(service.actions.map((entry) => entry.action)).toEqual(['receive_po']);
  },
  async 'freight-compare'(film, page) {
    await mockPurchaseOrders(page, { initialOrder: recordedOrder() });
    await home(page);
    await nav(page, 'Purchase orders').click();
    await film.click(button(page, 'Compare invoice'));
    const invoice = page.getByRole('dialog', { name: 'Compare invoice freight' });
    await film.fill(invoice.getByLabel('Supplier invoice'), 'BILL-12');
    await film.fill(invoice.getByLabel('Invoice freight (USD)'), '20');
    await film.click(invoice.getByLabel(/000117/));
    await film.show(invoice.getByText('8.00 USD above receiver freight'));
    await film.show(button(invoice, 'Save comparison'));
  },
};
