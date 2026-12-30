import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { recordedOrder } from '../../tests/fixtures/receiverEvidence';
import type { PurchaseOrder, QuoteDetail } from './generated/types.gen';
import { PurchasePanel } from './PurchasePanel';
import { QuoteRequestDetail } from './QuoteRequestDetail';
import { OrderNavigation } from './purchaseNavigation';
import { canPreparePurchases, canViewPurchasing, hasPermission } from './userAccess';

const context = {
  instance_id: '11111111-1111-4111-8111-111111111111',
  actor_sid: 'S-1-5-21-1-2-3-1001',
};
const receiver = {
  context,
  role: 'Operator' as const,
  contract: 'companion-v1' as const,
  permissions: {
    assign_part_types: false,
    manage_part_types: false,
    manage_users: false,
    submit_suggestions: false,
    purchasing: true,
    prepare_purchases: false,
    approve_purchases: false,
    receive_purchases: true,
  },
};

it('allows a receiver to see orders and receive without enabling buyer or approval controls', () => {
  expect(canViewPurchasing(receiver, receiver)).toBe(true);
  expect(canPreparePurchases(receiver, receiver)).toBe(false);
  expect(hasPermission(receiver, receiver, 'receive_purchases')).toBe(true);
  expect(hasPermission(receiver, receiver, 'approve_purchases')).toBe(false);
});

it('honors the purchasing master switch and requires a matching employee context', () => {
  const disabled = {
    ...receiver,
    permissions: { ...receiver.permissions, purchasing: false, prepare_purchases: true },
  };
  expect(canPreparePurchases(receiver, disabled)).toBe(false);
  expect(hasPermission(receiver, disabled, 'receive_purchases')).toBe(false);
  const buyer = { ...receiver, permissions: { ...receiver.permissions, prepare_purchases: true } };
  expect(canPreparePurchases(receiver, buyer)).toBe(true);
  expect(
    canPreparePurchases(receiver, { ...buyer, context: { ...context, actor_sid: 'other' } }),
  ).toBe(false);
  expect(canPreparePurchases(receiver, null)).toBe(false);
});

it('preserves older quote access and administrator permissions', () => {
  const legacy = {
    ...receiver,
    permissions: { ...receiver.permissions, prepare_purchases: undefined },
  };
  expect(canPreparePurchases(receiver, legacy)).toBe(true);
  const admin = { ...receiver, role: 'Administrator' as const };
  expect(canPreparePurchases(admin, admin)).toBe(true);
});

const buyer = { context, onAccessLost: vi.fn() };
function panel(order: PurchaseOrder, prepare: boolean, approve: boolean, receive: boolean) {
  return renderToStaticMarkup(
    createElement(PurchasePanel, {
      buyer,
      prepare,
      approve,
      receive,
      record: {
        contract: 'companion-v1',
        context,
        order,
        delivery: { available: true, operations: ['issue_po', 'receive_po', 'accept_receipt'] },
      },
      active: false,
      pending: false,
      dirty: false,
      problem: '',
      edit: vi.fn(),
      open: vi.fn(),
      releases: vi.fn(),
      onDirty: vi.fn(),
      resetProblem: vi.fn(),
    }),
  );
}

it('keeps order details visible while showing only the employee’s assigned actions', () => {
  const issued = recordedOrder();
  const debit = issued.receipts.find((entry) => entry.debit_number)!;
  debit.replacement_order_id = null;
  debit.credit = null;
  const receiving = panel(issued, false, false, true);
  expect(receiving).toContain('Receive 000071');
  expect(receiving).not.toMatch(
    /Record supplier response|Create replacement draft|Revise order|Record supplier confirmation|Repeat as draft/,
  );
  const approving = panel(issued, false, true, false);
  expect(approving).toContain('Record supplier response');
  expect(approving).not.toContain('Receive 000071');
  const draft = {
    ...issued,
    status: 'draft' as const,
    po_number: null,
    issued_revision: null,
    receipts: [],
  };
  const reading = panel(draft, false, false, false);
  expect(reading).toContain('000071');
  expect(reading).not.toMatch(/Submit for approval|Cancel draft/);
  expect(panel(draft, true, false, false)).toContain('Submit for approval');
  const review = panel({ ...draft, status: 'submitted' }, false, true, false);
  expect(review).toContain('Approve and issue to pc/MRP');
  expect(review).not.toContain('Recall');
});

it('keeps RFQ comparisons and related orders available without quote editing or award controls', () => {
  const line = recordedOrder().document.lines[0];
  const request: QuoteDetail = {
    request_id: '2',
    created_at: line.offer.recorded_at,
    lines: [
      {
        part_number: line.part_number,
        description: line.description,
        stock_unit: 'EA',
        quantity: '19',
      },
    ],
    suppliers: [{ supplier_id: '002', name: 'North Supply' }],
    replies: [line.offer],
    supplier_totals: [
      {
        supplier_id: '002',
        currency: 'USD',
        quoted_lines: 1,
        total_lines: 1,
        quoted_total: '87.00',
      },
    ],
  };
  const show = (prepare: boolean) =>
    renderToStaticMarkup(
      createElement(
        OrderNavigation.Provider,
        { value: vi.fn() },
        createElement(QuoteRequestDetail, {
          request,
          authority: buyer,
          prepare,
          printing: false,
          onOpen: vi.fn(),
          onSaved: vi.fn(),
        }),
      ),
    );
  const read = show(false);
  expect(read).toContain('Related orders');
  expect(read).toContain('87.00 USD');
  expect(read).not.toMatch(/Edit reply|Enter quote from|Create draft PO/);
  expect(show(true)).toContain('Create draft PO');
});

it('shows the obligation separately and limits delivery links to receivers while a balance remains', () => {
  const order = recordedOrder();
  const debit = order.receipts.find((entry) => entry.debit_number)!;
  debit.replacement_order_id = null;
  debit.credit = { resolution: 'replacement_agreement', reference: 'RMA-42' };
  debit.replacement_open_quantity = '1';
  debit.replacement_deliveries = [
    {
      order_id: '54',
      po_number: '000215',
      receiver_number: '000510',
      posted_revision: '6',
      packing_slip: 'SHIP-1',
      received_date: '2026-12-15',
      stock_quantity: '1',
      linked_by: 'A. Receiver',
      linked_at: '2026-12-15T10:17:00Z',
    },
  ];
  const buyer = panel(order, true, true, false);
  expect(buyer).toContain('1 EA still due');
  expect(buyer).toContain('RMA-42');
  expect(buyer).toContain('PO 000215');
  expect(buyer).toContain('Receiver 000510');
  expect(buyer).not.toMatch(/Link delivery|Create replacement draft|Credit expected/);
  expect(panel(order, false, false, true)).toContain('Link delivery');
  debit.replacement_deliveries[0].stock_quantity = '2';
  debit.replacement_open_quantity = '0';
  const complete = panel(order, false, false, true);
  expect(complete).toContain('Replacement complete');
  expect(complete).not.toContain('Link delivery');
});

it('retains links to cancelled drafts and only offers a new draft to a buyer', () => {
  const order = recordedOrder();
  const debit = order.receipts.find((entry) => entry.debit_number)!;
  debit.replacement_order_id = '45';
  debit.replacement_draft_cancelled = true;
  debit.prior_replacement_order_ids = ['44'];
  const buyer = panel(order, true, false, false);
  expect(buyer).toContain('Cancelled draft #44');
  expect(buyer).toContain('Cancelled draft #45');
  expect(buyer).toContain('Create new replacement draft');
  expect(panel(order, false, true, true)).not.toContain('Create new replacement draft');
});
