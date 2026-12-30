import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { inspectionOrder } from '../../tests/fixtures/receiverEvidence';
import type { OrderPanelProps } from './purchaseBoard';
import { PurchaseReceiving } from './PurchaseReceiving';
import { receiptAvailability } from './purchaseReceiptReview';

function inspectionView(): OrderPanelProps {
  const context = {
    instance_id: '11111111-1111-4111-8111-111111111111',
    actor_sid: 'S-1-5-21-1-2-3-1001',
  };
  return {
    active: false,
    buyer: { context, onAccessLost: vi.fn() },
    record: {
      contract: 'companion-v1',
      context,
      order: inspectionOrder(),
      supports_receipt_reviews: true,
      delivery: {
        available: true,
        operations: ['accept_receipt', 'reject_receipt', 'correct_receipt'],
      },
    },
    prepare: false,
    approve: false,
    receive: true,
    pending: false,
    dirty: false,
    problem: '',
    edit: vi.fn(),
    open: vi.fn(),
    releases: vi.fn(),
    resetProblem: vi.fn(),
    onDirty: vi.fn(),
  };
}

it('only advertises inspection movements that this service and the approved lot permit', () => {
  const view = inspectionView();
  const hold = view.record.order.balances[0].holds[0];
  hold.correction_block = 'hold_processed';
  hold.inspection_required = true;
  for (let mask = 0; mask < 64; ++mask) {
    const release = !!(mask & 1);
    const reject = !!(mask & 2);
    const support = !!(mask & 4);
    const available = !!(mask & 8);
    const releaseOperation = !!(mask & 16);
    const returnOperation = !!(mask & 32);
    hold.lots = [
      {
        lot: 'A',
        revision: '7',
        release_quantity: release ? '6' : '0',
        return_quantity: reject ? '4' : '0',
        undecided_quantity: String(10 - (release ? 6 : 0) - (reject ? 4 : 0)),
      },
    ];
    view.record.supports_receipt_reviews = support;
    view.record.delivery = { available, operations: [] };
    if (releaseOperation) view.record.delivery.operations.push('accept_receipt');
    if (returnOperation) view.record.delivery.operations.push('reject_receipt');
    const summary = receiptAvailability(view);
    const body = renderToStaticMarkup(createElement(PurchaseReceiving, view));
    const guide = receiveGuide(view);
    expect(guide.includes('Use Return to vendor at handoff.'), String(mask)).toBe(
      available && support && returnOperation && reject,
    );
    expect(guide.includes('Release the approved pieces to Stores.'), String(mask)).toBe(
      available && support && releaseOperation && release,
    );
    expect(guide).not.toContain('Correct only pieces');
    expect(receiveGuide({ ...view, receive: false })).toContain('Ask Receiving');
    for (const [label, verb, allowed] of [
      ['Release', 'release', available && support && releaseOperation && release],
      ['Return to vendor', 'return', available && support && returnOperation && reject],
    ] as const) {
      const name = label + ' 000071 from receiver 000117';
      const button = body
        .match(/<button\b[^>]*>/g)
        ?.find((element) => element.includes('aria-label="' + name + '"'));
      expect(button, name).toBeDefined();
      expect(button?.includes('disabled='), String(mask)).toBe(!allowed);
      expect(summary.startsWith('Receiver can') && summary.includes(verb), String(mask)).toBe(
        allowed,
      );
    }
  }
});

function receiveGuide(view: OrderPanelProps) {
  const html = renderToStaticMarkup(createElement(PurchaseReceiving, view));
  const section = html.match(
    /<details class="po-details po-receiving-guide">([\s\S]*?)<\/details>/,
  );
  expect(section).not.toBeNull();
  return section![1];
}

it('keeps unusable movements out of the instructions while explaining the safe next step', () => {
  const view = inspectionView();
  view.record.delivery.operations.push('receive_po');
  view.record.order.balances[0].open_quantity = '4';
  const open = receiveGuide(view);
  expect(open).toContain('Use Return to vendor at handoff.');
  expect(open).toContain('Release the approved pieces to Stores.');
  expect(open).toContain('Choose Hold');
  expect(open).toContain('Correct only pieces');
  for (const missing of ['accept_receipt', 'reject_receipt', 'receive_po']) {
    const delivery = view.record.delivery;
    const limited = receiveGuide({
      ...view,
      record: {
        ...view.record,
        delivery: {
          ...delivery,
          operations: delivery.operations.filter((action) => action !== missing),
        },
      },
    });
    expect(limited).not.toContain('Choose Hold');
  }
  view.record.order.balances[0].open_quantity = '0';
  expect(receiveGuide(view)).not.toContain('Choose Hold');
  for (const overrides of [
    { receive: false },
    { checkPosting: vi.fn() },
    { pending: true },
    { record: { ...view.record, order: { ...view.record.order, status: 'cancelled' as const } } },
    { record: { ...view.record, order: { ...view.record.order, status: 'received' as const } } },
    { record: { ...view.record, delivery: { available: false, operations: [] } } },
  ]) {
    const guide = receiveGuide({ ...view, ...overrides });
    expect(guide).not.toMatch(
      /Return to vendor|Release the approved|Choose Hold|Correct only pieces/,
    );
    expect(guide).toContain('Ask Receiving');
    expect(guide).toContain('Check order');
  }
});

it('keeps the receiving decision guide optional and names each Hold group by Receiver and slip', () => {
  const view = inspectionView();
  const { order } = view.record;
  const [first] = order.balances[0].holds;
  first.quantity = order.receipts[0].stock_quantity = '4';
  order.receipts.push({
    ...order.receipts[0],
    receiver_number: '000118',
    packing_slip: 'S-2',
    stock_quantity: '6',
    posted_revision: '8',
  });
  order.revision = '8';
  order.balances[0].holds.push({
    ...first,
    receiver_number: '000118',
    packing_slip: 'S-2',
    quantity: '6',
  });
  const body = renderToStaticMarkup(createElement(PurchaseReceiving, view));
  expect(body).toMatch(/<details[^>]*><summary>Which receiving action should I use\?<\/summary>/);
  expect(body).toContain('never arrived');
  expect(body).toContain('Check order');
  expect(body).toContain('aria-label="Receiver 000117 · Slip 00081"');
  expect(body).toContain('aria-label="Receiver 000118 · Slip S-2"');
  expect(body.match(/Keep rejected pieces on Hold until handoff/g)).toHaveLength(1);
});
