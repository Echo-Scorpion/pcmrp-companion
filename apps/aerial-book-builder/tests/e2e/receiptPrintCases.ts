import { expect, test, type Page } from '@playwright/test';
import { activityPage, recordedOrder } from '../fixtures/receiverEvidence';
import type { ExcelWorkbook } from '../../src/service/excelWorkbook';
import type { BuyerReportQuery } from '../../src/service/generated/types.gen';
import { mockPurchaseOrders } from './purchaseOrderCases';
import { renderedPages } from './purchasingMrpCases';
import { openServiceWorkflow } from './serviceNavigation';

declare global {
  interface Window {
    __retainedOutput?: Element;
  }
}

// Capture only the printable subtree mounted at print time. Chromium then renders
// it in the real screen's print styles with the ordinary PO print portal still mounted.
async function paper(page: Page, button: string) {
  await page.evaluate(() => {
    delete window.__retainedOutput;
    window.print = () => {
      const target = document.querySelector('body > .po-receiver-sheet,body > .po-report-sheet');
      if (target) window.__retainedOutput = target.cloneNode(true) as Element;
    };
  });
  await page.getByRole('button', { name: button, exact: true }).click();
  await expect.poll(() => page.evaluate(() => Boolean(window.__retainedOutput))).toBe(true);
  await expect(page.locator('body > .po-receiver-sheet,body > .po-report-sheet')).toHaveCount(0);
  await page.evaluate(() => document.body.append(window.__retainedOutput!));
  try {
    return await renderedPages(await page.pdf({ preferCSSPageSize: true }));
  } finally {
    await page.evaluate(() => window.__retainedOutput?.remove());
  }
}

async function exportBook(page: Page, button: ReturnType<Page['getByRole']>) {
  const read = () =>
    page.evaluate(() =>
      window.__inventoryRequests
        .filter((request) => request.method === 'service.export-excel')
        .map((request) => request.params as unknown as ExcelWorkbook),
    );
  const count = (await read()).length;
  await button.click();
  await expect.poll(async () => (await read()).length).toBe(count + 1);
  return (await read()).at(-1)!;
}
const enabled = { annotation: { type: 'purchasing-enabled' } };

test(
  'Print a selected receiver and keep inspection, debit and correction evidence separate from the PO @unattended',
  enabled,
  async ({ page }, info) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    const service = await mockPurchaseOrders(page, { initialOrder: recordedOrder() });
    await page.goto('/');
    await openServiceWorkflow(page, 'Purchase orders');
    await page.getByRole('button', { name: /PO 002071.*North Supply/ }).click();
    const section = page.getByRole('region', { name: 'Receiver documents' });
    const choice = section.getByRole('combobox', { name: 'Receiver for print or export' });
    await expect(choice).toHaveValue('000119');
    const history = page.locator('details').filter({ has: page.getByText(/^Receipt history ·/) });
    await history.locator('summary').click();
    const release = history.locator('.po-row').filter({ hasText: 'Transfer T00054' });
    await expect(release).toBeVisible();
    await expect(release).toContainText('Receiver 000117');
    await expect(release).toContainText('A. Inspector');
    await expect(history).not.toContainText('Transfer 000984');
    await release.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath('inspection-transfer.png') });
    await choice.selectOption('000117');
    await choice.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath('receiving.png') });
    const [single, ...otherPages] = await paper(page, 'Print receiver');
    expect(otherPages).toHaveLength(0);
    for (const value of [
      'Receiver 000117',
      'PO 002071',
      'Packing slip 00081',
      'North Supply',
      '18.25 USD',
      'Whole PO at receipt',
      '87.15 USD',
      'Debit 000984',
      'Transfer T00054',
      'CN-005',
      'Count adjustment',
      'Coating damage',
      'A. Inspector',
    ])
      expect(single).toContain(value);
    expect(single).not.toMatch(/21\.75|103\.35|S-091|Purchase order 002071/);
    const receiver = await exportBook(page, section.getByRole('button', { name: 'Export Excel' }));
    expect(receiver.sheets[0].rows).toHaveLength(1);
    expect(receiver.sheets[1].rows).toHaveLength(4);
    expect(receiver.sheets[1].columns.at(-1)).toBe('Stock transfer');
    expect(receiver.sheets[1].rows.map((row) => row.at(-1))).toEqual([null, 'T00054', null, null]);
    expect(receiver.sheets[0].rows[0]).toContain('000117');
    await choice.selectOption('');
    const combined = await paper(page, 'Print all receivers');
    expect(combined).toHaveLength(2);
    expect(combined[0]).toContain('Receiver 000117');
    expect(combined[1]).toContain('Receiver 000119');
    expect(combined[1]).toContain('21.75 USD');
    expect(combined[1]).toContain('103.35 USD');
    expect(combined[1]).not.toContain('Coating damage');
    expect(combined[1]).not.toContain('T00054');
    const po = (await renderedPages(await page.pdf({ preferCSSPageSize: true }))).join(' ');
    expect(po).toContain('Purchase order 002071');
    expect(po).not.toContain('Coating damage');
    expect(po).not.toContain('T00054');
    expect(service.actions).toHaveLength(0);
    expect(service.writes).toHaveLength(0);
  },
);

