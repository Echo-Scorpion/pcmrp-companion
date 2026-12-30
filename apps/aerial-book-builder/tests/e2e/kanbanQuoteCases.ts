import { expect, test, type Page } from '@playwright/test';
import type { CardsResponse } from '../../src/service/generated/types.gen';
import { button, home, nav } from './guideMovie';
import { leanGuideHandler } from './leanGuideFixture';
import { pilotFor } from './pilotFixture';
import { planningRows } from './purchasingMrpCases';
import { mockQuoteService } from './supplierQuoteCases';
import { catalog, loadCatalog } from './supplierTermsFixture';

const buyer = { annotation: { type: 'purchasing-enabled' } };

async function visitBuyRefill(page: Page) {
  const fixture = leanGuideHandler();
  const quotes = await mockQuoteService(page);
  const state = { placed: 12, event: '2', balance: '', quoteReads: 0, changes: [] as string[] };
  await pilotFor(page, ['kanban']);
  await page.exposeFunction('__leanService', (path: string, raw: string, id?: string) => {
    if (id) {
      state.changes.push(path);
      return { status: 409, data: { error: 'invalid' } };
    }
    if (path === '/lean/kanban-desk') {
      const query = JSON.parse(raw);
      state.quoteReads++;
      return {
        status: 200,
        data: {
          context: query.expected_context,
          contract: 'companion-v1',
          access: { revision: '0', policy: {} },
          next_offset: null,
          supply: state.balance
            ? [
                {
                  order_id: '28',
                  line_id: '00000000-0000-4000-8000-000000000001',
                  revision: state.balance === '6' ? '1' : '2',
                  po_number: '00403',
                  line_number: 2,
                  supplier: 'Practice supply',
                  open_quantity: state.balance,
                  stock_unit: 'EA',
                  expected_date: null,
                  split: false,
                },
              ]
            : [],
        },
      };
    }
    const reply = fixture(path, raw, id);
    if (path === '/lean/cards') {
      const data = reply.data as CardsResponse;
      for (const row of data.items) {
        Object.assign(row.card, {
          part_number: 'CLIP-24',
          stock_unit: 'EA',
          trigger: '5',
          refill: '20',
          order_quantity: '2',
          order_unit: 'BOX',
        });
        row.refill = {
          event: state.event,
          request: '1',
          state: state.placed === 20 ? 'refilled' : 'requested',
          reference: null,
          expected_date: null,
          reason: null,
          stock_unit: 'EA',
          requested_quantity: '20',
          placed_quantity: state.event === '2' ? '12' : String(state.placed - 12),
          placed_total: String(state.placed),
          remaining_quantity: String(20 - state.placed),
        };
      }
    }
    return reply;
  });
  await home(page);
  // The supplier lookup requires a matching Purchasing part as well as catalog terms.
  const part = { ...planningRows(1)[0], partno: 'CLIP-24', descript: 'Retaining clip' };
  await page.evaluate((row) => {
    window.__purchasingFixture = { rows: [row] };
  }, part);
  await loadCatalog(page, catalog(part.partno));
  await nav(page, 'Kanban').click();
  const area = page.locator('.lean-area');
  await button(area, 'BIN-24').click();
  await expect(area.locator('.kb-balance')).toContainText('8 EA still needed');
  return {
    state,
    quotes,
    area,
    start: button(area, 'Prepare supplier quote'),
    confirm: button(area, 'Open quote draft'),
    amount: area.getByLabel('Amount placed now (EA)', { exact: true }),
  };
}

test(
  'Kanban quote · open a draft for 8 EA without assuming a box conversion or a supplier @unattended',
  buyer,
  async ({ page }) => {
    const { start, state, quotes } = await visitBuyRefill(page);
    await start.click();
    await expect(page.getByLabel('Requested quantity for CLIP-24')).toHaveValue('8');
    await expect(page.getByLabel('Stock unit for CLIP-24')).toHaveValue('EA');
    const origin = page.getByText(/^Kanban BIN-24\/2\/1/);
    await expect(origin).toContainText('12 of 20 EA placed');
    await expect(origin).toContainText('2 BOX');
    await expect(page.getByLabel('Listed suppliers')).toBeVisible();
    await expect(page.getByRole('button', { name: /Remove supplier/ })).toHaveCount(0);
    expect(state.quoteReads).toBe(1);
    expect(state.changes).toEqual([]);
    expect(quotes.createCommands).toEqual([]);
  },
);

test(
  'Kanban quote · recheck changing coverage and keep both drafts on Back @unattended',
  buyer,
  async ({ page }) => {
    const { start, confirm, area, amount, state, quotes } = await visitBuyRefill(page);
    state.balance = '6';
    const reference = area.getByLabel('Existing supply reference (optional)');
    await reference.fill('Call Stores before buying');
    await amount.fill('1');
    await start.click();
    await expect(area.getByText(/2 EA short on this line/)).toBeVisible();
    await expect(area.getByText(/unsaved placement/)).toBeVisible();
    state.balance = '8';
    await confirm.click();
    await expect(area.getByText(/Details changed/)).toBeVisible();
    await expect(area.getByText(/may cover this refill/)).toBeVisible();
    await confirm.click();
    const quantity = page.getByLabel('Requested quantity for CLIP-24');
    await expect(quantity).toHaveValue('8');
    await expect(page.getByText(/^Kanban BIN-24\/2\/1/)).toContainText('Check existing supply');
    await quantity.fill('7.5');
    await page.getByLabel('Listed suppliers').selectOption('V3');
    await expect(button(page, 'Remove supplier Third Supply')).toBeVisible();
    await button(page, 'Back').click();
    await expect(reference).toHaveValue('Call Stores before buying');
    await expect(amount).toHaveValue('1');
    await start.click();
    await expect(area.getByText(/unsaved quote/)).toBeVisible();
    await confirm.click();
    await expect(quantity).toHaveValue('7.5');
    await expect(button(page, 'Remove supplier Third Supply')).toBeVisible();
    expect(state.changes).toEqual([]);
    expect(quotes.createCommands).toEqual([]);
  },
);

test(
  'Kanban quote · reject a stale or closed refill and isolate the old placement @unattended',
  buyer,
  async ({ page }) => {
    const { state, start, area, amount, quotes } = await visitBuyRefill(page);
    await amount.fill('1');
    state.placed = 13;
    state.event = '3';
    await start.click();
    await expect(area.getByText(/This refill changed or closed/)).toBeVisible();
    await button(area, 'Refresh').click();
    await expect(area.locator('.kb-balance')).toContainText('7 EA still needed');
    await expect(amount).toHaveValue('');
    await button(area, 'Discard old entry').click();
    state.placed = 20;
    state.event = '4';
    await start.click();
    await expect(area.getByText(/This refill changed or closed/)).toBeVisible();
    await button(area, 'Refresh').click();
    await expect(area.getByRole('heading', { name: 'Refilled', exact: true })).toBeVisible();
    await expect(start).toHaveCount(0);
    expect(state.quoteReads).toBe(0);
    expect(state.changes).toEqual([]);
    expect(quotes.createCommands).toEqual([]);
  },
);

test(
  'Kanban quote · hide supplier quote preparation without Purchasing @unattended',
  { annotation: { type: 'purchasing-denied' } },
  async ({ page }) => {
    const { state, start, area, quotes } = await visitBuyRefill(page);
    await expect(start).toHaveCount(0);
    await expect(button(area, 'Check open orders')).toHaveCount(0);
    expect(state.quoteReads).toBe(0);
    expect(quotes.createCommands).toEqual([]);
  },
);
