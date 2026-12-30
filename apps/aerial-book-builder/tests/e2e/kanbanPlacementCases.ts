import { expect, test, type Page } from '@playwright/test';
import type {
  CardsQuery,
  CardsResponse,
  LeanReceipt,
  RefillCommand,
  RefillHistory,
} from '../../src/service/generated/types.gen';
import { button, home, nav } from './guideMovie';
import { leanGuideHandler } from './leanGuideFixture';
import { pilotFor } from './pilotFixture';

// Two real card views share one synthetic request. Keep transport attempts separate
// from committed events so that neither a conflict nor a replay can hide a duplicate.
async function partialBin(page: Page, earlierOpen = false) {
  const openOffsets: number[] = [];
  const fixture = leanGuideHandler();
  const attempts: { id: string; raw: string; body: RefillCommand }[] = [];
  const receipts = new Map<string, { raw: string; receipt: LeanReceipt }>();
  const history: RefillHistory[] = [];
  let loseReply = false;

  function service(path: string, raw: string, id?: string) {
    const current = history[0]?.refill;
    if (path === '/lean/cards') {
      const response = fixture(path, raw, id);
      const query = JSON.parse(raw) as CardsQuery;
      const data = response.data as CardsResponse;
      const active = current?.state === 'requested';
      if (earlierOpen && history.length && !query.card_ids?.length) {
        const offset = query.offset ?? 0;
        const onlyOpen = query.show === 'open';
        if (onlyOpen) openOffsets.push(offset);
        const row = data.items[0];
        const card = { ...row.card, trigger: '5', refill: '20' };
        // Fixed requests on other bins stay open when BIN-24 is cancelled.
        const peers = Array.from({ length: 20 }, (_, i) => ({
          ...row,
          card: { ...card, card_id: 'BIN-' + String(i + 1).padStart(2, '0') },
          refill: history[history.length - 1].refill,
          grid: [],
        }));
        const matches =
          onlyOpen && !active ? peers : [...peers, { ...row, card, refill: current ?? null }];
        data.items = matches.slice(offset, offset + 20);
        // kanban_catalog._matching gets its window count from the first returned row.
        data.total = data.items.length ? matches.length : 0;
        data.next_offset = offset + 20 < matches.length ? offset + 20 : null;
        data.history = [];
        return response;
      }
      if (
        (query.show === 'open' && !active) ||
        (query.signal === 'partial' && (!active || current?.placed_total === '0'))
      ) {
        data.items = [];
        data.total = 0;
      }
      for (const row of data.items) {
        row.card.refill = '20';
        row.card.trigger = '5';
        row.refill = current ?? null;
      }
      data.history = history.slice();
      return response;
    }
    if (path !== '/lean/refill') return fixture(path, raw, id);
    if (!id) throw new Error('Missing refill command ID');
    const body = JSON.parse(raw) as RefillCommand;
    attempts.push({ id, raw, body });

    // Look up an exact receipt before checking the now-advanced event.
    const saved = receipts.get(id);
    if (saved)
      return saved.raw === raw
        ? { status: 200, data: saved.receipt }
        : { status: 409, data: { error: 'changed_command' } };
    if (
      body.card_id !== 'BIN-24' ||
      body.version !== '2' ||
      body.expected_event !== (current?.event ?? '0') ||
      (body.action === 'request' ? !!current : current?.state !== 'requested')
    )
      return { status: 409, data: { error: 'stale_lean' } };

    // This fixture accepts just the whole-EA partial placements in these journeys.
    const placing = body.action === 'refill';
    const cancelling = body.action === 'cancel';
    const amount = Number(body.placed_quantity ?? 0);
    const total = Number(current?.placed_total ?? 0) + amount;
    if (
      (!placing && !cancelling && body.action !== 'request') ||
      (placing && (body.stock_unit !== 'EA' || !Number.isInteger(amount) || amount <= 0)) ||
      (!placing && (body.placed_quantity != null || body.stock_unit != null)) ||
      (cancelling && !body.reason?.trim()) ||
      total >= 20
    )
      return { status: 422, data: { error: 'invalid_placement' } };
    const event = String(history.length + 1);
    history.unshift({
      version: body.version,
      recorded_at: '2026-12-25T12:00:0' + event + 'Z',
      recorded_by: null,
      refill: {
        event,
        request: '1',
        state: cancelling ? 'cancelled' : 'requested',
        reason: body.reason ?? null,
        expected_date: null,
        reference: null,
        requested_quantity: '20',
        placed_total: String(total),
        placed_quantity: body.placed_quantity ?? null,
        remaining_quantity: String(20 - total),
        stock_unit: 'EA',
      },
    });
    const receipt: LeanReceipt = {
      contract: 'companion-v1',
      context: body.expected_context,
      reference: 'BIN-24/2/1',
      revision: event,
      outcome: cancelling ? 'cancelled' : placing ? 'partly_refilled' : 'requested',
    };
    receipts.set(id, { raw, receipt });
    if (placing && loseReply) {
      loseReply = false;
      // The service has committed the placement. The caller receives no receipt.
      return { status: 503, data: { error: 'unavailable' } };
    }
    return { status: 200, data: receipt };
  }

  async function open(desk: Page) {
    await pilotFor(desk, ['kanban']);
    await desk.exposeFunction('__leanService', service);
    await home(desk);
    await nav(desk, 'Kanban').click();
    const area = desk.locator('.lean-area');
    await button(area, 'BIN-24').click();
    const input = area.getByLabel('Amount placed now (EA)', { exact: true });
    const place = button(area, 'Record placement');
    async function balance(placed: number) {
      const summary = placed + ' of 20 EA placed';
      await expect(area.getByText('BIN-24/2/1', { exact: true })).toBeVisible();
      await expect(area.locator('.kb-balance')).toContainText(summary);
      await expect(area.locator('.kb-balance')).toContainText(20 - placed + ' EA still needed');
      await expect(area.getByRole('progressbar', { name: 'Bin placement' })).toHaveAttribute(
        'aria-valuetext',
        summary,
      );
    }
    return { area, input, place, balance };
  }

  const first = await open(page);
  await button(first.area, 'Request refill · 20 EA').click();
  await first.input.fill('5');
  await first.place.click();
  await first.balance(5);
  return {
    ...first,
    attempts,
    openOffsets,
    history,
    open,
    loseNextReply() {
      loseReply = true;
    },
  };
}

