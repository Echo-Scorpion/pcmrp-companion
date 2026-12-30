import { writeFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import type { ExcelWorkbook } from '../../src/service/excelWorkbook';
import { button, home, nav, type GuideMovie, type GuideStory } from './guideMovie';
import { receivingExample } from './guidePurchasing';
import { mockPurchaseOrders } from './purchaseOrderCases';
import { practice as practiceReadiness } from './purchaseReadinessCases';
import { planningRows } from './purchasingMrpCases';
import { planDetail, purchasedEvidence } from './purchasingQuantityDetailCases';
import { catalog, firstSupplier, loadCatalog } from './supplierTermsFixture';

async function bracketShortage(page: Page) {
  const [row] = planningRows(1);
  Object.assign(row, {
    partno: 'COMP',
    descript: 'Bracket, zinc plated',
    order_demand: 9,
    shelf_demand: 3,
  });
  Object.assign(row.purchase_sizing!, {
    stock_per_purchase_unit: 5,
    order_multiple_stock: 5,
    purchase_quantity: 2,
  });
  const evidence = purchasedEvidence(row.partno);
  evidence.demands[0].need_by_date = '2026-12-14';
  evidence.demands[1].need_by_date = '2026-12-16';
  evidence.supply[1].available_date = '2026-12-10';
  const detail = planDetail(row, evidence);
  detail.as_of_date = '2026-12-04';
  detail.freshness.last_load = '2026-12-04T13:30:00Z';
  await page.evaluate(
    ({ row, detail }) => {
      window.__purchasingFixture = { rows: [row] };
      window.__inventoryScenario.planningDate = detail.as_of_date;
      (window.__purchasingDetails ??= {})[row.partno] = detail;
    },
    { row, detail },
  );
  await loadCatalog(page, {
    ...catalog(row.partno),
    captured_at: '2026-12-04T12:00:00Z',
    purchase_unit: 'PACK',
    stock_per_purchase_unit: '5',
    pack_size_stock: '5',
    options: [
      {
        ...firstSupplier,
        name: 'North Supply',
        vendor_part_number: '00041-Z',
        price_date: '2026-10-19',
        price_breaks: [
          { minimum_purchase: '0', minimum_stock: '0', price_per_stock_unit: '3.7500' },
          { minimum_purchase: '3', minimum_stock: '15', price_per_stock_unit: '2.4600' },
        ],
      },
      {
        ...firstSupplier,
        supplier_id: 'V2',
        name: 'Central Tool',
        vendor_part_number: 'CT-20',
        lead_time_days: '4',
        price_breaks: [
          { minimum_purchase: '0', minimum_stock: '0', price_per_stock_unit: '7.2500' },
        ],
      },
    ],
  });
}

async function requestPrices(film: GuideMovie, page: Page) {
  film.chapter('Prove the shortage before asking for prices');
  await film.show(page.getByText(/^Local preview/));
  await film.click(nav(page, 'Purchasing MRP'));
  const source = page.getByRole('group', { name: 'Planning source' });
  await expect(source).toContainText('Checked, unchanged');
  await film.show(source);
  const table = page.getByRole('table', { name: 'Material requirements' });
  await film.fill(page.getByRole('searchbox', { name: 'Search shortages' }), 'COMP');
  await expect(table).toContainText('Bracket, zinc plated');
  await film.click(table.getByRole('button', { name: /Buy 2 PACK.*Why this quantity for COMP/ }));
  const why = page.getByRole('dialog', { name: 'Why this quantity?' });
  await expect(why).toContainText('Buy 2 PACK');
  await film.show(why.getByLabel('Shortage calculation'));
  await film.show(why.getByRole('table', { name: 'Order demand' }));
  await film.show(why.getByRole('table', { name: 'Shelf requirement' }));
  const supply = why.getByRole('table', { name: 'Stock and purchase orders' });
  await film.show(supply.getByRole('row', { name: /PO 009701 · line 003/ }));
  await film.click(why.getByText('How supply was applied', { exact: true }));
  await film.show(why.getByRole('table', { name: 'How supply was applied' }));
  await film.click(button(why, 'Close quantity breakdown'));

  film.chapter('Ask two suppliers about the same seven pieces');
  await film.click(button(table, 'Suppliers for COMP'));
  const terms = page.getByRole('dialog', { name: 'Supplier terms' });
  const supplier = terms.getByLabel('Supplier for this part');
  await film.show(terms.getByRole('region', { name: 'Supplier pricing' }));
  await supplier.selectOption('V2');
  await film.show(supplier);
  await film.click(button(terms, 'Request quote'));
  const requested = page.getByLabel('Requested quantity for COMP');
  await expect(requested).toHaveValue('7');
  await film.show(requested);
  const listed = page.getByLabel('Listed suppliers');
  await film.show(listed);
  await listed.selectOption('V1');
  const names = page.getByRole('region', { name: 'Suppliers to ask' });
  await expect(names).toContainText('North Supply');
  await expect(names).toContainText('Central Tool');
  await film.show(names);
  await film.click(button(page, 'Save quote request'));
  await film.show(page.getByRole('heading', { name: 'RFQ 103' }));
}

async function compareReplies(film: GuideMovie, page: Page) {
  film.chapter('Compare loose pieces with packs of five');
  const comparison = page.getByRole('table', { name: 'Supplier replies for COMP' });
  const basis = page.getByLabel('Price basis');
  const charges = page.getByText('Payment terms, minimum order and charges', { exact: true });
  await film.click(button(comparison, 'Record reply for North Supply, COMP'));
  await film.fill(page.getByLabel('Quoted price'), '18.25');
  await basis.selectOption('pack');
  await film.show(basis);
  await film.fill(page.getByLabel('EA per pack'), '5');
  await film.fill(page.getByLabel('Supplier quote reference'), 'N-422');
  await film.fill(page.getByLabel('Lead time in days'), '2');
  await film.click(charges);
  await film.fill(page.getByLabel('Payment terms'), 'Net 30');
  await film.click(button(page, 'Set blank charges to zero'));
  await film.click(button(page, 'Save reply'));
  const packs = comparison.getByRole('row', { name: /North Supply/ });
  await expect(packs).toContainText('2 packs · 10 EA');
  await expect(packs).toContainText('3 EA extra');
  await expect(packs).toContainText('36.50 USD');
  await film.show(packs);
  await film.click(button(comparison, 'Record reply for Central Tool, COMP'));
  await film.fill(page.getByLabel('Quoted price'), '7');
  await expect(basis).toHaveValue('unit');
  await film.show(basis);
  await film.fill(page.getByLabel('Supplier quote reference'), 'C-841');
  await film.fill(page.getByLabel('Lead time in days'), '4');
  await film.click(charges);
  await film.click(button(page, 'Set blank charges to zero'));
  await film.click(button(page, 'Save reply'));
  const totals = page.getByRole('table', { name: 'Quoted totals by supplier and currency' });
  await expect(totals.getByRole('row', { name: /Central Tool/ })).toContainText('49.00 USD');
  await film.show(totals);
  const chosen = comparison.getByRole('checkbox', { name: 'Choose COMP from North Supply' });
  await film.click(chosen);
  await expect(chosen).toBeChecked();
  await film.click(button(page, 'Create draft PO for North Supply'));
}

async function checkAndIssue(film: GuideMovie, page: Page) {
  film.chapter('Catch an order for 35 pieces');
  await film.show(page.getByRole('heading', { name: 'Draft 44' }));
  const draft = page.getByRole('table', { name: 'Draft purchase order lines' });
  const quantity = draft.getByLabel('Order quantity for COMP');
  await expect(quantity).toHaveValue('2');
  await film.show(quantity);
  await film.fill(quantity, '7');
  await film.show(draft.getByRole('cell', { name: /35 EA.*\+28 EA/ }));
  await film.fill(quantity, '2');
  await film.show(draft.getByRole('cell', { name: /10 EA.*\+3 EA/ }));
  await film.show(draft.getByText('36.50 USD', { exact: true }));
  const terms = page.getByLabel('Payment terms');
  await expect(terms).toHaveValue('');
  await film.fill(terms, 'Net 30');
  await film.fill(page.getByLabel('Ship to'), 'East dock');
  await film.fill(page.getByLabel('Requested delivery'), '2026-12-11');
  await film.click(button(page, 'Save draft'));
  const submit = button(page, 'Submit for approval');
  await expect(submit).toBeEnabled();
  await film.click(submit);

  film.chapter('Verify approval and issue');
  const lines = page.getByRole('table', { name: 'Purchase order lines' });
  await expect(lines).toBeVisible();
  await film.click(button(page, 'Awaiting approval'));
  await expect(lines).toContainText('N-422');
  await expect(lines).toContainText('36.50 USD');
  await film.show(lines);
  const facts = page.locator('.po-facts').filter({ hasText: 'East dock' });
  await expect(facts).toContainText('Net 30');
  await film.show(facts);
  await film.click(button(page, 'Posting readiness'));
  const readiness = page.getByRole('dialog', { name: 'Posting readiness' });
  await film.show(readiness.getByText('Isolated practice copy', { exact: true }));
  const issue = readiness.getByRole('row', { name: /PO issue/ });
  await expect(issue).toContainText('Practice only');
  await film.show(issue);
  await film.click(button(readiness, 'Close posting readiness'));
  await film.show(
    page.locator('.po-control-note').filter({ hasText: 'Detached pc/MRP practice copy' }),
  );
  await film.click(button(page, 'Approve and issue to pc/MRP'));
  await film.show(page.getByRole('heading', { name: 'PO 004159' }));
  const balances = page.getByRole('table', { name: 'Receipt balances' });
  await expect(balances.getByRole('cell')).toHaveText([
    '10 EA',
    '0 EA',
    '0 EA',
    '0 EA',
    '10 EA',
    'Receive',
  ]);
  await film.show(balances);
}

async function countDelivery(film: GuideMovie, page: Page) {
  film.chapter('Count the first box and keep the Receiver');
  await film.click(button(page, 'Receiving'));
  await film.click(page.getByRole('button', { name: /PO 004159.*North Supply/ }));
  await film.click(button(page, 'Receive COMP'));
  const dialog = page.getByRole('dialog', { name: 'Receive COMP' });
  const count = dialog.getByLabel('Quantity received');
  await expect(count).toHaveValue('10');
  await film.show(count);
  await expect(dialog.getByLabel('Received date')).toHaveValue('2026-12-11');
  await film.fill(dialog.getByLabel('Packing slip', { exact: true }), 'PS-206');
  await film.fill(count, '5');
  await film.fill(dialog.getByLabel(/Slip quantity/), '6');
  await film.show(dialog.getByRole('status').filter({ hasText: /1 EA short.*5 EA left/ }));
  const hold = dialog.getByLabel('Hold for inspection');
  await expect(hold).not.toBeChecked();
  await film.show(hold.locator('..'));
  await film.click(button(dialog, 'Receive into stock'));
  const balances = page.getByRole('table', { name: 'Receipt balances' });
  const expected = ['10 EA', '5 EA', '0 EA', '0 EA', '5 EA', 'Receive'];
  await expect(balances.getByRole('cell')).toHaveText(expected);
  await film.show(balances);
  await film.click(page.getByText('Receipt history · 1', { exact: true }));
  await film.show(page.getByText(/Receiver 000113 · Slip PS-206 · Stores/));
  const documents = page.getByRole('region', { name: 'Receiver documents' });
  const receiver = documents.getByRole('combobox', { name: 'Receiver for print or export' });
  await expect(receiver).toHaveValue('000113');
  await film.show(receiver);
  await film.click(button(documents, 'Export Excel'));
  await film.show(page.getByRole('status').filter({ hasText: 'Excel workbook saved.' }));
  await verifyWorkbook(page);
  await film.click(button(page.locator('.po-workspace'), 'Refresh'));
  const reopened = page.getByRole('button', { name: /PO 004159.*North Supply/ });
  await expect(reopened).toContainText('Partly received');
  await film.show(reopened);
  await expect(balances.getByRole('cell')).toHaveText(expected);
  await film.show(balances);
}

async function verifyWorkbook(page: Page) {
  const exports = await page.evaluate(() =>
    window.__inventoryRequests
      .filter((request) => request.method === 'service.export-excel')
      .map((request) => request.params as unknown as ExcelWorkbook),
  );
  expect(exports).toHaveLength(1);
  const row = (name: string) => {
    const sheet = exports[0].sheets.find((item) => item.name === name)!;
    expect(sheet.rows, name).toHaveLength(1);
    return Object.fromEntries(sheet.columns.map((column, index) => [column, sheet.rows[0][index]]));
  };
  expect(row('Receivers')).toMatchObject({
    PO: '004159',
    Receiver: '000113',
    'Packing slip': 'PS-206',
    Received: '2026-12-11',
    Part: 'COMP',
    Description: 'Bracket, zinc plated',
    'Received qty': 5,
    'Stock unit': 'EA',
    Destination: 'Stores',
    'Original unit cost': 18.25,
    'Stock per order unit': 5,
    'Supplier reference': 'N-422',
    'Slip qty': 6,
    'Count minus slip': -1,
  });
  expect(row('PO balances')).toMatchObject({
    PO: '004159',
    Part: 'COMP',
    Ordered: 10,
    Usable: 5,
    'In inspection': 0,
    Returned: 0,
    Open: 5,
  });
  expect(row('PO at receipt')).toMatchObject({
    PO: '004159',
    Currency: 'USD',
    'Merchandise subtotal': 36.5,
    Freight: 0,
    Tax: 0,
    'Delivered total': 36.5,
  });
  // Keep the synthetic request in Playwright's output for native export checks.
  await writeFile(test.info().outputPath('receiver.json'), JSON.stringify(exports[0]));
}

export const filmBuyingCourse: GuideStory = async (film, page) => {
  let time = '2026-12-04T14:00:00Z';
  const service = await mockPurchaseOrders(page, {
    quote: null,
    supportsReceiptReviews: true,
    now: () => time,
    readiness: () => ({ posting_readiness: practiceReadiness(time) }),
    onAction: (order, command) => receivingExample(order, command, time),
  });
  await page.addInitScript(() => {
    window.__detachedPreview = true;
    window.__sessionSummary = true;
    window.__sourceCheckFixture = {
      captured: '2026-12-04T13:30:00Z',
      stale: false,
      check: {
        outcome: 'unchanged',
        checked_at: '2026-12-04T13:58:00Z',
        last_success_at: '2026-12-04T13:58:00Z',
        overdue: false,
      },
    };
  });
  await page.clock.setFixedTime(new Date(time));
  await home(page);
  await bracketShortage(page);
  await requestPrices(film, page);
  await compareReplies(film, page);
  expect(service.quotes.createCommands).toHaveLength(1);
  expect(service.quotes.request()?.replies).toHaveLength(2);
  expect(service.quotes.request()?.supplier_totals.map((row) => row.delivered_total)).toEqual([
    '36.50',
    '49.00',
  ]);
  time = '2026-12-09T13:00:00Z';
  await page.clock.setFixedTime(new Date(time));
  await checkAndIssue(film, page);
  expect(service.writes).toHaveLength(2);
  expect(service.order()?.document.lines).toMatchObject([
    {
      part_number: 'COMP',
      request_id: '103',
      requested_quantity: '7',
      purchase_quantity: '2',
      stock_quantity: '10',
      amount: '36.50',
      offer: { reference: 'N-422' },
      expected_date: '2026-12-11',
    },
  ]);
  time = '2026-12-11T14:00:00Z';
  await page.clock.setFixedTime(new Date(time));
  await countDelivery(film, page);
  expect(service.actions.map((command) => command.action)).toEqual([
    'submit',
    'approve_issue',
    'receive_po',
  ]);
  expect(service.order()?.receipts).toHaveLength(1);
};
