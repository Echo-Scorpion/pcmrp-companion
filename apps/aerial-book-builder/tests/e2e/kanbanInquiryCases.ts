import { expect, test, type Page } from '@playwright/test';
import type { CardsResponse } from '../../src/service/generated/types.gen';
import { button, home, nav } from './guideMovie';
import { leanGuideHandler } from './leanGuideFixture';
import { pilotFor } from './pilotFixture';

const buyer = { annotation: { type: 'purchasing-enabled' } };
const supplier = {
  email: 'quotes@example.invalid',
  cc: ['buyer@example.invalid'],
  bcc: ['private@example.invalid'],
  price: '12.35',
  carriage: '4.75',
  currency: 'USD',
};

type ReorderCommand = {
  action: 'review' | 'display';
  card_id?: string;
  note: string;
  digest?: string;
  id?: string;
};

async function visit(page: Page, supplierScan = false) {
  const fixture = leanGuideHandler();
  const state = {
    placed: 12,
    order: '',
    email: supplier.email,
    fail: false,
    copies: [] as string[],
    commands: [] as string[],
    orders: 0,
    mail: [] as ReorderCommand[],
    interrupted: false,
    relay: 'disabled' as 'disabled' | 'ready' | 'accepted' | 'uncertain' | 'refused',
    envelope: [] as { id: string; raw: string }[],
    checks: 0,
    stale: false,
  };
  await pilotFor(page, ['kanban']);
  if (supplierScan) {
    await page.exposeFunction('__reorderFixture', ({ command }: { command: ReorderCommand }) => {
      state.mail.push(command);
      const id = '11111111-1111-4111-8111-111111111112';
      if (command.action === 'display') {
        if (state.interrupted) throw Error('Fixture interrupted after display.');
        return { displayed: command.id === id };
      }
      return {
        id,
        subject: 'Reorder request for CLIP-24',
        message: [
          'Hello,',
          'Part CLIP-24',
          'Your item C-24',
          'Requested quantity · 8 EA (stock units)',
          'Reorder reference BIN-24/2/1',
          command.note,
          'Please wait for an approved purchase order before shipping.',
        ].join('\n'),
      };
    });
  }
  await page.exposeFunction('__copyInquiryFixture', (value: string) => {
    if (state.fail) throw new Error('Clipboard intentionally unavailable');
    state.copies.push(value);
  });
  await page.exposeFunction('__leanService', (path: string, raw: string, id?: string) => {
    if (path === '/lean/kanban-reorder' || path === '/lean/kanban-reorder-send') {
      const body = JSON.parse(raw);
      const base = { contract: 'companion-v1', context: body.expected_context };
      if (id) {
        state.commands.push(path);
        if (
          path !== '/lean/kanban-reorder-send' ||
          state.relay !== 'ready' ||
          state.stale ||
          state.envelope.length ||
          body.confirmed !== true ||
          body.card_id !== 'BIN-24' ||
          body.version !== '2' ||
          body.request !== '1' ||
          body.event !== '2' ||
          body.preview_sha256 !== 'a'.repeat(64)
        )
          return { status: 409, data: { error: 'kanban_supply' } };
        state.envelope.push({ id, raw });
        state.relay = state.interrupted ? 'uncertain' : 'accepted';
        if (state.interrupted) return { status: 503, data: { error: 'interrupted' } };
        return {
          status: 200,
          data: { ...base, outcome: 'recorded', reference: id, revision: '2' },
        };
      }
      state.checks++;
      if (state.relay === 'disabled') return { status: 200, data: { ...base, status: 'disabled' } };
      if (state.relay !== 'ready')
        return {
          status: 200,
          data: { ...base, status: state.relay, operation_id: state.envelope[0].id, event: '2' },
        };
      return {
        status: 200,
        data: {
          ...base,
          status: 'ready',
          event: '2',
          expires: Math.floor(Date.now() / 1000) + 300,
          preview_sha256: 'a'.repeat(64),
          preview: {
            to: state.email,
            cc: supplier.cc,
            bcc: supplier.bcc,
            subject: 'Reorder request for CLIP-24',
            message: [
              'Hello,',
              '',
              'Please prepare this reorder and confirm the pack size, price and delivery date.',
              'Part CLIP-24',
              'Your item C-24',
              'Requested quantity · 8 EA (stock units)',
              'Reorder reference BIN-24/2/1',
              '',
              'Please wait for an approved purchase order before shipping.',
              '',
              'Thank you',
            ].join('\n'),
            incoming: [
              {
                order_id: '24',
                revision: '3',
                line_id: '00000000-0000-4000-8000-000000000001',
                stock_unit: 'EA',
                po_number: '00017',
                line_number: 2,
                supplier: 'Sample Supply',
                open_quantity: '9',
                split: false,
                expected_date: null,
              },
            ],
          },
        },
      };
    }
    if (id) {
      state.commands.push(path);
      return { status: 409, data: { error: 'invalid' } };
    }
    const query = JSON.parse(raw);
    if (path === '/lean/kanban-desk') {
      state.orders++;
      return {
        status: 200,
        data: {
          contract: 'companion-v1',
          context: query.expected_context,
          access: { revision: '1', policy: {} },
          next_offset: null,
          supply: state.order
            ? [
                {
                  order_id: '24',
                  revision: '3',
                  line_id: '00000000-0000-4000-8000-000000000001',
                  stock_unit: 'EA',
                  po_number: '00017',
                  line_number: 2,
                  supplier: 'Sample Supply',
                  open_quantity: state.order,
                  split: false,
                  expected_date: null,
                },
              ]
            : [],
        },
      };
    }
    const reply = fixture(path, raw, id);
    if (path === '/lean/cards') {
      for (const row of (reply.data as CardsResponse).items) {
        if (supplierScan) row.supplier_grid = row.grid;
        Object.assign(row.card, {
          part_number: 'CLIP-24',
          refill: '20',
          trigger: '5',
          stock_unit: 'EA',
          order_quantity: '2',
          order_unit: 'BOX',
          supplier: { ...supplier, email: state.email },
          design: { item_code: 'C-24' },
        });
        row.refill = {
          event: state.placed === 12 ? '2' : '3',
          request: '1',
          state: state.placed === 20 ? 'refilled' : 'requested',
          reference: null,
          expected_date: null,
          reason: null,
          requested_quantity: '20',
          placed_total: String(state.placed),
          placed_quantity: state.placed === 12 ? '12' : String(state.placed - 12),
          stock_unit: 'EA',
          remaining_quantity: String(20 - state.placed),
        };
        if (
          state.envelope.length &&
          !query.summary_only &&
          query.card_ids?.length === 1 &&
          (state.relay === 'accepted' || state.relay === 'uncertain')
        ) {
          (reply.data as CardsResponse).history = [
            {
              version: '2',
              recorded_at: '2026-12-25T12:00:00Z',
              refill: {
                ...row.refill,
                event: '2',
                placed_total: '12',
                placed_quantity: '12',
                remaining_quantity: '8',
              },
              reorder: { operation_id: state.envelope[0].id, status: state.relay },
            },
          ];
        }
      }
    }
    return reply;
  });
  await home(page);
  if (supplierScan) {
    // Intercept the entire native method before navigation. Neither a mail application
    // nor a live native endpoint is involved, even on the display branch.
    await page.evaluate(() => {
      const desktop = window as unknown as {
        __reorderFixture: (value: { command: ReorderCommand }) => Promise<unknown>;
        __TAURI_INTERNALS__: {
          invoke: (
            cmd: string,
            req: { method: string; params: { command: ReorderCommand } },
          ) => Promise<unknown>;
        };
      };
      const api = desktop.__TAURI_INTERNALS__;
      const invoke = api.invoke.bind(api);
      api.invoke = (cmd, req) =>
        cmd === 'sidecar_call' && req?.method === 'service.kanban.reorder-draft'
          ? desktop.__reorderFixture(req.params)
          : invoke(cmd, req);
    });
  }
  // Never request a system clipboard grant or let a write leave this page.
  await page.evaluate(() => {
    const fixture = window as typeof window & {
      __copyInquiryFixture: (value: string) => Promise<void>;
    };
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: (value: string) => fixture.__copyInquiryFixture(value),
      },
    });
  });
  await nav(page, 'Kanban').click();
  const area = page.locator('.lean-area');
  if (supplierScan) {
    const scan = area.getByLabel('Scan code or enter card ID');
    await scan.fill('KB/BIN-24/2/SUPPLIER');
    await scan.press('Enter');
  } else await button(area, 'BIN-24').click();
  await expect(area.locator('.kb-balance')).toContainText('8 EA still needed');
  const start = button(area, 'Prepare supplier email');
  const preview = area.getByRole('region', { name: 'Supplier email preview' });
  const review = preview.getByRole('checkbox', { name: /I checked the supplier/ });
  const note = preview.getByLabel('Note for supplier (optional)');
  const message = preview.getByLabel('Message preview');
  return { state, area, start, preview, review, note, message };
}

