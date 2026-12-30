import { expect, it, vi } from 'vitest';
import { queryInventory } from './client';
import { partsWorkbook } from './inventoryExcel';
import { planningWorkbook } from './planningExcel';
import { scheduleShortages } from './planStarts';
import type { InventoryResponse, InventoryRow } from './generated/types.gen';

vi.mock('./client', () => ({ queryInventory: vi.fn() }));
const query = vi.mocked(queryInventory);
const amounts = [null, 0, -0.125];
function part(i: number): InventoryRow {
  return {
    partno: String(i).padStart(6, '0'),
    descript: '=A1',
    parttype: 'FAB',
    onhand: amounts[i % 3],
    area2qty: amounts[Math.floor(i / 3) % 3],
    onorder: amounts[Math.floor(i / 9) % 3],
    avail: -1,
    system_demand: 1,
    allocated_supply: 0,
    open_purchase_supply: 0,
    to_make: 1,
    locate: null,
    ltime: null,
    lead_days: 0,
    lead_source: 'override',
  };
}

function page(items: InventoryRow[], total: number): InventoryResponse {
  return {
    contract: 'companion-v1',
    role: 'Administrator',
    context: { instance_id: 'fixture', actor_sid: 'sid' },
    generation_id: 'a'.repeat(64),
    policy_revision: '1',
    cursor: '1',
    freshness: { last_load: '2026-12-24T12:00:00Z', is_stale: false, offline: false },
    result: {
      total,
      items,
      planning: {
        as_of_date: '2026-12-24',
        authoritative_path: 'canonical',
        mode: 'canonical',
        policy_version: 'test',
        snapshot_id: 'test',
        writes_permitted: false,
      },
      aggregates: {
        onhand: 0,
        area2qty: 0,
        onorder: 0,
        avail: 0,
        system_demand: 0,
        allocated_supply: 0,
        open_purchase_supply: 0,
        to_make: 0,
      },
    },
  };
}

const answer = (data: InventoryResponse, status = 200) => ({
  data,
  response: new Response('', { status }),
  request: new Request('https://fixture.invalid'),
});
const filters = { search: 'FAB', sort_dir: 'desc' as const, require_purchasing: true };

it('retains undated needs and the calendar start for every exported shortage after a cutoff', () => {
  // A March 1 need crosses the leap day in 2028. Dates are fixed independently of local time.
  const rows: InventoryRow[] = [];
  const expected: { start: string | null; undated: string | null }[] = [];
  for (const [lead_days, start] of [
    [0, null],
    [0.5, '2028-02-29'],
    [1, '2028-02-29'],
    [1.5, '2028-02-28'],
    [2, '2028-02-28'],
  ] as const) {
    for (const has_undated_order of [null, false, true]) {
      rows.push({
        ...part(rows.length),
        lead_days,
        order_demand: 1,
        shelf_demand: 0,
        planning_eligible_on_hand: 0,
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
        replenishment_basis:
          has_undated_order === null
            ? null
            : {
                first_order_need: '2028-03-01',
                has_undated_order,
                part_assy: 'P',
                sourcing: 'buy',
              },
      });
      expected.push({
        start: has_undated_order === null ? null : start,
        undated: has_undated_order === null ? null : has_undated_order ? 'Yes' : 'No',
      });
    }
  }
  const plan = {
    basis: 'fixture',
    generation: '1',
    revision: '1',
    rows,
    deliveryAvailable: false,
    asOf: '2028-02-01',
    freshness: page(rows, rows.length).freshness,
  };
  const before = structuredClone(plan);
  for (const cutoff of [null, '', '2028-02-27', '2028-02-28', '2028-02-29']) {
    const selected = scheduleShortages(rows, cutoff);
    for (const board of ['mrp', 'shortages'] as const) {
      const [table, scope] = planningWorkbook(
        board,
        { plan, rows: selected, filter: cutoff ?? '' },
        (row) => row.parttype,
      ).sheets;
      const start = table.columns.indexOf('Latest start (calendar)');
      const undated = table.columns.indexOf('Undated order outstanding');
      const included = expected.flatMap((info, i) =>
        cutoff && info.start && info.start > cutoff && info.undated === 'No'
          ? []
          : [[rows[i].partno, info.start, info.undated]],
      );
      expect(table.rows.map((row) => [row[0], row[start], row[undated]]).sort()).toEqual(included);
      expect(table.rows.map((row) => row[0])).toEqual(selected.map((row) => row.partno));
      expect(scope.rows).toContainEqual(['Parts', included.length]);
    }
  }
  expect(plan).toEqual(before);
});

