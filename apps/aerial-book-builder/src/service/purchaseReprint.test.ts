import { expect, it } from 'vitest';
import { recordedOrder } from '../../tests/fixtures/receiverEvidence';
import type { PurchaseOrder } from './generated/types.gen';
import { historicalCopy } from './purchaseReprint';

function issue(): PurchaseOrder {
  const order = recordedOrder();
  return {
    ...order,
    revision: '4',
    issued_revision: '4',
    status: 'open',
    receipts: [],
    history: [{ ...order.history[0], revision: '4', action: 'issue_po', status: 'open' }],
  };
}

it('distinguishes an original issue, a posted amendment and a cancelled PO in History', () => {
  const original = issue();
  const amended: PurchaseOrder = {
    ...original,
    revision: '14',
    issued_revision: '14',
    history: [{ ...original.history[0], revision: '14', action: 'amend_po' }, ...original.history],
  };
  const cancelled: PurchaseOrder = {
    ...amended,
    status: 'cancelled',
    revision: '18',
    history: [
      { ...amended.history[0], revision: '18', status: 'cancelled', action: 'cancel_po' },
      ...amended.history,
    ],
  };
  expect(historicalCopy(amended, original)).toBe('Historical copy · Superseded by revision 14');
  expect(historicalCopy(amended, amended)).toBe('Historical copy · For reference only');
  expect(historicalCopy(cancelled, original)).toBe('Historical copy · PO cancelled');
  expect(historicalCopy(cancelled, amended)).toBe('Historical copy · PO cancelled');
  expect(historicalCopy(cancelled, cancelled)).toBeNull();
  // The service caps the event list, but retains the last issued revision number.
  expect(historicalCopy({ ...cancelled, history: [] }, amended)).toContain('PO cancelled');
});

it('prevents reprints from receipts, proposals and inconsistent issued evidence', () => {
  const order = issue();
  const event = order.history[0];
  const invalid: Partial<PurchaseOrder>[] = [
    { order_id: '124' },
    { po_number: '002072' },
    { issued_revision: null },
    { issued_revision: '3' },
    { document: { ...order.document, change: 'cancel_po' } },
    { document: { ...order.document, blanket: true } },
    { status: 'approved', issued_document: order.document },
    { pending_operation: 'amend_po', status: 'uncertain' },
    { history: [] },
    { history: [{ ...event, revision: '3' }] },
    { history: [{ ...event, action: 'receive_po' }] },
    { history: [{ ...event, action: 'amend_po' }] },
    { history: [{ ...event, recorded_at: '' }] },
    { history: [{ ...event, recorded_at: '2026-12-15T12:00:00Z' }] },
  ];
  for (const patch of invalid) expect(historicalCopy(order, { ...order, ...patch })).toBeNull();
  expect(historicalCopy(recordedOrder(), recordedOrder())).toBeNull();
});
