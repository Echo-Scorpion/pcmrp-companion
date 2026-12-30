import { expect, test, type Page } from '@playwright/test';
import { button, home, nav } from './guideMovie';
import { pilotFor } from './pilotFixture';
import type {
  CardsQuery,
  CardsResponse,
  RefillCommand,
  RefillHistory,
} from '../../src/service/generated/types.gen';
import {
  attachPracticeDiagram,
  capturePracticeLabels,
  leanGuideHandler,
  practiceBin,
  registerLeanFixture,
} from './leanGuideFixture';

async function visit(page: Page) {
  await pilotFor(page, ['kanban', 'procedures']);
  await registerLeanFixture(page);
  await home(page);
  await nav(page, 'Kanban').click();
  return page.locator('.lean-area');
}

test('Kanban · design a card with a local photo, reuse it and check the printed pull and bin @unattended', async ({
  page,
}) => {
  await capturePracticeLabels(page);
  const area = await visit(page);
  await page.setViewportSize({ width: 1130, height: 743 });
  await button(area, 'New card').click();
  const field = (name: string) => area.getByLabel(name, { exact: true });
  const menu = (name: string) => area.getByRole('combobox', { name, exact: true });
  await menu('Setup').selectOption('two');
  await menu('Preview side').selectOption('second');
  await menu('Setup').selectOption('single');
  await expect(menu('Preview side')).toHaveValue('bin');
  await menu('Preview side').selectOption('pull');
  await field('Card ID').fill(practiceBin.card_id);
  await field('Part number').fill(practiceBin.part_number);
  await field('Destination area').fill(practiceBin.area);
  await field('Bin').fill(practiceBin.bin);
  await expect(field('Stock unit')).toHaveValue('EA');
  await expect(menu('Supply action')).toHaveValue('move');
  await field('When this many remain').fill(practiceBin.trigger);
  await field('Replenish this many').fill(practiceBin.refill);
  await field('Source area').fill(practiceBin.source);
  await attachPracticeDiagram(field('Photo'));
  await field('Image description').fill('Blue fixture alignment marks');
  await menu('Card template').selectOption('write_on');
  await menu('Band color').selectOption('violet');
  await field('Tags (comma separated)').fill('Bay 4, Clips');
  const ticket = area.locator('.lean-preview');
  const headings = ticket.locator('.kb-pencil b');
  const move = ['Requested', 'Job or move', 'Refilled'];
  await expect(ticket).toBeVisible();
  await expect(headings).toHaveText(move);
  await expect(ticket.getByText('Date ordered')).toHaveCount(0);
  await expect(ticket.getByText('QR after release')).toBeVisible();
  await menu('Supply action').selectOption('buy');
  await expect(headings).toHaveText(['Date ordered', 'PO number', 'Delivery date']);
  await menu('Supply action').selectOption('move');
  await expect(headings).toHaveText(move);
  await expect(field('Source area')).toHaveValue('');
  await field('Source area').fill(practiceBin.source);
  await button(area, 'Save card').click();
  await expect(area.getByText(/^Version 1 saved\./)).toBeVisible();
  await expect(area.getByRole('img', { name: 'Blue fixture alignment marks' })).toBeVisible();
  await expect(area.getByText('Bay 4 · Clips')).toBeVisible();
  await button(area, 'Preview labels').click();
  await expect(area.getByRole('img', { name: 'KB/BIN-25/1' })).toHaveCount(2);
  await button(area, 'Print or save PDF').click();
  await expect
    .poll(() => page.evaluate(() => window.__leanPrintedSheets))
    .toEqual([['Pull card · Single bin · KB/BIN-25/1', 'Bin label · Single bin · KB/BIN-25/1']]);
  await button(area, 'Back').click();
  await button(area, 'Duplicate').click();
  await expect(field('Card ID')).toHaveValue('');
  await expect(field('Bin')).toHaveValue('');
  await expect(field('Image description')).toHaveValue('Blue fixture alignment marks');
  await field('Card ID').fill('BIN-26');
  await field('Bin').fill('B4');
  await button(area, 'Remove photo').click();
  await area.getByText('Reuse a saved photo').click();
  await area.getByRole('button', { name: /CLIP-25.*BIN-25/ }).click();
  await expect(field('Image description')).toHaveValue('Blue fixture alignment marks');
  await button(area, 'Cancel').click();
  await expect(area.getByRole('heading', { name: 'Card BIN-25' })).toBeVisible();
});