test(
  'Kanban reorder · scan, review private copies and open one unsent draft only after confirmation @unattended',
  buyer,
  async ({ page }) => {
    const { state, area } = await visit(page, true);
    const section = area.getByRole('region', { name: 'Reorder email' });
    const start = button(section, 'Prepare reorder email');
    await expect(start).toBeVisible();
    expect(state.mail).toEqual([]);
    await start.click();
    const note = section.getByLabel('Reorder note for the supplier (optional)');
    await note.fill('Bcc: private@example.invalid');
    const preview = button(section, 'Review reorder message');
    await expect(preview).toBeDisabled();
    await note.fill('Confirm A&B + 20%?');
    expect(state.mail).toEqual([]);
    await preview.click();
    const open = button(section, 'Open unsent draft in classic Outlook');
    const confirmed = section.getByRole('checkbox', { name: /I checked To/ });
    await expect(open).toBeDisabled();
    await expect(confirmed).toBeDisabled();
    await expect(section.getByLabel('CC', { exact: true })).toHaveValue(supplier.cc[0]);
    await expect(section.getByLabel('BCC', { exact: true })).not.toHaveValue(supplier.bcc[0]);
    const body = await section
      .getByRole('textbox', { name: 'Reorder message', exact: true })
      .inputValue();
    expect(body).toContain('8 EA');
    expect(body).toContain('Confirm A&B + 20%?');
    expect(body).not.toMatch(/@|12\.35|4\.75|2 BOX/);
    await button(section, 'Show BCC').click();
    await expect(section.getByLabel('BCC', { exact: true })).toHaveValue(supplier.bcc[0]);
    await confirmed.check();
    await expect(open).toBeEnabled();
    await note.fill('Please confirm the delivery date.');
    await expect(open).toHaveCount(0);
    await preview.click();
    await expect(confirmed).not.toBeChecked();
    await button(section, 'Show BCC').click();
    await confirmed.check();
    expect(state.mail.map((c) => c.action)).toEqual(['review', 'review']);
    await open.click();
    await expect(section.getByRole('status')).toContainText('Nothing was sent or ordered');
    expect(state.mail.map((c) => c.action)).toEqual(['review', 'review', 'display']);
    expect(JSON.stringify(state.mail)).not.toContain('@');
    expect(state.commands).toEqual([]);
    expect(state.copies).toEqual([]);
    await expect(area.locator('.kb-balance')).toContainText('8 EA still needed');
  },
);

