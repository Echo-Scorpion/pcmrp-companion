import { expect, type Page } from '@playwright/test';
import type { PurchasePlanningReview } from '../../src/service/generated/types.gen';
import type { buyerTasksCaptions } from '../../src/service/guides/buyerTasks';
import { button, home, nav, type GuideStories } from './guideMovie';
import { mockPurchaseOrders } from './purchaseOrderCases';
import { mockBuyerTrace } from './purchaseTraceCases';
import { issued } from './splitPromiseCases';

async function orders(page: Page) {
  await home(page);
  await nav(page, 'Purchase orders').click();
}

const plan = {
  business_date: '2026-12-15',
  source_current: true,
  policy_revision: '2',
  generation_id: 'c'.repeat(64),
};

// The reduction is a separate order example. The other two alternatives
// compare the same ten open units with the same build on the same day.
function impact(kind: PurchasePlanningReview['kind']): PurchasePlanningReview {
  const change = kind === 'change';
  const cancel = kind === 'cancel';
  return {
    ...plan,
    kind,
    token: (change ? 'a' : cancel ? 'b' : 'd').repeat(64),
    lines: [
      {
        part_number: '000071',
        stock_unit: 'EA',
        open_before: change ? '6' : '10',
        open_after: change ? '3' : cancel ? '0' : '10',
        risks: [
          {
            demand_id: 'SO-2:1',
            sales_order: 'SO-2',
            root_part: change ? 'LATER-KIT' : 'KIT-4',
            need_by: '2027-01-06',
            short_before: '0',
            short_after: change ? '2' : cancel ? '10' : '0',
            late_before: '0',
            late_after: kind === 'delivery' ? '4' : '0',
          },
        ],
        risk_count: 1,
      },
    ],
  };
}

async function substituteReview(page: Page) {
  // Readiness uses the guide browser's fixed clock, even when recorded months later.
  const at = await page.evaluate(() => new Date().toISOString());
  const initialOrder = issued();
  initialOrder.revision = '19';
  const { document, balances, receipts, revision } = initialOrder;
  const line = document.lines[0];
  // The amendment is priced by the piece so seven EA is a valid order.
  Object.assign(line, { purchase_unit: 'EA', purchase_quantity: '10', units_per_purchase: '1' });
  Object.assign(line.offer, {
    price_basis: 'unit',
    price: '4.35',
    order_units: '10',
    units_per_pack: '1',
    tax_percent: '0',
    recorded_at: '2026-12-06T17:30:00Z',
  });
  Object.assign(document, { tax: '0.00', delivered_total: '55.50' });
  initialOrder.issued_document = structuredClone(document);
  Object.assign(document, {
    change: 'amend_po',
    change_reason: 'Reduce the order to seven pieces.',
    total: '30.45',
    delivered_total: '42.45',
  });
  Object.assign(line, { purchase_quantity: '7', stock_quantity: '7', amount: '30.45' });
  Object.assign(balances[0], { usable_quantity: '4', open_quantity: '6' });
  receipts.push({
    line_id: line.line_id,
    operation: 'receive_po',
    actor: 'Receiving',
    received_date: '2026-12-08',
    recorded_at: '2026-12-08T13:00:00Z',
    packing_slip: 'S-4',
    receiver_number: '000101',
    posted_revision: '16',
    stock_quantity: '4',
    area: 'Stores',
    reason: '',
  });
  initialOrder.status = 'submitted';
  initialOrder.approval_route = {
    requested_by: 'A. Reviewer',
    substitute: 'A. Buyer',
    through: '2026-12-25',
    assigned_to_me: true,
    expired: false,
    revision,
  };
  initialOrder.history.push({
    revision,
    action: 'route_approval',
    actor: initialOrder.approval_route.requested_by,
    status: 'submitted',
    recorded_at: '2026-12-08T16:00:00Z',
    reason: 'Cover this amendment while I am away.',
    assignment: initialOrder.approval_route,
  });
  return mockPurchaseOrders(page, {
    initialOrder,
    onlineWriter: false,
    approvalChoices: () => ({ today: plan.business_date, people: [], unavailable: 'none' }),
    readiness: () => ({
      posting_readiness: {
        checked_at: at,
        destination: 'approval_only',
        approve: true,
        receive: true,
        source_check: {
          outcome: 'unchanged',
          checked_at: at,
          last_success_at: at,
          overdue: false,
        },
      },
    }),
    planningReview: (kind) => {
      expect(kind).toBe('change');
      return impact(kind);
    },
    onAction: (order, command) => {
      expect(command).toMatchObject({ action: 'return', acting_for: revision });
      order.approval_route = null;
      order.status = 'draft';
    },
  });
}

function deliveryReview(page: Page) {
  const initialOrder = issued(true);
  initialOrder.proposal_revision = initialOrder.revision;
  return mockPurchaseOrders(page, {
    initialOrder,
    supportsSplitPromises: true,
    planningReview: (kind) => {
      expect(['cancel', 'delivery']).toContain(kind);
      return impact(kind);
    },
    onAction: (order, command) => {
      expect(command).toMatchObject({
        action: 'accept_schedule',
        planning_token: impact('delivery').token,
      });
      order.accepted_schedule = {
        actor: 'A. Buyer',
        recorded_at: '2026-12-15T17:00:00Z',
        proposal_revision: order.proposal_revision!,
        decision_revision: order.revision,
        confirmation: order.confirmation!,
        review_lines: [],
      };
    },
  });
}

