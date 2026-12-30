import { expect, test } from '@playwright/test';
import type { PurchaseOrder } from '../../src/service/generated/types.gen';
import { recordedOrder } from '../fixtures/receiverEvidence';
import { mockPurchaseOrders } from './purchaseOrderCases';
import { renderedPages } from './purchasingMrpCases';
import { openServiceWorkflow } from './serviceNavigation';

async function expectHistoryHeader(pdf: Buffer) {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = getDocument({ data: Uint8Array.from(pdf), useSystemFonts: true });
  try {
    const file = await task.promise;
    for (let i = 1; i <= file.numPages; i++) {
      const page = await file.getPage(i);
      const text = await page.getTextContent();
      const labels = text.items.flatMap((item) =>
        'str' in item && item.str.trim()
          ? [{ text: item.str.trim(), y: Number(item.transform[5]) }]
          : [],
      );
      const warnings = labels.filter(({ text }) => text.includes('Historical copy'));
      const column = labels.find(({ text }) => text === 'Part');
      expect(warnings, 'one reserved banner on page ' + i).toHaveLength(1);
      expect(column, 'repeated headings on page ' + i).toBeDefined();
      // PDF coordinates have their origin at bottom left. Searching the text
      // alone cannot detect a floating notice printed across the column labels.
      expect(
        warnings[0].y - (column?.y ?? Infinity),
        'vertical clearance on page ' + i,
      ).toBeGreaterThan(13);
    }
  } finally {
    await task.destroy();
  }
}

function revisions() {
  const current = structuredClone(recordedOrder());
  const event = current.history[0];
  const first: PurchaseOrder = {
    ...structuredClone(current),
    revision: '4',
    issued_revision: '4',
    status: 'open',
    receipts: [],
    history: [
      {
        ...event,
        revision: '4',
        action: 'issue_po',
        status: 'open',
        recorded_at: '2026-12-02T12:00:00Z',
        reason: 'Private approval notes',
      },
    ],
  };
  const item = first.document.lines[0];
  item.amount = '73.00';
  item.offer.price = '18.25';
  item.offer.quoted_total = '73.00';
  item.offer.reference = '00054';
  item.catalog = {
    vendor_part_number: 'OLD-0007',
    generation_id: 'a'.repeat(64),
    payment_terms: 'Private catalog terms',
    purchase_unit: 'box',
    stock_per_purchase_unit: '5',
    price_tier: { minimum_purchase: '2', minimum_stock: '10', price_per_stock_unit: '3.1540' },
  };
  Object.assign(first.document, {
    total: '73.00',
    freight: '10.50',
    tax: '3.65',
    delivered_total: '87.15',
    notes: 'Protect edges for shipping',
    reference: 'ORIGINAL-REF',
    terms: 'Net 15',
    ship_to: 'Original receiving dock',
  });
  const amended: PurchaseOrder = {
    ...structuredClone(current),
    revision: '14',
    receipts: current.receipts.slice(0, -1),
    history: [{ ...event, revision: '14', action: 'amend_po' }, ...first.history],
  };
  current.history.push(...amended.history);
  return { first, amended, current };
}