test(
  'Kanban reorder · block changed supply and never retry an interrupted display @unattended',
  buyer,
  async ({ page }) => {
    const { state, area } = await visit(page, true);
    const section = area.getByRole('region', { name: 'Reorder email' });
    async function prepare() {
      await button(section, 'Prepare reorder email').click();
      await button(section, 'Review reorder message').click();
      await button(section, 'Show BCC').click();
      await section.getByRole('checkbox', { name: /I checked To/ }).check();
    }
    const open = button(section, 'Open unsent draft in classic Outlook');
    await prepare();
    expect(state.checks).toBe(1);
    state.order = '9';
    await open.click();
    await expect(section.getByRole('alert')).toContainText('changed');
    expect(state.mail.map((c) => c.action)).toEqual(['review']);
    await prepare();
    state.interrupted = true;
    await open.click();
    await expect(section.getByRole('alert')).toContainText('Check for an open Outlook window');
    await expect(open).toHaveCount(0);
    expect(state.mail.map((c) => c.action)).toEqual(['review', 'review', 'display']);
    expect(state.commands).toEqual([]);
    expect(state.copies).toEqual([]);
  },
);

test(
  'Kanban inquiry · review an 8 EA inquiry and copy only the chosen field with a private BCC @unattended',
  buyer,
  async ({ page }) => {
    const { state, area, start, preview, review, note, message } = await visit(page);
    state.order = '9';
    await area.getByLabel('Amount placed now (EA)').fill('1');
    await start.click();
    await expect(preview.getByText(/may cover this refill/)).toBeVisible();
    await expect(preview.getByText('Requesting prices for 8 EA in stock units')).toBeVisible();
    await expect(preview.getByText(/unsaved placement/)).toBeVisible();
    await expect(preview.getByText(/Full refill purchase/)).toContainText('2 BOX');
    await expect(button(preview, 'Copy message')).toBeDisabled();
    await expect(preview.getByLabel('BCC', { exact: true })).toHaveCount(0);
    await note.fill('BCC: private@example.invalid');
    await expect(preview.getByRole('alert')).toContainText('Keep addresses');
    await expect(review).toBeDisabled();
    await note.fill('Please confirm delivery by Friday.');
    const body = await message.inputValue();
    expect(body).toContain('8 EA');
    expect(body).toContain('Please confirm delivery by Friday.');
    expect(body).toContain('do not ship');
    expect(body).not.toMatch(/@|2 BOX|12\.35|4\.75|00017/);
    await review.check();
    const subject = await preview.getByLabel('Subject', { exact: true }).inputValue();
    for (const [label, expected] of [
      ['To', supplier.email],
      ['CC', supplier.cc[0]],
      ['subject', subject],
      ['message', body],
      ['email draft', 'Subject: ' + subject + '\n\n' + body],
    ]) {
      const count = state.copies.length;
      await button(preview, 'Copy ' + label).click();
      await expect.poll(() => state.copies.length).toBe(count + 1);
      expect(state.copies.at(-1)).toBe(expected);
    }
    expect(state.copies.join(' ')).not.toContain(supplier.bcc[0]);
    await button(preview, 'Show BCC').click();
    await button(preview, 'Copy BCC').click();
    await expect(preview.getByRole('status')).toContainText('BCC copied');
    await expect(preview.getByLabel('BCC', { exact: true })).toHaveCount(0);
    expect(state.copies.at(-1)).toBe(supplier.bcc[0]);
    expect(state.orders).toBe(7);
    await note.fill('Please confirm delivery next week.');
    await expect(button(preview, 'Copy message')).toBeDisabled();
    await button(preview, 'Close and clear').click();
    await start.click();
    await expect(note).toHaveValue('');
    await expect(review).not.toBeChecked();
    expect(state.commands).toEqual([]);
  },
);