test('Kanban · cancelling the last refill on page two keeps the other open bins visible @unattended', async ({
  page,
}) => {
  const { area, openOffsets, attempts, history } = await partialBin(page, true);
  await button(area, 'Back').click();
  const filter = button(area, 'Open refills');
  await filter.click();
  await expect(area.getByText('21 matching', { exact: true })).toBeVisible();
  const ids = area.getByRole('button', { name: /^BIN-\d+$/ });
  await expect(ids).toHaveCount(20);
  const firstPage = await ids.allTextContents();
  const selected = area.getByRole('checkbox', { name: 'Select BIN-01', exact: true });
  await selected.check();
  await button(area.locator('.lean-pager'), 'Next').click();
  await expect(area.locator('.kb-member')).toHaveCount(1);
  await button(area, 'BIN-24').click();
  const cancel = area.locator('details').filter({ hasText: 'Cancel this request' });
  await cancel.locator('summary').click();
  await cancel.getByLabel('Reason').fill('Bin relocated');
  await button(cancel, 'Cancel request').click();
  await expect(area.getByRole('heading', { name: 'Cancelled', exact: true })).toBeVisible();
  await button(area, 'Back').click();

  await expect(area.getByText('20 matching', { exact: true })).toBeVisible();
  await expect(filter).toHaveAttribute('aria-pressed', 'true');
  await expect(area.getByText('No open refills', { exact: true })).toHaveCount(0);
  await expect(area.locator('.kb-member')).toHaveCount(20);
  await expect(ids).toHaveText(firstPage);
  await expect(selected).toBeChecked();
  await expect(button(area, 'BIN-24')).toHaveCount(0);
  expect(openOffsets.slice(-2)).toEqual([20, 0]);
  expect(attempts.map(({ body }) => body.action)).toEqual(['request', 'refill', 'cancel']);
  expect(history[0].refill).toMatchObject({
    state: 'cancelled',
    placed_total: '5',
    remaining_quantity: '15',
    placed_quantity: null,
  });
});

