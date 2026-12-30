import { expect, test, type Page } from '@playwright/test';
import { catalog, firstSupplier, loadCatalog } from './supplierTermsFixture';

const drawer = (page: Page) => page.getByRole('complementary', { name: 'Part details' });

async function openPart(page: Page, part: string) {
  await page.getByRole('button', { name: `Find ${part} in Inventory`, exact: true }).click();
  await expect(drawer(page).getByRole('heading', { name: part, exact: true })).toBeVisible();
}

function supplierRequests(page: Page) {
  return page.evaluate(() =>
    window.__inventoryRequests
      .filter(({ method }) => method === 'service.purchasing.suppliers')
      .map(({ params }) => params.partno),
  );
}

test('Inventory catalog estimate rounds 17 to two packs without changing a quote @unattended', async ({
  page,
}) => {
  await page.goto('/');
  await loadCatalog(page, {
    ...catalog('FAB-001'),
    stock_per_purchase_unit: '10',
    pack_size_stock: '10',
    purchase_unit: 'PACK',
    options: [
      {
        ...firstSupplier,
        price_breaks: [
          { minimum_purchase: '0', minimum_stock: '0', price_per_stock_unit: '1.25' },
          { minimum_purchase: '2', minimum_stock: '20', price_per_stock_unit: '1.05' },
          { minimum_purchase: '3', minimum_stock: '30', price_per_stock_unit: '0.98' },
        ],
      },
    ],
  });
  await openPart(page, 'FAB-001');
  const panel = drawer(page);
  await panel.getByRole('tab', { name: 'Pricing' }).click();
  const input = panel.getByLabel('Test quantity in EA');
  await input.fill('17');
  const preview = panel.getByRole('region', { name: /^First Supply/ });
  await expect(preview).toContainText('2 PACK · 20 EA · 3 EA excess');
  await expect(preview).toContainText('USD 21');
  await expect(preview).toContainText('Next break at 3 PACK');
  await expect(preview).toContainText('Freight unknown');
  await input.fill('0');
  await expect(panel.getByRole('alert')).toContainText('positive');
  await expect(preview).not.toContainText('USD 21');
  expect(await supplierRequests(page)).toEqual(['FAB-001']);
});

test('Inventory supplier pricing compares vendor price breaks from the selected part without saving a choice @unattended', async ({
  page,
}) => {
  await page.goto('/');
  await loadCatalog(page, catalog('FAB-001'));
  await openPart(page, 'FAB-001');
  const panel = drawer(page);
  const inventory = panel.getByRole('tab', { name: 'Inventory', exact: true });
  const pricing = panel.getByRole('tab', { name: 'Pricing', exact: true });
  await expect(inventory).toHaveAttribute('aria-selected', 'true');
  expect(await supplierRequests(page)).toEqual([]);
  await inventory.focus();
  await page.keyboard.press('ArrowRight');
  await expect(pricing).toBeFocused();
  await expect(pricing).toHaveAttribute('aria-selected', 'true');
  const first = panel.getByRole('region', { name: /^First Supply/ });
  const third = panel.getByRole('region', { name: /^Third Supply/ });
  const priceBreaks = first.getByRole('table', { name: 'Supplier price breaks' });
  await expect(priceBreaks.getByRole('cell')).toHaveText(['USD 1.2345', 'USD 1.05']);
  await expect(priceBreaks.getByRole('rowheader')).toHaveText(['0 EA', '24 EA']);
  await expect(first).toContainText('2026-12-01');
  await expect(third.getByRole('cell')).toHaveText(['0.875']);
  await expect(panel.getByRole('region', { name: /^Second Supply/ })).toContainText(
    'No verified price',
  );
  await expect(panel.getByRole('button', { name: /Use this supplier|Clear choice/ })).toHaveCount(
    0,
  );
  expect(await supplierRequests(page)).toEqual(['FAB-001']);
  expect(
    await page.evaluate(() =>
      Object.keys(localStorage).filter((key) => key.includes(':supplier-choice:')),
    ),
  ).toEqual([]);
  await inventory.click();
  await expect(panel.getByLabel('To Make: 7', { exact: true })).toBeVisible();
  await expect(priceBreaks).toHaveCount(0);
});