test(
  'Kanban inquiry · refuse changed supply, contacts and stale or closed requests before copying @unattended',
  buyer,
  async ({ page }) => {
    const { state, area, start, preview, review, note, message } = await visit(page);
    await start.click();
    await note.fill('For the first supplier only.');
    await review.check();
    state.order = '3';
    await button(preview, 'Copy message').click();
    await expect(area.getByText(/Open orders changed/)).toBeVisible();
    await start.click();
    await expect(note).toHaveValue('');
    await review.check();
    state.email = 'changed@example.invalid';
    await button(preview, 'Copy To').click();
    await expect(area.getByText(/supplier details changed/)).toBeVisible();
    await expect(preview).toHaveCount(0);
    await button(area, 'Refresh').click();
    await start.click();
    await expect(preview.getByLabel('To', { exact: true })).toHaveValue(state.email);
    await review.check();
    state.placed = 13;
    await button(preview, 'Copy email draft').click();
    await expect(area.getByText(/refill changed or closed/)).toBeVisible();
    await button(area, 'Refresh').click();
    await start.click();
    await expect(message).toHaveValue(/7 EA/);
    await review.check();
    state.placed = 20;
    await button(preview, 'Copy message').click();
    await expect(area.getByText(/refill changed or closed/)).toBeVisible();
    await button(area, 'Refresh').click();
    await expect(area.getByRole('heading', { name: 'Refilled', exact: true })).toBeVisible();
    await expect(start).toHaveCount(0);
    await expect(button(area, 'Copy email draft')).toHaveCount(0);
    expect(state.copies).toEqual([]);
    expect(state.commands).toEqual([]);
  },
);

