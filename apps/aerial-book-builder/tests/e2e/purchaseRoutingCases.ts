import { expect, test } from '@playwright/test';
import { recordedOrder } from '../fixtures/receiverEvidence';
import { mockPurchaseOrders } from './purchaseOrderCases';
import { openServiceWorkflow } from './serviceNavigation';

const purchasing = { annotation: { type: 'purchasing-enabled' } };
const key = 'e'.repeat(64);
const choices = { today: '2026-12-24', people: [{ name: 'Backup', key }], unavailable: null };

function submitted() {
  const order = recordedOrder();
  order.status = 'submitted';
  order.receipts = [];
  order.history = [];
  order.po_number = null;
  order.issued_revision = null;
  order.balances = [];
  return order;
}

test(
  'buyer checks role and through date before assigning a substitute without issuing @unattended',
  purchasing,
  async ({ page }, info) => {
    await page.setViewportSize({ width: 1130, height: 690 });
    const initialOrder = submitted();
    let eligible = false;
    const service = await mockPurchaseOrders(page, {
      initialOrder,
      approvalChoices: () => (eligible ? choices : { ...choices, unavailable: 'none', people: [] }),
      onAction: (order, command) => {
        if (command.action === 'route_approval') {
          order.approval_route = {
            assigned_to_me: false,
            substitute: 'Backup',
            requested_by: 'A. Reviewer',
            expired: false,
            revision: order.revision,
            through: command.substitute!.through,
          };
        } else if (command.action === 'withdraw_approval_route') order.approval_route = null;
      },
    });
    await page.goto('/');
    await openServiceWorkflow(page, 'Purchase orders');
    const open = page.getByRole('button', { name: 'Assign substitute' });
    const dialog = page.getByRole('dialog', { name: /Assign substitute/ });
    await open.click();
    await expect(dialog.getByRole('status')).toContainText('No other eligible approver');
    await expect(dialog.getByRole('combobox')).toBeHidden();
    await page.keyboard.press('Escape');
    await expect(open).toBeFocused();
    eligible = true;
    await open.press('Enter');
    await dialog.getByLabel('Qualified substitute').selectOption({ label: 'Backup' });
    await dialog.getByLabel('Reason for this assignment change').fill('Cover for leave');
    const save = dialog.getByRole('button', { name: 'Assign substitute' });
    await dialog.getByLabel('Through end of day').fill('2026-12-23');
    await expect(save).toBeDisabled();
    await dialog.getByLabel('Through end of day').fill('2026-12-25');
    await expect(save).toBeEnabled();
    expect(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
    if (process.env.COMPANION_BUYER_SCREENSHOTS)
      await page.screenshot({ path: info.outputPath('route.png') });
    await save.click();
    await expect(dialog).toBeHidden();
    const group = page.getByRole('group', { name: 'Temporary approval' });
    await expect(group).toContainText('Backup · For A. Reviewer · Through Dec 25, 2026');
    expect(service.actions).toMatchObject([
      {
        action: 'route_approval',
        substitute: { key, through: '2026-12-25' },
        reason: 'Cover for leave',
      },
    ]);
    await group.getByRole('button', { name: 'Withdraw substitute' }).click();
    const withdraw = page.getByRole('dialog', { name: /Withdraw substitute/ });
    await withdraw.getByLabel('Reason for this assignment change').fill('Reviewer available');
    await withdraw.getByRole('button', { name: 'Withdraw substitute' }).click();
    await expect(group.getByRole('button', { name: 'Assign substitute' })).toBeVisible();
    expect(service.actions.map(({ action }) => action)).toEqual([
      'route_approval',
      'withdraw_approval_route',
    ]);
    expect(service.order()?.status).toBe('submitted');
  },
);

test(
  'named substitute acknowledges whose order they are deciding before approval @unattended',
  purchasing,
  async ({ page }) => {
    const order = submitted();
    const revision = order.revision;
    order.approval_route = {
      requested_by: 'A. Reviewer',
      substitute: 'Backup',
      revision,
      through: '2026-12-25',
      expired: false,
      assigned_to_me: true,
    };
    const service = await mockPurchaseOrders(page, {
      initialOrder: order,
      onlineWriter: false,
      approvalChoices: () => choices,
      onAction: (updated) => {
        updated.approval_route = null;
        updated.status = 'approved';
      },
    });
    await page.goto('/');
    await openServiceWorkflow(page, 'Purchase orders');
    await expect(page.getByRole('group', { name: 'Temporary approval' })).toContainText(
      'Assigned to you',
    );
    const approve = page.getByRole('button', { name: 'Approve', exact: true });
    await expect(approve).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Return for changes' })).toBeDisabled();
    await page.getByRole('checkbox', { name: /deciding as the named substitute/ }).check();
    await approve.click();
    await expect(page.getByText('Approved · release required')).toBeVisible();
    expect(service.actions).toMatchObject([{ action: 'approve', acting_for: revision }]);
    expect(service.order()?.po_number).toBeNull();
  },
);