test('Kanban · correct duplicate pasted rows before saving the batch @unattended', async ({
  page,
}) => {
  const area = await visit(page);
  await button(area, 'Import cards').click();
  const input = area.getByRole('textbox', { name: 'Tab-separated rows', exact: true });
  const row = 'BIN-25\tCLIP-25\tFixture clip\tEA\t10\t30\tBay 4\tB3\t\tMove\tStores';
  await input.fill(row + '\n' + row);
  await expect(area.getByRole('alert')).toContainText('Duplicate card ID BIN-25');
  const save = button(area, 'Save 1 new card');
  await expect(save).toBeDisabled();
  await input.fill(row);
  await expect(area.getByRole('alert')).toHaveCount(0);
  await save.click();
  await expect(button(area, 'BIN-25')).toBeVisible();
});

test('Kanban · keyboard scans keep obsolete and special-action labels passive, and one refill survives a second visit @unattended', async ({
  page,
}) => {
  const area = await visit(page);
  const scan = async (value: string) => {
    const input = area.getByLabel('Scan code or enter card ID');
    await input.fill(value);
    await input.press('Enter');
  };
  const entry = area.getByLabel('Scan code or enter card ID');
  await scan('KB/ß/2');
  await expect(entry).toBeFocused();
  await expect(entry).toHaveAttribute('aria-invalid', 'true');
  expect(
    await entry.evaluate((el: HTMLInputElement) =>
      el.value.slice(el.selectionStart ?? 0, el.selectionEnd ?? 0),
    ),
  ).toBe('KB/ß/2');
  await scan('KB/BIN-24/1');
  await expect(area.getByRole('alert')).toContainText('has been replaced');
  await expect(button(area, 'Request refill · 40 EA')).toHaveCount(0);
  await button(area, 'Back').click();
  await scan('KB/BIN-24/2/SOP');
  await expect(button(area, 'View procedure INS-10')).toBeVisible();
  await expect(button(area, 'Request refill · 40 EA')).toHaveCount(0);
  await button(area, 'Back').click();
  await scan('KB/BIN-24/2/SUPPLIER');
  await expect(area.getByRole('alert')).toContainText('Supplier details require');
  await expect(button(area, 'Request refill · 40 EA')).toHaveCount(0);
  await button(area, 'Back').click();
  await scan('KB/BIN-24/2');
  await button(area, 'Request refill · 40 EA').click();
  await expect(area.getByRole('heading', { name: 'Requested', exact: true })).toBeVisible();
  await button(area, 'Back').click();
  await scan('BIN-24');
  await expect(area.getByText('BIN-24/2/1', { exact: true })).toBeVisible();
  await expect(button(area, 'Request refill · 40 EA')).toHaveCount(0);
  await button(area, 'Mark reordered').click();
  await expect(area.getByRole('heading', { name: 'Reordered', exact: true })).toBeVisible();
  await button(area, 'Confirm bin refilled').click();
  await expect(area.getByRole('heading', { name: 'Refilled', exact: true })).toBeVisible();
  await expect(area.getByText('Sam Penn', { exact: true })).toHaveCount(3);
  const writes = await page.evaluate(() =>
    window.__inventoryRequests
      .filter((r) => r.params.path === '/lean/refill')
      .map((r) => JSON.parse(r.params.body).action),
  );
  expect(writes).toEqual(['request', 'reorder', 'refill']);
});

