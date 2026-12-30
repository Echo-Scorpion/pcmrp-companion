import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { inspectionOrder, recordedOrder } from '../../tests/fixtures/receiverEvidence';
import type { DeliverySupport, PurchaseOrder } from './generated/types.gen';
import type { OrderPanelProps } from './purchaseBoard';
import { PurchasePanel } from './PurchasePanel';
import { PurchaseReturns } from './PurchaseReturns';

function review(
  order: PurchaseOrder,
  delivery: DeliverySupport = { available: true, operations: ['reject_receipt', 'accept_receipt'] },
  access: Partial<Pick<OrderPanelProps, 'receive' | 'approve' | 'purchaseMode'>> = {},
) {
  const context = {
    instance_id: '11111111-1111-4111-8111-111111111111',
    actor_sid: 'S-1-5-21-1-2-3-1001',
  };
  const page = createElement(PurchasePanel, {
    buyer: { context, onAccessLost: vi.fn() },
    record: {
      contract: 'companion-v1',
      context,
      order,
      delivery,
    },
    active: false,
    prepare: false,
    approve: false,
    receive: true,
    pending: false,
    dirty: false,
    problem: '',
    edit: vi.fn(),
    open: vi.fn(),
    releases: vi.fn(),
    onDirty: vi.fn(),
    resetProblem: vi.fn(),
    ...access,
  });
  return renderToStaticMarkup(page)
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ');
}

function postedReturn(quantity = '2', held = '8') {
  const order = inspectionOrder();
  const debit = recordedOrder().receipts[2];
  order.revision = '8';
  order.status = held === '0' ? 'received' : 'partial';
  order.receipts.push({
    ...debit,
    stock_quantity: quantity,
    posted_revision: '8',
    credit: null,
    replacement_order_id: null,
  });
  order.history.unshift({
    ...order.history[0],
    revision: '8',
    status: order.status,
    action: 'reject_receipt',
  });
  const [balance] = order.balances;
  balance.rejected_quantity = quantity;
  balance.held_quantity = held;
  if (held === '0') balance.holds = [];
  else {
    balance.holds[0].quantity = held;
    balance.holds[0].correction_block = 'hold_processed';
  }
  return order;
}

it('keeps the other eight on Hold when two of ten are posted back before release', () => {
  const text = review(postedReturn());
  expect(text).toContain('PO 002071 · 0 EA due on this line');
  expect(text).toContain('0 EA usable · 8 EA on Hold');
  expect(text).toContain('Return posted · 2 EA from Hold');
  expect(text).toContain('Debit 000984');
  expect(text).toContain('Receiver 000117 · Slip 00081');
  expect(text).toContain('Pickup unconfirmed');
  expect(text).toContain('Shipping');
  expect(text).toContain('Credit expected');
  expect(text).not.toMatch(/Credit received|Returned to supplier|Payment received/);
});

it('keeps released stock eligible and an unrelated open quantity separate from the return', () => {
  const order = postedReturn('2', '0');
  const released = { ...recordedOrder().receipts[1], posted_revision: '7', stock_quantity: '8' };
  order.receipts.splice(1, 0, released);
  order.balances[0].usable_quantity = '8';
  const complete = review(order);
  expect(complete).toContain('8 EA usable · 0 EA on Hold');
  expect(complete).toContain('Closed to receipts');
  expect(complete).toContain('No replacement linked');
  order.status = 'partial';
  order.document.lines[0].stock_quantity = '15';
  order.document.lines[0].purchase_quantity = '3';
  order.balances[0].open_quantity = '5';
  expect(review(order)).toContain('PO 002071 · 5 EA due on this line');
  order.status = 'cancelled';
  expect(review(order)).toContain('5 EA cancelled');
  expect(review(order)).not.toContain('5 EA due on this line');
});