test(
  'Kanban inquiry · handle an unavailable clipboard and clear the private preview on permission loss @unattended',
  buyer,
  async ({ page }) => {
    const { state, area, start, preview, review, note } = await visit(page);
    await start.click();
    await note.fill('Private sample note.');
    await review.check();
    state.fail = true;
    await button(preview, 'Copy message').click();
    await expect(preview.getByRole('alert')).toContainText('clipboard is unavailable');
    await expect(note).toHaveValue('Private sample note.');
    state.fail = false;
    await page.evaluate(() => {
      window.__inventoryScenario.permissions.prepare_purchases = false;
    });
    await button(preview, 'Copy subject').click();
    await expect(preview).toHaveCount(0);
    await expect(start).toHaveCount(0);
    await expect(button(area, 'Prepare supplier quote')).toHaveCount(0);
    expect(state.copies).toEqual([]);
    expect(state.commands).toEqual([]);
  },
);

test(
  'Kanban inquiry · deny supplier addresses, pricing and draft actions without Purchasing @unattended',
  { annotation: { type: 'purchasing-denied' } },
  async ({ page }) => {
    const { state, area, start } = await visit(page);
    await expect(start).toHaveCount(0);
    await expect(area.locator('input[value*="@example.invalid"]')).toHaveCount(0);
    await expect(area).not.toContainText(/12\.35|4\.75/);
    expect(state.orders).toBe(0);
    expect(state.copies).toEqual([]);
  },
);