test('Kanban · place 12 of 20 across paired bins, find the eight still needed and finish the same request @unattended', async ({
  page,
}) => {
  await pilotFor(page, ['kanban']);
  const fixture = leanGuideHandler();
  const history: RefillHistory[] = [];
  let allowed = true;
  const writes: RefillCommand[] = [];
  await page.exposeFunction('__leanService', (path: string, raw: string, id?: string) => {
    if (path === '/lean/refill') {
      const body = JSON.parse(raw) as RefillCommand;
      const previous = history[0]?.refill;
      const event = String(history.length + 1);
      if (!id || !allowed || body.expected_event !== (previous?.event ?? '0'))
        return { status: 409, data: { error: 'stale_lean' } };
      writes.push(body);
      const total = Number(previous?.placed_total ?? 0) + Number(body.placed_quantity ?? 0);
      const done = total === 20;
      history.unshift({
        version: '2',
        recorded_at: '2026-12-25T12:00:00Z',
        recorded_by: null,
        refill: {
          event,
          request: '1',
          state: done ? 'refilled' : 'requested',
          reason: null,
          expected_date: null,
          reference: null,
          requested_quantity: '20',
          placed_total: String(total),
          placed_quantity: body.placed_quantity,
          remaining_quantity: String(20 - total),
          stock_unit: 'EA',
        },
      });
      return {
        status: 200,
        data: {
          contract: 'companion-v1',
          context: body.expected_context,
          reference: 'BIN-24/2/1',
          revision: event,
          outcome: done ? 'refilled' : total ? 'partly_refilled' : 'requested',
        },
      };
    }
    const reply = fixture(path, raw, id);
    if (path === '/lean/cards') {
      const query = JSON.parse(raw) as CardsQuery;
      const data = reply.data as CardsResponse;
      if (data.access) data.access.can_confirm = allowed;
      const latest = history[0]?.refill ?? null;
      if (
        (query.show === 'open' || query.signal === 'partial') &&
        (!latest ||
          latest.state === 'refilled' ||
          (query.signal === 'partial' && latest.placed_total === '0'))
      ) {
        data.items = [];
        data.total = 0;
      }
      for (const row of data.items) {
        row.card.refill = '20';
        row.card.trigger = '5';
        row.refill = latest;
      }
      data.history = history;
    }
    return reply;
  });
  await home(page);
  await nav(page, 'Kanban').click();
  const area = page.locator('.lean-area');
  await button(area, 'BIN-24').click();
  await button(area, 'Request refill · 20 EA').click();
  await expect(area.getByText(/One open request covers both bins/)).toBeVisible();
  const input = area.getByLabel('Amount placed now (EA)', { exact: true });
  const place = button(area, 'Record placement');
  await input.press('Enter');
  await expect(button(area, 'Confirm bin refilled')).toBeEnabled();
  expect(writes.map((command) => command.action)).toEqual(['request']);
  await input.fill('12');
  await expect(
    area.getByText('After placement · 8 EA still needed', { exact: true }),
  ).toBeVisible();
  await expect(button(area, 'Confirm bin refilled')).toBeDisabled();
  await input.press('Enter');
  await expect(area.locator('.kb-balance')).toContainText('12 of 20 EA placed');
  await expect(input).toHaveValue('');
  await button(area, 'Back').click();
  await button(area, 'Open refills').click();
  await expect(area.locator('.kb-member')).toHaveCount(1);
  await expect(area.locator('.kb-how')).toContainText('8 EA still needed');
  allowed = false;
  await button(area, 'BIN-24').click();
  await expect(area.getByText('BIN-24/2/1', { exact: true })).toBeVisible();
  await expect(input).toHaveCount(0);
  await expect(button(area, 'Confirm bin refilled')).toHaveCount(0);
  allowed = true;
  await button(area, 'Refresh').click();
  await input.fill('8.001');
  await expect(place).toBeDisabled();
  await input.fill('8');
  await expect(area.getByText('This amount completes the refill.')).toBeVisible();
  await place.click();
  await expect(area.getByRole('heading', { name: 'Refilled', exact: true })).toBeVisible();
  await area.getByText(/Recent refill activity/).click();
  await expect(area.getByText('+12 EA', { exact: true })).toBeVisible();
  await expect(area.getByText('+8 EA', { exact: true })).toBeVisible();
  await button(area, 'Back').click();
  await button(area, 'Open refills').click();
  await expect(area.getByText('No open refills', { exact: true })).toBeVisible();
  expect(
    writes.map(({ action, expected_event, placed_quantity, stock_unit }) => [
      action,
      expected_event,
      placed_quantity,
      stock_unit,
    ]),
  ).toEqual([
    ['request', '0', undefined, undefined],
    ['refill', '1', '12', 'EA'],
    ['refill', '2', '8', 'EA'],
  ]);
});

