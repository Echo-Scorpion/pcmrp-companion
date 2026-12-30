import { expect, type Page } from '@playwright/test';
import { activityLine, activityPage, recordedOrder } from '../fixtures/receiverEvidence';
import type {
  PurchaseOrder,
  PurchaseCommand,
  PurchaseActivity,
} from '../../src/service/generated/types.gen';
import { button, home, nav, type GuideMovie, type GuideStory } from './guideMovie';
import { mockPurchaseOrders } from './purchaseOrderCases';
import { planningRows, openPlan } from './purchasingMrpCases';
import { mockBatchRFQs, mockCompleteReply, mockQuoteService } from './supplierQuoteCases';
import { catalog, loadCatalog } from './supplierTermsFixture';

// Scripted outcomes for one practice order at the normal service boundary.
// Every story drives the real controls, including the steps before its first cue.
export function receivingExample(
  order: PurchaseOrder,
  command: PurchaseCommand,
  recordedAt = '2026-12-09T13:00:00Z',
) {
  const { action, receipt } = command;
  if (action === 'resolve_credit') {
    const debit = order.receipts.find((row) => row.debit_number === '000114')!;
    expect(command.debit_number).toBe(debit.debit_number);
    debit.credit = command.credit;
    return;
  }
  if (!receipt) return;
  if (!['receive_po', 'correct_receipt', 'accept_receipt', 'reject_receipt'].includes(action))
    throw new Error('Unexpected receipt event');
  const line = order.document.lines[0];
  const balance = order.balances[0];
  const { packing_slip, received_date } = receipt;
  const receiver_number = '000113';
  const entry = {
    ...receipt,
    receiver_number,
    posted_revision: order.revision,
    slip_quantity: command.slip_quantity ?? null,
    inspection_revision: command.inspection_revision ?? null,
    freight_charged: action === 'receive_po' ? order.freight_summary?.remaining : undefined,
    recorded_at: recordedAt,
    actor: 'A. Receiver',
    reason: command.reason ?? '',
  };
  expect(line.stock_quantity).toBe('10');
  expect(receipt.line_id).toBe(line.line_id);
  if (action === 'receive_po') {
    const inspect = receipt.area === 'Hold';
    expect(receipt.stock_quantity).toBe(inspect ? '10' : '5');
    order.status = 'partial';
    order.receipts.push({
      ...entry,
      operation: action,
      terms: {
        issued_revision: order.issued_revision!,
        supplier_id: order.document.supplier_id,
        supplier_name: order.document.supplier_name,
        part_number: line.part_number,
        description: line.description,
        price: line.offer.price,
        price_basis: line.offer.price_basis,
        currency: line.offer.currency,
        reference: line.offer.reference ?? '',
        discount_percent: line.offer.discount_percent,
        tax_percent: line.offer.tax_percent,
        order_at_receipt: {
          total: order.document.total,
          freight: order.document.freight,
          freight_override: order.document.freight_override,
          freight_review: order.document.freight_review,
          lot_charge: order.document.lot_charge,
          tax: order.document.tax,
          delivered_total: order.document.delivered_total,
          related_document: order.document.related_document,
        },
        expected_date: line.expected_date ?? null,
        stock_unit: line.stock_unit,
        purchase_unit: line.purchase_unit,
        units_per_purchase: line.units_per_purchase,
      },
    });
    if (inspect) {
      balance.held_quantity = '10';
      balance.open_quantity = '0';
      balance.holds = [{ packing_slip, received_date, receiver_number, quantity: '10' }];
    } else {
      balance.usable_quantity = '5';
      balance.open_quantity = '5';
    }
    return;
  }
  expect(receipt.receiver_number).toBe(receiver_number);
  if (action === 'correct_receipt') {
    expect(receipt).toMatchObject({ stock_quantity: '2', area: 'Hold' });
    balance.held_quantity = balance.holds[0].quantity = '8';
    balance.open_quantity = '2';
    order.receipts.push({ ...entry, operation: action });
  }
  if (action === 'accept_receipt') {
    expect(receipt).toMatchObject({ stock_quantity: '8', area: 'Stores' });
    balance.held_quantity = balance.holds[0].quantity = '2';
    balance.usable_quantity = '8';
    order.receipts.push({ ...entry, operation: action });
  }
  if (action === 'reject_receipt') {
    expect(receipt).toMatchObject({ stock_quantity: '2', area: 'Return' });
    order.status = 'received';
    balance.held_quantity = '0';
    balance.holds = [];
    balance.rejected_quantity = '2';
    order.receipts.push({ ...entry, operation: action, debit_number: '000114' });
  }
}

