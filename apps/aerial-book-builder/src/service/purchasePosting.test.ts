import { expect, it } from 'vitest';
import { recordedOrder } from '../../tests/fixtures/receiverEvidence';
import { historyEventLabel } from './purchaseProjection';
import {
  declinedReceipt,
  nativeOrderProblem,
  packingSlipProblem,
  postingCheck,
} from './purchasePosting';

it.each([
  ['issue_po', 'PO issue', 'second PO'],
  ['amend_po', 'Amendment', 'changes'],
  ['cancel_po', 'Cancellation', 'open balance'],
  ['receive_po', 'Receipt', 'packing slip'],
  ['accept_receipt', 'Inspection release', 'stock'],
  ['reject_receipt', 'Supplier return', 'debit'],
  ['correct_receipt', 'Receipt correction', 'quantity'],
] as const)(
  'keeps the original %s on hold until the right employee can check it',
  (action, label, detail) => {
    const buyer = ['issue_po', 'amend_po', 'cancel_po'].includes(action);
    const authorized = { approve: buyer, receive: !buyer };
    const enabled = { available: true, operations: [action] };
    const ready = postingCheck(action, enabled, authorized);
    expect(ready).toMatchObject({ title: label, allowed: true, available: true });
    expect(ready.warning).toContain(detail);
    const other = postingCheck(action, enabled, { approve: !buyer, receive: buyer });
    expect(other.allowed).toBe(false);
    expect(other.instruction).toContain(buyer ? 'approver' : 'receiver');
    const unavailable = postingCheck(
      action,
      { available: true, operations: [buyer ? 'receive_po' : 'issue_po'] },
      authorized,
    );
    expect(unavailable.available).toBe(false);
    expect(unavailable.instruction).toContain('original connection');
    expect(postingCheck(action, { ...enabled, available: false }, authorized).available).toBe(
      false,
    );
  },
);

it.each([
  ['receive_po', 'Receipt requested', 'Received'],
  ['accept_receipt', 'Inspection release requested', 'Released from inspection'],
  ['reject_receipt', 'Supplier return requested', 'Return posted'],
  ['correct_receipt', 'Receipt correction requested', 'Corrected held stock'],
] as const)('does not claim %s succeeded while it was pending', (action, request, done) => {
  expect(historyEventLabel({ action, status: 'sending' })).toBe(request);
  expect(historyEventLabel({ action, status: 'uncertain' })).toMatch(/unconfirmed/);
  expect(historyEventLabel({ action, status: 'received' })).toBe(done);
});

it('identifies packing slips that cannot be posted without shortening or replacing text', () => {
  expect(packingSlipProblem('É–€' + '1'.repeat(17))).toBeNull();
  expect(packingSlipProblem('  PACK-001  ')).toBeNull();
  expect(packingSlipProblem('1'.repeat(21))).toMatch(/packing slip.*20/i);
  for (const slip of ['A❃', 'A漢', 'A\u0081', 'A\tB']) {
    expect(packingSlipProblem(slip)).toMatch(/packing slip.*Windows-1252/i);
  }
});

it('requires a USD quote before native issue or amendment without repricing an offer', () => {
  const doc = { ...recordedOrder().document, currency: 'EUR' };
  for (const action of ['issue_po', 'amend_po'] as const) {
    const problem = nativeOrderProblem(doc, action);
    expect(problem?.field).toBe('currency');
    expect(problem?.message).toMatch(/USD.*supplier/i);
    expect(nativeOrderProblem({ ...doc, currency: 'USD' }, action)).toBeNull();
  }
  expect(doc.currency).toBe('EUR');
  expect(nativeOrderProblem(doc, 'cancel_po')).toBeNull();
});

it('checks the quantity being edited and its stock equivalent before native order review', () => {
  const doc = recordedOrder().document;
  const line = doc.lines[0];
  for (const action of ['issue_po', 'amend_po'] as const) {
    line.purchase_quantity = '2000000';
    expect(nativeOrderProblem(doc, action)?.message).toMatch(/000071.*stock quantity.*10 million/i);
    line.purchase_quantity = '1.0001';
    expect(nativeOrderProblem(doc, action)?.message).toMatch(
      /000071.*purchase quantity.*three decimal/i,
    );
    line.purchase_quantity = '2.000000';
    expect(nativeOrderProblem(doc, action)).toBeNull();
  }
});