test(
  'Kanban · compare only live eligible purchase lines with the eight still needed @unattended',
  { annotation: { type: 'purchasing-enabled' } },
  async ({ page }) => {
    await pilotFor(page, ['kanban']);
    const fixture = leanGuideHandler();
    const linked = {
      order_id: '17',
      revision: '2',
      line_id: '00000000-0000-4000-8000-000000000001',
      po_number: '00403',
      line_number: 1,
      supplier: 'Practice Supply',
      stock_unit: 'EA',
      open_quantity: '20',
      expected_date: null,
      split: false,
    };
    let receivedAll = false;
    const reads: string[] = [];
    await page.exposeFunction('__leanService', (path: string, raw: string, id?: string) => {
      if (path === '/lean/kanban-desk') {
        const query = JSON.parse(raw);
        reads.push(query.search);
        const supply = receivedAll
          ? []
          : [{ ...linked, revision: '4', open_quantity: '6', linked_card: 'BIN-24' }];
        if (!query.search)
          supply.push({
            ...linked,
            order_id: '18',
            po_number: '00405',
            open_quantity: '40',
            linked_card: 'BIN-27',
          });
        return {
          status: 200,
          data: {
            context: query.expected_context,
            contract: 'companion-v1',
            supply,
            next_offset: null,
          },
        };
      }
      const reply = fixture(path, raw, id);
      if (path === '/lean/cards') {
        const data = reply.data as CardsResponse;
        for (const row of data.items) {
          row.card.refill = '20';
          row.refill = {
            event: '3',
            request: '1',
            state: 'reordered',
            reason: null,
            expected_date: null,
            reference: 'PO 00403 · line 1',
            requested_quantity: '20',
            placed_quantity: '12',
            placed_total: '12',
            remaining_quantity: '8',
            stock_unit: 'EA',
            line: linked,
          };
        }
      }
      return reply;
    });
    await home(page);
    await nav(page, 'Kanban').click();
    const area = page.locator('.lean-area');
    await button(area, 'BIN-24').click();
    await expect(area.getByText('20 EA open at link time', { exact: true })).toBeVisible();
    await expect(area.getByText(/Enough by quantity/)).toHaveCount(0);
    expect(reads).toEqual([]);
    await button(area, 'Check open orders').click();
    await expect(area.getByLabel('Find PO number')).toHaveValue('00403');
    const current = area.getByRole('region', { name: 'Open purchase lines' });
    await expect(current).toContainText('Linked line · now at revision 4');
    await expect(current).toContainText('8 EA needed · 2 EA short on this line');
    await button(area, 'Show all open orders').click();
    await expect(current).toContainText('Already linked to BIN-27');
    await expect(current.getByText(/Enough by quantity/)).toHaveCount(0);
    await button(area, 'Find linked PO 00403').click();
    await expect(current).toContainText('8 EA needed · 2 EA short on this line');
    receivedAll = true;
    await button(area, 'Refresh open orders').click();
    await expect(current).toContainText('The linked line is missing from this page');
    await expect(current.getByText(/short on this line/)).toHaveCount(0);
    await expect(area.locator('.kb-balance')).toContainText('8 EA still needed');
    expect(reads).toEqual(['00403', '', '00403', '00403']);
  },
);

test('Kanban · a stale version or lost access at print time cannot send an old sheet to the printer @unattended', async ({
  page,
}) => {
  let status: 'available' | 'changed' | 'denied' = 'available';
  await pilotFor(page, ['kanban']);
  await capturePracticeLabels(page);
  const fixture = leanGuideHandler();
  await page.exposeFunction('__leanService', (...args: Parameters<typeof fixture>) => {
    if (status === 'denied') return { status: 403, data: { error: 'forbidden' } };
    const reply = fixture(...args);
    if (status === 'changed' && args[0] === '/lean/cards') {
      const body = reply.data as { items: { version: string }[] };
      body.items[0].version = '3';
    }
    return reply;
  });
  await home(page);
  await nav(page, 'Kanban').click();
  const area = page.locator('.lean-area');
  await area.getByRole('checkbox', { name: 'Select BIN-24' }).check();
  await button(area, 'Preview selected (1)').click();
  await expect(area.getByRole('img', { name: 'KB/BIN-24/2' }).first()).toBeVisible();
  status = 'changed';
  await button(area, 'Print or save PDF').click();
  await expect(area.getByRole('alert')).toContainText(/changed/);
  status = 'denied';
  await button(area, 'Print or save PDF').click();
  await expect(area.getByRole('img', { name: 'KB/BIN-24/2' })).toHaveCount(0);
  expect(await page.evaluate(() => window.__leanPrintedSheets)).toEqual([]);
});

