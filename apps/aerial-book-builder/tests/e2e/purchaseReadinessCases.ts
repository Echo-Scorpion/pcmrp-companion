import { expect, test } from '@playwright/test';
import type { PurchaseListResponse } from '../../src/service/generated/types.gen';
import { recordedOrder } from '../fixtures/receiverEvidence';
import { openServiceWorkflow } from './serviceNavigation';

export type ReadinessReply = Partial<
  Pick<PurchaseListResponse, 'context' | 'delivery' | 'posting_readiness'>
> & { status?: number };

export function practice(at = new Date(Date.now() - 1000).toISOString()) {
  return {
    destination: 'practice',
    checked_at: at,
    approve: true,
    receive: true,
    source_check: {
      outcome: 'published',
      checked_at: at,
      last_success_at: at,
      overdue: false,
    },
  } as const;
}

const annotation = { type: 'purchasing-enabled' };
const query = { queue: 'all', limit: 1, include_posting_readiness: true };

export function purchaseReadinessCases(
  mockPurchaseOrders: typeof import('./purchaseOrderCases').mockPurchaseOrders,
) {
  test(
    'posting readiness keeps the current search and verified PO on a small laptop @unattended',
    { annotation },
    async ({ page }) => {
      await page.setViewportSize({ width: 950, height: 580 });
      await page.addInitScript(() => {
        window.__detachedPreview = true;
      });
      const initialOrder = recordedOrder();
      initialOrder.status = 'uncertain';
      initialOrder.pending_operation = 'receive_po';
      const service = await mockPurchaseOrders(page, {
        initialOrder,
        readiness: () => ({
          delivery: { available: true, operations: ['issue_po', 'receive_po', 'cancel_po'] },
          posting_readiness: practice(),
        }),
      });
      await page.goto('/');
      await openServiceWorkflow(page, 'Purchase orders');
      const search = page.getByRole('searchbox', { name: 'Find purchase orders' });
      await search.fill('000071');
      await expect.poll(() => service.searches.at(-1)?.search).toBe('000071');
      const heading = page.getByRole('heading', { name: 'PO 002071' });
      await expect(heading).toBeVisible();
      const count = service.searches.length;
      const open = page.getByRole('button', { name: 'Posting readiness', exact: true });
      await expect(open).toBeInViewport();
      await expect(page.getByRole('button', { name: 'Refresh', exact: true })).toBeInViewport();
      await open.focus();
      await page.keyboard.press('Enter');
      const dialog = page.getByRole('dialog', { name: 'Posting readiness' });
      await expect(dialog.getByRole('button', { name: 'Close posting readiness' })).toBeFocused();
      await expect(dialog).toContainText('Isolated practice copy');
      await expect(dialog).toContainText('Live pc/MRP stays unchanged');
      await expect(dialog.getByRole('row', { name: /PO issue/ })).toContainText('Practice only');
      await expect(dialog.getByRole('row', { name: /Amendment/ })).toContainText('Not enabled');
      await expect(dialog).toContainText('Do not post it again');
      await expect(dialog.getByRole('button')).toHaveCount(2);
      await page.keyboard.press('Tab');
      await expect(dialog.getByRole('button', { name: 'Refresh check' })).toBeFocused();
      await page.keyboard.press('Tab');
      const body = dialog.getByRole('region', { name: 'Posting checks' });
      await expect(body).toBeFocused();
      expect(await body.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      if (process.env.COMPANION_PO_SCREENSHOTS === '1') {
        await page.screenshot({ path: test.info().outputPath('posting-practice.png') });
      }
      await page.keyboard.press('End');
      await expect(body.getByText(/Live use requires/)).toBeInViewport();
      await expect(body.getByRole('columnheader', { name: 'Action' })).toBeInViewport();
      await page.setViewportSize({ width: 480, height: 640 });
      await expect(dialog.getByRole('button', { name: 'Refresh check' })).toBeInViewport();
      expect(await body.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      await page.keyboard.press('Home');
      await expect(body.getByText(/Live pc\/MRP stays unchanged/)).toBeInViewport();
      if (process.env.COMPANION_PO_SCREENSHOTS === '1') {
        await page.screenshot({ path: test.info().outputPath('posting-narrow.png') });
      }
      await page.setViewportSize({ width: 950, height: 580 });
      await page.keyboard.press('Escape');
      await expect(open).toBeFocused();
      await expect(heading).toBeVisible();
      await expect(search).toHaveValue('000071');
      const original = page.getByRole('region', { name: 'Check original posting' });
      await expect(original).toContainText('Do not receive it again');
      await expect(original.getByRole('button', { name: 'Check pc/MRP' })).toBeEnabled();
      await expect(page.getByRole('button', { name: 'Receive 000071' })).toHaveCount(0);
      expect(service.searches.slice(count)).toEqual([query]);
      expect(service.actions).toEqual([]);
      expect(service.writes).toEqual([]);
    },
  );

  test(
    'posting readiness treats old and mismatched replies as unverified and keeps edits @unattended',
    { annotation },
    async ({ page }) => {
      let reply: ReadinessReply | Promise<ReadinessReply> = { status: 400 };
      const service = await mockPurchaseOrders(page, { readiness: () => reply });
      await page.goto('/');
      await openServiceWorkflow(page, 'Quotes');
      await page.getByRole('button', { name: /RFQ 103/ }).click();
      await page.getByRole('button', { name: 'Create draft PO for North Supply' }).click();
      const terms = page.getByLabel('Payment terms');
      await terms.fill('Net 30');
      const open = page.getByRole('button', { name: 'Posting readiness', exact: true });
      await open.click();
      const dialog = page.getByRole('dialog', { name: 'Posting readiness' });
      const refresh = dialog.getByRole('button', { name: 'Refresh check' });
      await expect(dialog).toContainText('Destination unverified');
      await expect(dialog.getByRole('alert')).toContainText('Older services');
      reply = {};
      await refresh.click();
      await expect(dialog.getByRole('alert')).toContainText('did not provide');
      await expect(dialog).not.toContainText('Practice only');
      reply = {
        delivery: { available: false, operations: [] },
        posting_readiness: { ...practice(), destination: 'approval_only' },
      };
      await refresh.click();
      await expect(dialog).toContainText('Approval only');
      await expect(dialog).toContainText(
        'This connection cannot send orders or receipts to pc/MRP.',
      );
      await expect(dialog).toContainText('Approval alone creates no incoming stock');
      if (process.env.COMPANION_PO_SCREENSHOTS === '1') {
        await page.screenshot({ path: test.info().outputPath('posting-approval.png') });
      }
      let release!: (value: ReadinessReply) => void;
      reply = new Promise<ReadinessReply>((resolve) => {
        release = resolve;
      });
      await refresh.click();
      await expect(dialog).toContainText('Checking posting readiness');
      await expect(dialog).not.toContainText('Approval only');
      await expect
        .poll(() => service.searches.filter((item) => item.include_posting_readiness))
        .toHaveLength(4);
      await dialog.getByRole('button', { name: 'Close posting readiness' }).click();
      await expect(terms).toHaveValue('Net 30');
      reply = {
        posting_readiness: practice(),
        context: { instance_id: '22222222-2222-4222-8222-222222222222', actor_sid: 'other' },
      };
      await open.click();
      release({ posting_readiness: practice() });
      await expect(dialog).toContainText('Destination unverified');
      await expect(dialog).not.toContainText('Approval only');
      await expect(dialog).not.toContainText('22222222');
      await page.keyboard.press('Escape');
      await expect(terms).toHaveValue('Net 30');
      expect(service.searches.filter((item) => item.include_posting_readiness)).toHaveLength(5);
      expect(service.writes).toHaveLength(1);
      expect(service.actions).toEqual([]);
    },
  );

  test(
    'posting readiness expires on time even if the laptop clock moves back @unattended',
    { annotation },
    async ({ page }) => {
      const at = '2026-12-15T16:30:00Z';
      await page.clock.install({ time: new Date(at) });
      const service = await mockPurchaseOrders(page, {
        readiness: () => ({ posting_readiness: practice(at) }),
      });
      await page.goto('/');
      await openServiceWorkflow(page, 'Purchase orders');
      await page.getByRole('button', { name: 'Posting readiness' }).click();
      const dialog = page.getByRole('dialog', { name: 'Posting readiness' });
      await expect(dialog.getByRole('row', { name: /PO issue/ })).toContainText('Practice only');
      await page.evaluate(() => {
        const original = Date.now;
        Date.now = () => original() - 30_000;
      });
      await page.clock.fastForward(61_000);
      await expect(dialog.getByRole('alert')).toContainText('expired');
      await expect(dialog).not.toContainText('Practice only');
      expect(service.searches.filter((item) => item.include_posting_readiness)).toHaveLength(1);
      expect(service.actions).toEqual([]);
      expect(service.writes).toEqual([]);
    },
  );

  test(
    'posting readiness expires and follows access changes on an empty list @unattended',
    { annotation },
    async ({ page }) => {
      const at = '2026-12-15T16:30:00Z';
      await page.clock.install({ time: new Date(at) });
      const service = await mockPurchaseOrders(page, {
        readiness: () => ({ posting_readiness: practice(at) }),
      });
      await page.goto('/');
      await openServiceWorkflow(page, 'Purchase orders');
      await page.getByRole('button', { name: 'Posting readiness' }).click();
      const dialog = page.getByRole('dialog', { name: 'Posting readiness' });
      const release = dialog.getByRole('row', { name: /Inspection release/ });
      await expect(release).toContainText('Practice only');
      await page.evaluate(() => {
        window.__inventoryScenario.permissions.receive_purchases = false;
      });
      await page.clock.fastForward(31_000);
      await expect(release).toContainText('Receiving access needed');
      await expect(dialog.getByRole('row', { name: /PO issue/ })).toContainText('Practice only');
      await page.clock.fastForward(31_000);
      await expect(dialog.getByRole('alert')).toContainText('expired');
      await expect(dialog).not.toContainText('Practice only');
      await page.evaluate(() => {
        window.__inventoryScenario.permissions.purchasing = false;
      });
      await page.clock.fastForward(31_000);
      await expect(dialog).toHaveCount(0);
      await expect(page.getByText(/Ask your administrator for Purchasing access/)).toBeVisible();
      expect(service.actions).toEqual([]);
      expect(service.writes).toEqual([]);
    },
  );
}
