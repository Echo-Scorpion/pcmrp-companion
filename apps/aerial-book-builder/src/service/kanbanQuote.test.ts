import { beforeEach, expect, it, vi } from 'vitest';
import { sidecarCall } from '../hooks/useSidecar';
import type { UserAccessResponse } from './generated/types.gen';
import type { KanbanSupply, ReleasedCard } from './kanbanClient';
import { LeanCommands } from './leanCommands';
import type { LeanOwner } from './leanClient';
import { LeanDraftCounts } from './leanDrafts';
import { checkKanbanQuote, canQuoteRefill, quoteWarning } from './kanbanQuoteCheck';

vi.mock('../hooks/useSidecar', () => ({ sidecarCall: vi.fn() }));
const call = vi.mocked(sidecarCall);
const context = {
  actor_sid: 'S-1-5-21-1-2-3-1001',
  instance_id: '11111111-1111-4111-8111-111111111111',
};
const access: UserAccessResponse = {
  context,
  role: 'Operator',
  contract: 'companion-v1',
  permissions: {
    assign_part_types: false,
    manage_part_types: false,
    manage_users: false,
    submit_suggestions: false,
    purchasing: true,
    prepare_purchases: true,
  },
  systems: { revision: '1', enabled: ['kanban'], supervised: ['kanban'] },
};
const session = {
  refreshAccess: vi.fn(async () => {}),
  getSource: () => access,
  getSnapshot: () => ({ access }),
};
const owner: LeanOwner = {
  context,
  purchasing: true,
  procedures: false,
  supervise: true,
  commands: new LeanCommands(),
  valid: () => true,
  lost: vi.fn(),
};
const signal = new AbortController().signal;
const row: ReleasedCard = {
  card: {
    card_id: 'BIN-24',
    part_number: 'CLIP-24',
    description: 'Clip',
    area: 'Stores',
    bin: 'A1',
    second_bin: 'A2',
    stock_unit: 'EA',
    trigger: '5',
    refill: '20',
    source_kind: 'buy',
    source: 'Practice Supply',
    order_quantity: '2',
    order_unit: 'BOX',
    supplier: { email: 'private@example.invalid', price: '6.50' },
  },
  version: '2',
  changed_at: '2026-12-25',
  event_at: null,
  needs_label: false,
  grid: [],
  refill: {
    request: '1',
    event: '2',
    state: 'requested',
    reference: null,
    reason: null,
    expected_date: null,
    placed_quantity: '12',
    placed_total: '12',
    remaining_quantity: '8',
    stock_unit: 'EA',
    requested_quantity: '20',
  },
};
const line: KanbanSupply = {
  order_id: '12',
  revision: '3',
  line_id: '00000000-0000-4000-8000-000000000001',
  po_number: '0027',
  line_number: 2,
  supplier: 'Other source',
  open_quantity: '7.999999',
  stock_unit: 'EA',
  expected_date: null,
  split: false,
};
const reply = (data: object, status = 200) => ({
  status,
  headers: { 'Content-Type': 'application/json' },
  bodyBase64: btoa(
    JSON.stringify({
      context,
      contract: 'companion-v1',
      access: { revision: '0', policy: {} },
      ...data,
    }),
  ),
});
const card = (current = row) => reply({ items: [current], total: 1, next_offset: null });
const orders = (supply: KanbanSupply[] = [], next_offset: number | null = null) =>
  reply({ supply, next_offset });

beforeEach(() => {
  vi.clearAllMocks();
  call.mockReset();
});

it('quotes only the remaining 8 EA and leaves the source name, pack and request ID in a display-only hint', async () => {
  call.mockResolvedValueOnce(card()).mockResolvedValueOnce(orders()).mockResolvedValueOnce(card());
  const result = await checkKanbanQuote(owner, session, row, signal);
  expect(result.seed).toMatchObject({
    part: 'CLIP-24',
    description: 'Clip',
    quantity: '8',
    unit: 'EA',
  });
  expect(result.seed.planningHint).toContain('BIN-24/2/1');
  expect(result.seed.planningHint).toContain('12 of 20 EA');
  expect(result.seed.planningHint).toContain('2 BOX');
  expect(result.seed.planningHint).toContain('Practice Supply');
  expect(JSON.stringify(result.seed)).not.toMatch(
    /supplierId|supplierName|suggestSuppliers|6\.50|example\.invalid|fromMrp/,
  );
  expect(result.warnings).toEqual([]);
  expect(session.refreshAccess).toHaveBeenCalledOnce();
  expect(call.mock.calls.map(([, request]) => request?.path)).toEqual([
    '/lean/cards',
    '/lean/kanban-desk',
    '/lean/cards',
  ]);
  for (const [, request] of call.mock.calls) {
    expect(request?.commandId).toBe('');
    expect(JSON.parse(String(request?.body)).expected_context).toEqual(context);
  }
});

it('checks pages, excludes another card and reports individual live balances without reducing the quote by order quantities', async () => {
  const linked = {
    ...row,
    refill: {
      ...row.refill!,
      state: 'reordered' as const,
      line: { ...line, revision: '1', open_quantity: '20' },
    },
  };
  const claimed = { ...line, order_id: '7', linked_card: 'OTHER', open_quantity: '80' };
  const enough = { ...line, order_id: '10', po_number: '0028', open_quantity: '8' };
  call
    .mockResolvedValueOnce(card(linked))
    .mockResolvedValueOnce(orders([claimed], 8))
    .mockResolvedValueOnce(orders([{ ...line, linked_card: 'BIN-24' }, enough]))
    .mockResolvedValueOnce(card(linked));
  const checked = await checkKanbanQuote(owner, session, linked, signal);
  const warnings = checked.warnings.join(' ');
  expect(JSON.parse(String(call.mock.calls[2][1]?.body)).offset).toBe(8);
  expect(warnings).toContain('0.000001 EA short');
  expect(warnings).toContain('0028');
  expect(warnings).toContain('may cover');
  expect(warnings).not.toMatch(/80 EA|20 EA open|OTHER/);
  expect(checked.seed.quantity).toBe('8');
  expect(checked.seed.planningHint).toContain('Check existing supply');
});

