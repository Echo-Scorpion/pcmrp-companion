import { expect, type Page } from '@playwright/test';
import type { PurchaseCommand, PurchaseOrder } from '../../src/service/generated/types.gen';
import { inspectionOrder, recordedOrder } from '../fixtures/receiverEvidence';
import { mockPurchaseOrders } from './purchaseOrderCases';

const receiving = { actor: 'Receiving', recorded_at: '2026-12-15T16:00:00Z' };
const buyer = { actor: 'Purchasing', recorded_at: '2026-12-17T15:00:00Z' };
const original = { receiver_number: '000117', posted_revision: '6' };

// Keep the order, price per box, original receipt and stock quantities consistent
// when adapting the standard ten-piece inspection fixture for the two larger POs.
function sizedOrder(count: '12' | '20') {
  const order = inspectionOrder();
  const [boxes, perBox, total, freight, delivered] =
    count === '12' ? ['3', '4', '54.75', '8.00', '62.75'] : ['4', '5', '73.00', '0.00', '73.00'];
  const line = order.document.lines[0];
  const amounts = { total, freight, tax: '0', delivered_total: delivered };
  Object.assign(order.document, amounts);
  Object.assign(line, {
    requested_quantity: count,
    stock_quantity: count,
    purchase_quantity: boxes,
    units_per_purchase: perBox,
    amount: total,
  });
  Object.assign(line.offer, {
    order_units: boxes,
    units_per_pack: perBox,
    quoted_total: total,
    freight,
  });
  const arrival = order.receipts[0];
  arrival.stock_quantity = count;
  arrival.terms = { ...arrival.terms!, units_per_purchase: perBox, order_at_receipt: amounts };
  order.balances[0].held_quantity = count;
  order.balances[0].holds[0].quantity = count;
  return order;
}

export function shortDelivery(page: Page) {
  const order = sizedOrder('12');
  const [arrival] = order.receipts;
  order.receipts = [];
  order.status = 'open';
  order.revision = '4';
  order.history = [{ ...order.history[0], action: 'issue_po', revision: '4', status: 'open' }];
  Object.assign(order.balances[0], { open_quantity: '12', held_quantity: '0', holds: [] });
  order.freight_summary = { approved: '8.00', assigned: '0.00', remaining: '8.00', extra: '0.00' };
  let reads = 0;
  return mockPurchaseOrders(page, {
    initialOrder: order,
    supportsReceiptReviews: true,
    lostReceipt(before, command, id) {
      // The automatic check is inconclusive. The manual read sees the verified original.
      if (++reads === 1) return before;
      expect(command).toMatchObject({
        action: 'receive_po',
        slip_quantity: '10',
        receipt: { packing_slip: 'PS-848', stock_quantity: '9', area: 'Stores' },
      });
      const saved = structuredClone(before);
      saved.revision = '6';
      saved.status = 'partial';
      saved.receipts = [
        {
          ...arrival,
          ...command.receipt!,
          ...original,
          command_id: id,
          slip_quantity: command.slip_quantity,
          freight_charged: '8.00',
        },
      ];
      saved.history.unshift({
        ...saved.history[0],
        revision: '6',
        status: 'partial',
        action: 'receive_po',
      });
      Object.assign(saved.balances[0], { usable_quantity: '9', open_quantity: '3' });
      Object.assign(saved.freight_summary!, { assigned: '8.00', remaining: '0.00' });
      return saved;
    },
  });
}

function saveReview(
  order: PurchaseOrder,
  command: Pick<PurchaseCommand, 'action' | 'receipt_review'>,
) {
  const review = command.receipt_review;
  if (!review) throw new Error('Expected a Receiver review');
  const record = {
    review,
    revision: order.revision,
    ...(review.kind === 'assignment' ? buyer : receiving),
  };
  (order.receipt_reviews ??= []).push(record);
  if (review.kind === 'inspection') {
    const hold = order.balances[0].holds[0];
    hold.inspection_required = true;
    hold.lots = [
      {
        revision: order.revision,
        lot: review.lot,
        release_quantity: review.release_quantity,
        return_quantity: review.return_quantity,
        undecided_quantity: review.undecided_quantity,
      },
    ];
  }
}

export async function labeledBoxes(page: Page) {
  const order = inspectionOrder();
  order.revision = '7';
  order.receipt_reviews = [
    {
      ...receiving,
      revision: '7',
      review: {
        ...original,
        kind: 'labels',
        recounted: false,
        boxes: [
          { area: 'Hold', quantity: '4' },
          { area: 'Hold', quantity: '6' },
        ],
      },
    },
  ];
  const service = await mockPurchaseOrders(page, {
    initialOrder: order,
    supportsReceiptReviews: true,
    onAction(saved, command) {
      expect(command.receipt_review).toMatchObject({
        ...original,
        kind: 'count_review',
        counted_quantity: '9',
      });
      saveReview(saved, command);
      const review = saved.receipt_reviews!.at(-1)!;
      review.recorded_quantity = '10';
      review.other_orders = {
        limited: false,
        movements: [
          {
            order_id: '104',
            po_number: '002104',
            receiver_number: '000123',
            posted_revision: '6',
            operation: 'receive_po',
            area: 'Stores',
            stock_quantity: '3',
            stock_unit: 'EA',
            received_date: '2026-12-15',
            confidence: 'later_posting',
          },
        ],
      };
    },
  });
  return {
    service,
    // Only the synthetic service changes. The open screen learns of it on Check label.
    inspectionChanged() {
      const current = service.order()!;
      current.revision = '8';
      current.balances[0].holds[0].correction_block = 'later_receipt';
      saveReview(current, {
        action: 'review_receipt',
        receipt_review: {
          ...original,
          kind: 'inspection',
          lot: 'ZN-4',
          plan: 'QC-2 Rev A',
          authorized: true,
          lot_quantity: '10',
          sample_quantity: '2',
          result: 'Hold for a full recount',
          release_quantity: '0',
          return_quantity: '0',
          undecided_quantity: '10',
        },
      });
    },
  };
}

