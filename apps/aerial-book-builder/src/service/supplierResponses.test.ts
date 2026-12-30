import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { recordedOrder } from '../../tests/fixtures/receiverEvidence';
import { PurchaseReturns } from './PurchaseReturns';
import { replacementDue } from './purchaseReceiptReview';
import { allocationBalance, responseBreakdown } from './supplierResponses';
import { receiverPacket, receiverWorkbook } from './receiverEvidence';

function partialDebit() {
  const order = recordedOrder();
  order.revision = '20';
  const debit = order.receipts[2];
  debit.stock_quantity = '4';
  order.receipts[1].stock_quantity = '3';
  debit.replacement_order_id = null;
  debit.credit = null;
  const balance = order.balances[0];
  balance.rejected_quantity = '4';
  balance.usable_quantity = '8';
  const actor = { actor: 'Test buyer', recorded_at: '2026-12-15T14:00:00Z' };
  debit.responses = [
    {
      ...actor,
      revision: '18',
      resolution: 'credit_received',
      reference: 'CN-2',
      stock_quantity: '2',
    },
    {
      ...actor,
      revision: '19',
      resolution: 'replacement_agreement',
      reference: 'RMA',
      stock_quantity: '1',
    },
  ];
  debit.unanswered_quantity = '1';
  debit.replacement_open_quantity = '1';
  order.receipt_reviews = [
    {
      ...actor,
      revision: '17',
      review: {
        kind: 'assignment',
        owner: 'Fixture buyer',
        due_date: '2026-12-19',
        receiver_number: debit.receiver_number,
        posted_revision: debit.posted_revision!,
      },
    },
  ];
  return { order, debit };
}

it('accounts separately for credit, replacement, delivery and the unanswered remainder', () => {
  const { order, debit } = partialDebit();
  const totals = responseBreakdown(debit);
  expect(totals?.unanswered).toBe('1');
  expect(totals?.agreements).toEqual([{ reference: 'RMA', quantity: '1', due: '1' }]);
  expect(replacementDue(order, debit)).toBe('1');
  const text = renderToStaticMarkup(createElement(PurchaseReturns, { history: order }))
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ');
  expect(text).toContain('CN-2');
  expect(text).toContain('RMA');
  expect(text).toContain('Fixture buyer');
  expect(text).toContain('1 EA awaiting reply');
  const book = receiverWorkbook(receiverPacket(order, '000117'));
  expect(book.sheets.find((sheet) => sheet.name === 'Supplier responses')?.rows).toHaveLength(2);
  debit.unanswered_quantity = '0';
  expect(responseBreakdown(debit)).toBeNull();
  debit.responses![0].stock_quantity = '5';
  expect(responseBreakdown(debit)).toBeNull();
});

it('requires an exact compatible split and never counts all five pieces against a link for two', () => {
  const part = {
    order_id: '1',
    po_number: '002011',
    debit_number: '000001',
    reference: 'RMA',
    stock_quantity: '2',
  };
  const delivery = { accepted_quantity: '5', allocations: [part] };
  expect(allocationBalance(delivery)).toBe('3');
  expect(allocationBalance({ ...delivery, allocations: [part, part] })).toBeNull();
  delivery.allocations.push({
    ...part,
    order_id: '2',
    po_number: '002012',
    debit_number: '000002',
    stock_quantity: '3',
  });
  expect(allocationBalance(delivery)).toBe('0');
  delivery.accepted_quantity = '4.99';
  expect(allocationBalance(delivery)).toBeNull();
});

it('matches two equal portions by allocation revision and exports the 1 + 3 + 1 split once', () => {
  const order = recordedOrder();
  order.revision = '19';
  const debit = order.receipts[2];
  debit.replacement_order_id = null;
  debit.credit = { resolution: 'replacement_agreement', reference: 'RMA' };
  debit.replacement_open_quantity = '0';
  const one = {
    order_id: order.order_id,
    po_number: order.po_number!,
    debit_number: debit.debit_number!,
    stock_quantity: '1',
    reference: 'RMA',
    allocation_revision: '18',
  };
  const other = { ...one, order_id: '12', po_number: '002012', stock_quantity: '3' };
  const last = { ...one, allocation_revision: '19' };
  const delivery = {
    order_id: '91',
    po_number: '002090',
    receiver_number: '000710',
    packing_slip: 'S-710',
    posted_revision: '6',
    received_date: '2026-12-16',
    linked_by: 'Receiving',
    linked_at: '2026-12-17T12:00:00Z',
    stock_quantity: '1',
    agreement_reference: 'RMA',
    accepted_quantity: '5',
    allocations: [one, other, last],
  };
  debit.replacement_deliveries = [
    { ...delivery, allocation_revision: '18' },
    { ...delivery, allocation_revision: '19' },
  ];
  expect(allocationBalance(delivery)).toBe('0');
  expect(replacementDue(order, debit)).toBe('0');
  const text = renderToStaticMarkup(createElement(PurchaseReturns, { history: order }));
  expect(text).toContain('Replacement complete');
  expect(text.match(/5 EA total · 0 EA unassigned/g)).toHaveLength(1);
  const book = receiverWorkbook(receiverPacket(order, '000117'));
  const parts = book.sheets.find((sheet) => sheet.name === 'Delivery allocations')!;
  expect(parts.rows.map((row) => row[parts.columns.indexOf('Assigned qty')])).toEqual([1, 3, 1]);
  expect(parts.rows.map((row) => row[parts.columns.indexOf('Allocation revision')])).toEqual([
    '18',
    '18',
    '19',
  ]);
  debit.replacement_deliveries[1].allocation_revision = '18';
  expect(replacementDue(order, debit)).toBeNull();
  debit.replacement_deliveries[1].allocation_revision = '19';
  last.allocation_revision = '17';
  expect(replacementDue(order, debit)).toBeNull();
  last.allocation_revision = '18';
  expect(allocationBalance(delivery)).toBeNull();
  expect(replacementDue(order, debit)).toBeNull();
});
