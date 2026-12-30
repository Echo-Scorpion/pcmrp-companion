import { expect, type Page } from '@playwright/test';
import type { inventoryTasksCaptions } from '../../src/service/guides/inventoryTasks';
import { button, home, type GuideStories } from './guideMovie';
import { stockTimelineExample } from './inventoryLookupCases';
import { countReviewExample, lotTraceExample, policyImpactExample } from './inventoryReviewCases';
import { mockPurchaseOrders } from './purchaseOrderCases';
import { planningRows } from './purchasingMrpCases';
import { catalog, firstSupplier, loadCatalog } from './supplierTermsFixture';

const component = (page: Page) => button(page, 'Find FAB-001 in Inventory');
const details = (page: Page) => page.getByRole('complementary', { name: 'Part details' });

async function packQuoteExample(page: Page) {
  await mockPurchaseOrders(page);
  await home(page);
  const partno = 'FAB-001';
  await page.evaluate(
    (row) => {
      window.__purchasingFixture = { rows: [row] };
    },
    { ...planningRows(1)[0], partno },
  );
  const terms = catalog(partno);
  await loadCatalog(page, {
    ...terms,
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
      terms.options[2],
    ],
  });
}

// The pack and lot stories need the explicit purchasing-enabled guide fixture.
export const inventoryTasksStories: GuideStories<typeof inventoryTasksCaptions> = {
  async 'inventory-task-search-impact'(film, page) {
    await home(page);
    await policyImpactExample(page);
    await button(page, 'Refresh').click();
    const dialog = page.getByRole('dialog', { name: 'Advanced inventory search' });
    await film.click(button(page, 'Advanced search'));
    await film.fill(dialog.getByLabel('Part number or description'), 'FAB-001');
    await film.click(dialog.getByText('My saved searches', { exact: true }));
    await film.fill(dialog.getByLabel('Search name'), 'Bracket review');
    await film.click(button(dialog, 'Save search'));
    await expect(dialog.getByRole('combobox', { name: 'Saved search', exact: true })).toHaveValue(
      'Bracket review',
    );
    await film.click(button(dialog, 'Run search'));
    const search = page.getByRole('textbox', { name: 'Search inventory' });
    await expect(search).toHaveValue('FAB-001');
    await film.click(page.getByRole('checkbox', { name: 'Select FAB-001', exact: true }));
    await film.fill(search, 'FAB-020');
    await film.click(page.getByRole('checkbox', { name: 'Select FAB-020', exact: true }));
    const form = page.getByRole('form', { name: 'Assign selected part types' });
    const type = form.getByRole('combobox');
    await type.selectOption('FAB');
    await film.show(type);
    await film.click(button(form, 'Preview impact'));
    const panel = form.getByRole('region', { name: 'Policy impact' });
    await expect(panel).toContainText('Preview · saved policy is unchanged');
    await expect(panel).toContainText('FAB-001');
    await expect(panel).toContainText('FAB-020');
    const hidden = panel.getByText('Hidden in Shortages', { exact: true }).locator('..');
    await expect(hidden.locator('dd')).toHaveText('2');
    await film.show(hidden);
    await film.show(panel.getByText(/Next Book to check by need date · SO 5001/));
    await expect(button(form, 'Apply to 2 parts')).toBeEnabled();
    expect(
      await page.evaluate(() =>
        window.__inventoryRequests.some((r) => r.params.path === '/policy/classifications'),
      ),
    ).toBe(false);
  },
  async 'inventory-task-stock-recount'(film, page) {
    await home(page);
    await stockTimelineExample(page);
    await countReviewExample(page, 'timeline');
    const drawer = details(page);
    await film.click(component(page));
    await film.click(drawer.getByText('Stock and demand timeline', { exact: true }));
    await film.show(
      drawer.getByText('8 total on hand · 3 restricted · 5 eligible', { exact: true }),
    );
    const need = drawer
      .getByRole('list', { name: 'Purchases and demand by date' })
      .getByRole('listitem')
      .filter({ hasText: '5 from stock · 2 due after need' });
    await expect(need).toContainText('2026-10-20');
    await expect(need).toContainText('2 from PO 000516 · line 0001 · 2026-10-22');
    await expect(drawer.getByLabel('To Make: 0', { exact: true })).toBeVisible();
    await film.show(need);
    await film.click(drawer.getByText('Review a balance or request a recount', { exact: true }));
    const area = drawer.getByLabel('Inventory area');
    await expect(area).toHaveValue('STORES');
    await film.show(area);
    const reason = drawer.getByLabel('Reason to check');
    await reason.selectOption('unexpected_balance');
    await film.show(reason);
    await film.click(button(drawer, 'Request recount'));
    await film.click(button(drawer, 'Compare current capture for case 31'));
    await expect(drawer).toContainText('Compare with 5 in Stores');
    await film.fill(drawer.getByLabel('Observed stock units'), '4');
    await film.click(button(drawer, 'Record count only'));
    await film.show(drawer.getByText('Counted 4 against 5 · variance -1', { exact: true }));
    await expect(drawer.getByLabel('To Make: 0', { exact: true })).toBeVisible();
  },
  async 'inventory-task-pack-quote'(film, page) {
    await packQuoteExample(page);
    const drawer = details(page);
    await film.click(component(page));
    await film.click(drawer.getByRole('tab', { name: 'Pricing' }));
    await film.fill(drawer.getByLabel('Test quantity in EA'), '17');
    const supplier = drawer.getByRole('region', { name: /^First Supply/ });
    await film.show(supplier.getByText('2 PACK · 20 EA · 3 EA excess', { exact: true }));
    await expect(supplier).toContainText('USD 1.05 per EA');
    await film.show(supplier.getByText('Material subtotal USD 21', { exact: true }));
    await film.show(supplier.getByText('Next break at 3 PACK · 30 EA', { exact: true }));
    await film.show(supplier.getByText(/Freight unknown/));
    await film.click(drawer.getByRole('tab', { name: 'Purchasing' }));
    await film.click(button(drawer, 'Request quote from First Supply'));
    const quantity = page.getByLabel('Requested quantity for FAB-001');
    await expect(quantity).toHaveValue('7');
    await film.show(quantity);
    await film.show(
      page.getByText('At selection · 7 EA short · Suggested buy 1 PACK (10 EA)', { exact: true }),
    );
    const draft = page.getByRole('region', { name: 'Quote request preview' });
    await expect(draft).toContainText('First Supply');
    await expect(draft).not.toContainText('Third Supply');
    await film.show(draft.getByRole('listitem').filter({ hasText: 'First Supply' }));
  },
  async 'inventory-task-lot-jobs'(film, page) {
    await home(page);
    await lotTraceExample(page);
    const drawer = details(page);
    await film.click(component(page));
    await film.click(button(drawer, 'Where this part is used'));
    await film.click(drawer.getByText('Trace a receipt lot', { exact: true }));
    await film.fill(drawer.getByLabel('Exact lot number'), 'Batch-7');
    await film.click(button(drawer, 'Search lot'));
    const evidence = drawer.getByRole('region', { name: 'Lot evidence' });
    const receipt = evidence.getByText(/Receiver 000123 · PO 000516 · line 0001/);
    await expect(receipt).toContainText('R1 · 5 EA · accepted');
    await film.show(receipt);
    await film.show(
      evidence.getByRole('heading', { name: 'Confirmed issues in retained records (2)' }),
    );
    const job = evidence.getByRole('listitem').filter({ hasText: 'WO-2' });
    await expect(job).toContainText('Issue I2 · 2 EA · receipt R1');
    await film.show(job);
    await film.show(
      evidence.getByRole('heading', { name: 'Other possible parents (3 unverified)' }),
    );
  },
};
