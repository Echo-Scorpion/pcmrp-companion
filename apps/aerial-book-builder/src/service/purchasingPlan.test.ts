import { beforeEach, expect, it, vi } from 'vitest';
import { queryInventory } from './client';
import type { InventoryResponse, InventoryRow } from './generated/types.gen';
import { readPurchasingPart } from './purchasingPartLookup';
import { loadPurchasingPlan, planningBasis } from './purchasingPlan';
import { planningWorkbook } from './planningExcel';

vi.mock('./client', () => ({ queryInventory: vi.fn() }));
const query = vi.mocked(queryInventory);
const context = {
  instance_id: '11111111-1111-4111-8111-111111111111',
  actor_sid: 'S-1-5-21-1-2-3-1001',
};
const deny = vi.fn();
const getPlan = () => loadPurchasingPlan(context, 'Operator', new AbortController().signal, deny);
function page(total: number, offset: number, snapshot = 'first'): InventoryResponse {
  const quantities = {
    onhand: 0,
    area2qty: 0,
    onorder: 2,
    avail: 2,
    system_demand: 9,
    allocated_supply: 2,
    open_purchase_supply: 2,
    to_make: 7,
  };
  const items: InventoryRow[] = Array.from({ length: Math.min(500, total - offset) }, (_, i) => ({
    ...quantities,
    order_demand: 9,
    shelf_demand: 0,
    planning_eligible_on_hand: 0,
    partno: snapshot + (offset + i),
    parttype: 'PURCHASED',
    descript: null,
    locate: null,
    ltime: null,
    lead_days: 0,
    lead_source: 'global_default',
    purchase_sizing: {
      status: 'sized',
      stock_unit: 'EA',
      purchase_unit: 'BOX',
      stock_per_purchase_unit: 10,
      order_multiple_stock: 10,
      rounded_stock_quantity: 10,
      purchase_quantity: 1,
      source: 'pcmrp_order_multiple',
      review_reasons: [],
    },
  }));
  return {
    contract: 'companion-v1',
    context,
    role: 'Operator',
    generation_id: 'a'.repeat(64),
    policy_revision: '1',
    cursor: '1',
    freshness: { offline: false, is_stale: false, last_load: null },
    result: {
      items,
      total,
      aggregates: quantities,
      planning: {
        as_of_date: '2026-11-19',
        mode: 'canonical',
        authoritative_path: 'canonical',
        writes_permitted: false,
        policy_version: '1',
        snapshot_id: snapshot,
      },
    },
  };
}
function respond(data: InventoryResponse) {
  query.mockResolvedValueOnce({
    data,
    request: new Request('https://test.invalid'),
    response: new Response(null, { status: 200 }),
  });
}
beforeEach(() => vi.resetAllMocks());

it.each(['mrp', 'shortages'] as const)(
  'exports the filtered %s plan with typed quantities and its exact recommendations',
  async (board) => {
    const view = page(5, 0);
    const [buy, make, unknown, verify] = view.result.items;
    Object.assign(make, {
      partno: '001234',
      planning_eligible_on_hand: -2,
      order_demand: 4,
      shelf_demand: 1,
      open_purchase_supply: 0,
      allocated_supply: 0,
      stock_targets: { minimum: 1, maximum: 20, shortage_to_minimum: 7, replenishment_quantity: 7 },
    });
    make.purchase_sizing!.status = 'make_in_house';
    unknown.purchase_sizing!.status = 'unknown_pack';
    unknown.purchase_sizing!.review_reasons = ['order_multiple_unknown'];
    verify.purchase_sizing!.status = 'review_supply';
    verify.purchase_sizing!.review_reasons = ['purchase_supply_reconciliation'];
    for (const row of [make, unknown, verify]) {
      row.purchase_sizing!.purchase_quantity = null;
      row.purchase_sizing!.rounded_stock_quantity = null;
    }
    respond(view);
    const plan = await getPlan();
    const book = planningWorkbook(
      board,
      { plan, rows: [buy, make, unknown, verify], filter: 'Selected types' },
      (row) => (row === make ? 'DECAL' : 'PURCHASED'),
    );
    const [table, details] = book.sheets;
    expect(table.name).toBe(board === 'mrp' ? 'Purchasing MRP' : 'Shortages');
    expect(table.rows).toHaveLength(4);
    const values = (i: number) =>
      Object.fromEntries(table.columns.map((name, j) => [name, table.rows[i][j]]));
    expect(values(0)).toMatchObject({
      Action: 'Buy 1 BOX',
      'Buy qty': 1,
      'Stock per purchase unit': 10,
      'Rounded stock qty': 10,
    });
    expect(values(1)).toMatchObject({
      'Part number': '001234',
      'Part type': 'DECAL',
      'Order demand': 4,
      'Shelf demand': 1,
      'Eligible on hand': -2,
      Minimum: 1,
      Maximum: 20,
      Action: 'Make 7 EA',
      'Make qty': 7,
      'Buy qty': null,
    });
    expect(values(2)).toMatchObject({ Action: 'Pack size unknown', 'Buy qty': null });
    expect(values(3)).toMatchObject({ Action: 'Review PO balance', 'Buy qty': null });
    expect(details.rows).toContainEqual(['Filter', 'Selected types']);
    expect(details.rows).toContainEqual(['Planning date', plan.asOf]);
    expect(query).toHaveBeenCalledTimes(1);
  },
);