it('identifies the actual inspection options separately from order entry and approval', () => {
  const held = inspectionOrder();
  const release: DeliverySupport = { available: true, operations: ['accept_receipt'] };
  const practice = review(held, release, { purchaseMode: 'detached' });
  expect(practice).toContain('Detached pc/MRP practice copy');
  expect(practice).toContain('Receiver can release');
  expect(practice).not.toContain('Receiver can release, return');
  expect(practice).toContain('Keep rejected pieces on Hold until handoff');
  expect(practice).toContain('Hold is unavailable for production');
  const reader = review(held, release, { receive: false, purchaseMode: 'practice' });
  expect(reader).toContain('UTEM-Practice');
  expect(reader).toContain('Ask a receiver');
  expect(reader).not.toContain('Return to vendor');
  const none: DeliverySupport = { available: false, operations: [] };
  const blocked = review(postedReturn(), none, { purchaseMode: 'service', approve: true });
  expect(blocked).toContain('Production posting disabled');
  expect(blocked).toContain('No receipt posting here');
  expect(blocked).not.toContain('practice copy');
  expect(blocked).toContain('Record supplier response');
  const unverified = review(held, release, { purchaseMode: 'service' });
  expect(unverified).toContain('Verify pc/MRP destination');
  expect(unverified).not.toContain('Detached');
  expect(review(held, { available: false, operations: ['reject_receipt'] })).toContain(
    'No receipt posting here',
  );
});

it('closes a fully returned line without counting two purchase boxes as two stock units', () => {
  const text = review(postedReturn('10', '0'));
  expect(text).toContain('2 box');
  expect(text).toContain('5 EA per box');
  expect(text).toContain('Return posted · 10 EA from Hold');
  expect(text).toContain('PO 002071 · 0 EA due on this line');
  expect(text).toContain('0 EA usable · 0 EA on Hold');
  expect(text).toContain('Pickup unconfirmed');
  expect(text).not.toContain('Return posted · 2 box');
});

function correctedCount() {
  const order = inspectionOrder();
  order.receipts.push({
    ...recordedOrder().receipts[3],
    posted_revision: '8',
    stock_quantity: '2',
  });
  order.revision = '8';
  const [balance] = order.balances;
  balance.held_quantity = balance.holds[0].quantity = '8';
  balance.open_quantity = '2';
  return order;
}

it('distinguishes a corrected count from a return and uses the current open balance', () => {
  const text = review(correctedCount());
  expect(text).toContain('Count corrected · 2 EA');
  expect(text).toContain('PO 002071 · 2 EA due on this line');
  expect(text).toContain('0 EA usable · 8 EA on Hold');
  expect(text).toContain('No return or debit');
  expect(text).not.toMatch(/Pickup unconfirmed|Credit expected/);
  // Another receipt may already have covered the units that reopened.
  const later = review(recordedOrder());
  expect(later).toContain('Count corrected · 1 EA');
  expect(later).toContain('PO 002071 · 6 EA due on this line');
});

function expectIncomplete(order: PurchaseOrder) {
  const text = review(order);
  expect(text).toContain('Incomplete evidence. Receiving must check the Receiver and packing slip');
  expect(text).not.toMatch(/Return posted · [\d.]+ EA from Hold|Count corrected ·|Credit expected/);
  expect(text).not.toMatch(/EA usable · [\d.]+ EA on Hold|due on this line/);
}

it('cannot return two and hold eight against an arrival of one', () => {
  const order = postedReturn();
  order.receipts[0].stock_quantity = '1';
  expectIncomplete(order);
});

it('cannot correct nine of ten while eight remain held and two are due', () => {
  const order = correctedCount();
  order.receipts[1].stock_quantity = '9';
  expectIncomplete(order);
  order.receipts.pop();
  expectIncomplete(order);
});

it('reconciles each Receiver even when their combined Hold quantity still matches', () => {
  const order = postedReturn();
  const [arrival] = order.receipts;
  const [balance] = order.balances;
  arrival.stock_quantity = '5';
  balance.holds[0].quantity = '3';
  const other = { receiver_number: '000118', packing_slip: '00082' };
  order.receipts.push({ ...arrival, ...other, posted_revision: '10' });
  order.revision = '10';
  balance.holds.push({ ...other, received_date: arrival.received_date, quantity: '5' });
  expect(review(order)).toContain('Return posted · 2 EA from Hold');
  balance.holds[0].quantity = '5';
  balance.holds[1].quantity = '3';
  expectIncomplete(order);
  balance.holds[1].receiver_number = arrival.receiver_number;
  expectIncomplete(order);
});

it('shows the other Receiver and slip still on Hold during verification and in history', () => {
  const order = postedReturn();
  const [arrival] = order.receipts;
  arrival.stock_quantity = '2';
  const other = { receiver_number: '000118', packing_slip: '00082' };
  order.receipts.push({ ...arrival, ...other, stock_quantity: '8', posted_revision: '10' });
  order.revision = '11';
  order.balances[0].holds = [{ ...other, received_date: arrival.received_date, quantity: '8' }];
  order.status = 'uncertain';
  order.pending_operation = 'accept_receipt';
  const pending = review(order);
  expect(pending).toContain('Receiver 000117 · Slip 00081');
  expect(pending).toContain('Receiver 000118 · Slip 00082 · 8 EA on Hold');
  expect(pending).toContain('Return posted · 2 EA from Hold');
  expect(pending).not.toContain('Receiver 000117 · Slip 00081 · 8 EA on Hold');
  const history = renderToStaticMarkup(createElement(PurchaseReturns, { history: order }));
  expect(history).toContain('Receiver 000118 · Slip 00082 · 8 EA on Hold');
  expect(history).not.toContain('<button');
});

