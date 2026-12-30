import { expect, test, type Page } from '@playwright/test';
import type { QuoteDetail } from '../../src/service/generated/types.gen';
import { demoQuote, mockPurchaseOrders } from './purchaseOrderCases';
import { openServiceWorkflow } from './serviceNavigation';
import { mockQuoteService } from './supplierQuoteCases';

async function compare(page: Page, quote = demoQuote) {
  const service = await mockPurchaseOrders(page, { quote });
  await page.goto('/');
  await openServiceWorkflow(page, 'Quotes');
  await page.getByRole('button', { name: /RFQ 103/ }).click();
  await expect(page.getByRole('heading', { name: 'RFQ 103' })).toBeVisible();
  return service;
}

const purchasing = { annotation: { type: 'purchasing-enabled' } };

test(
  'draft approval focuses each missing field without saving an incomplete order @unattended',
  purchasing,
  async ({ page }) => {
    const service = await compare(page);
    await expect(page.getByText(/Create a draft from all current prices/)).toBeVisible();
    await page.getByRole('button', { name: 'Create draft PO for North Supply' }).click();
    const submit = page.getByRole('button', { name: 'Submit for approval' });
    await expect(submit).toBeEnabled();
    const before = service.writes.length;
    for (const [name, value, guidance] of [
      ['Payment terms', 'Net 30', /agreed payment terms/],
      ['Ship to', 'Stores', /delivery location/],
      ['Requested delivery', '2031-01-03', /requested delivery date/],
    ] as const) {
      await submit.press('Enter');
      const field = page.getByLabel(name, { exact: true });
      await expect(field).toBeFocused();
      await expect(field).toHaveAttribute('aria-invalid', 'true');
      await expect(field).toHaveAccessibleDescription(guidance);
      await field.fill(value);
      await expect(field).toHaveAttribute('aria-invalid', 'false');
      expect(service.writes).toHaveLength(before);
      expect(service.actions).toHaveLength(0);
    }
    await submit.press('Enter');
    await expect.poll(() => service.order()?.status).toBe('submitted');
    expect(service.actions.map((command) => command.action)).toEqual(['submit']);
  },
);