it('resolves a mixed-case covered part by exact identity after a literal set miss', async () => {
  const view = page(0, 0);
  const candidates = page(3, 0);
  const [similar, covered, described] = candidates.result.items;
  similar.partno = '00ABC-KIT';
  described.partno = 'ABC';
  described.descript = 'For 00ABC';
  Object.assign(covered, { partno: '00Abc', to_make: 0 });
  Object.assign(covered.purchase_sizing!, {
    status: 'no_shortage',
    purchase_quantity: 0,
    rounded_stock_quantity: 0,
  });
  respond(view);
  respond(candidates);
  const signal = new AbortController().signal;
  const lookup = () => readPurchasingPart(' 00abc ', view, planningBasis(view), signal, deny);
  await expect(lookup()).resolves.toBe(covered);
  expect(query).toHaveBeenNthCalledWith(1, {
    headers: { 'X-PCMRP-Contract': 'companion-v1' },
    body: {
      column_filters: { partno: { type: 'set', values: ['00ABC'] } },
      include_demand_breakdown: true,
      include_purchase_sizing: true,
      limit: 1,
    },
    signal,
  });
  expect(query).toHaveBeenNthCalledWith(2, {
    headers: { 'X-PCMRP-Contract': 'companion-v1' },
    body: {
      search: '00ABC',
      limit: 500,
      offset: 0,
      include_demand_breakdown: true,
      include_purchase_sizing: true,
    },
    signal,
  });
  respond(view);
  const partial = page(2, 0);
  partial.result.items = [similar, described];
  respond(partial);
  await expect(lookup()).resolves.toBeNull();
});

it('checks the planning run on each page while resolving literal part spelling', async () => {
  const view = page(0, 0);
  const lookup = () =>
    readPurchasingPart('a&b_1', view, planningBasis(view), new AbortController().signal, deny);
  const last = page(501, 500);
  last.result.items[0].partno = 'A&b_1';
  respond(view);
  respond(page(501, 0));
  respond(last);
  await expect(lookup()).resolves.toBe(last.result.items[0]);
  expect(query.mock.calls[2][0]?.body).toMatchObject({ search: 'A\\&B\\_1', offset: 500 });
  respond(view);
  respond(page(501, 0));
  respond(page(501, 500, 'changed'));
  await expect(lookup()).rejects.toThrow('plan changed');
});

it('rejects mismatched parts, changed planning dates, and another employee during exact lookup', async () => {
  const view = page(0, 0);
  const lookup = () =>
    readPurchasingPart('00ABC', view, planningBasis(view), new AbortController().signal, deny);
  respond(page(1, 0));
  await expect(lookup()).rejects.toThrow('mismatched part');
  const nextDay = page(0, 0);
  nextDay.result.planning.as_of_date = '2026-11-20';
  respond(nextDay);
  await expect(lookup()).rejects.toThrow('plan changed');
  expect(deny).not.toHaveBeenCalled();
  const other = page(0, 0);
  other.context = { ...context, actor_sid: 'S-1-5-21-1-2-3-1002' };
  respond(other);
  await expect(lookup()).rejects.toThrow('Access');
  expect(deny).toHaveBeenCalledOnce();
});