it('matches direct Stores receipts and inspection releases to the usable quantity', () => {
  const direct = inspectionOrder();
  direct.receipts[0].area = 'Stores';
  direct.balances[0].usable_quantity = '10';
  direct.balances[0].held_quantity = '0';
  direct.balances[0].holds = [];
  direct.status = 'received';
  expect(review(direct)).not.toMatch(/Incomplete evidence|Check return|Credit expected/);
  const mixed = recordedOrder();
  expect(review(mixed)).toContain('10 EA usable · 2 EA on Hold');
  expect(review(mixed)).toContain('Return posted · 2 EA from Hold');
  mixed.receipts[4].stock_quantity = '4';
  expectIncomplete(mixed);
  mixed.receipts[4].stock_quantity = '5';
  mixed.receipts.splice(1, 1);
  expectIncomplete(mixed);
});

it('allows a stock-only release but requires an exact purchase quantity for a return', () => {
  const order = postedReturn();
  order.receipts.splice(1, 0, {
    ...recordedOrder().receipts[1],
    stock_quantity: '0.001',
    posted_revision: '7',
  });
  const [balance] = order.balances;
  balance.usable_quantity = '0.001';
  balance.held_quantity = balance.holds[0].quantity = '7.999';
  expect(review(order)).toContain('0.001 EA usable · 7.999 EA on Hold');
  // 2.001 EA would take 0.4002 of a five-piece box, despite a balanced stock total.
  order.receipts[2].stock_quantity = balance.rejected_quantity = '2.001';
  balance.held_quantity = balance.holds[0].quantity = '7.998';
  expectIncomplete(order);
});

it('rejects duplicate arrivals, wrong movements and inexact stock units', () => {
  for (const change of [
    (order: PurchaseOrder) => {
      order.receipts.splice(1, 0, { ...order.receipts[0], posted_revision: '7' });
    },
    (order: PurchaseOrder) => {
      order.receipts[0].area = 'Stores';
    },
    (order: PurchaseOrder) => {
      order.receipts[0].terms!.stock_unit = 'BOX';
    },
    (order: PurchaseOrder) => {
      order.receipts[0].terms!.units_per_purchase = '4';
    },
    (order: PurchaseOrder) => {
      order.receipts[0].stock_quantity = 'NaN';
    },
    (order: PurchaseOrder) => {
      order.balances[0].holds[0].received_date = '2026-12-01';
    },
    (order: PurchaseOrder) => {
      order.receipts[1].stock_quantity = order.balances[0].rejected_quantity = '2.0001';
      order.balances[0].held_quantity = order.balances[0].holds[0].quantity = '7.9999';
    },
  ]) {
    const order = postedReturn();
    change(order);
    expectIncomplete(order);
  }
});

it('keeps a confirmed supplier credit separate from payment, pickup and a reorder', () => {
  const order = recordedOrder();
  const text = review(order);
  expect(text).toContain('Credit received · CN-005');
  expect(text).toContain('Payment unconfirmed');
  expect(text).toContain('Pickup unconfirmed');
  expect(text).toContain('Open replacement #00044');
  expect(text).toContain('Buyer checks the separate order');
  expect(text).not.toContain('Replacement complete');
});

it('shows the line balance once and keeps each debit with its own supplier response', () => {
  const order = postedReturn();
  order.revision = '10';
  order.receipts.push({
    ...order.receipts[1],
    posted_revision: '10',
    stock_quantity: '1',
    debit_number: '000985',
    credit: { resolution: 'credit_received', reference: 'CN-006' },
  });
  const [balance] = order.balances;
  balance.held_quantity = balance.holds[0].quantity = '7';
  balance.rejected_quantity = '3';
  const text = review(order);
  expect(text.match(/0 EA due on this line/g)).toHaveLength(1);
  expect(text).toContain('0 EA usable · 7 EA on Hold');
  expect(text).toMatch(/Debit 000984.*Credit expected.*Debit 000985.*Credit received · CN-006/);
  expect(text.match(/Pickup unconfirmed/g)).toHaveLength(2);
});

