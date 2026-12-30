import { expect, it } from 'vitest';
import { recordedOrder } from '../../tests/fixtures/receiverEvidence';
import { evaluateCharge, invoiceComparison } from './purchaseFreight';

function order() {
  const example = recordedOrder();
  example.document.delivered_total = '97.6';
  example.freight_summary = { approved: '12', assigned: '14.30', remaining: '0.00', extra: '2.30' };
  example.receipts[0].freight_charged = '12.00';
  example.receipts.at(-1)!.freight_charged = '2.30';
  return example;
}

it('uses the PO remainder for the normal receipt and requires review for a new charge', () => {
  const po = order();
  expect(evaluateCharge(po, 'NEXT', null)).toEqual({ total: '0.00' });
  expect(evaluateCharge(po, 's-091', '2.50').problem).toMatch(/slip/i);
  for (const value of ['0', '1.001', '-2', '1e2', '1000', '']) {
    expect(evaluateCharge(po, 'NEXT', value).problem).toBeTruthy();
  }
  const limit = { currency: 'USD', amount: '100' };
  expect(evaluateCharge(po, 'NEXT', '0.10', limit)).toEqual({ total: '0.10', extra: '0.10' });
  expect(evaluateCharge(po, 'NEXT', '0.11', limit).problem).toMatch(/limit/i);
  po.freight_summary!.remaining = null;
  expect(evaluateCharge(po, 'NEXT', null).problem).toMatch(/reconcile/i);
  delete po.freight_summary;
  expect(evaluateCharge(po, 'NEXT', null).problem).toMatch(/update/i);
});

it('checks only the selected receiver charges and keeps a missing amount distinct from zero', () => {
  const po = order();
  const choices = po.receipts.filter((receipt) => receipt.operation === 'receive_po');
  expect(invoiceComparison(choices, '14.30')).toMatchObject({
    assigned: '14.30',
    difference: '0.00',
  });
  expect(invoiceComparison(choices.slice(1), '1.20').difference).toBe('-1.10');
  expect(invoiceComparison(choices, '').difference).toBeUndefined();
  expect(invoiceComparison(choices, '0').difference).toBe('-14.30');
  expect(invoiceComparison([], '8').difference).toBeUndefined();
});