it('loads shortages and covered delivery risks together without changing the buy quantity', async () => {
  respond(page(501, 0));
  const last = page(501, 500);
  const [covered] = last.result.items;
  Object.assign(covered, {
    allocated_supply: 9,
    open_purchase_supply: 9,
    to_make: 0,
    delivery_risk: {
      allocated_purchase_supply: 9,
      after_need: 2,
      overdue: 0,
      unknown_date: 0,
      held: 0,
      first_demand: {
        demand_id: 'demand:A:FIRST500:1',
        planning_demand_id: 'demand:A:FIRST500:1',
        kind: null,
        need_by_date: '2026-11-23',
      },
    },
    purchase_sizing: {
      ...covered.purchase_sizing,
      status: 'no_shortage',
      purchase_quantity: 0,
      rounded_stock_quantity: 0,
    },
  });
  respond(last);
  const result = await getPlan();
  expect(result.rows).toHaveLength(501);
  expect(result.rows[0]).toMatchObject({
    to_make: 7,
    purchase_sizing: { purchase_quantity: 1, stock_per_purchase_unit: 10 },
  });
  expect(result.rows.at(-1)).toEqual(covered);
  expect(result.deliveryAvailable).toBe(true);
  expect(query.mock.calls.map(([request]) => request!.body)).toEqual(
    [0, 500].map((offset) => ({
      include_purchase_sizing: true,
      include_demand_breakdown: true,
      sort_field: 'partno',
      sort_dir: 'asc',
      offset,
      limit: 500,
      shortages_and_delivery_risks: true,
    })),
  );
});
it('rejects unexplained covered rows and a purchase recommendation for a covered part', async () => {
  const missing = page(1, 0);
  missing.result.items[0].to_make = 0;
  respond(missing);
  await expect(getPlan()).rejects.toThrow('incomplete purchasing row');
  const extra = page(1, 0);
  extra.result.items[0].to_make = 0;
  extra.result.items[0].delivery_risk = {
    allocated_purchase_supply: 2,
    after_need: 2,
    overdue: 0,
    unknown_date: 0,
    held: 0,
    first_demand: {
      demand_id: 'demand:A:FIRST0:1',
      planning_demand_id: 'demand:A:FIRST0:1',
      kind: null,
      need_by_date: '2026-11-23',
    },
  };
  respond(extra);
  await expect(getPlan()).rejects.toThrow('incomplete purchasing row');
});
function planWithRisk() {
  const plan = page(1, 0);
  const [row] = plan.result.items;
  Object.assign(row, {
    allocated_supply: 10,
    open_purchase_supply: 10,
    order_demand: 17,
    system_demand: 17,
  });
  row.delivery_risk = {
    allocated_purchase_supply: 10,
    after_need: 10,
    overdue: 0,
    unknown_date: 0,
    held: 0,
    first_demand: {
      planning_demand_id: 'demand:101:FRAME:1',
      demand_id: 'demand:101:FRAME:1/001:FIRST0',
      kind: null,
      need_by_date: '2026-11-23',
    },
  };
  return { plan, row, risk: row.delivery_risk };
}

function holdAdvice(row: InventoryRow) {
  return Object.assign(row.purchase_sizing!, {
    status: 'review_supply',
    review_reasons: ['purchase_supply_hold'],
    purchase_quantity: null,
    rounded_stock_quantity: null,
  });
}

function heldPlan() {
  const { plan, row, risk } = planWithRisk();
  Object.assign(row, { allocated_supply: 0, order_demand: 7, system_demand: 7, onorder: 10 });
  Object.assign(risk, {
    after_need: 0,
    held: 10,
    allocated_purchase_supply: 0,
    first_demand: null,
  });
  row.replenishment_basis = {
    first_order_need: '2026-11-23',
    has_undated_order: false,
    part_assy: 'P',
    sourcing: 'buy',
  };
  return { plan, row, sizing: holdAdvice(row) };
}

