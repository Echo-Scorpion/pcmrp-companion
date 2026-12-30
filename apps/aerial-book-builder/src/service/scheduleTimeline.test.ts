import { expect, test } from 'vitest';
import type { Evidence } from './generated/types.gen';
import { inventoryTimeline } from './inventoryTimeline';

const part_number = 'CLIP';
const demand_id = 'demand:SO1:CLIP:1';
const supply_id = 'pcmrp-po-line:000516:0001';

function timeline(): Evidence {
  return {
    supply: [
      {
        part_number,
        kind: 'purchase_line',
        supply_id,
        quantity: 2,
        open_commitment: true,
        eligible: true,
      },
    ],
    demands: [
      {
        part_number,
        quantity: 3,
        demand_id,
        planning_demand_id: demand_id,
        coverage: { short: 1 },
      },
    ],
    allocations: [{ part_number, quantity: 2, demand_id, supply_id }],
    shortages: [{ part_number, demand_id, quantity: 1 }],
    inventory_deficits: [],
  };
}

test('orders dated work before undated work without moving a receipt to another demand', () => {
  const dates = ['2028-02-28', '2028-02-29', '2028-03-01', '2028-02-30', null];
  for (const [buy, available] of dates.entries())
    for (const [make, required] of dates.entries()) {
      for (const reversed of [true, false]) {
        const detail = timeline();
        detail.supply[0].available_date = available;
        detail.demands[0].need_by_date = required;
        const [bucket, label] =
          buy >= 3 || make >= 3
            ? ['unknown_date', 'with timing unknown']
            : buy > make
              ? ['after_need', 'due after need']
              : ['by_need', 'due by need'];
        detail.allocations[0].timing_bucket = bucket;
        detail.demands[0].coverage = { short: 1, [bucket]: 2 };
        const other = 'demand:SO2:CLIP:2';
        detail.demands.push({
          part_number,
          quantity: 2,
          demand_id: other,
          planning_demand_id: other,
          need_by_date: dates[0],
          coverage: { short: 2 },
        });
        detail.shortages.push({ part_number, quantity: 2, demand_id: other });
        if (reversed) detail.demands.reverse();
        const before = structuredClone(detail);
        const result = inventoryTimeline('clip', detail)!;
        const datesByRank = [0, Math.min(3, buy), Math.min(3, make)]
          .sort((a, b) => a - b)
          .map((rank) => (rank === 3 ? null : dates[rank]));
        expect(result.events.map((e) => e.date)).toEqual(datesByRank);
        const need = result.events.find((e) => e.id === demand_id)!;
        expect(need.coverage).toEqual(['2 ' + label, '1 short after planned supply']);
        expect(need.links).toEqual([
          part_number,
          '2 from PO 000516 · line 0001 · ' + (buy >= 3 ? 'Date unknown' : available),
        ]);
        expect(result.events.find((e) => e.id === other)).toMatchObject({
          coverage: ['2 short after planned supply'],
          links: [part_number],
        });
        expect(detail).toEqual(before);
      }
    }
});

test('keeps signed eligible and restricted area balances separate for every area classification', () => {
  const states = ['AVAILABLE', 'RESTRICTED', 'UNREVIEWED', 'EXCLUDED'];
  for (const left of states)
    for (const right of states)
      for (const cents of [-23, 0, 23]) {
        const detail = timeline();
        const areas = [
          [left, cents],
          [right, 17],
        ] as const;
        for (const [i, [classification, n]] of areas.entries()) {
          const area_slot = i ? 'AREA7' : 'STORES';
          detail.supply.push({
            kind: 'inventory_area',
            supply_id: 'supply:area:CLIP:' + area_slot,
            part_number,
            area_slot,
            classification,
            quantity: n / 100,
            eligible: classification === 'AVAILABLE',
          });
        }
        const result = inventoryTimeline(part_number, detail)!;
        const restricted = (left === 'RESTRICTED' ? cents : 0) + (right === 'RESTRICTED' ? 17 : 0);
        const eligible = (left === 'AVAILABLE' ? cents : 0) + (right === 'AVAILABLE' ? 17 : 0);
        expect(result.physical).toBe(String((restricted + eligible) / 100));
        expect(result.restricted).toBe(String(restricted / 100));
        expect(result.events).toHaveLength(2);
        for (const area of detail.supply.slice(1)) {
          area.eligible = !area.eligible;
          expect(inventoryTimeline(part_number, detail)).toBeNull();
          area.eligible = !area.eligible;
        }
      }
});