test(
  'Supplier delivery shows completed and overdue separately with full Excel, evidence and PDF @unattended',
  enabled,
  async ({ page }, info) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    const queries: BuyerReportQuery[] = [];
    let declineNext = false;
    const service = await mockPurchaseOrders(page, {
      report: (q) => {
        queries.push(q);
        if (q.scope !== 'performance') return activityPage(2);
        const detail = !!q.supplier_id || q.missing_supplier;
        const count = detail ? 1 : 101;
        const start = q.supplier_offset ?? 0;
        const group = {
          total: 6,
          on_time: 2,
          late: 1,
          eligible: 3,
          closed_short: 1,
          missing: 1,
          open_overdue: 1,
          open: 0,
          excluded: 0,
        };
        const suppliers = Array.from(
          { length: Math.max(0, Math.min(q.supplier_limit ?? 100, count - start)) },
          (_, i) => {
            const id = detail ? q.supplier_id : String(start + i + 1).padStart(4, '0');
            return {
              ...group,
              supplier_id: id ?? '',
              supplier_name: id === '0001' ? 'North Supply' : 'Vendor ' + id,
            };
          },
        );
        if (declineNext && start === 100) {
          declineNext = false;
          suppliers.length = 0;
        }
        const n = 6 * count;
        const result = activityPage(
          q.outcome === 'open_overdue' || q.outcome === 'missing' ? 1 : n,
          q.offset,
          q.limit,
        );
        result.items = result.items.map((r, i) => ({
          ...r,
          po_number: '002071',
          item_number: '0' + (i + 1),
          supplier_id: '0001',
          supplier_name: 'North Supply',
          status: q.outcome === 'missing' ? 'closed' : 'partial',
          ordered: '8',
          received: q.outcome === 'missing' ? '8' : '6',
          order_date: q.outcome === 'missing' || i % 6 === 2 ? '2026-12-11' : '2026-12-01',
          due_date: '2026-12-10',
          last_receipt: '2026-12-11',
          original_required: '2026-12-03',
          outcome:
            q.outcome ??
            (['open_overdue', 'late', 'missing', 'on_time', 'closed_short', 'on_time'] as const)[
              i % 6
            ],
        }));
        return {
          ...result,
          performance: {
            as_of: '2026-12-15',
            supplier_total: count,
            suppliers,
            overall: {
              total: n,
              eligible: 3 * count,
              on_time: count * 2,
              late: count,
              open_overdue: count,
              closed_short: count,
              missing: count,
              open: 0,
              excluded: 0,
            },
          },
        };
      },
    });
    await page.goto('/');
    await openServiceWorkflow(page, 'Purchase orders');
    const click = async (name: string) => page.getByRole('button', { name, exact: true }).click();
    await click('Buyer report');
    await click('Supplier delivery');
    const table = page.getByRole('table', { name: 'Supplier delivery performance' });
    await expect(table.getByText('North Supply', { exact: true })).toBeVisible();
    await expect(table.getByText('Vendor 0101', { exact: true })).toHaveCount(0);
    await expect(table.getByText('66.7%', { exact: true })).toHaveCount(100);
    await page.getByLabel('Due from', { exact: true }).fill('2026-12-01');
    await page.getByLabel('Due through', { exact: true }).fill('2026-11-30');
    await expect(page.getByRole('alert')).toContainText('date');
    await expect(table).toHaveCount(0);
    await page.getByLabel('Due through', { exact: true }).fill('2026-12-31');
    await expect(table.getByText('North Supply', { exact: true })).toBeVisible();
    await expect
      .poll(() => queries.at(-1))
      .toMatchObject({
        scope: 'performance',
        due_from: '2026-12-01',
        due_to: '2026-12-31',
        limit: 1,
      });
    await page.screenshot({ path: info.outputPath('supplier-summary.png') });
    const printed = await paper(page, 'Print report');
    expect(printed.length).toBeGreaterThan(1);
    expect(printed[0]).toContain('Supplier delivery');
    expect(printed.join(' ')).toContain('Vendor 0101');
    const excel = () =>
      exportBook(page, page.getByRole('button', { name: 'Export Excel', exact: true }));
    const book = await excel();
    expect(book.sheets[0].rows).toHaveLength(101);
    expect(book.sheets[0].rows.at(-1)?.[0]).toBe('0101');
    expect(book.sheets[1].rows).toContainEqual(['Due through', '2026-12-31']);
    expect(queries.filter((q) => q.supplier_offset === 100)).toHaveLength(2);
    await table
      .getByRole('button', { name: 'Overdue for North Supply · 0001', exact: true })
      .click();
    const lines = page.getByRole('table', { name: 'Delivery evidence' });
    await expect(lines.getByText('PL-000001', { exact: true })).toBeVisible();
    await expect(lines.locator('tbody tr')).toHaveCount(1);
    await expect(lines).toContainText('Originally');
    expect(queries.at(-1)).toMatchObject({
      scope: 'performance',
      supplier_id: '0001',
      outcome: 'open_overdue',
      due_from: '2026-12-01',
      due_to: '2026-12-31',
    });
    await page.screenshot({ path: info.outputPath('supplier-evidence.png') });
    const detail = await excel();
    expect(detail.sheets[0].rows[0]).toEqual(
      expect.arrayContaining([
        '0001',
        '002071',
        '01',
        'PL-000001',
        'Overdue',
        '2026-12-03',
        '2026-12-10',
        '2026-12-11',
        8,
        6,
      ]),
    );
    const evidence = await paper(page, 'Print report');
    expect(evidence.join(' ')).toContain('PL-000001');
    await click('All lines');
    await expect(lines.locator('tbody tr')).toHaveCount(6);
    await click('Back to suppliers');
    await expect(table).toBeVisible();
    await click('Check data for North Supply · 0001');
    await expect(lines.getByText('Due before PO date')).toBeVisible();
    await expect(lines.locator('tbody tr')).toHaveCount(1);
    const conflict = await excel();
    expect(conflict.sheets[0].rows[0].slice(-2)).toEqual(['2026-12-11', 'Due before PO date']);
    expect((await paper(page, 'Print report')).join(' ').replace(/\s+/g, ' ')).toContain(
      'Due before PO date',
    );
    await click('Back to suppliers');
    declineNext = true;
    await table.getByText('Vendor 0100', { exact: true }).scrollIntoViewIfNeeded();
    await expect(page.getByRole('alert')).toBeVisible();
    await expect(table.getByText('Vendor 0100', { exact: true })).toBeInViewport();
    await click('Retry loading suppliers');
    await expect(table.getByText('Vendor 0101', { exact: true })).toBeVisible();
    await expect(page.getByRole('alert')).toHaveCount(0);
    await table.getByText('Vendor 0101', { exact: true }).click();
    await expect(lines).toBeVisible();
    await click('Back to suppliers');
    await expect(table.getByText('Vendor 0101', { exact: true })).toBeInViewport();
    await click('Back to buyer report');
    await expect(page.getByRole('table', { name: 'pc/MRP purchase activity' })).toBeVisible();
    expect(service.actions).toHaveLength(0);
    expect(service.writes).toHaveLength(0);
  },
);