it('stops on repeated order pages or invalid balances and honors cancellation during the access check', async () => {
  for (const invalid of [
    orders([], 8),
    orders([line]),
    orders([{ ...line, stock_unit: 'BOX', order_id: '44' }]),
    orders([{ ...line, open_quantity: '0', order_id: '44' }]),
    reply({ supply: [{ ...line, open_quantity: 3, order_id: '44' }], next_offset: null }),
    reply({ supply: [{ ...line, stock_unit: null, order_id: '44' }], next_offset: null }),
  ]) {
    call
      .mockResolvedValueOnce(card())
      .mockResolvedValueOnce(orders([line], 8))
      .mockResolvedValueOnce(invalid);
    await expect(checkKanbanQuote(owner, session, row, signal)).rejects.toThrow(/order list/);
  }
  call.mockClear();
  const task = new AbortController();
  const closing = { ...session, refreshAccess: async () => task.abort() };
  await expect(checkKanbanQuote(owner, closing, row, task.signal)).rejects.toMatchObject({
    name: 'AbortError',
  });
  expect(call).not.toHaveBeenCalled();
});

it('flags missing or manual supply and never treats a long list as evidence of no open orders', async () => {
  for (const saved of [line, null]) {
    const ordered = {
      ...row,
      refill: { ...row.refill!, state: 'reordered' as const, line: saved, reference: 'CHECK-1' },
    };
    call
      .mockResolvedValueOnce(card(ordered))
      .mockResolvedValueOnce(orders())
      .mockResolvedValueOnce(card(ordered));
    const result = await checkKanbanQuote(owner, session, ordered, signal);
    expect(result.warnings.join(' ')).toContain(
      saved ? 'was missing' : 'already marked as arranged',
    );
    expect(result.seed.quantity).toBe('8');
  }
  call.mockResolvedValueOnce(card());
  for (let page = 1; page <= 8; page++) call.mockResolvedValueOnce(orders([], page * 8));
  call.mockResolvedValueOnce(card());
  const checked = await checkKanbanQuote(owner, session, row, signal);
  expect(checked.warnings.join(' ')).toContain('More orders need review');
});

it('does not let a closed request, stale version, changed event or stock unit reach a quote', async () => {
  const changed = [
    { ...row, refill: null },
    { ...row, version: '3' },
    { ...row, card: { ...row.card, stock_unit: 'BOX' } },
    { ...row, refill: { ...row.refill!, event: '3' } },
    { ...row, refill: { ...row.refill!, request: '2' } },
    {
      ...row,
      refill: {
        ...row.refill!,
        remaining_quantity: '9',
        placed_total: '11',
        placed_quantity: '11',
      },
    },
    { ...row, card: { ...row.card, retired: true } },
  ];
  for (const fresh of changed) {
    call.mockResolvedValueOnce(card(fresh));
    await expect(checkKanbanQuote(owner, session, row, signal)).rejects.toThrow(/Refresh/);
  }
  call
    .mockResolvedValueOnce(card())
    .mockResolvedValueOnce(orders())
    .mockResolvedValueOnce(card(changed[1]));
  await expect(checkKanbanQuote(owner, session, row, signal)).rejects.toThrow(/Refresh/);
});

it('checks preparation rights and current identity, including a denial while reading orders', async () => {
  expect(canQuoteRefill({ ...owner, purchasing: false }, session, row)).toBe(false);
  expect(canQuoteRefill({ ...owner, supervise: false }, session, row)).toBe(false);
  expect(
    canQuoteRefill(owner, session, { ...row, card: { ...row.card, source_kind: 'move' } }),
  ).toBe(false);
  expect(canQuoteRefill(owner, session, { ...row, refill: null })).toBe(false);
  const denied = { ...access, permissions: { ...access.permissions, prepare_purchases: false } };
  const stale = { ...access, context: { ...context, actor_sid: 'OTHER' } };
  for (const next of [denied, stale]) {
    const refresh = {
      ...session,
      getSnapshot: vi.fn().mockReturnValue({ access: next }).mockReturnValueOnce({ access }),
    };
    await expect(checkKanbanQuote(owner, refresh, row, signal)).rejects.toThrow(/access/);
  }
  expect(call).not.toHaveBeenCalled();
  call.mockResolvedValueOnce(card()).mockResolvedValueOnce(reply({ error: 'forbidden' }, 403));
  await expect(checkKanbanQuote(owner, session, row, signal)).rejects.toThrow(/access/);
  expect(owner.lost).toHaveBeenCalledOnce();
});

it('counts unsaved placement edits once, protects work in progress and never treats a typed amount as stock placed', () => {
  const drafts = new LeanDraftCounts();
  const key = ['kanban-placement', 'BIN-24'];
  drafts.changed('pair', key, { key: '2/1/2', amount: '1', unit: 'EA' });
  drafts.changed('pair', key, { key: '2/1/2', amount: '3', unit: 'EA' });
  expect(drafts.snapshot()).toBe(1);
  expect(quoteWarning(true, true).join(' ')).toMatch(/unsaved.*placement/i);
  expect(quoteWarning(false, false)).toEqual([]);
  drafts.changed('pair', key, '');
  expect(drafts.snapshot()).toBe(0);
});