it('accepts review of an open PO hold alongside other supply reasons', async () => {
  const { plan, row, sizing } = heldPlan();
  sizing.review_reasons.push('purchase_supply_reconciliation');
  respond(plan);
  expect((await getPlan()).rows[0]).toBe(row);
});
it.each([
  { status: 'sized', purchase_quantity: 1, rounded_stock_quantity: 10, review_reasons: [] },
  { status: 'no_shortage', purchase_quantity: 0, rounded_stock_quantity: 0, review_reasons: [] },
  { status: 'unknown_pack' },
  { review_reasons: ['unreviewed_inventory'] },
  { review_reasons: [] },
  { purchase_quantity: 1, rounded_stock_quantity: 10 },
])('rejects advice that contradicts a held-only shortage %j', async (change) => {
  const { plan, sizing } = heldPlan();
  Object.assign(sizing, change);
  respond(plan);
  await expect(getPlan()).rejects.toThrow('incomplete purchasing row');
});
it('does not treat excluded physical stock as an open purchase hold', async () => {
  const plan = page(1, 0);
  const [row] = plan.result.items;
  row.onhand = 8;
  respond(plan);
  expect((await getPlan()).rows[0].purchase_sizing?.status).toBe('sized');
  holdAdvice(row);
  respond(plan);
  await expect(getPlan()).rejects.toThrow('incomplete purchasing row');
});
it('keeps a late but covered order at zero even when a spare PO is held', async () => {
  const { plan, row, risk } = planWithRisk();
  Object.assign(row, {
    order_demand: 10,
    system_demand: 10,
    open_purchase_supply: 14,
    onorder: 14,
    to_make: 0,
  });
  risk.held = 4;
  Object.assign(row.purchase_sizing!, {
    status: 'no_shortage',
    purchase_quantity: 0,
    rounded_stock_quantity: 0,
  });
  respond(plan);
  expect((await getPlan()).rows[0]).toBe(row);
});
it.each(['no_shortage', 'unsupported'])('rejects %s for a positive gap', async (status) => {
  const plan = page(1, 0);
  Object.assign(plan.result.items[0].purchase_sizing!, {
    status,
    purchase_quantity: status === 'no_shortage' ? 0 : null,
    rounded_stock_quantity: status === 'no_shortage' ? 0 : null,
  });
  respond(plan);
  await expect(getPlan()).rejects.toThrow('incomplete purchasing row');
});
it('retains mixed-case inventory spelling while requiring the correct canonical part', async () => {
  const { plan, row, risk } = planWithRisk();
  row.partno = 'Seal';
  risk.first_demand!.demand_id = 'demand:101:FRAME:1/001:SEAL';
  respond(plan);
  expect((await getPlan()).rows[0].partno).toBe('Seal');
  risk.first_demand!.demand_id = 'demand:101:FRAME:1/001:SEAL-2';
  respond(plan);
  await expect(getPlan()).rejects.toThrow('incomplete purchasing row');
});