test(
  'Print the filtered buyer report across unseen rows and export the identical stock balances @unattended',
  enabled,
  async ({ page }, info) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    const queries: BuyerReportQuery[] = [];
    const service = await mockPurchaseOrders(page, {
      report: (q) => {
        queries.push(q);
        const slice = activityPage(103, q.offset, q.limit);
        if (slice.items.length)
          Object.assign(slice.items[0], {
            rejected: '-1.25',
            related_document: 'SO-0041',
            due_date: '2026-11-22',
            original_required: '2026-12-04',
            acknowledged: true,
            revised_ship: '2026-12-18',
          });
        return slice;
      },
    });
    await page.goto('/');
    await openServiceWorkflow(page, 'Purchase orders');
    await page.getByRole('button', { name: 'Buyer report', exact: true }).click();
    const grid = page.getByRole('table', { name: 'pc/MRP purchase activity' });
    await grid.getByRole('button', { name: 'North Supply', exact: true }).first().click();
    await expect(page.getByRole('button', { name: /Supplier 002/ })).toBeVisible();
    await expect(grid.getByText('PL-000100', { exact: true })).toBeAttached();
    await expect(grid.getByText('Due before PO date')).toBeVisible();
    await expect(grid.getByText('PL-000103', { exact: true })).toHaveCount(0);
    await page.screenshot({ path: info.outputPath('buyer.png') });
    const printed = await paper(page, 'Print report');
    expect(printed.length).toBeGreaterThan(1);
    expect(printed[0]).toContain('Buyer report');
    expect(printed[0]).toContain('Supplier 002');
    expect(printed[0]).toContain('SO-0041');
    const joined = printed.join(' ');
    expect(joined.replace(/\s+/g, ' ')).toContain('Due before PO date');
    for (let n = 1; n <= 103; n++) {
      const part = 'PL-' + String(n).padStart(6, '0');
      expect(joined.split(part)).toHaveLength(2);
    }
    const book = await exportBook(
      page,
      page.getByRole('button', { name: 'Export Excel', exact: true }),
    );
    expect(book.sheets[0].rows).toHaveLength(103);
    expect(book.sheets[0].rows[0].at(-1)).toBe('Due before PO date');
    expect(book.sheets[0].rows.at(-1)).toEqual(
      expect.arrayContaining(['000103', '01', 'PL-000103', 15, 'EA']),
    );
    expect(book.sheets[2].rows).toContainEqual(['Supplier ID', '002']);
    expect(queries.filter((q) => q.offset === 100 && q.supplier_id === '002')).toHaveLength(2);
    expect(service.actions).toHaveLength(0);
    expect(service.writes).toHaveLength(0);
  },
);