async function reviseChosenReply(page: Page, includeTube: boolean) {
  await mockQuoteService(page, {
    initial: demoQuote,
    saveBatch: ({ lines }) => {
      expect(lines).toMatchObject([{ part_number: 'COMP', price: '22', expected_revision: '1' }]);
      const updated = structuredClone(demoQuote);
      updated.replies[0] = {
        ...updated.replies[0],
        price: '22',
        revision: '2',
        quoted_total: '44',
      };
      updated.supplier_totals[0].quoted_total = '48.50';
      updated.supplier_totals[0].delivered_total = '48.50';
      return updated;
    },
  });
  await page.goto('/');
  await openServiceWorkflow(page, 'Quotes');
  await page.getByRole('button', { name: /RFQ 103/ }).click();
  const choose = page.getByRole('checkbox', { name: 'Choose COMP from North Supply' });
  const tube = page.getByRole('checkbox', { name: 'Choose TUBE from North Supply' });
  const draft = page.getByRole('button', { name: 'Create draft PO for North Supply' });
  await choose.check();
  if (includeTube) await tube.check();
  await expect(draft).toBeEnabled();
  await page.getByRole('button', { name: 'Enter quote from North Supply' }).click();
  const dialog = page.getByRole('dialog', { name: 'North Supply · RFQ 103' });
  await dialog.getByLabel('Price for COMP').fill('22');
  await dialog.getByRole('button', { name: 'Save supplier quote' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(choose).not.toBeChecked();
  return { choose, tube, draft };
}

test(
  'changing the only selected reply cannot silently switch to every line in the RFQ @unattended',
  purchasing,
  async ({ page }) => {
    const { choose, draft } = await reviseChosenReply(page, false);
    await expect(draft).toHaveCount(0);
    await expect(page.getByText(/selected reply changed or expired/i)).toBeVisible();
    await choose.check();
    await expect(draft).toBeEnabled();
    await expect(page.getByText('1 chosen · 44.00 USD')).toBeVisible();
    await expect(page.getByText(/chosen amount is merchandise only/)).toBeVisible();
  },
);

test(
  'buyer reviews changed choices before drafting only the remaining lines @unattended',
  purchasing,
  async ({ page }) => {
    const { tube, draft } = await reviseChosenReply(page, true);
    await expect(tube).toBeChecked();
    await expect(draft).toBeDisabled();
    const warning = page.getByText(/selected reply changed or expired/i);
    await expect(warning).toContainText('COMP');
    await expect(page.getByRole('button', { name: /Select lowest/ })).toHaveCount(0);
    await tube.uncheck();
    await expect(warning).toBeVisible();
    await tube.check();
    await expect(draft).toBeDisabled();
    await page.getByRole('button', { name: 'Remove changed choices' }).click();
    await expect(warning).toHaveCount(0);
    await expect(draft).toBeEnabled();
    await expect(page.getByText('1 chosen · 4.50 USD')).toBeVisible();
  },
);

test(
  'buyer compares the delivered cost of ten boxed versus seven each @unattended',
  purchasing,
  async ({ page }) => {
    const quote: QuoteDetail = structuredClone(demoQuote);
    quote.lines = quote.lines.slice(0, 1);
    const [box, each] = quote.replies;
    quote.replies = [
      {
        ...box,
        price: '30',
        units_per_pack: '10',
        order_units: '1',
        quoted_total: '30',
        freight: '8',
      },
      { ...each, price: '4.50', quoted_total: '31.50' },
    ];
    const total = { ...quote.supplier_totals[0], quoted_lines: 1, total_lines: 1 };
    quote.supplier_totals = [
      { ...total, quoted_total: '30', freight: '8', delivered_total: '38' },
      { ...total, supplier_id: 'V2', quoted_total: '31.50', delivered_total: '31.50' },
    ];
    await compare(page, quote);
    const bids = page.getByRole('table', { name: 'Supplier replies for COMP' });
    const boxed = bids.getByRole('row', { name: /North Supply/ });
    await expect(boxed).toContainText('1 pack · 10 EA');
    await expect(boxed).toContainText('3 EA extra');
    await expect(boxed).toContainText('38.00 USD delivered');
    await expect(boxed).not.toContainText('Lowest total');
    const singles = bids.getByRole('row', { name: /Central Tool/ });
    await expect(singles).toContainText('31.50 USD delivered');
    await expect(singles).toContainText('Lowest total');
    await expect(singles).not.toContainText('extra');
    await page.getByRole('button', { name: 'Select lowest totals' }).click();
    await expect(boxed.getByRole('checkbox')).not.toBeChecked();
    await expect(singles.getByRole('checkbox')).toBeChecked();
    const sheet = page.locator('.supplier-rfq-print');
    await expect(sheet).toContainText('North Supply');
    await expect(sheet).not.toContainText('Central Tool');
    await expect(sheet).not.toContainText('delivered');
    await expect(sheet).not.toContainText('extra');
    await bids.scrollIntoViewIfNeeded();
  },
);

test(
  'buyer keeps a manual choice on a line without competing bids when selecting lowest totals @unattended',
  purchasing,
  async ({ page }) => {
    const service = await compare(page);
    const tube = page.getByRole('checkbox', { name: 'Choose TUBE from North Supply' });
    await tube.check();
    await page.getByRole('button', { name: /Select lowest/ }).click();
    await expect(tube).toBeChecked();
    await expect(
      page.getByRole('checkbox', { name: 'Choose COMP from North Supply' }),
    ).toBeChecked();
    await expect(
      page.getByRole('checkbox', { name: 'Choose COMP from Central Tool' }),
    ).not.toBeChecked();
    await page.getByRole('button', { name: 'Create draft PO for North Supply' }).click();
    await expect(page.getByRole('heading', { name: 'Draft 44' })).toBeVisible();
    expect(service.order()?.document.lines.map((item) => item.part_number)).toEqual([
      'COMP',
      'TUBE',
    ]);
    expect(service.actions).toHaveLength(0);
  },
);

test(
  'buyer cannot award the previously saved price during a reply edit @unattended',
  purchasing,
  async ({ page }) => {
    const service = await compare(page);
    await page.getByRole('button', { name: 'Edit reply for North Supply, COMP' }).click();
    await page.getByLabel('Quoted price', { exact: true }).fill('22');
    const draft = page.getByRole('button', { name: 'Create draft PO for North Supply' });
    await expect(page.getByText(/Save or cancel the open reply/)).toBeVisible();
    await expect(draft).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Select lowest totals' })).toBeDisabled();
    await expect(
      page.getByRole('button', { name: 'Edit reply for Central Tool, COMP' }),
    ).toBeDisabled();
    await expect(
      page.getByRole('checkbox', { name: 'Choose TUBE from North Supply' }),
    ).toBeDisabled();
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(draft).toBeEnabled();
    expect(service.writes).toHaveLength(0);
  },
);
