import { expect, test, type Page } from '@playwright/test';
import type { PurchaseCommand, PurchaseOrder } from '../../src/service/generated/types.gen';
import { inspectionOrder, recordedOrder } from '../fixtures/receiverEvidence';
import { mockPurchaseOrders } from './purchaseOrderCases';
import { openServiceWorkflow } from './serviceNavigation';

const enabled = { annotation: { type: 'purchasing-enabled' } };
const audit = { actor: 'Fixture receiver', recorded_at: '2026-12-17T12:00:00Z' };

async function receiving(page: Page) {
  await page.setViewportSize({ width: 1024, height: 540 });
  await page.goto('/');
  await openServiceWorkflow(page, 'Purchase orders');
  return page.getByRole('region', { name: 'Receiving', exact: true });
}

function keepReview(order: PurchaseOrder, command: PurchaseCommand) {
  if (!command.receipt_review) throw new Error('Missing review');
  const review = command.receipt_review;
  (order.receipt_reviews ??= []).push({ ...audit, revision: order.revision, review });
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

test(
  'Receiving decision guide and keyboard preview keep physical counts in stock units without posting @unattended',
  enabled,
  async ({ page }) => {
    const order = inspectionOrder();
    order.receipts[0].stock_quantity = '6';
    const balance = order.balances[0];
    balance.held_quantity = balance.holds[0].quantity = '6';
    balance.open_quantity = '4';
    const service = await mockPurchaseOrders(page, {
      initialOrder: order,
      supportsReceiptReviews: true,
    });
    const section = await receiving(page);
    const help = section.getByText('Which receiving action should I use?', { exact: true });
    const guide = section.getByText(/Correct only pieces that never arrived/);
    await expect(guide).toBeHidden();
    await help.focus();
    await help.press('Enter');
    await expect(guide).toBeVisible();
    await help.press('Enter');
    await expect(guide).toBeHidden();
    const group = section.getByRole('group', { name: 'Receiver 000117 · Slip 00081' });
    await expect(group.getByRole('button', { name: 'Record inspection' })).toBeVisible();

    const receive = section.getByRole('button', { name: 'Receive 000071' });
    await receive.focus();
    await receive.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Receive 000071' });
    await expect(dialog.getByLabel('Packing slip', { exact: true })).toBeFocused();
    const quantity = dialog.getByLabel('Quantity received');
    await expect(quantity).toHaveAccessibleDescription(/5 EA per box/);
    await quantity.fill('3');
    await expect(dialog.getByRole('status').filter({ hasText: '3 EA to Stores' })).toContainText(
      '1 EA left',
    );
    const hold = dialog.getByLabel('Hold for inspection');
    await hold.press('Space');
    await expect(dialog.getByRole('status').filter({ hasText: '3 EA to Hold' })).toContainText(
      '1 EA left',
    );
    await quantity.fill('5');
    await expect(quantity).toHaveAccessibleDescription(/up to 4 EA/);
    await expect(dialog.getByRole('button', { name: 'Receive into inspection' })).toBeDisabled();
    await quantity.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(receive).toBeFocused();
    expect(service.actions).toHaveLength(0);
  },
);

test(
  'PO8 PO9 slip dispute leaves only the physical balance open @unattended',
  enabled,
  async ({ page }) => {
    const order = inspectionOrder();
    const arrival = order.receipts[0];
    order.receipts = [];
    order.status = 'open';
    Object.assign(order.document.lines[0], { purchase_quantity: '2.4', stock_quantity: '12' });
    Object.assign(order.balances[0], { held_quantity: '0', open_quantity: '12', holds: [] });
    order.document.freight = '8.00';
    order.freight_summary = {
      approved: '8.00',
      assigned: '0.00',
      remaining: '8.00',
      extra: '0.00',
    };
    const service = await mockPurchaseOrders(page, {
      initialOrder: order,
      supportsReceiptReviews: true,
      onAction(saved, command) {
        const receipt = command.receipt!;
        saved.status = 'partial';
        saved.receipts = [
          {
            ...arrival,
            ...receipt,
            posted_revision: saved.revision,
            receiver_number: '000117',
            slip_quantity: command.slip_quantity,
            freight_charged: '8.00',
          },
        ];
        Object.assign(saved.balances[0], { usable_quantity: '9', open_quantity: '3' });
        Object.assign(saved.freight_summary!, { assigned: '8.00', remaining: '0.00' });
      },
    });
    const section = await receiving(page);
    await section.getByRole('button', { name: 'Receive 000071' }).click();
    const dialog = page.getByRole('dialog', { name: 'Receive 000071' });
    await dialog.getByLabel('Packing slip', { exact: true }).fill('CASE-8');
    await dialog.getByLabel('Quantity received').fill('9');
    await dialog.getByLabel(/Slip quantity/).fill('10');
    await expect(dialog).toContainText('1 EA short');
    await expect(dialog).toContainText('3 EA left on the PO');
    await dialog.getByRole('button', { name: 'Receive into stock' }).click();
    await expect(dialog).toHaveCount(0);
    expect(service.actions).toMatchObject([
      {
        action: 'receive_po',
        slip_quantity: '10',
        receipt: { stock_quantity: '9', area: 'Stores' },
      },
    ]);
    await expect(section.getByText(/Count 9 EA · Slip says 10 EA/)).toBeVisible();
    await section.getByText(/Receipt history ·/).click();
    await expect(section).toContainText('Slip says 10 EA · 1 EA short');
    await section.getByRole('button', { name: 'Receive 000071' }).click();
    await expect(dialog.getByLabel('Quantity received')).toHaveValue('3');
    await expect(dialog).toContainText('0.00');
  },
);

test(
  'PO10 PO11 PO12 retain a decision, count review and independent pickup @unattended',
  enabled,
  async ({ page }) => {
    const order = inspectionOrder();
    Object.assign(order.document.lines[0], { stock_quantity: '20', purchase_quantity: '4' });
    order.receipts[0].stock_quantity = '20';
    order.balances[0].held_quantity = '20';
    order.balances[0].holds[0].quantity = '20';
    const service = await mockPurchaseOrders(page, {
      initialOrder: order,
      supportsReceiptReviews: true,
      onAction(value, command) {
        if (command.action === 'review_receipt') {
          keepReview(value, command);
          if (command.receipt_review?.kind === 'count_review') {
            const item = value.receipt_reviews!.at(-1)!;
            item.recorded_quantity = '20';
            item.related_revisions = ['8'];
            item.other_orders = {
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
                  confidence: 'later_posting',
                  received_date: '2026-12-14',
                },
              ],
            };
          }
          return;
        }
        expect(command.action).toBe('reject_receipt');
        expect(command.inspection_revision).toBe('7');
        expect(command.reason).toBe('Inspection');
        const movement = recordedOrder().receipts[2];
        value.receipts.push({
          ...movement,
          ...command.receipt!,
          reason: command.reason ?? '',
          receiver_number: '000117',
          posted_revision: value.revision,
          inspection_revision: '7',
          credit: null,
          replacement_order_id: null,
        });
        const balance = value.balances[0];
        balance.rejected_quantity = '2';
        balance.held_quantity = '18';
        const hold = balance.holds[0];
        hold.quantity = '18';
        hold.lots![0].return_quantity = '0';
        hold.correction_block = 'hold_processed';
      },
    });
    const section = await receiving(page);
    const dialog = page.getByRole('dialog');
    await section.getByRole('button', { name: 'Record inspection' }).click();
    await dialog.getByLabel('Lot', { exact: true }).fill('LOT-20');
    await dialog.getByLabel(/Approved plan/).fill('PLAN-7');
    await dialog.getByLabel(/Lot quantity/).fill('20');
    await dialog.getByLabel(/Sample inspected/).fill('5');
    await dialog.getByLabel('Inspection result').fill('Two failed');
    await dialog.getByLabel(/Approved for release/).fill('12');
    await dialog.getByLabel(/Rejected/).fill('2');
    const record = dialog.getByRole('button', { name: 'Record inspection' });
    await expect(record).toBeDisabled();
    await expect(dialog.getByRole('status')).toContainText('6 EA undecided');
    await dialog.getByRole('checkbox').check();
    await expect(record).toBeInViewport();
    await record.click();
    await expect(section).toContainText('20 EA on hold');
    await section.getByRole('button', { name: /Return to vendor 000071/ }).click();
    await dialog.getByLabel('Reason').fill('Inspection');
    await dialog.getByLabel(/Quantity from inspection/).fill('3');
    const post = dialog.getByRole('button', { name: 'Return to vendor' });
    await expect(post).toBeDisabled();
    await dialog.getByLabel(/Quantity from inspection/).fill('2');
    await post.click();
    await expect(section).toContainText('Pickup unconfirmed');
    await section.getByRole('button', { name: 'Record pickup' }).click();
    await dialog.getByLabel('Carrier', { exact: true }).fill('Test carrier');
    await dialog.getByLabel(/Carrier receipt/).fill('PRO-42');
    await dialog.getByLabel('Pickup date').fill(service.actions[1].receipt!.received_date);
    await dialog.getByLabel(/Picked up/).fill('2');
    await dialog.getByRole('button', { name: 'Record pickup' }).click();
    await expect(section).toContainText('PRO-42');
    await expect(section).not.toContainText('Pickup unconfirmed');
    await section.getByRole('button', { name: 'Refer count' }).click();
    await dialog.getByLabel(/Actual quantity/).fill('19');
    await dialog.getByLabel(/Why is correction blocked/).fill('Moved stock');
    await expect(dialog).toContainText('Proposed change · -1 EA');
    await dialog.getByRole('button', { name: 'Refer count' }).click();
    await section.getByText(/Receiver reviews ·/).click();
    await expect(section).toContainText('Moved stock');
    await expect(section).toContainText('PO 002104 · Receiver 000123 · Rev 6');
    await expect(section).toContainText('Later Companion posting');
    await expect(section).toContainText('18 EA on hold');
    expect(service.actions.map((item) => item.action)).toEqual([
      'review_receipt',
      'reject_receipt',
      'review_receipt',
      'review_receipt',
    ]);
  },
);