test(
  'Buyer history scrolls across pages, retries the same offset and keeps a bounded table @unattended',
  enabled,
  async ({ page }) => {
    const pages: number[] = [];
    let decline = true;
    const service = await mockPurchaseOrders(page, {
      report: (query) => {
        const start = query.offset ?? 0;
        pages.push(start);
        const data = activityPage(505, start, query.limit);
        if (decline && start === 100) {
          decline = false;
          return { ...data, items: [] };
        }
        return data;
      },
    });
    await page.setViewportSize({ width: 1280, height: 760 });
    await page.goto('/');
    await openServiceWorkflow(page, 'Purchase orders');
    await page.getByRole('button', { name: 'Buyer report', exact: true }).click();
    const grid = page.getByRole('table', { name: 'pc/MRP purchase activity' });
    const scroller = page.locator('.po-activity-scroll').filter({ has: grid });
    const goToEnd = () => scroller.evaluate((el) => (el.scrollTop = el.scrollHeight));
    const row = (n: number) => grid.getByText('PL-' + String(n).padStart(6, '0'), { exact: true });
    await expect(row(100)).toBeAttached();
    await goToEnd();
    await expect(page.getByRole('alert')).toBeVisible();
    await expect(row(100)).toBeInViewport();
    await page.getByRole('button', { name: 'Retry loading lines' }).click();
    await expect(row(101)).toBeAttached();
    await expect(row(100)).toBeInViewport();
    await expect(page.getByRole('alert')).toHaveCount(0);
    for (const n of [201, 301, 401, 501]) {
      await goToEnd();
      await expect(row(n)).toBeAttached();
    }
    await goToEnd();
    await expect(row(505)).toBeInViewport();
    await expect(page.getByRole('button', { name: 'More lines' })).toHaveCount(0);
    await expect(row(1)).toHaveCount(0);
    expect(await grid.locator('tbody tr').count()).toBeLessThanOrEqual(310);
    await scroller.evaluate((el) => (el.scrollTop = 0));
    await expect(row(1)).toBeInViewport();
    await expect(row(505)).toHaveCount(0);
    const book = await exportBook(
      page,
      page.getByRole('button', { name: 'Export Excel', exact: true }),
    );
    expect(book.sheets[0].rows).toHaveLength(505);
    expect(book.sheets[0].rows.at(-1)).toContain('PL-000505');
    expect(pages).toEqual([0, 100, 100, 200, 300, 400, 500]);
    const search = page.getByRole('searchbox', { name: 'Search buyer report' });
    await search.fill('bracket');
    await expect.poll(() => pages.length).toBe(8);
    await search.clear();
    await expect.poll(() => pages.length).toBe(9);
    expect(pages.slice(-2)).toEqual([0, 0]);
    await expect(row(100)).toBeAttached();
    await expect(row(101)).toHaveCount(0);
    expect(service.writes).toHaveLength(0);
    expect(service.actions).toHaveLength(0);
  },
);
