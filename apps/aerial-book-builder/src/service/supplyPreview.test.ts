import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { BuildRows } from './SupplyPreviewDialog';
import type { BuyerReportPage, PurchaseActivity } from './generated/types.gen';
import {
  buyerLineTargets,
  compatibleTrace,
  coverageWorsens,
  purchaseSupplyId,
  proposedChange,
  type SupplyPreview,
  type SupplyTarget,
} from './supplyPreview';

const target: SupplyTarget = {
  part: 'Comp',
  id: 'pcmrp-po-line:001:02',
  date: '2026-10-23',
  quantity: '8',
  unit: 'EA',
  snapshot: 'planning:current',
  day: '2026-10-19',
};
const use = {
  demand_id: 'demand:A:COMP:1',
  planning_demand_id: 'demand:A:COMP:1',
  kind: null,
  sales_order: 'A',
  root_part_number: 'COMP',
  quantity: 4,
  inventory_deficit: 0,
  need_by_date: '2026-10-20',
  current: {
    applied: 4,
    moved: 0,
    short: 0,
    after_need: 4,
    overdue: 0,
    unknown_date: 0,
    line_warnings: ['purchase_delivery_after_need'],
  },
  proposed: null,
};
const trace: SupplyPreview = {
  part_number: 'COMP',
  stock_unit: 'EA',
  supply_id: target.id,
  available_date: target.date,
  as_of_date: '2026-10-19',
  snapshot_id: 'planning:current',
  state: 'ready',
  current: { open_quantity: 8, unallocated: 4, short: 0 },
  proposed: null,
  peg_demand_id: null,
  needs: [use],
  reasons: [],
  total: 1,
};