test(
  'PO13 owner and partial replies keep only the unanswered unit open @unattended',
  enabled,
  async ({ page }) => {
    const order = recordedOrder();
    const debit = order.receipts[2];
    Object.assign(debit, {
      credit: null,
      stock_quantity: '4',
      replacement_order_id: null,
      unanswered_quantity: '4',
    });
    order.receipts[1].stock_quantity = '3';
    order.balances[0].usable_quantity = '8';
    order.balances[0].rejected_quantity = '4';
    const service = await mockPurchaseOrders(page, {
      initialOrder: order,
      supportsReceiptReviews: true,
      onlineWriter: false,
      onAction(value, command) {
        if (command.receipt_review) return keepReview(value, command);
        const entry = value.receipts[2];
        const quantity = command.response_quantity!;
        (entry.responses ??= []).push({
          ...audit,
          ...command.credit!,
          stock_quantity: quantity,
          revision: value.revision,
        });
        entry.unanswered_quantity = String(Number(entry.unanswered_quantity) - Number(quantity));
        if (command.credit!.resolution === 'replacement_agreement')
          entry.replacement_open_quantity = quantity;
      },
    });
    const section = await receiving(page);
    const dialog = page.getByRole('dialog');
    await section.getByRole('button', { name: 'Assign follow-up' }).click();
    await dialog.getByLabel('Follow-up owner').fill('Fixture buyer');
    await dialog.getByLabel('Follow-up due').fill('2026-12-24');
    await dialog.getByRole('button', { name: 'Assign follow-up' }).click();
    await expect(section).toContainText('Fixture buyer');
    for (const [kind, count, reference] of [
      ['credit', '2', 'CN-02'],
      ['replacement', '1', 'RMA-1'],
    ]) {
      await section.getByRole('button', { name: 'Record supplier response' }).click();
      await dialog.getByRole('combobox').selectOption(kind);
      await dialog.getByLabel(/Quantity covered/).fill(count);
      await dialog.getByLabel(/credit reference|Agreement reference/).fill(reference);
      await dialog.getByRole('button', { name: 'Record supplier response' }).click();
      await expect(section).toContainText(reference);
    }
    await expect(section).toContainText('1 EA awaiting reply');
    await expect(section).toContainText('1 EA still due');
    expect(service.actions.filter((item) => item.receipt)).toHaveLength(0);
  },
);