it.each([
  ['overlapping buckets', { overdue: 10 }],
  ['more than purchase allocations', { allocated_purchase_supply: 3 }],
  ['held balance counted as allocatable', { held: 1 }],
  ['purchases above all allocations', { allocated_purchase_supply: 11 }],
  ['missing purchase allocation', { allocated_purchase_supply: undefined }],
  ['missing first demand', { first_demand: null }],
])('rejects an inconsistent delivery risk with %s', async (_, change) => {
  const { plan, risk } = planWithRisk();
  Object.assign(risk, change);
  respond(plan);
  await expect(getPlan()).rejects.toThrow('incomplete purchasing row');
});
it.each([
  { need_by_date: 20261123 },
  { need_by_date: '2026-02-29' },
  { need_by_date: '2026-11-23T00:00:00Z' },
  { need_by_date: null },
  { planning_demand_id: '  ' },
  { planning_demand_id: 101 },
  { demand_id: 'demand:102:FRAME:1/001:FIRST0' },
  { kind: 'minimum_stock' },
  { inventory_deficit: 3, required_quantity: 2 },
])('rejects a malformed affected demand %j', async (change) => {
  const { plan, risk } = planWithRisk();
  Object.assign(risk.first_demand!, change);
  respond(plan);
  await expect(getPlan()).rejects.toThrow('incomplete purchasing row');
});
it('keeps fractional applied receipts separate from held and physical stock', async () => {
  const { plan, row, risk } = planWithRisk();
  holdAdvice(row);
  Object.assign(row, {
    open_purchase_supply: 8.3,
    allocated_supply: 2.3,
    order_demand: 9.3,
    system_demand: 9.3,
    planning_eligible_on_hand: 2,
    onhand: 2,
    onorder: 8.3,
  });
  Object.assign(risk, { allocated_purchase_supply: 0.3, after_need: 0.1, overdue: 0.2, held: 8 });
  respond(plan);
  expect((await getPlan()).rows[0].delivery_risk).toEqual(risk);
});
it('accepts a later occurrence of the same component and item number', async () => {
  const { plan, risk } = planWithRisk();
  risk.first_demand!.demand_id = 'demand:101:FRAME:1/001:FIRST0#2';
  respond(plan);
  expect((await getPlan()).rows[0].delivery_risk).toEqual(risk);
});
it('rejects an invalid uncovered need before a held-only row reaches date sorting', async () => {
  const { plan, row } = heldPlan();
  row.replenishment_basis!.first_order_need = '2026-04-31';
  respond(plan);
  await expect(getPlan()).rejects.toThrow('incomplete purchasing row');
});
it('restarts on a changed snapshot without mixing rows even when counts are unchanged', async () => {
  respond(page(501, 0));
  respond(page(501, 500, 'second'));
  respond(page(501, 0, 'second'));
  respond(page(501, 500, 'second'));
  expect((await getPlan()).rows.every((row) => row.partno.startsWith('second'))).toBe(true);
});
it('rejects duplicate rows, partial pages and missing sizing', async () => {
  const repeated = page(501, 500);
  repeated.result.items[0].partno = ' FIRST0 ';
  const partial = page(501, 0);
  partial.result.items.pop();
  const legacy = page(1, 0);
  delete legacy.result.items[0].purchase_sizing;
  respond(page(501, 0));
  respond(repeated);
  await expect(getPlan()).rejects.toThrow('incomplete purchasing row');
  respond(partial);
  await expect(getPlan()).rejects.toThrow('incomplete purchasing plan');
  respond(legacy);
  await expect(getPlan()).rejects.toThrow('incomplete purchasing row');
});
it('discards the entire result on identity or access changes', async () => {
  const wrongActor = page(501, 500);
  wrongActor.context = { ...context, actor_sid: 'S-1-5-21-1-2-3-1002' };
  respond(page(501, 0));
  respond(wrongActor);
  await expect(getPlan()).rejects.toThrow('Access');
  expect(deny).toHaveBeenCalledOnce();
});
it('rejects an older row without a breakdown instead of treating its combined demand as order demand', async () => {
  const legacy = page(1, 0);
  delete legacy.result.items[0].order_demand;
  delete legacy.result.items[0].shelf_demand;
  respond(legacy);
  await expect(getPlan()).rejects.toThrow('incomplete purchasing row');
});
it.each([400, 422])('keeps the regular list on an earlier service (%i)', async (status) => {
  query.mockResolvedValueOnce({
    data: undefined,
    error: { error: 'invalid' },
    request: new Request('https://test.invalid'),
    response: new Response(null, { status }),
  });
  const { plan, row } = heldPlan();
  delete row.delivery_risk;
  delete row.replenishment_basis;
  respond(plan);
  const result = await getPlan();
  expect(result.deliveryAvailable).toBe(false);
  expect(result.rows[0].to_make).toBe(7);
  expect(result.rows[0].purchase_sizing?.status).toBe('review_supply');
  expect(query.mock.calls[1][0]?.body).toMatchObject({
    column_filters: { to_make: { type: 'numeric', min: 0, nonZero: true } },
  });
});
it('never falls back to a different selection halfway through a planning run', async () => {
  respond(page(501, 0));
  query.mockResolvedValueOnce({
    data: undefined,
    error: { error: 'invalid' },
    request: new Request('https://test.invalid'),
    response: new Response(null, { status: 422 }),
  });
  await expect(getPlan()).rejects.toThrow('Update the shared Companion service');
  expect(query).toHaveBeenCalledTimes(2);
});
it.each([400, 422])(
  'explains a service update when the fixed query is rejected (%i)',
  async (status) => {
    query.mockResolvedValue({
      data: undefined,
      error: { error: 'invalid' },
      request: new Request('https://test.invalid'),
      response: new Response(null, { status }),
    });
    await expect(getPlan()).rejects.toThrow('Update the shared Companion service');
    expect(deny).not.toHaveBeenCalled();
  },
);
it('preserves the connection message when the service is unavailable', async () => {
  query.mockResolvedValueOnce({
    data: undefined,
    error: { error: 'unavailable' },
    request: new Request('https://test.invalid'),
    response: new Response(null, { status: 503 }),
  });
  await expect(getPlan()).rejects.toThrow('Check the connection');
});
it('accepts an empty run as a complete result', async () => {
  const empty = page(0, 0);
  respond(empty);
  expect(await getPlan()).toMatchObject({
    rows: [],
    generation: empty.generation_id,
    revision: '1',
  });
});

