import { expect, test, type Page } from '@playwright/test';
import { recordedOrder } from '../fixtures/receiverEvidence';
import { mockPurchaseOrders } from './purchaseOrderCases';
import { renderedPages } from './purchasingMrpCases';
import { openServiceWorkflow } from './serviceNavigation';

declare global {
  interface Window {
    __receiverLabelPrints: number;
    __receiverLabelSheet?: Element;
  }
}

async function receiving(page: Page) {
  const order = structuredClone(recordedOrder());
  const part = '00000-LONG-IDENTIFIER-123456789';
  const slip = '0000-PACK-1234567890';
  order.document.lines[0].part_number = part;
  for (const entry of order.receipts) {
    if (entry.terms) entry.terms.part_number = part;
    if (entry.receiver_number === '000117') entry.packing_slip = slip;
  }
  order.balances[0].holds[0].packing_slip = slip;
  const service = await mockPurchaseOrders(page, { initialOrder: order });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  await openServiceWorkflow(page, 'Purchase orders');
  await page.getByRole('button', { name: /PO 002071.*North Supply/ }).click();
  await page.evaluate(() => {
    window.__receiverLabelPrints = 0;
    window.print = () => {
      window.__receiverLabelPrints++;
      window.__receiverLabelSheet = document
        .querySelector('body > .po-label-sheet')
        ?.cloneNode(true) as Element;
    };
  });
  const panel = page.getByRole('region', { name: 'Receiver documents' });
  const select = panel.getByRole('combobox', { name: 'Receiver for print or export' });
  const open = panel.getByRole('button', { name: 'Box labels' });
  const dialog = page.getByRole('dialog', { name: /Receiving labels/ });
  const print = dialog.getByRole('button', { name: 'Print labels' });
  await expect(select).toHaveValue('000119');
  return { part, slip, service, select, open, dialog, print };
}

const enabled = { annotation: { type: 'purchasing-enabled' } };

test(
  'receiving labels split verified Stores and inspection boxes on office paper @unattended',
  enabled,
  async ({ page }, info) => {
    const { part, slip, service, select, open, dialog, print } = await receiving(page);
    await select.selectOption('');
    await expect(open).toBeDisabled();
    await select.selectOption('000117');
    await open.click();
    const proof = dialog.getByRole('region', { name: 'Label preview' });
    await expect(proof).toContainText('5 EA');
    await expect(proof).toContainText('2 EA');
    await dialog.getByLabel('Stores box 1 quantity in EA').fill('2.1');
    await expect(print).toBeDisabled();
    await dialog.getByRole('button', { name: 'Add Stores box' }).click();
    const second = dialog.getByLabel('Stores box 2 quantity in EA');
    await expect(second).toHaveValue('2.9');
    await second.fill('2.901');
    await expect(print).toBeDisabled();
    await second.fill('2.9');
    await dialog.getByLabel('Inspection hold box 1 quantity in EA').fill('1.75');
    await dialog.getByRole('button', { name: 'Add Inspection hold box' }).click();
    await expect(dialog.getByLabel('Inspection hold box 2 quantity in EA')).toHaveValue('0.25');
    await expect(proof.locator('.receiver-box-label')).toHaveCount(4);
    await expect(print).toBeEnabled();
    await page.screenshot({ path: info.outputPath('receiving-labels.png') });
    await print.click();
    await expect(dialog).toHaveCount(0);
    expect(await page.evaluate(() => window.__receiverLabelPrints)).toBe(1);
    await expect(page.locator('body > .po-label-sheet')).toHaveCount(0);

    // Reopen the modal and restore the subtree captured during window.print
    // so the PDF also exercises isolation from the preview and regular PO.
    await open.click();
    await expect(print).toBeDisabled();
    await page.evaluate(() => document.body.append(window.__receiverLabelSheet!));
    try {
      for (const format of ['Letter', 'A4'] as const) {
        const pdf = await page.pdf({
          format,
          preferCSSPageSize: true,
          path: info.outputPath('receiving-labels-' + format + '.pdf'),
        });
        const pages = await renderedPages(pdf);
        expect(pages).toHaveLength(2);
        const joined = pages.join(' ');
        for (const id of [part, slip, '002071', '000117', '2026-12-12'])
          expect(joined.replace(/\s/g, '').split(id)).toHaveLength(5);
        for (const value of ['2.1 EA', '2.9 EA', '1.75 EA', '0.25 EA'])
          expect(joined.split(value)).toHaveLength(2);
        expect(joined.split('STORES')).toHaveLength(3);
        expect(joined.split('INSPECTION HOLD')).toHaveLength(3);
        expect(joined.split('DO NOT USE')).toHaveLength(3);
        expect(pages[1]).toContain('0.25 EA');
        expect(pages[1]).toContain('Box 2 of 2');
        expect(joined).not.toMatch(
          /USD|Supply|18\.25|Coating damage|CN-005|000119|S-091|Purchase order/,
        );
      }
    } finally {
      await page.evaluate(() => window.__receiverLabelSheet?.remove());
    }
    await dialog.getByLabel(/I checked for existing labels/).check();
    await dialog.getByRole('checkbox', { name: /Stores/ }).uncheck();
    await expect(proof.locator('.receiver-box-label')).toHaveCount(1);
    await expect(proof).toContainText('INSPECTION HOLD');
    await expect(print).toBeEnabled();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    expect(await page.evaluate(() => window.__receiverLabelPrints)).toBe(1);
    expect(service.actions).toHaveLength(0);
    expect(service.writes).toHaveLength(0);
  },
);

test(
  'receiving labels stop when the selected order changes during review @unattended',
  enabled,
  async ({ page }) => {
    const { service, open, dialog, print } = await receiving(page);
    await open.click();
    await expect(dialog).toBeVisible();
    service.order()!.revision = '17';
    await print.click();
    await expect(dialog.getByRole('alert')).toContainText('Refresh');
    expect(await page.evaluate(() => window.__receiverLabelPrints)).toBe(0);
    await expect(page.locator('body > .po-label-sheet')).toHaveCount(0);
    expect(service.actions).toHaveLength(0);
    expect(service.writes).toHaveLength(0);
  },
);