const start = (page: Page) => button(page, 'Create draft PO for North Supply');
const lines = (page: Page) => page.getByRole('table', { name: 'Purchase order lines' });
const balances = (page: Page) => page.getByRole('table', { name: 'Receipt balances' });
const held = (page: Page, verb: string) => button(page, verb + ' COMP from receiver 000113');
const debit = (page: Page) => page.getByText(/Debit 000114 · COMP/).first();
const delivery = '2027-02-08';

async function award(page: Page, film?: GuideMovie, onlineWriter = true) {
  await mockPurchaseOrders(page, { onlineWriter, onAction: receivingExample });
  await home(page);
  const navigation = nav(page, 'Supplier Quotes');
  const select = page.getByRole('button', { name: /RFQ 103/ });
  const chosen = page.getByRole('checkbox', { name: 'Choose COMP from North Supply' });
  if (film) {
    await film.click(navigation);
    await film.click(select);
    await film.show(button(page, 'Related orders'));
    await film.show(page.getByRole('table', { name: 'Supplier replies for COMP' }));
    await film.click(chosen);
  } else {
    await navigation.click();
    await select.click();
    await expect(chosen).toBeEnabled();
    await chosen.check();
  }
  await expect(chosen).toBeChecked();
  await expect(
    page.getByRole('checkbox', { name: 'Choose TUBE from North Supply' }),
  ).not.toBeChecked();
  if (film) {
    await film.show(chosen);
    await film.show(page.getByRole('table', { name: 'Quoted totals by supplier and currency' }));
    await film.click(start(page));
    await film.show(page.getByRole('heading', { name: 'Draft 44' }));
  }
}

async function submit(page: Page, film?: GuideMovie, onlineWriter = true) {
  await award(page, undefined, onlineWriter);
  const terms = page.getByLabel('Payment terms');
  const ship = page.getByLabel('Ship to');
  const date = page.getByLabel('Requested delivery');
  const submit = button(page, 'Submit for approval');
  if (film) {
    await film.click(start(page));
    const count = page.getByLabel('Order quantity for COMP');
    await expect(count).toHaveValue('2');
    await film.show(count);
    await film.fill(terms, 'Net 30');
    await film.fill(ship, 'Main building');
    await film.fill(date, delivery);
    await film.click(button(page, 'Save draft'));
    await expect(submit).toBeEnabled();
    await film.click(submit);
    await expect(lines(page)).toBeVisible();
    await film.show(button(page, 'Awaiting approval'));
  } else {
    await start(page).click();
    await terms.fill('Net 30');
    await ship.fill('Main building');
    await date.fill(delivery);
    await submit.click();
  }
  await expect(lines(page)).toBeVisible();
}

async function inspect(page: Page, film?: GuideMovie, release = true) {
  await submit(page);
  await button(page, 'Approve and issue to pc/MRP').click();
  const receive = button(page, 'Receive COMP');
  const form = page.getByRole('dialog', { name: 'Receive COMP' });
  const slip = form.getByLabel('Packing slip');
  const hold = form.getByLabel('Hold for inspection');
  const confirm = button(form, 'Receive into inspection');
  if (film) {
    await film.click(receive);
    await film.fill(slip, 'PACK-401');
    await film.click(hold);
    await film.click(confirm);
  } else {
    await receive.click();
    await slip.fill('PACK-401');
    await hold.check();
    await confirm.click();
  }
  const accept = held(page, 'Release');
  await expect(accept).toBeVisible();
  if (!release) return;
  const dialog = page.getByRole('dialog', { name: 'Release COMP' });
  const quantity = dialog.getByLabel('Quantity from inspection');
  const save = button(dialog, 'Release to stock');
  if (film) {
    await film.click(accept);
    await film.fill(quantity, '8');
    await film.click(save);
  } else {
    await accept.click();
    await quantity.fill('8');
    await save.click();
  }
  await expect(balances(page)).toContainText('8 EA');
  if (film) await film.show(balances(page));
}