test(
  'Kanban reorder · scan stays passive, consent authorizes one company request and a separate status read @unattended',
  buyer,
  async ({ page }) => {
    const { state, area } = await visit(page, true);
    const section = area.getByRole('region', { name: 'Company reorder email' });
    const start = button(section, 'Review company email');
    await expect(start).toBeVisible();
    expect(state.checks).toBe(0);
    expect(state.commands).toEqual([]);
    await start.click();
    await expect(section).toContainText('Company mail is unavailable');
    await expect(button(area, 'Prepare reorder email')).toBeVisible();
    state.relay = 'ready';
    await start.click();
    const send = button(section, 'Send reorder request');
    await expect(send).toBeDisabled();
    await expect(section).toContainText('may cover this refill');
    const confirmed = section.getByRole('checkbox', { name: /I checked To/ });
    await expect(confirmed).toBeDisabled();
    const privateCopy = section.getByLabel('BCC', { exact: true });
    await expect(privateCopy).not.toHaveValue(supplier.bcc[0]);
    await button(section, 'Show BCC').click();
    await expect(privateCopy).toHaveValue(supplier.bcc[0]);
    const note = section.getByRole('textbox', { name: 'Reorder message', exact: true });
    await expect(note).toHaveValue(/Requested quantity · 8 EA/);
    expect(await note.inputValue()).not.toMatch(/@|00017|4\.75|2 BOX/);
    await confirmed.check();
    await button(section, 'Close email review').click();
    expect(state.commands).toEqual([]);
    await start.click();
    await expect(confirmed).not.toBeChecked();
    await button(section, 'Show BCC').click();
    await confirmed.check();
    await send.click();
    await expect(section).toContainText('accepted by the company relay');
    await expect(section).toContainText('Supplier delivery is unconfirmed');
    await expect(section).toContainText(state.envelope[0].id);
    await expect(send).toHaveCount(0);
    await expect(button(area, 'Prepare reorder email')).toHaveCount(0);
    const checks = state.checks;
    await button(section, 'Check email status').click();
    await expect.poll(() => state.checks).toBe(checks + 1);
    expect(state.commands).toEqual(['/lean/kanban-reorder-send']);
    expect(state.envelope).toHaveLength(1);
    expect(state.envelope[0].raw).not.toMatch(/@|invalid|00017|message|bcc|cc"|4\.75/);
    expect(state.mail).toEqual([]);
    expect(state.copies).toEqual([]);
    await expect(area.locator('.kb-balance')).toContainText('8 EA still needed');
  },
);

test(
  'Kanban reorder · changed supply requires fresh consent and an interrupted company request only permits status checks @unattended',
  buyer,
  async ({ page }) => {
    const { state, area } = await visit(page, true);
    state.relay = 'ready';
    const section = area.getByRole('region', { name: 'Company reorder email' });
    const prepare = async () => {
      await button(section, 'Review company email').click();
      await button(section, 'Show BCC').click();
      await section.getByRole('checkbox', { name: /I checked To/ }).check();
    };
    await prepare();
    state.stale = true;
    await button(section, 'Send reorder request').click();
    await expect(section).toContainText('Review expired or supply changed');
    expect(state.envelope).toHaveLength(0);
    state.stale = false;
    state.interrupted = true;
    await prepare();
    await button(section, 'Send reorder request').click();
    await expect(section).toContainText('Do not send again');
    await expect(button(section, 'Send reorder request')).toHaveCount(0);
    await expect(button(area, 'Prepare reorder email')).toHaveCount(0);
    await expect(section).toContainText(state.envelope[0].id);
    state.placed = 13;
    await button(area, 'Refresh').click();
    await expect(area.locator('.kb-balance')).toContainText('7 EA still needed');
    await expect(section).toContainText('Do not send again');
    await expect(button(area, 'Prepare reorder email')).toHaveCount(0);
    await expect(button(section, 'Review company email')).toHaveCount(0);
    await area.getByText(/Recent refill activity/).click();
    await expect(area.getByRole('table').filter({ hasText: state.envelope[0].id })).toContainText(
      'Do not send again',
    );
    state.relay = 'accepted';
    await button(section, 'Check email status').click();
    await expect(section).toContainText('Supplier delivery is unconfirmed');
    expect(state.commands).toEqual(['/lean/kanban-reorder-send', '/lean/kanban-reorder-send']);
    expect(state.envelope).toHaveLength(1);
    expect(state.mail).toEqual([]);
  },
);

test(
  'Kanban reorder · a colleague’s accepted company handoff stops a previously reviewed Outlook draft @unattended',
  buyer,
  async ({ page }) => {
    const { state, area } = await visit(page, true);
    const draft = area.getByRole('region', { name: 'Reorder email', exact: true });
    await button(draft, 'Prepare reorder email').click();
    await button(draft, 'Review reorder message').click();
    await button(draft, 'Show BCC').click();
    await draft.getByRole('checkbox', { name: /I checked To/ }).check();
    expect(state.mail.map((entry) => entry.action)).toEqual(['review']);
    const id = '11111111-1111-4111-8111-111111111199';
    state.envelope.push({ id, raw: '' });
    state.relay = 'accepted';
    await button(draft, 'Open unsent draft in classic Outlook').click();
    const section = area.getByRole('region', { name: 'Company reorder email' });
    await expect(section).toContainText('Supplier delivery is unconfirmed');
    await expect(section).toContainText(id);
    await expect(draft).toHaveCount(0);
    expect(state.mail.map((entry) => entry.action)).toEqual(['review']);
    expect(state.commands).toEqual([]);
  },
);