test(
  'PO14 link only the three unassigned pieces of five accepted @unattended',
  enabled,
  async ({ page }) => {
    const order = recordedOrder();
    const debit = order.receipts[2];
    const reference = 'RMA-5';
    Object.assign(debit, {
      credit: { resolution: 'replacement_agreement', reference },
      stock_quantity: '3',
      replacement_open_quantity: '3',
      replacement_order_id: null,
    });
    order.receipts[1].stock_quantity = '4';
    order.balances[0].usable_quantity = '9';
    order.balances[0].rejected_quantity = '3';
    const delivery = {
      po_number: '002090',
      receiver_number: '000710',
      packing_slip: 'S-710',
      accepted_quantity: '5',
      stock_quantity: '3',
      received_date: '2026-12-16',
      allocations: [
        {
          order_id: '50',
          po_number: '002050',
          debit_number: '000501',
          reference,
          stock_quantity: '2',
        },
      ],
    };
    const service = await mockPurchaseOrders(page, {
      initialOrder: order,
      supportsReceiptReviews: true,
      replacementMatches: () => ({
        debit_number: '000984',
        allocation_reference: reference,
        limited: false,
        deliveries: [delivery],
      }),
      onAction(value, command) {
        expect(command.allocation).toEqual({
          reference,
          stock_quantity: '3',
          expected_unassigned: '3',
        });
        value.receipts[2].replacement_open_quantity = '0';
        value.receipts[2].replacement_deliveries = [
          {
            ...delivery,
            order_id: '99',
            posted_revision: '12',
            agreement_reference: reference,
            linked_at: audit.recorded_at,
            linked_by: audit.actor,
            allocations: [
              ...delivery.allocations,
              {
                order_id: value.order_id,
                po_number: value.po_number!,
                debit_number: '000984',
                reference,
                stock_quantity: '3',
              },
            ],
          },
        ];
      },
    });
    const section = await receiving(page);
    await section.getByRole('button', { name: 'Link delivery' }).click();
    const dialog = page.getByRole('dialog', { name: 'Link replacement delivery' });
    await dialog.getByLabel('Matching deliveries').selectOption('002090-000710');
    await expect(dialog).toContainText('5 EA accepted · 3 EA unassigned');
    const count = dialog.getByLabel(/Assign to this debit/);
    const confirm = dialog.getByRole('button', { name: 'Link verified delivery' });
    await count.fill('5');
    await expect(confirm).toBeDisabled();
    await count.fill('3');
    await expect(dialog).toContainText('0 EA unassigned after this link');
    await confirm.click();
    await expect(section).toContainText('Replacement complete');
    await expect(section).toContainText('5 EA total · 0 EA unassigned');
    expect(service.actions.map((item) => item.action)).toEqual(['link_replacement']);
  },
);