function blanketReview(page: Page) {
  const initialOrder = issued();
  const { document } = initialOrder;
  const line = document.lines[0];
  initialOrder.status = 'blanket';
  initialOrder.po_number = null;
  initialOrder.issued_revision = null;
  Object.assign(document, {
    blanket: true,
    related_document: 'B-100',
    delivery_date: '2027-01-03',
    total: '435.00',
    tax: '21.75',
    delivered_total: '468.75',
  });
  Object.assign(line, {
    purchase_quantity: '20',
    requested_quantity: '100',
    stock_quantity: '100',
    amount: '435.00',
    expected_date: document.delivery_date,
  });
  Object.assign(line.offer, { order_units: '20', quoted_total: '435.00' });
  initialOrder.balances[0].open_quantity = '100';
  initialOrder.agreement = {
    release_count: 2,
    pending_count: 1,
    balances: [{ part_number: '000071', committed: '70', reserved: '20', remaining: '10' }],
  };
  return mockPurchaseOrders(page, {
    initialOrder,
    planningReview: (kind) => {
      expect(kind).toBe('agreement');
      return {
        ...plan,
        kind,
        token: 'f'.repeat(64),
        lines: [
          {
            part_number: '000071',
            stock_unit: 'EA',
            open_before: '10',
            open_after: '2',
            risk_count: 0,
            risks: [],
            forecast: {
              issued: '70',
              reserved: '20',
              by_expiry: '8',
              expires: '2027-01-03',
              first_beyond: '2027-01-15',
              beyond: '5',
              undated: '2',
              at_risk: '0',
              uncovered: '0',
              exhausted_on: null,
            },
          },
        ],
      };
    },
  });
}