test('Inventory supplier pricing keeps exact equal prices separate and ignores a late response from the previous part @unattended', async ({
  page,
}) => {
  await page.goto('/');
  const old = catalog('FAB-001');
  const samePrice = {
    ...firstSupplier,
    price_breaks: [{ minimum_purchase: '0', minimum_stock: '0', price_per_stock_unit: '3.275' }],
  };
  await loadCatalog(page, old);
  await loadCatalog(page, {
    ...catalog('FAB-002'),
    options: [
      { ...samePrice, name: 'Vendor North', supplier_id: 'NORTH' },
      { ...samePrice, name: 'Vendor South', supplier_id: 'SOUTH' },
    ],
  });
  await page.evaluate(() => {
    window.__beforeSupplierLookup = async (part) => {
      if (part === 'FAB-001') {
        await new Promise<void>((resolve) =>
          window.addEventListener('fixture-release-pricing', () => resolve(), { once: true }),
        );
      }
    };
  });
  await openPart(page, 'FAB-001');
  await drawer(page).getByRole('tab', { name: 'Pricing' }).click();
  await expect.poll(() => supplierRequests(page)).toEqual(['FAB-001']);
  await openPart(page, 'FAB-002');
  const panel = drawer(page);
  await expect(panel.getByRole('region', { name: /^Vendor North/ }).getByRole('cell')).toHaveText(
    'USD 3.275',
  );
  await expect(panel.getByRole('region', { name: /^Vendor South/ }).getByRole('cell')).toHaveText(
    'USD 3.275',
  );
  await page.evaluate(() => {
    window.dispatchEvent(new Event('fixture-release-pricing'));
    return new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
  });
  await expect(panel.getByRole('table', { name: 'Supplier price breaks' })).toHaveCount(2);
  await expect(panel).not.toContainText('First Supply');
  await panel.getByRole('button', { name: 'Close part details' }).click();
  await openPart(page, 'FAB-002');
  await expect(panel.getByRole('tab', { name: 'Inventory' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  expect(await supplierRequests(page)).toEqual(['FAB-001', 'FAB-002']);
});

test('Inventory supplier pricing distinguishes missing vendor records and withdraws prices after authorization loss @unattended', async ({
  page,
}) => {
  await page.goto('/');
  await loadCatalog(page, { ...catalog('FAB-003'), status: 'no_match', options: [] });
  await openPart(page, 'FAB-003');
  const panel = drawer(page);
  await panel.getByRole('tab', { name: 'Pricing' }).click();
  await expect(panel).toContainText('No supplier is listed for this part');
  await expect(panel.getByRole('table', { name: 'Supplier price breaks' })).toHaveCount(0);
  await page.evaluate(() => {
    window.__beforeSupplierLookup = async () => {
      throw new Error('Supplier lookup access changed');
    };
  });
  await page.getByRole('button', { name: 'Find FAB-001 in Inventory', exact: true }).click();
  await expect(page.getByRole('status')).toHaveText('Access unavailable');
  await expect(panel).toHaveCount(0);
  await expect(page.getByRole('row').filter({ hasText: 'FAB-001' })).toHaveCount(0);
});

test(
  'Inventory purchasing shows open supply, history and vendor terms and opens the exact part report @unattended',
  { annotation: { type: 'purchasing-enabled' } },
  async ({ page }) => {
    const asked: string[] = [];
    await page.exposeFunction('__purchaseService', async (path: string, body: string) => {
      const query = JSON.parse(body);
      expect(query.part_number).toBe('FAB-001');
      asked.push(path);
      const context = {
        instance_id: '11111111-1111-4111-8111-111111111111',
        actor_sid: 'S-1-5-21-1-2-3-1001',
      };
      const envelope = { contract: 'companion-v1', context };
      if (path.endsWith('/list'))
        return {
          status: 200,
          data: {
            ...envelope,
            orders: [],
            next_before_id: null,
            delivery: { available: false, operations: [] },
          },
        };
      expect(path).toBe('/purchase-orders/report');
      const line = {
        po_number: '001012',
        item_number: '03',
        part_number: 'FAB-001',
        supplier_id: 'V1',
        supplier_name: 'First Supply',
        status: 'partial',
        late: true,
        terms: 'Net 30',
        stock_open: '13',
        unit: 'EA',
        stock_unit: 'EA',
        received: '7',
        ordered: '20',
        cost: '1.25',
        currency: null,
        alternate_currency: null,
        last_receipt: '2026-12-10',
        order_date: '2026-12-01',
        due_date: '2026-12-09',
      };
      return {
        status: 200,
        data: {
          ...envelope,
          generation_id: '1'.repeat(64),
          cursor: '1',
          policy_revision: '1',
          role: 'Operator',
          freshness: { last_load: '2026-12-10T10:00:00Z', is_stale: false, offline: false },
          result: {
            captured: true,
            items: [line],
            open_count: 1,
            late_count: 1,
            partial_count: 1,
            history_count: 1,
            total: 1,
            undated_count: 0,
            excluded_count: 0,
          },
        },
      };
    });
    await page.goto('/');
    await loadCatalog(page, catalog('FAB-001'));
    await openPart(page, 'FAB-001');
    expect(asked).toEqual([]);
    const panel = drawer(page);
    await expect(panel.getByRole('tab', { name: 'Purchasing' })).toBeVisible({ timeout: 5000 });
    await panel.getByRole('tab', { name: 'Purchasing' }).click();
    await expect(panel.getByText('001012', { exact: false }).first()).toBeVisible();
    await expect(panel).toContainText('13 EA open');
    await expect(panel).toContainText('1.25 per EA');
    await expect(panel).toContainText('B-201');
    await expect(panel).toContainText('8 days');
    await expect(panel).toContainText('Net 30');
    await panel.getByRole('button', { name: 'Open buyer report for FAB-001' }).click();
    await expect(page.getByRole('table', { name: 'pc/MRP purchase activity' })).toContainText(
      '001012',
    );
    expect(asked.filter((path) => path.endsWith('/report')).length).toBeGreaterThan(1);
  },
);

test(
  'an employee without purchasing cannot open price, quote or PO shortcuts from Inventory @unattended',
  { annotation: { type: 'purchasing-denied' } },
  async ({ page }) => {
    await page.goto('/');
    await openPart(page, 'FAB-001');
    const panel = drawer(page);
    await expect(panel.getByRole('tab', { name: /Pricing|Purchasing/ })).toHaveCount(0);
    await expect(panel.getByRole('button', { name: /Request quote/ })).toHaveCount(0);
    expect(await supplierRequests(page)).toEqual([]);
  },
);