test(
  'PO14 finish the same agreement after assigning one and another debit assigning three @unattended',
  enabled,
  async ({ page }) => {
    const order = recordedOrder();
    order.revision = '17';
    const debit = order.receipts[2];
    const reference = 'RMA-5';
    const prior = {
      order_id: order.order_id,
      po_number: order.po_number!,
      debit_number: '000984',
      reference,
      stock_quantity: '1',
      allocation_revision: '17',
    };
    const other = {
      ...prior,
      order_id: '50',
      po_number: '002050',
      debit_number: '000501',
      stock_quantity: '3',
    };
    const match = {
      po_number: '002090',
      receiver_number: '000710',
      packing_slip: 'S-710',
      accepted_quantity: '5',
      stock_quantity: '1',
      received_date: '2026-12-16',
      allocations: [prior, other],
    };
    const linked = {
      ...match,
      order_id: '99',
      posted_revision: '12',
      agreement_reference: reference,
      allocation_revision: '17',
      linked_at: audit.recorded_at,
      linked_by: audit.actor,
    };
    debit.credit = { resolution: 'replacement_agreement', reference };
    debit.replacement_open_quantity = '1';
    debit.replacement_order_id = null;
    debit.replacement_deliveries = [linked];
    const service = await mockPurchaseOrders(page, {
      initialOrder: order,
      supportsReceiptReviews: true,
      replacementMatches: () => ({
        debit_number: '000984',
        allocation_reference: reference,
        limited: false,
        deliveries: [match],
      }),
      onAction(value, command) {
        expect(command.allocation).toEqual({
          reference,
          stock_quantity: '1',
          expected_unassigned: '1',
        });
        const allocations = [prior, other, { ...prior, allocation_revision: value.revision }];
        value.receipts[2].replacement_open_quantity = '0';
        value.receipts[2].replacement_deliveries = [
          { ...linked, allocations },
          { ...linked, allocations, allocation_revision: value.revision },
        ];
      },
    });
    const section = await receiving(page);
    await expect(section).toContainText('1 EA still due');
    await section.getByRole('button', { name: 'Link delivery' }).click();
    const dialog = page.getByRole('dialog', { name: 'Link replacement delivery' });
    await dialog.getByLabel('Matching deliveries').selectOption('002090-000710');
    await expect(dialog).toContainText('5 EA accepted · 1 EA unassigned');
    await dialog.getByLabel(/Assign to this debit/).fill('1');
    await dialog.getByRole('button', { name: 'Link verified delivery' }).click();
    await expect(section).toContainText('Replacement complete');
    await expect(section.getByText('5 EA total · 0 EA unassigned')).toHaveCount(1);
    await expect(section.getByRole('button', { name: 'Link delivery' })).toHaveCount(0);
    expect(service.actions.map((item) => item.action)).toEqual(['link_replacement']);
  },
);

