import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { recordedOrder } from '../../tests/fixtures/receiverEvidence';
import { PurchaseReturns } from './PurchaseReturns';
import { ReceiptReviewLog } from './ReceiptReviewActions';
import { receiverPacket, receiverWorkbook } from './receiverEvidence';
import type { HeldReceipt, ReceiptReviewRecord } from './generated/types.gen';
import { lotAvailable, lotDisposition, pickupEvidence, recordedCount } from './receiptReviews';

const hold: HeldReceipt = {
  quantity: '20',
  receiver_number: '000117',
  packing_slip: '00081',
  received_date: '2026-12-12',
  lots: [
    {
      revision: '7',
      lot: 'BLUE',
      release_quantity: '4',
      return_quantity: '2',
      undecided_quantity: '3',
    },
  ],
};

it('requires explicit lot decisions and keeps the unassigned and undecided quantities separate', () => {
  expect(lotAvailable(hold, 'Green')).toBe('11');
  expect(lotAvailable(hold, 'blue')).toBe('9');
  expect(lotDisposition('20', '5', '12', '2')).toBe('6');
  expect(lotDisposition('20', '5', '0', '0')).toBe('20');
  expect(lotDisposition('20', '5', '20', '1')).toBeNull();
  expect(lotDisposition('4', '5', '1', '1')).toBeNull();
  expect(lotDisposition('5', '1', '0.0001', '0')).toBeNull();
});

it('subtracts only verified corrections from the original physical count', () => {
  const order = recordedOrder();
  expect(recordedCount(order, order.receipts[0])).toBe('9');
  expect(recordedCount(order, order.receipts[4])).toBe('5');
});

it('shows only the saved cross-order evidence for the referred Receiver and keeps uncertainty visible', () => {
  const order = recordedOrder();
  order.revision = '17';
  const referral: ReceiptReviewRecord = {
    revision: '17',
    actor: 'Receiving',
    recorded_at: '2026-12-17T14:03:00Z',
    recorded_quantity: '9',
    related_revisions: ['8', '10', '12', '16'],
    review: {
      kind: 'count_review',
      posted_revision: '6',
      receiver_number: '000117',
      counted_quantity: '8',
      reason: 'Moved after recount',
    },
  };
  order.receipt_reviews = [referral];
  const text = () =>
    renderToStaticMarkup(createElement(ReceiptReviewLog, { order }))
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ');
  expect(text()).toContain('Other PO history unavailable');
  referral.other_orders = { movements: [], limited: false };
  expect(text()).toContain('No matching Companion movements on other POs');
  const movement = {
    order_id: '94',
    po_number: '002074',
    posted_revision: '6',
    receiver_number: '000121',
    stock_quantity: '3',
    stock_unit: 'EA',
    received_date: '2026-12-15',
    operation: 'receive_po' as const,
    area: 'Stores' as const,
    confidence: 'later_posting' as const,
  };
  referral.other_orders = {
    limited: true,
    movements: [
      movement,
      {
        ...movement,
        posted_revision: '8',
        operation: 'reject_receipt',
        area: 'Return',
        debit_number: '000787',
        confidence: 'check_sequence',
      },
      { ...movement, posted_revision: '9', stock_unit: 'BX', confidence: 'check_unit' },
    ],
  };
  const summary = text();
  expect(summary).toContain('PO 002074 · Receiver 000121 · Rev 6');
  expect(summary).toContain('Later Companion posting');
  expect(summary).toContain('Debit 000787');
  expect(summary).toContain('Check sequence');
  expect(summary).toContain('Check stock unit');
  expect(summary).toContain('Other PO history incomplete');
  const workbook = receiverWorkbook(receiverPacket(order, '000117'));
  const related = workbook.sheets.find((sheet) => sheet.name === 'Other PO movements')!;
  expect(related.rows).toHaveLength(3);
  expect(related.rows[0]).toEqual(
    expect.arrayContaining(['002074', '000121', '6', 'EA', 'Later Companion posting']),
  );
  expect(JSON.stringify(receiverWorkbook(receiverPacket(order, '000119')))).not.toContain('002074');
});

it('keeps disputed slips visible with the corrected count and excludes returns from the difference', () => {
  const order = recordedOrder();
  order.receipts[0].slip_quantity = '10';
  order.receipts[4].slip_quantity = '4';
  const review = () =>
    renderToStaticMarkup(createElement(PurchaseReturns, { history: order })).replace(
      /<[^>]+>/g,
      ' ',
    );
  expect(review()).toContain('Count 9 EA · Slip says 10 EA · 1 EA short');
  expect(review()).toContain('Count 5 EA · Slip says 4 EA · 1 EA over');
  order.receipts[0].slip_quantity = '9';
  expect(review()).not.toContain('1 EA short');
  order.receipts[0].stock_quantity = '1';
  expect(review()).toContain('Incomplete evidence');
  expect(review()).not.toContain('Review with buyer');
});

it('binds a partial carrier pickup to one debit and preserves the earlier unanswered balance', () => {
  const order = recordedOrder();
  const debit = order.receipts[2];
  const pickup: ReceiptReviewRecord = {
    revision: '17',
    actor: 'Shipping',
    recorded_at: '2026-12-15T14:03:00Z',
    review: {
      kind: 'pickup',
      posted_revision: '10',
      receiver_number: '000117',
      carrier: 'Test freight',
      reference: 'PRO-1',
      picked_up_on: '2026-12-15',
      stock_quantity: '1',
    },
  };
  order.revision = '17';
  order.receipt_reviews = [pickup];
  const selected = receiverWorkbook(receiverPacket(order, '000117')).sheets;
  expect(selected.find((sheet) => sheet.name === 'Receiver reviews')?.rows[0]).toContain('000984');
  expect(JSON.stringify(receiverWorkbook(receiverPacket(order, '000119')))).not.toContain('PRO-1');
  expect(pickupEvidence(order, debit).remaining).toBe('1');
  const text = renderToStaticMarkup(createElement(PurchaseReturns, { history: order })).replace(
    /<[^>]+>/g,
    ' ',
  );
  expect(text).toContain('PRO-1');
  expect(text).toContain('1 EA awaiting pickup proof');
  expect(text).not.toContain('Record pickup');
  order.receipt_reviews = [{ ...pickup, review: { ...pickup.review, posted_revision: '9' } }];
  expect(pickupEvidence(order, debit).remaining).toBe('2');
  order.receipt_reviews = [pickup, pickup];
  expect(pickupEvidence(order, debit).remaining).toBeNull();
});
