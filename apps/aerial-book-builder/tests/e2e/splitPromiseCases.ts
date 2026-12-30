import { expect, test, type Page, type TestInfo } from '@playwright/test';
import type { PurchaseOrder } from '../../src/service/generated/types.gen';
import { recordedOrder } from '../fixtures/receiverEvidence';
import { mockPurchaseOrders } from './purchaseOrderCases';
import { openServiceWorkflow } from './serviceNavigation';

const purchasing = { annotation: { type: 'purchasing-enabled' } };

export function issued(confirmed = false) {
  const order = recordedOrder();
  order.status = 'open';
  order.receipts = [];
  order.history = [];
  Object.assign(order.document, {
    delivery_date: '2027-01-11',
    total: '43.50',
    tax: '2.18',
    delivered_total: '57.68',
  });
  const line = order.document.lines[0];
  Object.assign(line, {
    expected_date: '2027-01-06',
    requested_quantity: '10',
    stock_quantity: '10',
    purchase_quantity: '2',
    amount: '43.50',
  });
  Object.assign(line.offer, { order_units: '2', quoted_total: '43.50' });
  Object.assign(order.balances[0], {
    usable_quantity: '0',
    held_quantity: '0',
    rejected_quantity: '0',
    open_quantity: '10',
    holds: [],
  });
  if (confirmed) {
    order.confirmation = {
      reference: 'AC-10',
      acknowledged_on: '2026-12-09',
      split_promises: [
        { line_id: line.line_id, promised_date: '2027-01-05', stock_quantity: '6' },
        { line_id: line.line_id, promised_date: '2027-01-08', stock_quantity: '4' },
      ],
    };
  }
  return order;
}

function receiptElsewhere(order: PurchaseOrder, final = false) {
  order.status = final ? 'received' : 'partial';
  order.revision = String(Number(order.revision) + 1);
  order.balances[0].open_quantity = final ? '0' : '7';
  order.balances[0].usable_quantity = final ? '10' : '3';
  order.receipts.push({
    line_id: order.balances[0].line_id,
    packing_slip: final ? 'SLIP-7' : 'SLIP-3',
    receiver_number: final ? '000102' : '000101',
    recorded_at: '2026-12-11T12:00:00Z',
    received_date: '2026-12-11',
    actor: 'Receiving',
    reason: '',
    operation: 'receive_po',
    area: 'Stores',
    stock_quantity: final ? '7' : '3',
  });
}

async function openOrders(page: Page, initialOrder: PurchaseOrder, supportsSplitPromises = true) {
  const service = await mockPurchaseOrders(page, { initialOrder, supportsSplitPromises });
  await page.goto('/');
  await openServiceWorkflow(page, 'Purchase orders');
  return service;
}

async function capture(page: Page, info: TestInfo, name: string) {
  if (process.env.COMPANION_SPLIT_SCREENSHOTS) {
    await page.screenshot({ path: info.outputPath(name + '.png') });
  }
}