async function returnTwo(page: Page, film?: GuideMovie) {
  await inspect(page);
  const reject = held(page, 'Return to vendor');
  const dialog = page.getByRole('dialog', { name: 'Return to vendor COMP' });
  const reason = dialog.getByLabel('Reason');
  const confirm = button(dialog, 'Return to vendor');
  if (film) {
    await film.show(balances(page));
    await film.click(reject);
    await film.show(dialog.getByLabel('Quantity from inspection'));
    await film.fill(reason, 'Damaged coating');
    await film.click(confirm);
  } else {
    await reject.click();
    await reason.fill('Damaged coating');
    await confirm.click();
  }
  await expect(debit(page)).toBeVisible();
  if (film) {
    await expect(balances(page).getByRole('cell')).toHaveText([
      '10 EA',
      '8 EA',
      '0 EA',
      '2 EA',
      '0 EA',
    ]);
    await film.show(balances(page));
    await film.show(debit(page));
    await film.show(button(page, 'Create replacement draft'));
  }
}

export const purchaseStories = {
  async 'part-purchasing'(film, page) {
    await mockPurchaseOrders(page, {
      report: () => ({
        ...activityPage(1),
        partial_count: 1,
        late_count: 1,
        undated_count: 0,
        items: [
          {
            ...activityLine(2),
            part_number: 'FAB-001',
            supplier_id: 'V1',
            supplier_name: 'First Supply',
            last_receipt: '2026-12-08',
            due_date: '2026-12-06',
          },
        ],
      }),
    });
    await home(page);
    await loadCatalog(page, catalog('FAB-001'));
    await film.click(button(page, 'Find FAB-001 in Inventory'));
    const panel = page.getByRole('complementary', { name: 'Part details' });
    await film.click(panel.getByRole('tab', { name: 'Purchasing' }));
    await film.show(panel.getByText(/5 EA open/).first());
    await film.show(panel.getByText(/B-201/).first());
    await film.show(button(panel, 'Price breaks'));
    await film.click(button(panel, 'Open buyer report for FAB-001'));
    await film.show(
      page
        .getByRole('table', { name: 'pc/MRP purchase activity' })
        .getByRole('row', { name: /FAB-001.*5 EA/ }),
    );
  },
  async 'receiver-documents'(film, page) {
    await mockPurchaseOrders(page, { initialOrder: recordedOrder() });
    await home(page);
    await film.click(nav(page, 'Purchase orders'));
    await film.click(page.getByRole('button', { name: /PO 002071.*North Supply/ }));
    await film.click(page.getByText(/^Receipt history ·/));
    const panel = page.getByRole('region', { name: 'Receiver documents' });
    const receiver = panel.getByRole('combobox', { name: 'Receiver for print or export' });
    await expect(receiver).toHaveValue('000119');
    await receiver.selectOption('000117');
    await film.show(receiver);
    await film.show(button(panel, 'Print receiver'));
    await film.click(button(panel, 'Export Excel'));
    await film.show(page.getByRole('status').filter({ hasText: 'Excel workbook saved.' }));
  },
  async 'multi-quote'(film, page) {
    const { rows, table } = await mockBatchRFQs(page);
    for (const row of rows) {
      await film.click(table.getByRole('checkbox', { name: new RegExp('Select ' + row.partno) }));
    }
    await film.click(button(page, 'Quote selected (3)'));
    const preview = page.getByRole('region', { name: 'Quote request preview' });
    await expect(preview).toContainText('Third Supply');
    await film.show(preview);
    await film.click(button(page, 'Create 2 quote requests'));
    await film.show(page.getByRole('heading', { name: 'RFQ 104' }));
    await film.click(
      button(page.getByRole('navigation', { name: 'New supplier quote requests' }), 'RFQ 105'),
    );
    await film.show(page.getByRole('heading', { name: 'RFQ 105' }));
  },
  async 'whole-quote'(film, page) {
    const payloads = await mockCompleteReply(page);
    await home(page);
    await nav(page, 'Supplier Quotes').click();
    await page.getByRole('button', { name: /RFQ 103/ }).click();
    await film.click(button(page, 'Enter quote from First Supply'));
    const dialog = page.getByRole('dialog', { name: 'First Supply · RFQ 103' });
    await film.fill(dialog.getByLabel('Supplier quote reference'), 'S24');
    await film.fill(dialog.getByLabel('Payment terms'), 'Net 30');
    await film.fill(dialog.getByLabel('Freight'), '8.00');
    await film.fill(dialog.getByLabel('Price for 007'), '30');
    const basis = dialog.getByLabel('Price basis for 007');
    await basis.selectOption('pack');
    await film.show(basis);
    await film.fill(dialog.getByLabel('Stock units per pack for 007'), '10');
    await film.fill(dialog.getByLabel('Minimum order for 007'), '2');
    await film.fill(dialog.getByLabel('Discount % for 007'), '10');
    await film.fill(dialog.getByLabel('Tax % for 007'), '5');
    await film.fill(dialog.getByLabel('Price for 019'), '2');
    await film.click(button(dialog, 'Set blank charges to zero'));
    await expect(dialog).toContainText('54.00 USD');
    await film.click(button(dialog, 'Save supplier quote'));
    const table = page.getByRole('table', { name: 'Quoted totals by supplier and currency' });
    await expect(table).toContainText('89.20 USD');
    expect(payloads).toHaveLength(1);
    await film.show(table);
  },
  async 'quote-replies'(film, page) {
    await mockQuoteService(page);
    const rows = planningRows(2);
    const { partno } = rows[0];
    const table = await openPlan(page, rows);
    await loadCatalog(page, catalog(partno));
    await button(table, 'Suppliers for ' + partno).click();
    const panel = page.getByRole('dialog', { name: 'Supplier terms' });
    await panel.getByLabel('Supplier for this part').selectOption('V3');
    await button(panel, 'Request quote').click();
    await expect(page.getByLabel('Requested quantity for ' + partno)).toHaveValue('7');
    await page.getByLabel('Listed suppliers').selectOption('V1');
    await button(page, 'Save quote request').click();
    const comparison = page.getByRole('table', { name: 'Supplier replies for ' + partno });
    await film.click(button(comparison, 'Record reply for First Supply, ' + partno));
    await film.fill(page.getByLabel('Quoted price'), '10.50');
    const basis = page.getByLabel('Price basis');
    await basis.selectOption('pack');
    await film.show(basis);
    await film.fill(page.getByLabel('EA per pack'), '5');
    await film.fill(page.getByLabel('Lead time in days'), '4');
    await film.click(button(page, 'Save reply'));
    await expect(comparison).toContainText('21.00 USD');
    await film.show(comparison);
  },
  'quote-award': (film, page) => award(page, film),
  'po-draft': (film, page) => submit(page, film),
  async 'po-approve'(film, page) {
    await submit(page, undefined, false);
    await film.click(button(page, 'Awaiting approval'));
    await film.show(lines(page));
    await film.click(button(page, 'Approve'));
    await film.show(page.getByText(/Approved · release required/i));
    const issue = button(page, 'Issue to pc/MRP');
    await expect(issue).toBeDisabled();
    await film.show(issue);
    await film.show(button(page, 'Approved'));
  },
  async 'po-receive'(film, page) {
    await submit(page);
    await film.click(button(page, 'Approve and issue to pc/MRP'));
    await film.show(page.getByRole('heading', { name: 'PO 004159' }));
    await film.click(button(page, 'Receive COMP'));
    const dialog = page.getByRole('dialog', { name: 'Receive COMP' });
    await film.fill(dialog.getByLabel('Packing slip'), 'PACK-402');
    await film.fill(dialog.getByLabel('Quantity received'), '5');
    await film.click(button(dialog, 'Receive into stock'));
    await expect(balances(page)).toContainText('5 EA');
    await film.show(balances(page));
    await film.click(page.getByText(/^Receipt history ·/));
    await film.show(page.getByText(/Receiver 000113 · Slip PACK-402/).first());
  },
  'po-inspect': (film, page) => inspect(page, film),
  async 'po-correct'(film, page) {
    await inspect(page, undefined, false);
    await film.show(balances(page));
    await film.click(held(page, 'Correct'));
    const dialog = page.getByRole('dialog', { name: 'Correct COMP' });
    await film.fill(dialog.getByLabel('Quantity to subtract'), '2');
    await film.fill(dialog.getByLabel('Reason'), 'Eight arrived. Entered ten by mistake.');
    await film.click(button(dialog, 'Correct receipt'));
    await expect(balances(page)).toContainText('8 EA');
    await film.show(balances(page));
  },
  'po-return': (film, page) => returnTwo(page, film),
  async 'supplier-credit'(film, page) {
    await returnTwo(page);
    await film.click(button(page, 'Credit expected'));
    await film.show(debit(page));
    await film.click(button(page, 'Record supplier response'));
    const form = page.getByRole('dialog', { name: 'Resolve debit 000114' });
    await film.show(form.getByRole('combobox', { name: 'Supplier response', exact: true }));
    await film.fill(form.getByLabel('Supplier credit reference'), 'CN-509');
    await film.click(button(form, 'Record supplier response'));
    await film.show(page.getByText(/Credit received · CN-509/));
  },
  async 'box-labels'(film, page) {
    await mockPurchaseOrders(page, { initialOrder: recordedOrder() });
    await home(page);
    await film.click(nav(page, 'Purchase orders'));
    await film.click(page.getByRole('button', { name: /PO 002071.*North Supply/ }));
    const panel = page.getByRole('region', { name: 'Receiver documents' });
    const receiver = panel.getByRole('combobox', { name: 'Receiver for print or export' });
    await receiver.selectOption('000117');
    await film.show(receiver);
    await film.click(button(panel, 'Box labels'));
    const dialog = page.getByRole('dialog', { name: /Receiving labels/ });
    await film.fill(dialog.getByLabel('Stores box 1 quantity in EA'), '2');
    await film.click(button(dialog, 'Add Stores box'));
    await expect(dialog.getByLabel('Stores box 2 quantity in EA')).toHaveValue('3');
    await film.show(dialog.getByLabel('Inspection hold box 1 quantity in EA'));
    await film.show(button(dialog, 'Print labels'));
  },
  async 'supplier-delivery'(film, page) {
    const group = {
      supplier_id: '002',
      supplier_name: 'North Supply',
      total: 4,
      eligible: 3,
      on_time: 2,
      late: 1,
      open_overdue: 1,
      open: 0,
      closed_short: 0,
      excluded: 0,
      missing: 0,
    };
    const rows: PurchaseActivity[] = (['open_overdue', 'late', 'on_time', 'on_time'] as const).map(
      (outcome, i) => ({
        ...activityLine(i + 321),
        outcome,
        order_date: '2026-11-20',
        original_required: '2026-12-02',
        due_date: '2026-12-04',
        last_receipt: i < 2 ? '2026-12-05' : '2026-12-03',
        ordered: '8',
        received: i === 0 ? '6' : '8',
        stock_open: i === 0 ? '10' : '0',
        status: i === 0 ? 'partial' : 'fulfilled',
        late: i === 0,
      }),
    );
    await mockPurchaseOrders(page, {
      report: (q) => {
        if (q.scope !== 'performance') return { ...activityPage(1), items: [rows[0]] };
        const chosen = rows.filter((r) => !q.outcome || q.outcome === r.outcome);
        return {
          ...activityPage(chosen.length),
          items: chosen.slice(0, q.limit ?? 100),
          performance: {
            as_of: '2026-12-09',
            overall: group,
            suppliers: [group],
            supplier_total: 1,
          },
        };
      },
    });
    await home(page);
    await film.click(nav(page, 'Purchase orders'));
    await film.click(button(page, 'Buyer report'));
    await film.click(button(page, 'Supplier delivery'));
    await film.click(button(page, 'All dates'));
    const table = page.getByRole('table', { name: 'Supplier delivery performance' });
    await film.show(table.getByRole('row', { name: /North Supply/ }));
    await film.click(button(table, 'Overdue for North Supply · 002'));
    await film.show(
      page.getByRole('table', { name: 'Delivery evidence' }).getByRole('row', { name: /000321/ }),
    );
    await film.show(button(page, 'Export Excel'));
    await film.click(button(page, 'Back to suppliers'));
  },
  async 'buyer-report'(film, page) {
    await mockPurchaseOrders(page);
    await home(page);
    await film.click(nav(page, 'Purchase orders'));
    await film.click(button(page, 'Buyer report'));
    await film.click(button(page, 'Late'));
    const table = page.getByRole('table', { name: 'pc/MRP purchase activity' });
    await film.click(button(table, 'North Supply'));
    await film.show(table.getByRole('row', { name: /000321.*North Supply.*COMP.*13 EA/ }));
    await film.show(button(page, 'Print report'));
    await film.show(button(page, 'Export Excel'));
  },
} satisfies Record<string, GuideStory>;