it.each([
  { generation_id: '' },
  { cursor: 'invalid' },
  { policy_revision: '0' },
  { policy_revision: 'invalid' },
])('rejects an incomplete planning identity before displaying the run %o', async (missing) => {
  respond({ ...page(1, 0), ...missing });
  await expect(getPlan()).rejects.toThrow('incomplete source or policy revision');
});

it('rejects a page without source metadata before replacing a complete plan', async () => {
  const incomplete = page(501, 500);
  Reflect.deleteProperty(incomplete, 'freshness');
  respond(page(501, 0));
  respond(incomplete);
  await expect(getPlan()).rejects.toThrow('incomplete source or policy revision');
});

it.each(['snapshot_id', 'policy_version', 'as_of_date'])(
  'requires a complete planning identity even when every page omits %s',
  async (field) => {
    const data = page(1, 0);
    Reflect.deleteProperty(data.result.planning, field);
    respond(data);
    await expect(getPlan()).rejects.toThrow('incomplete source or policy revision');
  },
);

it.each([
  {},
  { offline: false, is_stale: false },
  { offline: 'false', is_stale: false, last_load: null },
  { offline: false, is_stale: 0, last_load: null },
  { offline: false, is_stale: false, last_load: 'invalid' },
  { offline: false, is_stale: false, last_load: '2026-02-30T10:00:00Z' },
])('rejects malformed freshness on the last purchasing page %o', async (freshness) => {
  const last = page(501, 500);
  Reflect.set(last, 'freshness', freshness);
  respond(page(501, 0));
  respond(last);
  await expect(getPlan()).rejects.toThrow('incomplete source or policy revision');
});

it.each([null, '2026-11-18T12:00:00Z'])(
  'rejects a conflicting capture on the same planning run (%s)',
  async (capture) => {
    const first = page(501, 0);
    const last = page(501, 500);
    first.freshness.last_load = '2026-11-18T11:00:00Z';
    last.freshness.last_load = capture;
    respond(first);
    respond(last);
    await expect(getPlan()).rejects.toThrow('capture time');
    expect(query).toHaveBeenCalledTimes(2);
  },
);

it.each([null, '2026-11-18T11:00:00.123456', '2026-11-18T11:00:00+00:00'])(
  'keeps the capture while allowing the plan to age during paging (%s)',
  async (capture) => {
    const first = page(501, 0);
    const last = page(501, 500);
    first.freshness.last_load = capture;
    last.freshness.last_load = capture;
    last.freshness.is_stale = true;
    respond(first);
    respond(last);
    const plan = await getPlan();
    expect(plan.rows).toHaveLength(501);
    expect(plan.freshness).toEqual(last.freshness);
  },
);

it('pins the generation, capture time and revision to the completed run after a restart', async () => {
  const next = page(1, 0);
  next.generation_id = 'b'.repeat(64);
  next.policy_revision = '3';
  next.freshness.last_load = '2026-11-18T11:00:00Z';
  respond(page(501, 0));
  respond(next);
  respond(next);
  expect(await getPlan()).toMatchObject({
    generation: 'b'.repeat(64),
    revision: '3',
    freshness: { last_load: '2026-11-18T11:00:00Z' },
  });
});

it('never accepts a plan older than a confirmed assignment, including on a repeated read', async () => {
  for (let i = 0; i < 2; i++) respond(page(1, 0));
  const read = () =>
    loadPurchasingPlan(context, 'Operator', new AbortController().signal, deny, '2');
  await expect(read()).rejects.toThrow('plan changed');
  respond(page(1, 0));
  respond({ ...page(1, 0), policy_revision: '2' });
  expect((await read()).revision).toBe('2');
});
