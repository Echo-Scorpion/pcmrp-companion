import { test, expect, type Page } from '@playwright/test';
import type { PurchaseTraceEvent, TraceQuote } from '../../src/service/generated/types.gen';
import { recordedOrder } from '../fixtures/receiverEvidence';
import { mockPurchaseOrders, demoQuote } from './purchaseOrderCases';
import { openServiceWorkflow } from './serviceNavigation';

export async function mockBuyerTrace(page: Page) {
  const initialOrder = recordedOrder();
  const line = initialOrder.document.lines[0];
  line.request_id = '103';
  delete initialOrder.receipts[2].credit;
  delete initialOrder.receipts[2].replacement_order_id;
  const quote = {
    ...demoQuote,
    lines: [
      {
        part_number: line.part_number,
        quantity: '19',
        stock_unit: line.stock_unit,
        description: line.description,
      },
    ],
    suppliers: [{ supplier_id: '002', name: 'North Supply' }],
    replies: [line.offer],
    supplier_totals: [],
  };
  const frozen: TraceQuote = {
    request_id: '103',
    supplier_id: '002',
    part_number: line.part_number,
    stock_quantity: '20',
    stock_unit: 'EA',
    reference: '00054',
    reply_revision: '1',
  };
  const traceEvents: PurchaseTraceEvent[] = Array.from({ length: 16 }, (_, index) => {
    const n = index + 1;
    const revision = String(n);
    const receipt = initialOrder.receipts.find((row) => row.posted_revision === revision);
    const action =
      receipt?.operation ??
      ['create', 'submit', 'approve_issue', 'issue_po'][index] ??
      (n === 13
        ? 'approve_issue'
        : n === 14
          ? 'amend_po'
          : initialOrder.receipts.find((row) => row.posted_revision === String(n + 1))!.operation);
    const confirmed = !!receipt || n === 4 || n === 14;
    return {
      ...initialOrder.history[0],
      action,
      revision,
      status:
        n === 1
          ? 'draft'
          : n === 2
            ? 'submitted'
            : !confirmed
              ? 'sending'
              : n === 4
                ? 'open'
                : 'partial',
      verified: confirmed,
      po_number: n >= 4 ? '002071' : null,
      issued_revision: n < 4 ? null : n < 14 ? '4' : '14',
      quotes:
        n === 1 || confirmed
          ? [n < 14 ? frozen : { ...frozen, reply_revision: '2', reference: '00057' }]
          : [],
      receiver_number: receipt?.receiver_number,
      debit_number: receipt?.debit_number,
    };
  });
  const original = structuredClone(initialOrder);
  original.revision = '4';
  original.issued_revision = '4';
  original.status = 'open';
  original.receipts = [];
  original.balances = [];
  original.history = [traceEvents[3]];
  const originalLine = original.document.lines[0];
  Object.assign(originalLine.offer, {
    reference: '00054',
    revision: '1',
    price: '18.25',
    quoted_total: '73.00',
  });
  originalLine.amount = '73.00';
  Object.assign(original.document, initialOrder.receipts[0].terms!.order_at_receipt);
  initialOrder.history = [...traceEvents].reverse();
  const service = await mockPurchaseOrders(page, { initialOrder, quote, traceEvents });
  service.versions.set('4', original);
  return service;
}

test(
  'buyer traces an earlier PO to two Receivers and an open debit without changing history @unattended',
  { annotation: { type: 'purchasing-enabled' } },
  async ({ page }) => {
    await page.setViewportSize({ width: 1130, height: 690 });
    const service = await mockBuyerTrace(page);
    await page.goto('/');
    await openServiceWorkflow(page, 'Purchase orders');
    const current = page.locator('.po-panel .po-trace');
    await current.locator('summary').press('Enter');
    await expect(current).toContainText('Debit 000984 · awaiting supplier response');
    const open = current.getByRole('button', { name: 'Open revision 4', exact: true });
    await open.click();
    const dialog = page.getByRole('dialog', { name: 'Order revision 4' });
    await expect(dialog.getByRole('button', { name: 'Print historical PO' })).toBeVisible();
    const trace = dialog.locator('.po-trace');
    await trace.locator('summary').press('Space');
    await expect(trace).toContainText('Selected revision 4');
    await expect(trace).toContainText('Before revision 4');
    await trace.getByRole('button', { name: 'RFQ 103 · reply 1' }).first().click();
    await expect(trace).toContainText('Requested 19 EA');
    await expect(trace).toContainText('Current reply 2');
    await trace.getByRole('button', { name: 'More events' }).click();
    const rows = trace.getByRole('listitem');
    await expect(
      rows.filter({ hasText: 'Receiver 000117' }).filter({ hasText: 'After revision 4' }).first(),
    ).toBeVisible();
    await expect(
      rows.filter({ hasText: 'Receiver 000119' }).filter({ hasText: 'After revision 4' }),
    ).toBeVisible();
    await expect(trace).toContainText('Amendment posted');
    await expect(trace).toContainText('Debit 000984 · awaiting supplier response');
    await expect(trace).toContainText('Last verified posting');
    expect(await trace.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(open).toBeFocused();
    expect(service.actions).toEqual([]);
    expect(service.writes).toEqual([]);
  },
);