test('Kanban · a second partial placement invalidates a draft and cancellation preserves the counted stock @unattended', async ({
  page,
  context,
}) => {
  const { area, input, place, balance, attempts, history, open } = await partialBin(page);
  await input.fill('6');
  const peer = await context.newPage();
  const other = await open(peer);
  await other.balance(5);
  await other.input.fill('7');
  await other.place.click();
  await other.balance(12);
  await peer.close();

  // Six would still fit in the remaining eight. Only the stale event blocks it.
  await place.click();
  await expect(
    area.getByRole('alert').filter({ hasText: 'Someone changed this record.' }),
  ).toBeVisible();
  await expect(input).toHaveValue('6');
  expect(history).toHaveLength(3);
  await button(area, 'Refresh').click();
  await balance(12);
  await expect(input).toHaveValue('');
  await expect(place).toBeDisabled();
  const full = button(area, 'Confirm bin refilled');
  await expect(input).toBeEnabled();
  await expect(full).toBeDisabled();
  await input.scrollIntoViewIfNeeded();
  await page.screenshot({
    path: test.info().outputPath('bin-recount.png'),
    animations: 'disabled',
  });
  await expect(full).toHaveAccessibleDescription(/earlier entry of 6 EA.*recount the bin/);
  await input.press('Enter');
  expect(attempts).toHaveLength(4);
  await expect(
    area.getByRole('alert').filter({ hasText: 'Your earlier entry of 6 EA' }),
  ).toBeVisible();
  await button(area, 'Discard old entry').click();
  await expect(full).toBeEnabled();
  await expect(full).toHaveAccessibleDescription(/put away all 8 EA/);

  const cancel = area.locator('details').filter({ hasText: 'Cancel this request' });
  await cancel.locator('summary').click();
  await expect(button(cancel, 'Cancel request')).toBeDisabled();
  await cancel.getByLabel('Reason').fill('  Bin relocated  ');
  await button(cancel, 'Cancel request').click();
  await expect(area.getByRole('heading', { name: 'Cancelled', exact: true })).toBeVisible();
  await expect(input).toHaveCount(0);
  await expect(button(area, 'Request refill · 20 EA')).toBeEnabled();
  await area.getByText('Recent refill activity · 4', { exact: true }).click();
  const stopped = area.getByRole('row').filter({ hasText: 'Bin relocated' });
  await expect(stopped).toContainText('12 of 20 EA placed');
  await expect(stopped).toContainText('8 EA unfilled at cancellation');
  await expect(stopped.getByText(/^\+\d/)).toHaveCount(0);
  await expect(area.getByText('+6 EA', { exact: true })).toHaveCount(0);
  await button(area, 'Back').click();
  await button(area, 'Open refills').click();
  await expect(area.getByText('No open refills', { exact: true })).toBeVisible();
  expect(attempts.map(({ body: b }) => [b.action, b.expected_event, b.placed_quantity])).toEqual([
    ['request', '0', undefined],
    ['refill', '1', '5'],
    ['refill', '2', '7'],
    ['refill', '2', '6'],
    ['cancel', '3', undefined],
  ]);
  expect(attempts.at(-1)?.body.reason).toBe('Bin relocated');
  expect(history[0].refill.placed_quantity).toBeNull();
  expect(history.map(({ refill }) => [refill.request, refill.placed_total])).toEqual([
    ['1', '12'],
    ['1', '12'],
    ['1', '5'],
    ['1', '0'],
  ]);
});

test('Kanban · a lost placement reply verifies the exact command without adding to the visible total @unattended', async ({
  page,
  context,
}) => {
  const { area, input, place, balance, attempts, history, open, loseNextReply } =
    await partialBin(page);
  loseNextReply();
  await input.fill('7');
  await place.click();
  await expect(area.getByRole('heading', { name: 'Verify the original save' })).toBeVisible();
  await expect(input).toHaveCount(0);
  expect(attempts).toHaveLength(3);
  const pending = attempts[2];
  expect(pending.body).toMatchObject({
    action: 'refill',
    card_id: 'BIN-24',
    version: '2',
    expected_event: '2',
    placed_quantity: '7',
    stock_unit: 'EA',
  });
  await expect(area.getByText('Request ID · ' + pending.id, { exact: true })).toBeVisible();
  const submitted = area.getByRole('heading', { level: 3, name: /BIN-24.* · 7 EA$/ });
  await expect(submitted).toBeVisible();
  await page.setViewportSize({ width: 980, height: 620 });
  await submitted.scrollIntoViewIfNeeded();
  await page.screenshot({
    path: test.info().outputPath('bin-recovery.png'),
    animations: 'disabled',
  });
  await expect(submitted).toBeInViewport({ ratio: 1 });

  // An independent read sees the committed total before the original window retries.
  const peer = await context.newPage();
  const witness = await open(peer);
  await witness.balance(12);
  const committed = structuredClone(history);
  expect(committed).toHaveLength(3);
  await button(area, 'Verify original save').click();
  await expect(area.getByRole('heading', { name: 'Save confirmed' })).toBeVisible();
  await expect(submitted).toBeVisible();
  await expect(area.getByRole('status')).toContainText('Partial refill recorded · BIN-24/2/1');
  await button(area, 'Continue').click();
  await balance(12);
  await expect(input).toHaveValue('');
  await expect(button(area, 'Discard old entry')).toHaveCount(0);
  await expect(button(area, 'Confirm bin refilled')).toBeEnabled();
  await button(witness.area, 'Refresh').click();
  await witness.balance(12);
  await peer.close();

  await area.getByText('Recent refill activity · 3', { exact: true }).click();
  await expect(area.getByText('+5 EA', { exact: true })).toBeVisible();
  await expect(area.getByText('+7 EA', { exact: true })).toBeVisible();
  expect(attempts).toHaveLength(4);
  expect(attempts[3]).toEqual(pending);
  expect(attempts.filter(({ body }) => body.action === 'request')).toHaveLength(1);
  expect(history).toEqual(committed);
});