describe('PO allocation trace', () => {
  it('treats equal risk in tenths as unchanged when an overdue receipt moves past a missed need', () => {
    // A partially moved PO can leave the same amount at risk across two buckets.
    // Compare whole tenths to the live warning, including a genuine shortage.
    for (let total = 1; total <= 10; total++) {
      for (let shifted = 0; shifted <= total; shifted++) {
        for (const short of [0, 1]) {
          if (shifted + short > total) continue;
          const amount = total / 10;
          const open = (total - short) / 10;
          const current = {
            ...use.current,
            applied: amount,
            after_need: 0,
            overdue: amount,
            line_warnings: ['purchase_delivery_overdue', 'purchase_delivery_after_need'],
          };
          const proposed = {
            ...current,
            applied: open,
            moved: shifted / 10,
            short: short / 10,
            after_need: shifted / 10,
            overdue: (total - shifted - short) / 10,
            line_warnings: !open
              ? []
              : shifted + short === total
                ? use.current.line_warnings
                : current.line_warnings,
          };
          const example: SupplyPreview = {
            ...trace,
            available_date: '2026-10-18',
            current: { open_quantity: amount, unallocated: 0, short: 0 },
            proposed: { open_quantity: open, unallocated: 0, short: short / 10 },
            needs: [{ ...use, need_by_date: '2026-10-17', quantity: amount, current, proposed }],
          };
          const html = renderToStaticMarkup(createElement(BuildRows, { trace: example }));
          expect(
            html.includes('Coverage worsens'),
            `${total} tenths, ${shifted} moved, ${short} short`,
          ).toBe(short > 0);
        }
      }
    }
  });

  it('detects a one-millionth increase in any risk bucket without rounding away the change', () => {
    const current = { ...use.current, after_need: 0.6 };
    const split = { ...use.current, after_need: 0.1, overdue: 0.2, unknown_date: 0.3 };
    for (const [bucket, millionths] of [
      ['after_need', 100000],
      ['overdue', 200000],
      ['unknown_date', 300000],
    ] as const) {
      for (const delta of [-1, 0, 1]) {
        const proposed = { ...split, [bucket]: (millionths + delta) / 1000000 };
        expect(coverageWorsens(current, proposed)).toBe(delta > 0);
        expect(coverageWorsens(proposed, current)).toBe(delta < 0);
      }
    }
  });

  it('never presents blocked supply as covering a build when the same line is date locked', () => {
    const blocked: SupplyPreview = {
      ...trace,
      state: 'blocked',
      mrp_date_locked: true,
      reasons: ['purchase_supply_hold'],
      current: { open_quantity: 8, unallocated: 8, short: 4 },
      total: 0,
      needs: [],
    };
    expect(compatibleTrace(blocked, target)).toBe(true);
    const html = renderToStaticMarkup(createElement(BuildRows, { trace: blocked }));
    expect(html).toContain('Supply on hold');
    expect(html).toContain('MRP Date Lock');
    expect(html).not.toContain('Companion counts the open quantity');
    expect(html).toContain('Companion excludes this blocked line from coverage.');
    const reserved = renderToStaticMarkup(
      createElement(BuildRows, { trace: { ...blocked, reasons: ['purchase_supply_peg'] } }),
    );
    expect(reserved).toContain('The reserved need is unavailable.');
    expect(reserved).toContain('Companion excludes this blocked line from coverage.');
    expect(reserved).not.toContain('Companion counts the open quantity');
    const ready = renderToStaticMarkup(
      createElement(BuildRows, { trace: { ...trace, mrp_date_locked: true } }),
    );
    expect(ready).toContain('Companion counts the open quantity');
  });

  it('can assign each proposed unit to one build or surplus on exactly its requested date', () => {
    // Enumerate physical placements independently of the client's balance checks.
    // The low-numbered units move. Each can go to A, B or the shelf (unused).
    for (let open = 0; open <= 6; open++) {
      for (let move = 0; move <= open; move++) {
        const possible = new Set<string>();
        for (let placement = 0; placement < 3 ** open; placement++) {
          const counts = [0, 0, 0, 0];
          for (let unit = 0; unit < open; unit++) {
            const slot = Math.floor(placement / 3 ** unit) % 3;
            if (slot === 2) continue;
            counts[slot]++;
            if (unit < move) counts[slot + 2]++;
          }
          possible.add(counts.join());
        }
        const proposal = proposedChange(
          trace,
          String(open),
          String(move),
          move ? use.need_by_date : '',
        )!;
        function build(order: string, applied: number, moved: number) {
          const demand_id = `demand:${order}:COMP:1`;
          return {
            ...use,
            demand_id,
            planning_demand_id: demand_id,
            sales_order: order,
            quantity: 6,
            current: { ...use.current, short: 2 },
            proposed: {
              ...use.current,
              applied,
              moved,
              short: 6 - applied,
              after_need: applied - moved,
              line_warnings: applied === moved ? [] : use.current.line_warnings,
            },
          };
        }
        for (let a = 0; a <= open; a++) {
          for (let b = 0; b <= open - a; b++) {
            for (let movedA = 0; movedA <= a; movedA++) {
              for (let movedB = 0; movedB <= b; movedB++) {
                const placement = [a, b, movedA, movedB].join();
                const candidate = {
                  ...trace,
                  total: 2,
                  current: { open_quantity: 8, unallocated: 0, short: 4 },
                  proposed: { open_quantity: open, unallocated: open - a - b, short: 12 - a - b },
                  needs: [build('A', a, movedA), build('B', b, movedB)],
                };
                expect(
                  compatibleTrace(candidate, target, proposal),
                  `open ${open}, move ${move}, placements ${placement}`,
                ).toBe(possible.has(placement));
              }
            }
          }
        }
      }
    }
  });

  it('rejects moved current stock and a part shortage smaller than the short needs shown', () => {
    for (const difference of [{ moved: 1 }, { short: 1, applied: 3, after_need: 3 }]) {
      const current = { ...use.current, ...difference };
      const candidate = {
        ...trace,
        current: { open_quantity: 8, unallocated: 8 - current.applied, short: 0 },
        needs: [{ ...use, current }],
      };
      expect(compatibleTrace(candidate, target)).toBe(false);
    }
    // Other needs may be missing from a focused preview.
    expect(compatibleTrace({ ...trace, current: { ...trace.current!, short: 1 } }, target)).toBe(
      true,
    );
  });

  it('selects exact balanced arrival identities for a split or a single revised date', () => {
    const line = {
      po_number: '001',
      item_number: '02',
      part_number: 'Comp',
      due_date: '2026-11-03',
      status: 'partial',
      stock_open: '10',
      stock_unit: 'EA',
    } as PurchaseActivity;
    const page = {
      planning_snapshot: target.snapshot,
      planning_day: target.day,
    } as BuyerReportPage & { planning_snapshot: string; planning_day: string };
    const first = {
      day: '2026-10-23',
      stock_quantity: '6',
      supply_id: target.id + ':arrival:2026-10-23',
    };
    const second = {
      day: '2026-10-25',
      stock_quantity: '4',
      supply_id: target.id + ':arrival:2026-10-25',
    };
    const targets = (...planning_arrivals: (typeof first)[]) =>
      buyerLineTargets({ ...line, planning_arrivals }, page);
    expect(buyerLineTargets(line, page)).toMatchObject([
      { id: target.id, date: line.due_date, quantity: '10' },
    ]);
    expect(targets(first, second)).toMatchObject([
      { id: first.supply_id, quantity: '6', date: first.day },
      { id: second.supply_id, quantity: '4', date: second.day },
    ]);
    expect(targets({ ...first, stock_quantity: '10' })).toMatchObject([
      { id: first.supply_id, date: first.day, quantity: '10' },
    ]);
    expect(targets(first)).toEqual([]);
    expect(
      targets(first, { ...second, supply_id: 'pcmrp-po-line:001:2:arrival:' + second.day }),
    ).toEqual([]);
    expect(targets(first, { ...second, day: '2026-02-30' })).toEqual([]);
    expect(targets(first, { ...first, stock_quantity: '4' })).toEqual([]);
    expect(targets()).toEqual([]);
    expect(targets({ ...first, stock_quantity: '10' }, { ...second, stock_quantity: '0' })).toEqual(
      [],
    );
  });
  it('keeps exact identifiers using the same encoding as the native purchase capture', () => {
    expect(purchaseSupplyId("00/5'!", '00:02')).toBe('pcmrp-po-line:00%2F5%27%21:00%3A02');
  });

  it('rejects a match across different line identities, captures, units or balances', () => {
    expect(compatibleTrace(trace, target)).toBe(true);
    for (const difference of [
      { id: 'pcmrp-po-line:1:2' },
      { part: 'COMP2' },
      { date: null },
      { quantity: '9' },
      { unit: 'BX' },
      { snapshot: 'planning:stale' },
      { day: '2026-10-18' },
      { snapshot: null },
    ])
      expect(compatibleTrace(trace, { ...target, ...difference })).toBe(false);
    expect(
      compatibleTrace(
        { ...trace, current: { open_quantity: 8, unallocated: 3, short: 0 } },
        target,
      ),
    ).toBe(false);
    expect(compatibleTrace({ ...trace, needs: [use, use], total: 2 }, target)).toBe(false);
  });

  it('requires both an explicit date and a valid portion for moves while allowing a resize alone', () => {
    expect(proposedChange(trace, '8', '4', '2026-10-20')).toMatchObject({
      snapshot_id: trace.snapshot_id,
      open_quantity: '8',
      move_quantity: '4',
      move_date: '2026-10-20',
    });
    expect(proposedChange(trace, '0', '', '')).toMatchObject({ open_quantity: '0' });
    for (const [amount, moved, date] of [
      ['', '', ''],
      ['8', '4', ''],
      ['8', '9', '2026-10-22'],
      ['1', '', '2026-10-19'],
      ['8', '4', '2026-10-18'],
      ['8', '4', '2026-11-31'],
      ['-3', '', ''],
    ])
      expect(proposedChange(trace, amount, moved, date)).toBeNull();
  });
});