export function inspectedLot(page: Page) {
  return mockPurchaseOrders(page, {
    initialOrder: sizedOrder('20'),
    supportsReceiptReviews: true,
    onAction(order, command) {
      if (command.receipt_review) {
        const review = command.receipt_review;
        if (review.kind === 'inspection')
          expect(review).toMatchObject({
            lot_quantity: '20',
            sample_quantity: '5',
            release_quantity: '12',
            return_quantity: '2',
            undecided_quantity: '6',
          });
        else
          expect(review).toMatchObject({
            kind: 'pickup',
            stock_quantity: '1',
            posted_revision: '8',
          });
        saveReview(order, command);
        return;
      }
      expect(command).toMatchObject({
        action: 'reject_receipt',
        inspection_revision: '7',
        receipt: { receiver_number: '000117', stock_quantity: '2', area: 'Return' },
      });
      order.receipts.push({
        ...command.receipt!,
        ...receiving,
        operation: 'reject_receipt',
        receiver_number: '000117',
        debit_number: '000984',
        reason: command.reason!,
        posted_revision: order.revision,
        inspection_revision: '7',
        unanswered_quantity: '2',
      });
      const balance = order.balances[0];
      balance.rejected_quantity = '2';
      balance.held_quantity = balance.holds[0].quantity = '18';
      balance.holds[0].lots![0].return_quantity = '0';
      balance.holds[0].correction_block = 'hold_processed';
    },
  });
}

export function partlyAssigned(page: Page) {
  const order = recordedOrder();
  order.revision = '19';
  const reference = 'RMA-5';
  const first = {
    order_id: order.order_id,
    po_number: order.po_number!,
    debit_number: '000984',
    reference,
    stock_quantity: '1',
    allocation_revision: '19',
  };
  const other = {
    ...first,
    order_id: '50',
    po_number: '002050',
    debit_number: '000501',
    stock_quantity: '3',
    allocation_revision: '14',
  };
  const match = {
    po_number: '002090',
    receiver_number: '000710',
    packing_slip: 'S-710',
    accepted_quantity: '5',
    stock_quantity: '1',
    received_date: '2026-12-17',
    allocations: [first, other],
  };
  const link = {
    ...match,
    order_id: '99',
    posted_revision: '12',
    agreement_reference: reference,
    allocation_revision: first.allocation_revision,
    linked_at: '2026-12-17T16:00:00Z',
    linked_by: 'Receiving',
  };
  const debit = order.receipts[2];
  debit.stock_quantity = '4';
  debit.credit = null;
  debit.replacement_order_id = null;
  debit.responses = [
    {
      ...buyer,
      reference: 'CN-101',
      resolution: 'credit_received',
      stock_quantity: '1',
      revision: '17',
    },
    {
      ...buyer,
      reference,
      resolution: 'replacement_agreement',
      stock_quantity: '2',
      revision: '18',
    },
  ];
  debit.unanswered_quantity = '1';
  debit.replacement_open_quantity = '1';
  debit.replacement_deliveries = [link];
  order.receipts[1].stock_quantity = '3';
  Object.assign(order.balances[0], { usable_quantity: '8', rejected_quantity: '4' });
  return mockPurchaseOrders(page, {
    initialOrder: order,
    supportsReceiptReviews: true,
    replacementMatches: () => ({
      debit_number: '000984',
      allocation_reference: reference,
      limited: false,
      deliveries: [match],
    }),
    onAction(saved, command) {
      const entry = saved.receipts[2];
      if (command.receipt_review) {
        expect(command.receipt_review.kind).toBe('assignment');
        saveReview(saved, command);
      } else if (command.credit) {
        expect(command).toMatchObject({
          response_quantity: '1',
          credit: { resolution: 'credit_received', reference: 'CN-102' },
        });
        entry.responses!.push({
          ...buyer,
          ...command.credit,
          stock_quantity: '1',
          revision: saved.revision,
        });
        entry.unanswered_quantity = '0';
      } else {
        expect(command.allocation).toEqual({
          reference,
          stock_quantity: '1',
          expected_unassigned: '1',
        });
        const allocations = [first, other, { ...first, allocation_revision: saved.revision }];
        entry.replacement_deliveries = [
          { ...link, allocations },
          {
            ...link,
            allocations,
            allocation_revision: saved.revision,
            linked_at: '2026-12-18T17:00:00Z',
          },
        ];
        entry.replacement_open_quantity = '0';
      }
    },
  });
}