for (const cancelled of [false, true]) {
  test(
    'historical PO reprint after ' + (cancelled ? 'cancellation' : 'amendment') + ' @unattended',
    { annotation: { type: 'purchasing-enabled' } },
    async ({ page }, info) => {
      const { first, amended, current } = revisions();
      if (cancelled) {
        current.status = 'cancelled';
        current.revision = '18';
        current.history.unshift({
          ...current.history[0],
          revision: '18',
          status: 'cancelled',
          action: 'cancel_po',
          reason: 'Internal cancellation reason',
        });
      }
      const service = await mockPurchaseOrders(page, { initialOrder: current });
      service.versions.set('4', first);
      service.versions.set('14', amended);
      service.versions.set('16', recordedOrder());
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto('/');
      await openServiceWorkflow(page, 'Purchase orders');
      await page.getByRole('button', { name: /PO 002071.*North Supply/ }).click();
      const sheet = page.locator('body > .po-print-sheet');
      const live = page.getByRole('button', { name: 'Print PO', exact: true });
      await expect(live).toHaveCount(cancelled ? 0 : 1);
      await page
        .locator('summary')
        .filter({ hasText: /History ·/ })
        .click();
      const revision = (id: string) =>
        page.getByRole('button', { name: 'Revision ' + id, exact: true }).click();
      const dialog = page.getByRole('dialog', { name: /Order revision/ });
      const print = dialog.getByRole('button', { name: 'Print historical PO' });
      const close = () => dialog.getByRole('button', { name: 'Close revision' }).click();
      await revision('16');
      await expect(dialog.getByRole('table', { name: 'Purchase order lines' })).toBeVisible();
      await expect(print).toHaveCount(0);
      await expect(sheet).toHaveCount(0);
      await close();
      await revision('4');
      const flag = cancelled ? 'PO cancelled' : 'Superseded by revision 14';
      await expect(dialog).toContainText(flag);
      await expect(print).toBeEnabled();
      await expect(sheet).toHaveCount(1);
      await page.evaluate(() => {
        window.print = () => {
          document.body.dataset.reprint = String(
            document.querySelectorAll('body > .po-print-sheet').length,
          );
        };
      });
      await print.click();
      await expect(page.locator('body')).toHaveAttribute('data-reprint', '1');
      await page.screenshot({ path: info.outputPath('historical-po.png') });
      const pdf = await page.pdf({
        preferCSSPageSize: true,
        path: info.outputPath('historical-po.pdf'),
      });
      await expectHistoryHeader(pdf);
      const text = (await renderedPages(pdf)).join(' ');
      for (const value of [
        'Historical copy',
        flag,
        'Do not send',
        'Purchase order 002071',
        'Revision 4',
        'ORIGINAL-REF',
        'OLD-0007',
        'Original receiving dock',
        'Net 15',
        '18.25 USD',
        '73.00 USD',
        '87.15 USD',
        'Protect edges for shipping',
      ])
        expect(text).toContain(value);
      expect(text).not.toMatch(
        /21\.75|103\.35|00057|Private|3\.1540|Internal cancellation|A\. Receiver|000119/,
      );
      expect(text.split('Purchase order 002071')).toHaveLength(2);
      await close();
      await revision('14');
      await expect(print).toBeEnabled();
      await expect(sheet).toHaveCount(1);
      await expect(sheet).toContainText('103.35 USD');
      await expect(sheet).not.toContainText('ORIGINAL-REF');
      await close();
      await expect(sheet).toHaveCount(cancelled ? 0 : 1);
      await expect(live).toHaveCount(cancelled ? 0 : 1);
      if (!cancelled) await expect(sheet).not.toContainText('Historical copy');
      expect(service.actions).toHaveLength(0);
      expect(service.writes).toHaveLength(0);
    },
  );
}

test(
  'historical PO reprint marks every page and hides catalog prices @unattended',
  { annotation: { type: 'purchasing-enabled' } },
  async ({ page }, info) => {
    const { first, current } = revisions();
    const sample = first.document.lines[0];
    first.document.lines = Array.from({ length: 25 }, (_, index) => ({
      ...structuredClone(sample),
      line_id: '99999999-aaaa-4888-bbbb-' + String(index + 1).padStart(12, '0'),
      part_number: 'HIST-' + String(index + 1).padStart(2, '0'),
      description: 'Steel tab for test assembly',
    }));
    Object.assign(first.document, { total: '1825.00', tax: '91.25', delivered_total: '1926.75' });
    const service = await mockPurchaseOrders(page, { initialOrder: current });
    service.versions.set('4', first);
    await page.goto('/');
    await openServiceWorkflow(page, 'Purchase orders');
    await page.getByRole('button', { name: /PO 002071.*North Supply/ }).click();
    await page
      .locator('summary')
      .filter({ hasText: /History ·/ })
      .click();
    await page.getByRole('button', { name: 'Revision 4', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: /Order revision/ });
    await expect(dialog.getByRole('button', { name: 'Print historical PO' })).toBeEnabled();
    await expect(dialog.getByText('Catalog · 3.1540 / EA').first()).toBeVisible();
    const pdf = await page.pdf({
      preferCSSPageSize: true,
      path: info.outputPath('historical-long.pdf'),
    });
    await expectHistoryHeader(pdf);
    const pages = await renderedPages(pdf);
    expect(pages.length).toBeGreaterThan(1);
    expect(pages.at(-1)).toContain('HIST-25');
    expect(pages.at(-1)).toContain('Merchandise total');
    expect(pages.at(-1)).toContain('1,926.75 USD');
    for (const text of pages) {
      expect(text).toContain('Historical copy');
      expect(text).toContain('Superseded by revision 14');
      expect(text).toContain('Revision 4');
      expect(text).toContain('Do not send');
      expect(text).not.toMatch(/3\.1540|Private|Internal cancellation|000119/);
    }
    const all = pages.join(' ');
    for (const row of first.document.lines) expect(all.split(row.part_number)).toHaveLength(2);
    expect(service.actions).toHaveLength(0);
    expect(service.writes).toHaveLength(0);
  },
);