it('counts only accepted links on a different PO against the no-charge promise', () => {
  const order = postedReturn();
  const debit = order.receipts[1];
  debit.credit = { resolution: 'replacement_agreement', reference: 'RMA-42' };
  debit.replacement_open_quantity = '2';
  const promised = review(order);
  expect(promised).toContain('No-charge replacement · RMA-42');
  expect(promised).toContain('2 EA still due');
  expect(promised).toContain('No delivery linked');
  expect(promised).toContain('Agreement adds no stock');
  expect(promised).not.toContain('Credit received');
  debit.replacement_deliveries = [
    {
      order_id: '102',
      po_number: '002081',
      receiver_number: '000123',
      posted_revision: '6',
      packing_slip: 'RET-27',
      received_date: '2026-12-14',
      stock_quantity: '1',
      linked_by: 'Receiving',
      linked_at: '2026-12-14T15:00:00Z',
    },
  ];
  debit.replacement_open_quantity = '1';
  const partial = review(order);
  expect(partial).toContain('PO 002081 · Receiver 000123');
  expect(partial).toContain('1 EA accepted · Slip RET-27');
  expect(partial).toContain('1 EA still due');
  expect(partial).toContain('PO 002071 · 0 EA due on this line');
  expect(partial).toContain('Do not receive again');
  debit.replacement_open_quantity = '0';
  expect(review(order)).not.toContain('Replacement complete');
  debit.replacement_deliveries[0].stock_quantity = '2';
  expect(review(order)).toContain('Replacement complete');
  debit.replacement_deliveries[0].po_number = '002071';
  expect(review(order)).toContain('Check the replacement PO and Receiver');
  expect(review(order)).not.toContain('Replacement complete');
});

it('keeps an earlier movement separate from an unconfirmed return or a proposed amendment', () => {
  const order = postedReturn();
  order.status = 'uncertain';
  order.pending_operation = 'reject_receipt';
  const pending = review(order);
  expect(pending).toContain('Do not return these parts twice');
  expect(pending).toContain('Last confirmed balances');
  expect(pending).not.toContain('Return to vendor');
  const history = renderToStaticMarkup(createElement(PurchaseReturns, { history: order }));
  expect(history).toContain('Historical');
  expect(history).toContain('Unconfirmed');
  expect(history).not.toContain('<button');
  order.pending_operation = null;
  expect(review(order)).toContain('Last confirmed balances');
  order.status = 'submitted';
  order.issued_document = structuredClone(order.document);
  order.document.lines[0].stock_quantity = '15';
  order.document.lines[0].purchase_quantity = '3';
  const proposal = review(order);
  expect(proposal).toContain('Issued balances');
  expect(proposal).toContain('PO 002071 · 0 EA due on this line');
});

it('asks Receiving to reconcile missing or conflicting return evidence', () => {
  for (const change of [
    (order: PurchaseOrder) => {
      order.balances = [];
    },
    (order: PurchaseOrder) => {
      order.receipts[1].debit_number = null;
    },
    (order: PurchaseOrder) => {
      order.receipts[1].posted_revision = null;
    },
    (order: PurchaseOrder) => {
      order.receipts[1].packing_slip = 'OTHER';
    },
    (order: PurchaseOrder) => {
      order.receipts[0].terms = null;
    },
    (order: PurchaseOrder) => {
      order.balances[0].holds[0].quantity = '6';
    },
    (order: PurchaseOrder) => {
      order.balances[0].rejected_quantity = '0';
    },
    (order: PurchaseOrder) => {
      order.receipts[0].receiver_number = '000118';
    },
    (order: PurchaseOrder) => {
      order.receipts.pop();
    },
  ]) {
    const order = postedReturn();
    change(order);
    const text = review(order);
    expect(text).toContain('Receiving must check the Receiver and packing slip');
    expect(text).not.toContain('Return posted · 2 EA from Hold');
    expect(text).not.toContain('Credit expected');
  }
});

it('retains the authorized debit follow-up when an older Receiver lacks its original terms', () => {
  const order = postedReturn();
  order.receipts[0].terms = null;
  const text = review(order, { available: false, operations: [] }, { approve: true });
  expect(text).toContain('Incomplete evidence');
  expect(text).toContain('Debit 000984');
  expect(text).toContain('Record supplier response');
  expect(text).not.toContain('Replacement complete');
});