test(
  'PO15 look up a saved Hold label after a transfer and require a recount @unattended',
  enabled,
  async ({ page }) => {
    await page.addInitScript(() => {
      window.print = () => {
        document.body.dataset.capturedLabel =
          document.querySelector('body > .po-label-sheet')?.textContent ?? '';
      };
    });
    const service = await mockPurchaseOrders(page, {
      initialOrder: inspectionOrder(),
      supportsReceiptReviews: true,
      onAction: keepReview,
    });
    const section = await receiving(page);
    await section.getByRole('button', { name: 'Box labels' }).click();
    const dialog = page.getByRole('dialog', { name: /Receiving labels/ });
    await dialog.getByLabel('Inspection hold box 1 quantity in EA').fill('4');
    await dialog.getByRole('button', { name: 'Add Inspection hold box' }).click();
    await dialog.getByRole('button', { name: 'Save label set' }).click();
    const print = section.getByRole('button', { name: 'Print saved labels' });
    await print.click();
    await expect(dialog).toContainText('B93-7-1');
    await dialog.getByRole('button', { name: 'Print labels' }).click();
    await expect(page.locator('body')).toHaveAttribute('data-captured-label', /B93-7-1/);
    await section.getByText('Check a box label', { exact: true }).click();
    await section.getByLabel('Box reference from this PO').fill('B93-7-1');
    const check = section.getByRole('button', { name: 'Check label', exact: true });
    await check.click();
    await expect(section).toContainText('Receiver matches the saved set');

    // A second authorized employee releases five pieces after the first check.
    const order = service.order()!;
    order.revision = '8';
    order.receipts.push(recordedOrder().receipts[1]);
    order.balances[0].held_quantity = '5';
    order.balances[0].usable_quantity = '5';
    order.balances[0].holds[0].quantity = '5';
    await check.click();
    await expect(section).toContainText('Set aside · Recount required');
    await expect(section).toContainText('Hold · Box 1 of 2 · 4 EA');
    await page.reload();
    await openServiceWorkflow(page, 'Purchase orders');
    await expect(print).toHaveCount(0);
    await section.getByRole('button', { name: 'Box labels' }).click();
    const save = dialog.getByRole('button', { name: 'Save label set' });
    await expect(save).toBeDisabled();
    await dialog.getByLabel('Stores box 1 quantity in EA').fill('5');
    await dialog.getByLabel('Inspection hold box 1 quantity in EA').fill('5');
    await expect(save).toBeDisabled();
    await dialog.getByLabel(/I recounted the boxes/).check();
    await save.click();
    await expect(section).toContainText('B93-9-1');
    expect(service.actions.map((item) => item.receipt_review?.kind)).toEqual(['labels', 'labels']);
  },
);