test(
  'Company tags switch from suggested to required and a Kanban photo can use its part number @unattended',
  { annotation: { type: 'signed-in-administrator' } },
  async ({ page }) => {
    await page.addInitScript(() => {
      window.__tagSettings = { revision: '0', choices: ['Weld'], allow_new: true };
    });
    await capturePracticeLabels(page);
    const area = await visit(page);
    await button(area, 'New card').click();
    const field = (name: string) => area.getByLabel(name, { exact: true });
    await field('Tags (comma separated)').fill('One-time');
    await field('Add a Settings tag').selectOption('Weld');
    await expect(field('Tags (comma separated)')).toHaveValue(/One-time,\s*Weld/);
    await button(area, 'Cancel').click();
    await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
    const menu = page.getByRole('navigation', { name: 'Settings sections' });
    await button(menu, 'Tags').click();
    await page.getByLabel('New tag', { exact: true }).fill('weld');
    await expect(page.getByText(/already listed/)).toBeVisible();
    await page.getByLabel('New tag', { exact: true }).fill('www.example.invalid');
    await expect(button(page, 'Add tag')).toBeDisabled();
    await expect(page.getByRole('alert')).toContainText('links and credentials');
    await page.getByLabel('New tag', { exact: true }).fill('Hardware');
    await button(page, 'Add tag').click();
    await page.getByRole('checkbox', { name: 'Allow new tags' }).uncheck();
    await button(page, 'Save tag settings').click();
    await expect(page.getByText('Tag settings saved.')).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('company-tags.png') });
    await nav(page, 'Kanban').click();
    await button(area, 'New card').click();
    await expect(area.getByRole('textbox', { name: 'Tags (comma separated)' })).toHaveCount(0);
    await field('Add a Settings tag').selectOption('Hardware');
    for (const [name, value] of [
      ['Card ID', practiceBin.card_id],
      ['Part number', practiceBin.part_number],
      ['Destination area', practiceBin.area],
      ['Bin', practiceBin.bin],
      ['When this many remain', practiceBin.trigger],
      ['Replenish this many', practiceBin.refill],
      ['Source area', practiceBin.source],
    ])
      await field(name).fill(value);
    await attachPracticeDiagram(field('Photo'));
    await expect(field('Image description')).toHaveValue('');
    await button(area, 'Save card').click();
    await expect(area.getByText(/^Version 1 saved\./)).toBeVisible();
    await expect(area.getByRole('img', { name: 'Part ' + practiceBin.part_number })).toBeVisible();
    await expect(area.getByText('Hardware', { exact: true })).toBeVisible();
    await button(area, 'Preview labels').click();
    const guides = area.locator('.kb-print-preview .kb-cut-lines');
    await expect(guides).toHaveCount(2);
    const cut = area.getByRole('checkbox', { name: 'Print cut lines' });
    await cut.uncheck();
    await expect(guides).toHaveCount(0);
    await cut.check();
    await expect(guides).toHaveCount(2);
    await guides.first().scrollIntoViewIfNeeded();
    await page.screenshot({ path: test.info().outputPath('kanban-guides.png') });
    await page.evaluate(() => {
      const capture = window.print;
      window.print = () => {
        const edges = [...document.querySelectorAll('.lean-paper .kb-cut-lines')];
        document.body.dataset.printedGuides = JSON.stringify(
          edges.map((edge) => {
            const bounds = edge.getBoundingClientRect();
            return [
              getComputedStyle(edge, '::before').borderTopStyle,
              getComputedStyle(edge, '::after').borderLeftStyle,
              Math.round(bounds.width),
              Math.round(bounds.height),
            ];
          }),
        );
        capture();
      };
    });
    await button(area, 'Print or save PDF').click();
    await expect(page.locator('body')).toHaveAttribute(
      'data-printed-guides',
      JSON.stringify(Array(2).fill(['dashed', 'dashed', 480, 312])),
    );
  },
);