it('preserves every null zero and signed stock tuple across scopes and batch boundaries', async () => {
  for (const length of [1, 27, 499, 500, 501, 1000, 1001]) {
    const source = Array.from({ length }, (_, i) => part(i));
    const parts = source.map((row) => row.partno);
    for (const scope of ['filtered', 'all', parts] as const) {
      const checked = typeof scope !== 'string';
      const view = scope === 'filtered' ? page(source.slice(0, 10), length) : page([], 0);
      const before = structuredClone(view);
      const progress = vi.fn();
      const steps: number[][] = [];
      query.mockReset();
      for (let start = 0; start < length; start += 500) {
        const batch = source.slice(start, start + 500);
        steps.push([start + batch.length, length]);
        query.mockResolvedValueOnce(
          answer(page(checked ? batch.reverse() : batch, checked ? batch.length : length)),
        );
      }
      const book = await partsWorkbook(
        view,
        filters,
        vi.fn(),
        new AbortController().signal,
        progress,
        scope,
      );
      expect(book.sheets[0].rows.map((row) => [row[0], ...row.slice(3, 6)])).toEqual(
        source.map((row) => [row.partno, row.onhand, row.area2qty, row.onorder]),
      );
      expect(progress.mock.calls).toEqual(steps);
      for (const [index, [{ body }]] of query.mock.calls.entries()) {
        expect(body).toMatchObject({
          offset: checked ? 0 : 500 * index,
          search: scope === 'filtered' ? 'FAB' : null,
          require_purchasing: true,
          sort_dir: 'desc',
        });
        if (checked)
          expect(body.column_filters?.partno).toEqual({
            type: 'set',
            values: parts.slice(500 * index, 500 * index + 500),
          });
      }
      expect(view).toEqual(before);
    }
  }
});

it('rejects stock changing between blank and zero within the visible inventory snapshot', async () => {
  for (const field of ['onhand', 'area2qty', 'onorder'] as const) {
    for (const [before, after] of [
      [null, 0],
      [0, null],
      [0, -1],
    ] as const) {
      const view = page([{ ...part(0), [field]: before }], 1);
      query.mockResolvedValueOnce(answer(page([{ ...part(0), [field]: after }], 1)));
      const progress = vi.fn();
      await expect(
        partsWorkbook(view, filters, vi.fn(), new AbortController().signal, progress),
      ).rejects.toThrow(/changed/);
      expect(progress).not.toHaveBeenCalled();
    }
  }
});

it('stops inventory export at the first invalid page and reports only accepted progress', async () => {
  const source = Array.from({ length: 1001 }, (_, i) => part(i));
  const view = page(source.slice(0, 10), source.length);
  for (const badPage of [0, 1, 2]) {
    for (const failure of [
      401,
      403,
      426,
      'role',
      'actor',
      'generation',
      'snapshot',
      'short',
      'abort',
    ] as const) {
      const deny = vi.fn();
      const abort = new AbortController();
      const progress = vi.fn();
      query.mockReset();
      for (let index = 0; index <= badPage; index++) {
        const data = page(source.slice(500 * index, 500 * index + 500), source.length);
        if (index !== badPage) {
          query.mockResolvedValueOnce(answer(data));
          continue;
        }
        if (failure === 'role') data.role = 'Operator';
        if (failure === 'actor') data.context.actor_sid = 'different';
        if (failure === 'generation') data.generation_id = 'b'.repeat(64);
        if (failure === 'snapshot') data.result.planning.snapshot_id = 'next';
        if (failure === 'short') data.result.items.pop();
        query.mockImplementationOnce(async () => {
          if (failure === 'abort') abort.abort();
          return answer(data, typeof failure === 'number' ? failure : 200);
        });
      }
      await expect(partsWorkbook(view, filters, deny, abort.signal, progress)).rejects.toThrow();
      expect(query).toHaveBeenCalledTimes(1 + badPage);
      expect(progress.mock.calls).toEqual(
        [
          [500, 1001],
          [1000, 1001],
        ].slice(0, badPage),
      );
      expect(deny).toHaveBeenCalledTimes(
        Number(typeof failure === 'number' || failure === 'actor' || failure === 'role'),
      );
    }
  }
});
