import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { recordedOrder } from '../../tests/fixtures/receiverEvidence';
import { FreightInvoices } from './FreightInvoices';
import type { OrderPanelProps } from './purchaseBoard';
import { evaluateCharge, invoiceComparison } from './purchaseFreight';

const cents = (n: number) => (n / 100).toFixed(2);

it('only offers freight checks to a receiver with a working operation and unambiguous arrivals', () => {
  const context = {
    instance_id: '11111111-1111-4111-8111-111111111111',
    actor_sid: 'S-1-5-21-1-2-3-1001',
  };
  const order = recordedOrder();
  order.freight_summary = { approved: '8.00', assigned: null, remaining: null, extra: '0.00' };
  const view: OrderPanelProps = {
    active: false,
    buyer: { context, onAccessLost: vi.fn() },
    record: {
      contract: 'companion-v1',
      context,
      order,
      delivery: { available: true, operations: ['receive_po'] },
    },
    prepare: true,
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
  const render = () => renderToStaticMarkup(createElement(FreightInvoices, view));
  for (const available of [true, false]) {
    for (const receive of [true, false]) {
      for (const offered of [true, false]) {
        view.record.delivery = { available, operations: offered ? ['receive_po'] : [] };
        view.receive = receive;
        expect(render().includes('Check freight in pc/MRP')).toBe(available && receive && offered);
      }
    }
  }
  view.receive = true;
  view.record.delivery = { available: true, operations: ['receive_po'] };
  const arrival = order.receipts[0];
  order.receipts.push({ ...arrival, freight_charged: '8.00' });
  const body = render();
  expect(body).toContain('Receiver 000117');
  expect(body).toContain('verify both slips');
  expect(body).not.toContain('Compare invoice');
  expect(body).not.toContain('Check freight in pc/MRP');
  order.freight_summary.remaining = '0.00';
  expect(evaluateCharge(order, 'NEXT', null).total).toBeUndefined();
});

it('quotes the same Receiver limit for ordinary and separately approved freight', () => {
  const order = recordedOrder();
  order.receipts = [];
  for (const total of [99998, 99999, 100000, 100001]) {
    for (const extra of [0, 1, Math.floor(total / 2), total]) {
      const remaining = cents(total - extra);
      order.freight_summary = { approved: remaining, remaining, assigned: '0.00', extra: '0.00' };
      const result = evaluateCharge(order, 'NEW', extra ? cents(extra) : null);
      if (total <= 99999) expect(result.total).toBe(cents(total));
      else {
        expect(result.problem).toContain('999.99');
        expect(result.total).toBeUndefined();
      }
    }
  }
});

it('refuses invoice previews when two arrivals claim the same Receiver number', () => {
  const [arrival] = recordedOrder().receipts;
  for (const first of ['0.00', '8.00', null]) {
    for (const second of ['0.00', '8.00', null]) {
      const rows = [
        { ...arrival, freight_charged: first },
        { ...arrival, freight_charged: second },
      ];
      expect(invoiceComparison(rows, '8.00')).toEqual({});
    }
  }
});

it('computes invoice variance on each subset in any display order and never substitutes a missing charge', () => {
  const [arrival] = recordedOrder().receipts;
  const charges = [0, 1, 808, 99999];
  const rows = charges.map((charge, index) => ({
    ...arrival,
    receiver_number: String(index + 1).padStart(6, '0'),
    freight_charged: cents(charge),
  }));
  for (let mask = 1; mask < 1 << rows.length; ++mask) {
    const picked = rows.filter((_, index) => mask & (1 << index));
    const payable = charges
      .filter((_, index) => mask & (1 << index))
      .reduce((sum, fee) => sum + fee);
    for (const bill of [0, payable, payable + 1, Math.max(0, payable - 1)]) {
      const expected = {
        assigned: cents(payable),
        amount: cents(bill),
        difference: cents(bill - payable),
      };
      expect(invoiceComparison(picked, cents(bill))).toEqual(expected);
      expect(invoiceComparison([...picked].reverse(), cents(bill))).toEqual(expected);
    }
    const missing = picked.map((row, index) => ({
      ...row,
      freight_charged: index ? row.freight_charged : null,
    }));
    expect(invoiceComparison(missing, '0.00')).toEqual({});
  }
});