it('keeps pack and discounted prices exact when checking native stock costs', () => {
  const doc = recordedOrder().document;
  const line = doc.lines[0];
  line.units_per_purchase = line.offer.units_per_pack = '6';
  for (const action of ['issue_po', 'amend_po'] as const) {
    line.offer.price = '40.75';
    line.offer.discount_percent = '10';
    expect(nativeOrderProblem(doc, action)?.message).toMatch(/000071.*price.*per EA.*six decimal/i);
    expect(nativeOrderProblem(doc, 'cancel_po')).toBeNull();
    line.offer.price = '0.000006';
    line.offer.discount_percent = '1';
    expect(nativeOrderProblem(doc, action)?.message).toMatch(/discount.*per EA/i);
    line.offer.price = '40.74';
    expect(nativeOrderProblem(doc, action)).toBeNull();
    line.offer.price = '0';
    expect(nativeOrderProblem(doc, action)).toBeNull();
  }
});

it('checks both purchase and stock costs at the native amount boundary', () => {
  const doc = recordedOrder().document;
  const line = doc.lines[0];
  line.offer.price = '10000000';
  expect(nativeOrderProblem(doc, 'issue_po')?.message).toMatch(/stock-unit cost below 10 million/i);
  line.units_per_purchase = line.offer.units_per_pack = '0.1';
  line.offer.price = '1000000';
  expect(nativeOrderProblem(doc, 'amend_po')?.field).toBe('price');
  line.offer.price = '999999.999999';
  expect(nativeOrderProblem(doc, 'issue_po')).toBeNull();
});

it('names the field to correct before issuing, without guessing payment dates on existing orders', () => {
  const doc = recordedOrder().document;
  for (const terms of ['', 'COD', 'Net0', 'nEt  999', 'Internet', 'ÉNET', 'T'.repeat(20)])
    expect(
      nativeOrderProblem({ ...doc, terms, reference: 'É'.repeat(128) }, 'issue_po'),
    ).toBeNull();
  for (const terms of ['2/10 NET 30', 'NET 1000', 'NETTO', 'NET', 'NET 30 days', '½NET 30']) {
    for (const action of ['issue_po', 'amend_po', 'receive_po', 'reject_receipt'] as const)
      expect(nativeOrderProblem({ ...doc, terms }, action)?.message).toMatch(
        /payment terms.*review/i,
      );
    for (const action of ['accept_receipt', 'correct_receipt', 'cancel_po'] as const)
      expect(nativeOrderProblem({ ...doc, terms }, action)).toBeNull();
  }
  for (const [field, value, message] of [
    ['terms', 'T'.repeat(21), /payment terms.*20/i],
    ['reference', 'A'.repeat(129), /reference.*128/i],
    ['ship_to', 'A'.repeat(255), /ship to.*254/i],
    ['notes', '❄', /supplier instructions.*Windows-1252/i],
    ['related_document', 'Ref-漢', /related.*Windows-1252/i],
  ] as const) {
    const problem = nativeOrderProblem({ ...doc, [field]: value }, 'issue_po');
    expect(problem?.field).toBe(field);
    expect(problem?.message).toMatch(message);
  }
  doc.lines[0].purchase_unit = 'Box-001';
  expect(nativeOrderProblem(doc, 'issue_po')?.message).toMatch(/000071.*purchase unit.*6/i);
});

it('keeps a receipt editable only after its own terminal no-op on the same issued PO', () => {
  const before = recordedOrder();
  const saved = structuredClone(before);
  const original = saved.history[0];
  saved.revision = '18';
  saved.history.unshift(
    { ...original, revision: '18', action: 'conflict', reason: 'Check the packing slip.' },
    { ...original, revision: '17', status: 'sending' },
  );
  expect(declinedReceipt(before, saved, 'receive_po')).toContain('Check the packing slip.');
  saved.history[0].action = 'unavailable';
  expect(declinedReceipt(before, saved, 'receive_po')).toMatch(/unavailable/i);
  saved.history[0].action = 'above_approval_limit';
  expect(declinedReceipt(before, saved, 'receive_po')).toMatch(/limit/i);
  expect(declinedReceipt(before, saved, 'reject_receipt')).toBeNull();
  expect(declinedReceipt(before, before, 'receive_po')).toBeNull();
  for (const change of [
    { status: 'uncertain' as const, pending_operation: 'receive_po' as const },
    { status: 'sending' as const },
    { issued_revision: '17' },
    { order_id: '94' },
    { po_number: '002072' },
    { revision: '20' },
    { history: [{ ...saved.history[0], action: 'receive_po' }, ...saved.history.slice(1)] },
    { history: [saved.history[0], { ...saved.history[1], action: 'verify' }] },
  ])
    expect(declinedReceipt(before, { ...saved, ...change }, 'receive_po')).toBeNull();
});