export const buyerTasksStories: GuideStories<typeof buyerTasksCaptions> = {
  async 'buyer-task-substitute'(film, page) {
    const service = await substituteReview(page);
    await orders(page);
    await film.click(
      button(page.getByRole('navigation', { name: 'Purchase order views' }), 'Awaiting approval'),
    );
    const assignment = page.getByRole('group', { name: 'Temporary approval' });
    await expect(assignment).toContainText(
      'Assigned to you · For A. Reviewer · Through Dec 25, 2026',
    );
    await film.show(assignment);
    await film.click(button(page, 'Posting readiness'));
    const readiness = page.getByRole('dialog', { name: 'Posting readiness' });
    const amendment = readiness.getByRole('row', { name: /Amendment/ });
    await expect(amendment).toContainText('Not enabled');
    await film.show(readiness.getByText(/Approvals stay in Companion/));
    await film.show(amendment);
    await page.keyboard.press('Escape');
    const changes = page.getByRole('table', { name: 'Changes in saved proposal' });
    const stock = changes.getByRole('row').filter({ hasText: '000071 · Stock' });
    await expect(stock.getByRole('cell')).toHaveText(['10 EA', '7 EA']);
    await film.show(stock);
    await film.click(button(page, 'Review demand impact'));
    const review = page.getByRole('dialog', { name: 'Demand impact · PO 002071' });
    const effect = review.getByRole('region', { name: 'Effect on demand' });
    await expect(effect).toContainText('6 → 3 EA open');
    await expect(effect).toContainText('SO-2 · LATER-KIT');
    await expect(effect).toContainText('Short 0 → 2 EA');
    await film.show(effect);
    await page.keyboard.press('Escape');
    const sendBack = button(page, 'Return for changes');
    await expect(sendBack).toBeDisabled();
    await film.click(
      assignment.getByRole('checkbox', { name: /deciding as the named substitute/ }),
    );
    await film.click(sendBack);
    const dialog = page.getByRole('dialog', { name: 'Return for changes' });
    const reason = 'Keep two more for SO-2, due Jan 6.';
    await film.fill(dialog.getByLabel('Reason'), reason);
    await film.click(button(dialog, 'Return for changes'));
    await expect(dialog).toBeHidden();
    await expect(
      page.getByRole('status').filter({ hasText: 'Returned for changes' }),
    ).toBeVisible();
    await film.click(page.locator('.po-panel summary').filter({ hasText: /^\s*History ·/ }));
    await expect(page.getByText('Substitute assigned', { exact: true })).toBeVisible();
    await film.show(page.getByText('Returned for changes', { exact: true }));
    expect(service.actions).toMatchObject([{ action: 'return', reason }]);
    expect(service.order()?.status).toBe('draft');
    expect(service.order()?.balances[0]).toMatchObject({
      usable_quantity: '4',
      open_quantity: '6',
    });
  },
  async 'buyer-task-split-impact'(film, page) {
    const service = await deliveryReview(page);
    await orders(page);
    const split = page.getByRole('region', { name: 'Split delivery for 000071' });
    await expect(split).toContainText('10 EA promised · 4 EA late');
    await film.show(split);
    await film.click(button(page, 'Request cancellation'));
    const cancel = page.getByRole('dialog', { name: 'Demand impact · PO 002071' });
    const lost = cancel.getByRole('region', { name: 'Effect on demand' });
    await expect(lost).toContainText('10 → 0 EA open');
    await expect(lost).toContainText('Short 0 → 10 EA');
    await film.show(lost);
    await film.click(button(cancel, 'Close impact review'));
    await expect(cancel).toBeHidden();
    expect(service.actions).toEqual([]);
    await film.click(button(page, 'Review delivery impact'));
    const review = page.getByRole('dialog', { name: 'Delivery impact · PO 002071' });
    const effect = review.getByRole('region', { name: 'Effect on demand' });
    await expect(review).toContainText('Proposed only');
    await expect(effect).toContainText('SO-2 · KIT-4');
    await expect(effect).toContainText('Short 0 → 0 EA');
    await expect(effect).toContainText('At risk 0 → 4 EA');
    await film.show(effect);
    const accept = button(review, 'Accept dates for Planning');
    await expect(accept).toBeDisabled();
    await film.click(review.getByRole('checkbox', { name: /reviewed the dates/ }));
    await film.click(accept);
    await expect(review).toBeHidden();
    await film.show(page.getByText(/Accepted for Planning · A. Buyer/));
    expect(service.actions.map((command) => command.action)).toEqual(['accept_schedule']);
    expect(service.order()?.balances[0].open_quantity).toBe('10');
    expect(service.order()?.document.lines[0].expected_date).toBe('2027-01-06');
  },
  async 'buyer-task-blanket-forecast'(film, page) {
    const service = await blanketReview(page);
    await orders(page);
    await film.click(
      button(page.getByRole('navigation', { name: 'Purchase order views' }), 'Agreements'),
    );
    const quantities = page.getByRole('table', { name: 'Agreement quantities' });
    await expect(quantities.getByRole('cell')).toHaveText(['100 EA', '70 EA', '20 EA', '10 EA']);
    await film.show(quantities);
    const line = page
      .getByRole('table', { name: 'Purchase order lines' })
      .getByRole('row')
      .filter({ hasText: '000071' });
    await expect(line).toContainText('4.35 USD / EA');
    await film.show(line);
    await film.click(button(page, 'Forecast demand'));
    const review = page.getByRole('dialog', { name: 'Agreement forecast · B-100' });
    const effect = review.getByRole('region', { name: 'Effect on demand' });
    await expect(effect).toContainText('10 EA free');
    await film.show(effect.getByText('Needed by expiry · 8 EA'));
    await film.show(effect.getByText('2 EA could expire unused'));
    await film.show(effect.getByText('After expiry · 5 EA needed from Jan 15, 2027'));
    await film.show(effect.getByText(/Without a need date · 2 EA/));
    expect(service.actions).toEqual([]);
    expect(service.writes).toEqual([]);
  },
  async 'buyer-task-order-trace'(film, page) {
    const service = await mockBuyerTrace(page);
    await orders(page);
    await film.fill(page.getByRole('searchbox', { name: 'Find purchase orders' }), '002071');
    await expect.poll(() => service.searches.at(-1)?.search).toBe('002071');
    await expect(page.getByRole('heading', { name: 'PO 002071' })).toBeVisible();
    const order = page
      .getByRole('complementary', { name: 'Purchase order list' })
      .getByRole('button', { name: /002071/ });
    await expect(order).toHaveAttribute('aria-current', 'true');
    await expect(order).toContainText('North Supply');
    await film.show(order);
    const current = page.locator('.po-panel .po-trace');
    await film.click(current.locator('summary'));
    await film.click(button(current, 'Open revision 4'));
    const dialog = page.getByRole('dialog', { name: 'Order revision 4' });
    await expect(button(dialog, 'Print historical PO')).toBeVisible();
    const trace = dialog.locator('.po-trace');
    await film.click(trace.locator('summary'));
    const events = trace.getByRole('list', { name: 'Saved events' }).getByRole('listitem');
    const selected = events.filter({ hasText: 'Selected revision 4' });
    await film.click(button(selected, 'RFQ 103 · reply 1'));
    const reply = selected.getByRole('status');
    await expect(reply).toContainText('Requested 19 EA');
    await expect(reply).toContainText('Current reply 2');
    await film.show(reply);
    const later = events.filter({ hasText: 'After revision 4' });
    await film.show(later.filter({ hasText: 'Receiver 000117 · 10 EA · Hold' }));
    await film.click(button(trace, 'More events'));
    await film.show(later.filter({ hasText: 'Amendment posted' }));
    const receipt = later.filter({ hasText: 'Receiver 000119 · 5 EA · Stores' });
    await expect(receipt).toContainText('Issue revision 14');
    await film.show(receipt);
    const today = trace.getByRole('region', { name: 'Current commitments' });
    await expect(today).toContainText('Last verified posting · Received · Revision 16');
    await expect(today).toContainText('Debit 000984 · awaiting supplier response');
    await film.show(today);
    expect(service.actions).toEqual([]);
    expect(service.writes).toEqual([]);
  },
};
