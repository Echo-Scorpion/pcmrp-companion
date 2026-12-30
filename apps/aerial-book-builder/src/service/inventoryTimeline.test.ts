import { expect, test } from 'vitest';
import type { Evidence } from './generated/types.gen';
import { inventoryTimeline } from './inventoryTimeline';

function example(): Evidence {
  const part_number = 'CLIP';
  const demand_id = 'demand:SO1:CLIP:1';
  const supply_id = 'pcmrp-po-line:000516:0001';
  return {
    supply: [
      {
        part_number,
        kind: 'inventory_area',
        supply_id: 'supply:area:CLIP:STORES',
        area_slot: 'STORES',
        quantity: 5,
        classification: 'AVAILABLE',
        eligible: true,
      },
      {
        part_number,
        kind: 'inventory_area',
        supply_id: 'supply:area:CLIP:AREA7',
        area_slot: 'AREA7',
        quantity: 3,
        classification: 'RESTRICTED',
        eligible: false,
      },
      {
        part_number,
        kind: 'purchase_line',
        supply_id,
        quantity: 2,
        open_commitment: true,
        eligible: true,
        available_date: '2026-10-22',
      },
    ],
    demands: [
      {
        part_number,
        quantity: 7,
        demand_id,
        planning_demand_id: demand_id,
        need_by_date: '2026-10-20',
        coverage: { stock: 5, after_need: 2 },
      },
    ],
    allocations: [
      { part_number, quantity: 5, demand_id, supply_id: 'supply:area:CLIP:STORES' },
      { part_number, quantity: 2, demand_id, supply_id, timing_bucket: 'after_need' },
    ],
    shortages: [],
    inventory_deficits: [],
  };
}

test('link each need to the dated purchase allocated to it and show restricted separately', () => {
  const result = inventoryTimeline('clip', example());
  expect(result?.physical).toBe('8');
  expect(result?.restricted).toBe('3');
  expect(result?.events.map((event) => [event.date, event.title])).toEqual([
    ['2026-10-20', 'SO SO1'],
    ['2026-10-22', 'PO 000516 · line 0001'],
  ]);
  expect(result?.events[0].coverage).toContain('2 due after need');
  expect(result?.events[0].links).toContain('2 from PO 000516 · line 0001 · 2026-10-22');
});

test('keep signed balances and unknown dates, never count unreviewed areas as restricted', () => {
  const evidence = example();
  evidence.supply[0].quantity = -2;
  evidence.supply[1].classification = 'UNREVIEWED';
  evidence.supply[2].available_date = '2026-02-30';
  evidence.allocations = [];
  evidence.demands[0].coverage = { short: 7 };
  const result = inventoryTimeline('CLIP', evidence);
  expect(result?.physical).toBe('-2');
  expect(result?.restricted).toBe('0');
  expect(result?.events[1].date).toBeNull();
  expect(result?.areas[1].classification).toBe('Unreviewed');
  expect(inventoryTimeline('OTHER', evidence)).toBeNull();
});