test(
  'buyer compares split promises before changing Planning and can restore imported dates @unattended',
  purchasing,
  async ({ page }, info) => {
    await page.setViewportSize({ width: 1130, height: 700 });
    const order = issued(true);
    order.proposal_revision = order.revision;
    let fresh = false;
    const token = 'e'.repeat(64);
    const service = await mockPurchaseOrders(page, {
      initialOrder: order,
      supportsSplitPromises: true,
      planningReview: (kind) => {
        expect(kind).toBe('delivery');
        return {
          kind,
          token,
          business_date: '2026-12-24',
          policy_revision: '2',
          generation_id: 'c'.repeat(64),
          source_current: fresh,
          lines: [
            {
              part_number: '000071',
              stock_unit: 'EA',
              open_before: '10',
              open_after: '10',
              risks: [
                {
                  demand_id: 'SO-2:1',
                  sales_order: 'SO-2',
                  root_part: 'KIT-4',
                  need_by: '2027-01-06',
                  short_before: '0',
                  short_after: '0',
                  late_before: '0',
                  late_after: '4',
                },
              ],
              risk_count: 1,
            },
          ],
        };
      },
      onAction: (current, command) => {
        if (command.action === 'accept_schedule') {
          current.accepted_schedule = {
            actor: 'A. Buyer',
            recorded_at: '2026-12-24T12:00:00Z',
            proposal_revision: current.proposal_revision!,
            decision_revision: current.revision,
            confirmation: current.confirmation!,
            review_lines: [],
          };
        } else if (command.action === 'withdraw_schedule') current.accepted_schedule = null;
      },
    });
    await page.goto('/');
    await openServiceWorkflow(page, 'Purchase orders');
    const open = page.getByRole('button', { name: 'Review delivery impact' });
    const dialog = page.getByRole('dialog', { name: 'Delivery impact · PO 002071' });
    const accept = dialog.getByRole('button', { name: 'Accept dates for Planning' });
    await open.click();
    await expect(dialog).toContainText('Source check required');
    await expect(accept).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(open).toBeFocused();
    expect(service.actions).toEqual([]);
    fresh = true;
    await open.press('Enter');
    await expect(dialog).toContainText('SO-2 · KIT-4');
    await expect(dialog).toContainText('At risk 0 → 4 EA');
    await expect(dialog).toContainText('Jan 5, 2027 · 6 EA');
    await expect(dialog).toContainText('Jan 8, 2027 · 4 EA');
    await expect(accept).toBeDisabled();
    await dialog.getByRole('checkbox', { name: /reviewed the dates/ }).check();
    expect(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
    await capture(page, info, 'delivery-impact');
    await accept.click();
    await expect(dialog).toBeHidden();
    expect(service.actions).toMatchObject([{ action: 'accept_schedule', planning_token: token }]);
    await expect(page.getByText(/Accepted for Planning/)).toContainText('A. Buyer');
    await open.click();
    await expect(accept).toBeHidden();
    await dialog.getByText('Restore imported dates').click();
    const withdraw = dialog.getByRole('button', { name: 'Remove accepted dates' });
    await expect(withdraw).toBeDisabled();
    await dialog
      .getByLabel('Reason for restoring imported dates')
      .fill('Supplier withdrew the split.');
    await withdraw.click();
    await expect(dialog).toBeHidden();
    expect(service.actions[1]).toMatchObject({
      action: 'withdraw_schedule',
      reason: 'Supplier withdrew the split.',
    });
    expect(service.actions).toHaveLength(2);
    await expect(page.getByText(/Accepted for Planning/)).toBeHidden();
  },
);

test(
  'buyer sees the build losing two units before approving a saved reduction @unattended',
  purchasing,
  async ({ page }, info) => {
    const order = issued();
    receiptElsewhere(order);
    order.balances[0].open_quantity = '6';
    order.balances[0].usable_quantity = '4';
    Object.assign(order.receipts[0], { stock_quantity: '4', packing_slip: 'S-4' });
    Object.assign(order.document.lines[0], {
      purchase_unit: 'EA',
      units_per_purchase: '1',
      purchase_quantity: '10',
    });
    Object.assign(order.document.lines[0].offer, {
      price_basis: 'unit',
      units_per_pack: '1',
      order_units: '10',
      price: '4.35',
    });
    order.issued_document = structuredClone(order.document);
    order.document.change = 'amend_po';
    order.document.change_reason = 'Reduce balance';
    order.status = 'submitted';
    Object.assign(order.document.lines[0], {
      purchase_quantity: '7',
      stock_quantity: '7',
      amount: '30.45',
    });
    const token = '1'.repeat(64);
    const service = await mockPurchaseOrders(page, {
      initialOrder: order,
      planningReview: (kind) => {
        expect(kind).toBe('change');
        return {
          kind,
          token,
          source_current: true,
          business_date: '2026-12-24',
          policy_revision: '1',
          generation_id: 'b'.repeat(64),
          lines: [
            {
              part_number: '000071',
              stock_unit: 'EA',
              open_before: '6',
              open_after: '3',
              risk_count: 1,
              risks: [
                {
                  demand_id: 'D-2',
                  sales_order: 'SO-2',
                  root_part: 'LATER-KIT',
                  need_by: '2027-01-04',
                  short_before: '0',
                  short_after: '2',
                  late_before: '0',
                  late_after: '0',
                },
              ],
            },
          ],
        };
      },
      onAction: (current, command) => {
        expect(command.action).toBe('approve_issue');
        current.issued_document = null;
        current.po_number = '002071';
        current.status = 'partial';
        current.balances[0].open_quantity = '3';
      },
    });
    await page.goto('/');
    await openServiceWorkflow(page, 'Purchase orders');
    const dialog = page.getByRole('dialog', { name: 'Demand impact · PO 002071' });
    await page.getByRole('button', { name: 'Review demand impact' }).click();
    await expect(dialog).toContainText('6 → 3 EA open');
    await expect(dialog).toContainText('SO-2 · LATER-KIT');
    await expect(dialog).toContainText('Short 0 → 2 EA');
    await page.keyboard.press('Escape');
    expect(service.actions).toHaveLength(0);
    await page.getByRole('button', { name: 'Approve and amend in pc/MRP' }).click();
    const approve = dialog.getByRole('button', { name: 'Approve and amend in pc/MRP' });
    await expect(approve).toBeDisabled();
    await dialog.getByRole('checkbox', { name: /reviewed the effect/ }).check();
    await capture(page, info, 'reduce-open');
    await approve.click();
    await expect(dialog).toBeHidden();
    expect(service.actions).toMatchObject([{ action: 'approve_issue', planning_token: token }]);
    await expect(page.getByText('S-4', { exact: false }).first()).toBeAttached();
  },
);

test(
  'buyer manually checks the entire amendment when a fully received item reopens @unattended',
  purchasing,
  async ({ page }) => {
    const order = issued();
    const original = order.document.lines[0];
    const active = structuredClone(original);
    active.line_id = '5a811111-1111-4222-8333-111111111112';
    active.part_number = active.offer.part_number = '000072';
    order.document.lines.push(active);
    order.balances.push({ ...order.balances[0], line_id: active.line_id });
    receiptElsewhere(order);
    receiptElsewhere(order, true);
    Object.assign(order.document, { total: '87.00', tax: '4.35', delivered_total: '103.35' });
    order.issued_document = structuredClone(order.document);
    Object.assign(original, { stock_quantity: '15', purchase_quantity: '3', amount: '65.25' });
    Object.assign(order.document, {
      change: 'amend_po',
      change_reason: 'One more box',
      total: '108.75',
      tax: '5.44',
      delivered_total: '126.19',
    });
    order.status = 'submitted';
    let current = false;
    const token = '2'.repeat(64);
    const service = await mockPurchaseOrders(page, {
      initialOrder: order,
      planningReview: (kind) => ({
        kind,
        matched: false,
        lines: [],
        source_current: current,
        business_date: '2026-12-24',
        generation_id: (current ? 'a' : 'b').repeat(64),
        policy_revision: '1',
        token: current ? token : '3'.repeat(64),
      }),
      onAction: (saved) => {
        saved.status = 'partial';
        saved.po_number = '002071';
        saved.issued_document = null;
        saved.balances[0].open_quantity = '5';
      },
    });
    await page.goto('/');
    await openServiceWorkflow(page, 'Purchase orders');
    const label = 'Approve and amend in pc/MRP';
    const open = page.getByRole('button', { name: label });
    const dialog = page.getByRole('dialog', { name: 'Demand impact · PO 002071' });
    const approve = dialog.getByRole('button', { name: label });
    const acknowledge = dialog.getByRole('checkbox', {
      name: /checked the open balance and demand separately/,
    });
    await open.click();
    await expect(dialog).toContainText('000071 · 5 EA');
    await expect(dialog).toContainText('entire amendment');
    await expect(acknowledge).toBeDisabled();
    await expect(approve).toBeDisabled();
    await page.keyboard.press('Escape');
    current = true;
    await open.click();
    await expect(acknowledge).toBeEnabled();
    await expect(approve).toBeDisabled();
    expect(service.actions).toHaveLength(0);
    await acknowledge.check();
    await approve.click();
    await expect(dialog).toBeHidden();
    expect(service.actions).toMatchObject([{ action: 'approve_issue', planning_token: token }]);
    expect(service.order()?.receipts.map((r) => r.receiver_number)).toEqual(['000101', '000102']);
  },
);

test(
  'buyer forecasts unused blanket capacity and sees demand after expiry without reserving a release @unattended',
  purchasing,
  async ({ page }, info) => {
    await page.setViewportSize({ width: 1100, height: 660 });
    const order = issued();
    order.status = 'blanket';
    order.po_number = null;
    order.issued_revision = null;
    order.document.blanket = true;
    order.document.related_document = 'B-100';
    order.document.delivery_date = '2027-01-03';
    order.document.lines[0].stock_quantity = '100';
    order.document.lines[0].purchase_quantity = '20';
    order.balances[0].open_quantity = '100';
    order.agreement = {
      release_count: 2,
      pending_count: 1,
      balances: [{ part_number: '000071', committed: '70', reserved: '20', remaining: '10' }],
    };
    const service = await mockPurchaseOrders(page, {
      initialOrder: order,
      planningReview: (kind) => {
        expect(kind).toBe('agreement');
        return {
          kind,
          token: 'a'.repeat(64),
          source_current: true,
          generation_id: 'b'.repeat(64),
          policy_revision: '3',
          business_date: '2026-12-24',
          lines: [
            {
              part_number: '000071',
              stock_unit: 'EA',
              open_before: '10',
              open_after: '2',
              risks: [],
              risk_count: 0,
              forecast: {
                issued: '70',
                reserved: '20',
                expires: '2027-01-03',
                by_expiry: '8',
                beyond: '5',
                undated: '2',
                uncovered: '0',
                first_beyond: '2027-01-15',
                at_risk: '0',
                exhausted_on: null,
              },
            },
          ],
        };
      },
    });
    await page.goto('/');
    await openServiceWorkflow(page, 'Purchase orders');
    const forecast = page.getByRole('button', { name: 'Forecast demand' });
    await forecast.click();
    const dialog = page.getByRole('dialog', { name: 'Agreement forecast · B-100' });
    await expect(dialog).toContainText('10 EA free');
    await expect(dialog).toContainText('2 EA could expire unused');
    await expect(dialog).toContainText('After expiry · 5 EA needed from Jan 15, 2027');
    await expect(dialog).toContainText('Without a need date · 2 EA');
    await expect(dialog.getByRole('button', { name: /release/i })).toHaveCount(0);
    await capture(page, info, 'agreement-forecast');
    await page.keyboard.press('Escape');
    await expect(forecast).toBeFocused();
    expect(service.actions).toEqual([]);
    expect(service.writes).toEqual([]);
  },
);

test(
  'buyer split promise shows dated stock and converts back to one date @unattended',
  purchasing,
  async ({ page }, info) => {
    const order = issued();
    const service = await openOrders(page, order);
    const line = order.document.lines[0];
    const dialog = page.getByRole('dialog', { name: 'Supplier confirmation · PO 002071' });
    const save = dialog.getByRole('button', { name: 'Save confirmation' });
    await page.getByRole('button', { name: 'Record supplier confirmation' }).click();
    await dialog.getByLabel('Supplier confirmation reference').fill('AC-10');
    await dialog.getByLabel('Acknowledged on').fill('2026-12-09');
    await dialog.getByLabel('Promised delivery').fill('2027-01-05');
    await expect(save).toBeEnabled();
    await dialog.getByRole('button', { name: 'Split delivery for 000071' }).click();
    await expect(dialog.getByLabel('Promised delivery')).toBeHidden();
    await expect(dialog.getByLabel('Delivery date 1 for 000071')).toHaveValue('2027-01-05');
    await expect(dialog).toContainText('North Supply · Requested Jan 6, 2027');
    await expect(dialog).not.toContainText('Requested Jan 11, 2027');
    await dialog.getByLabel('Stock quantity 1 for 000071').fill('6');
    await dialog.getByLabel('Delivery date 2 for 000071').fill('2027-01-05');
    await dialog.getByLabel('Stock quantity 2 for 000071').fill('4');
    await expect(dialog.getByText(/different date for each/)).toBeVisible();
    await expect(save).toBeDisabled();
    await dialog.getByLabel('Delivery date 2 for 000071').fill('2027-01-08');
    await dialog.getByRole('button', { name: 'Add delivery' }).click();
    await expect(save).toBeDisabled();
    await dialog.getByRole('button', { name: 'Remove delivery 3 for 000071' }).click();
    await expect(dialog.getByRole('status')).toContainText('10 of 10 EA scheduled · 4 EA late');
    await expect(save).toBeEnabled();
    expect(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
    await capture(page, info, 'editor');
    await save.click();
    await expect(dialog).toBeHidden();
    expect(service.actions).toHaveLength(1);
    expect(service.actions[0]).toMatchObject({
      action: 'acknowledge',
      confirmation: {
        promised_date: null,
        lines: [],
        split_promises: issued(true).confirmation!.split_promises,
      },
    });
    expect(service.order()!.document).toEqual(order.document);
    expect(service.order()!.balances).toEqual(order.balances);
    const summary = page.getByRole('region', { name: 'Split delivery for 000071' });
    await expect(summary).toContainText('Requested Jan 6, 2027');
    await expect(summary.getByRole('listitem')).toHaveText([
      'Jan 5, 2027 · 6 EA',
      'Jan 8, 2027 · 4 EA',
    ]);
    await expect(summary).toContainText('10 EA promised · 4 EA late');
    await expect(page.getByText('Split deliveries · AC-10')).toBeVisible();
    await capture(page, info, 'promise');
    await page.getByRole('button', { name: 'Update confirmation' }).click();
    await expect(save).toBeDisabled();
    await dialog.getByLabel('Stock quantity 1 for 000071').fill('06');
    await expect(save).toBeDisabled();
    await dialog.getByLabel('Shipment or tracking reference').fill('TRACK-10');
    await save.click();
    await expect(dialog).toBeHidden();
    expect(service.order()!.confirmation!.split_promises).toEqual(
      service.actions[0].confirmation!.split_promises,
    );
    await page.getByRole('button', { name: 'Update confirmation' }).click();
    await dialog.getByRole('button', { name: 'Use one date' }).click();
    await dialog.getByLabel('Promised delivery').fill('2027-01-07');
    await save.click();
    await expect(dialog).toBeHidden();
    expect(service.actions.at(-1)!.confirmation).toMatchObject({
      promised_date: '2027-01-07',
      split_promises: [],
    });
    await expect(summary).toBeHidden();
    await expect(page.getByText('Promised Jan 7, 2027 · 10 EA late')).toBeVisible();
    expect(service.order()!.document.lines[0]).toEqual(line);
  },
);

test(
  'buyer split promise preserves stale input and reviews actual remaining stock @unattended',
  purchasing,
  async ({ page }, info) => {
    const service = await openOrders(page, issued(true));
    const dialog = page.getByRole('dialog', { name: /Supplier confirmation/ });
    const save = dialog.getByRole('button', { name: 'Save confirmation' });
    const update = page.getByRole('button', { name: 'Update confirmation' });
    const refresh = page.getByRole('button', { name: 'Refresh', exact: true });
    const summary = page.getByRole('region', { name: 'Split delivery for 000071' });
    await update.click();
    await dialog.getByLabel('Supplier confirmation reference').fill('AC-7');
    receiptElsewhere(service.order()!);
    await save.click();
    await expect(dialog.getByRole('alert')).toContainText('Someone changed this order');
    await expect(dialog.getByLabel('Supplier confirmation reference')).toHaveValue('AC-7');
    expect(service.order()!.confirmation!.reference).toBe('AC-10');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await refresh.click();
    await expect(summary).toContainText('7 EA still open · Review remaining dates');
    await expect(summary).toContainText('4 EA late at confirmation');
    await capture(page, info, 'review');
    await update.click();
    await dialog.getByLabel('Supplier confirmation reference').fill('AC-7');
    await expect(dialog.getByText(/Reduce the schedule by 3/)).toBeVisible();
    await expect(save).toBeDisabled();
    await dialog.getByLabel('Stock quantity 1 for 000071').fill('2.125');
    await dialog.getByLabel('Stock quantity 2 for 000071').fill('4.875');
    await expect(dialog.getByRole('status')).toContainText('7 of 7 EA scheduled · 4.875 EA late');
    await save.click();
    await expect(dialog).toBeHidden();
    await expect(summary).toContainText('7 EA promised · 4.875 EA late');
    await expect(summary).not.toContainText('Review remaining dates');
    receiptElsewhere(service.order()!, true);
    await refresh.click();
    await expect(summary).toContainText('No open stock');
    await expect(summary).toContainText('4.875 EA late at confirmation');
    await expect(update).toBeHidden();
    await capture(page, info, 'complete');
  },
);

test(
  'buyer split promise keeps the issued date during amendment @unattended',
  purchasing,
  async ({ page }) => {
    const order = issued(true);
    order.issued_document = structuredClone(order.document);
    order.document.lines[0].expected_date = '2027-01-10';
    order.status = 'submitted';
    await openOrders(page, order);
    const summary = page.getByRole('region', { name: 'Split delivery for 000071' });
    await expect(summary).toContainText('Requested Jan 6, 2027');
    await expect(summary).toContainText('4 EA late');
    await expect(page.getByRole('button', { name: 'Update confirmation' })).toBeHidden();
  },
);

for (const mismatch of ['missing split', 'other tracking', 'later revision']) {
  test(
    'buyer split promise keeps edits on a response with ' + mismatch + ' @unattended',
    purchasing,
    async ({ page }) => {
      await mockPurchaseOrders(page, {
        initialOrder: issued(true),
        supportsSplitPromises: true,
        onAction(order) {
          if (mismatch === 'missing split') delete order.confirmation!.split_promises;
          if (mismatch === 'other tracking') order.confirmation!.tracking = 'OTHER-TRACKING';
          if (mismatch === 'later revision') order.revision = String(Number(order.revision) + 1);
        },
      });
      await page.goto('/');
      await openServiceWorkflow(page, 'Purchase orders');
      await page.getByRole('button', { name: 'Update confirmation' }).click();
      const dialog = page.getByRole('dialog', { name: /Supplier confirmation/ });
      await dialog.getByLabel('Shipment or tracking reference').fill('TRACK-10');
      await dialog.getByRole('button', { name: 'Save confirmation' }).click();
      await expect(dialog.getByRole('alert')).toContainText(
        'could not confirm the split deliveries',
      );
      await expect(dialog.getByLabel('Shipment or tracking reference')).toHaveValue('TRACK-10');
      await expect(dialog.getByLabel('Stock quantity 2 for 000071')).toHaveValue('4');
    },
  );
}

test(
  'buyer split promise requires a decision after receipts leave the same open stock @unattended',
  purchasing,
  async ({ page }) => {
    const order = issued(true);
    order.split_review_lines = [order.document.lines[0].line_id];
    const service = await mockPurchaseOrders(page, {
      initialOrder: order,
      supportsSplitPromises: true,
      onAction(saved) {
        delete saved.split_review_lines;
      },
    });
    await page.goto('/');
    await openServiceWorkflow(page, 'Purchase orders');
    const summary = page.getByRole('region', { name: 'Split delivery for 000071' });
    await expect(summary).toContainText('10 EA still open · Review remaining dates');
    await expect(summary).toContainText('4 EA late at confirmation');
    await page.getByRole('button', { name: 'Update confirmation' }).click();
    const dialog = page.getByRole('dialog', { name: /Supplier confirmation/ });
    await expect(dialog).toContainText('Confirm which dates still apply');
    expect(service.actions).toHaveLength(0);
    await dialog.getByRole('button', { name: 'Confirm remaining dates' }).click();
    await expect(dialog).toBeHidden();
    await expect(summary).not.toContainText('Review remaining dates');
    await expect(summary).toContainText('10 EA promised · 4 EA late');
    await expect(summary).not.toContainText('late at confirmation');
    expect(service.actions.map((command) => command.action)).toEqual(['acknowledge']);
  },
);

test(
  'buyer split promise requires explicit service support and keeps the legacy shortcut @unattended',
  purchasing,
  async ({ page }) => {
    const service = await openOrders(page, issued(), false);
    await page.getByRole('button', { name: 'Record supplier confirmation' }).click();
    const dialog = page.getByRole('dialog', { name: /Supplier confirmation/ });
    await expect(dialog.getByRole('button', { name: /Split delivery/ })).toBeHidden();
    await dialog.getByLabel('Supplier confirmation reference').fill('AC-SIMPLE');
    await dialog.getByLabel('Acknowledged on').fill('2026-12-09');
    await dialog.getByLabel('Promised delivery').fill('2027-01-08');
    await dialog.getByRole('button', { name: 'Save confirmation' }).click();
    await expect(dialog).toBeHidden();
    expect(service.actions[0].confirmation).not.toHaveProperty('split_promises');
    service.order()!.confirmation = issued(true).confirmation;
    await page.getByRole('button', { name: 'Refresh', exact: true }).click();
    await expect(page.getByText(/requires a compatible service/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Update confirmation' })).toBeHidden();
  },
);
