import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { DeliveryByDemand, SupplyLabel } from './DeliveryByDemand';
import { deliveryLinks, validDeliverySummary } from './deliveryEvidence';
import type { InventoryRow, PlanningDetail } from './generated/types.gen';

const root = 'demand:101:FRAME:1';
const first = root + '/001:SEAL';
const second = root + '/002:SEAL';
const need = '2026-10-20';

// One build uses the same part twice. One PO covers four or all ten.
function repeatedSeals(complete = true) {
  const applied = complete ? 10 : 4;
  const gap = complete ? 0 : 6;
  const row: InventoryRow = {
    partno: 'SEAL',
    descript: 'Seal',
    parttype: 'PURCHASED',
    locate: null,
    ltime: null,
    lead_days: 0,
    lead_source: 'global_default',
    onhand: 0,
    planning_eligible_on_hand: 0,
    onorder: applied,
    avail: 0,
    area2qty: 0,
    order_demand: 10,
    shelf_demand: 0,
    system_demand: 10,
    open_purchase_supply: applied,
    allocated_supply: applied,
    to_make: gap,
    delivery_risk: {
      allocated_purchase_supply: applied,
      after_need: applied,
      overdue: 0,
      unknown_date: 0,
      held: 0,
      first_demand: {
        demand_id: first,
        planning_demand_id: root,
        need_by_date: need,
        kind: null,
      },
    },
  };
  const part_number = 'SEAL';
  const supply_id = 'pcmrp-po-line:100:1';
  const reasons = ['purchase_delivery_after_need'];
  const demand = { part_number, planning_demand_id: root, need_by_date: need };
  const receipt = { part_number, supply_id, timing_reasons: reasons, timing_bucket: 'after_need' };
  const detail: PlanningDetail = {
    mode: 'canonical',
    authoritative_path: 'canonical',
    writes_permitted: false,
    snapshot_id: 'fixture',
    as_of_date: '2026-10-08',
    policy_version: 'fixture',
    freshness: { last_load: null, is_stale: false, offline: false },
    system_demand: 10,
    on_hand: 0,
    on_order: applied,
    effective_available: 0,
    open_purchase_supply: applied,
    allocated_supply: applied,
    allocated_purchase_supply: applied,
    net_needed: gap,
    inventory_deficit: 0,
    evidence: {
      demands: [
        { ...demand, demand_id: first, quantity: 4 },
        { ...demand, demand_id: second, quantity: 6 },
      ],
      supply: [
        {
          part_number,
          supply_id,
          kind: 'purchase_line',
          eligible: true,
          open_commitment: true,
          available_date: '2026-10-23',
          quantity: applied,
          timing_warnings: [
            { planning_demand_id: root, need_by_date: need, reason_codes: reasons },
          ],
        },
      ],
      allocations: [{ ...receipt, allocation_id: 'A', demand_id: first, quantity: 4 }],
      shortages: [],
      inventory_deficits: [],
    },
  };
  if (complete)
    detail.evidence.allocations.push({
      ...receipt,
      allocation_id: 'B',
      demand_id: second,
      quantity: 6,
    });
  else
    detail.evidence.shortages.push({
      part_number,
      shortage_id: 'short',
      demand_id: second,
      quantity: 6,
    });
  return { row, detail, evidence: detail.evidence };
}

it('rejects moving only the six-unit PO allocation to the four-unit occurrence of one build', () => {
  const { row, detail, evidence } = repeatedSeals();
  expect(deliveryLinks(row, detail)).not.toBeNull();
  evidence.allocations[1].demand_id = first;
  expect(deliveryLinks(row, detail)).toBeNull();
});

it('rejects moving only the six-unit shortage to the covered occurrence', () => {
  const { row, detail, evidence } = repeatedSeals(false);
  expect(deliveryLinks(row, detail)).not.toBeNull();
  evidence.shortages[0].demand_id = first;
  expect(deliveryLinks(row, detail)).toBeNull();
});

it('keeps each repeated purchase allocation and inventory deficit on its own requirement', () => {
  // Each side below has the same order total and open PO total. Vary only
  // which occurrence is credited, including the first occurrence's deficit.
  for (let left = 1; left < 10; left++) {
    for (let deficit = 0; deficit < left; deficit++) {
      for (let credit = 1; credit < 10; credit++) {
        const { row, detail, evidence } = repeatedSeals();
        row.partno = 'Seal';
        row.system_demand = row.order_demand = detail.system_demand = 10 - deficit;
        row.planning_eligible_on_hand = row.onhand = detail.on_hand = -deficit;
        detail.inventory_deficit = deficit;
        evidence.demands[0].quantity = left - deficit;
        evidence.demands[1].quantity = 10 - left;
        evidence.allocations[0].quantity = credit;
        evidence.allocations[1].quantity = 10 - credit;
        if (deficit > 0) {
          evidence.inventory_deficits.push({
            part_number: 'SEAL',
            demand_id: first,
            planning_demand_id: root,
            quantity: deficit,
            required_quantity: left,
          });
          Object.assign(row.delivery_risk!.first_demand!, {
            inventory_deficit: deficit,
            required_quantity: left,
          });
        }
        expect(validDeliverySummary(row)).toBe(true);
        expect(Boolean(deliveryLinks(row, detail))).toBe(credit === left);
        if (credit === left) {
          evidence.allocations.reverse();
          expect(deliveryLinks(row, detail)).not.toBeNull();
          row.order_demand -= 1;
          row.shelf_demand = (row.shelf_demand ?? 0) + 1;
          expect(deliveryLinks(row, detail)).toBeNull();
        }
      }
    }
  }
});

it('rejects a later need passed off as the first affected order even if both allocations reconcile', () => {
  const next = 'demand:102:FRAME:1';
  for (const firstDay of ['2026-10-19', '2026-10-20', '2026-10-21']) {
    for (const secondDay of ['2026-10-19', '2026-10-20', '2026-10-21']) {
      const { row, detail, evidence } = repeatedSeals();
      const id = next + '/002:SEAL';
      evidence.demands[0].need_by_date = firstDay;
      Object.assign(evidence.demands[1], {
        demand_id: id,
        planning_demand_id: next,
        need_by_date: secondDay,
      });
      evidence.allocations[1].demand_id = id;
      evidence.supply[0].timing_warnings = evidence.demands.map((item) => ({
        planning_demand_id: item.planning_demand_id,
        need_by_date: item.need_by_date,
        reason_codes: ['purchase_delivery_after_need'],
      }));
      for (const item of evidence.demands) {
        Object.assign(row.delivery_risk!.first_demand!, {
          demand_id: item.demand_id,
          planning_demand_id: item.planning_demand_id,
          need_by_date: item.need_by_date,
        });
        expect(Boolean(deliveryLinks(row, detail))).toBe(
          item.need_by_date === [firstDay, secondDay].sort()[0],
        );
      }
    }
  }
});

it('checks order and shelf demand separately even when every occurrence balances', () => {
  const { row, detail, evidence } = repeatedSeals(false);
  const target = 'minimum-stock:SEAL';
  Object.assign(evidence.demands[1], {
    demand_id: target,
    planning_demand_id: target,
    kind: 'minimum_stock',
    need_by_date: '2026-10-08',
  });
  evidence.shortages[0].demand_id = target;
  expect(deliveryLinks(row, detail)).toBeNull();
  row.order_demand = 4;
  row.shelf_demand = 6;
  expect(deliveryLinks(row, detail)).not.toBeNull();
});

it('keeps a deficit on its own occurrence when another order is also short', () => {
  const { row, detail, evidence } = repeatedSeals(false);
  evidence.demands[0].quantity = 1;
  Object.assign(row, {
    planning_eligible_on_hand: -3,
    onhand: -3,
    system_demand: 7,
    order_demand: 7,
  });
  detail.on_hand = -3;
  detail.system_demand = 7;
  detail.inventory_deficit = 3;
  evidence.inventory_deficits.push({
    part_number: 'SEAL',
    demand_id: first,
    planning_demand_id: root,
    quantity: 3,
    required_quantity: 4,
  });
  Object.assign(row.delivery_risk!.first_demand!, { inventory_deficit: 3, required_quantity: 4 });
  expect(deliveryLinks(row, detail)).not.toBeNull();
  evidence.shortages[0].demand_id = first;
  expect(deliveryLinks(row, detail)).toBeNull();
});

it('identifies a mixed-case display part by its exact normalized planning number', () => {
  const { row, detail } = repeatedSeals();
  row.partno = 'Seal';
  expect(validDeliverySummary(row)).toBe(true);
  expect(deliveryLinks(row, detail)).not.toBeNull();
  expect(row.partno).toBe('Seal');
  row.partno = 'Seal-2';
  expect(validDeliverySummary(row)).toBe(false);
  expect(deliveryLinks(row, detail)).toBeNull();
});

function showReceipts({ row, detail }: ReturnType<typeof repeatedSeals>) {
  const links = deliveryLinks(row, detail);
  if (!links) throw new Error('The fixture must reconcile before it reaches the buyer.');
  return renderToStaticMarkup(createElement(DeliveryByDemand, { row, result: detail, links }));
}

it('accepts exactly the complete warning set and single timing bucket across the leap-day boundary', () => {
  const dates = [null, '2028-02-28', '2028-02-29', '2028-03-01', '2028-03-02'];
  const flags = {
    P: 'purchase_delivery_date_missing',
    O: 'purchase_delivery_overdue',
    N: 'demand_need_date_missing',
    L: 'purchase_delivery_after_need',
  };
  // Each row is a PO date, each column a need date. The plan runs on March 1.
  // O+L is both overdue and late, but the same ten units count only as overdue.
  const expected = [
    ['unknown_date PN', 'unknown_date P', 'unknown_date P', 'unknown_date P', 'unknown_date P'],
    ['overdue ON', 'overdue O', 'overdue O', 'overdue O', 'overdue O'],
    ['overdue ON', 'overdue OL', 'overdue O', 'overdue O', 'overdue O'],
    ['unknown_date N', 'after_need L', 'after_need L', 'by_need', 'by_need'],
    ['unknown_date N', 'after_need L', 'after_need L', 'after_need L', 'by_need'],
  ];
  for (const [i, due] of dates.entries()) {
    for (const [j, needed] of dates.entries()) {
      const accepted: string[] = [];
      for (const bucket of ['overdue', 'after_need', 'unknown_date', 'by_need']) {
        for (let mask = 0; mask < 16; mask++) {
          const claimed = Object.entries(flags).filter((_, bit) => mask & (1 << bit));
          const codes = claimed.map(([, code]) => code);
          const { row, detail, evidence } = repeatedSeals();
          detail.as_of_date = '2028-03-01';
          row.replenishment_basis = {
            part_assy: 'P',
            sourcing: 'buy',
            first_order_need: null,
            has_undated_order: false,
          };
          if (bucket === 'by_need') delete row.delivery_risk;
          else {
            Object.assign(row.delivery_risk!, { after_need: 0, [bucket]: 10 });
            row.delivery_risk!.first_demand!.need_by_date = needed;
          }
          for (const demand of evidence.demands) demand.need_by_date = needed;
          const warning = { planning_demand_id: root, need_by_date: needed, reason_codes: codes };
          Object.assign(evidence.supply[0], {
            available_date: due,
            timing_warnings: codes.length ? [warning] : [],
          });
          for (const line of evidence.allocations)
            Object.assign(line, { timing_bucket: bucket, timing_reasons: codes });
          if (validDeliverySummary(row) && deliveryLinks(row, detail))
            accepted.push([bucket, claimed.map(([key]) => key).join('')].join(' ').trim());
        }
      }
      expect(accepted, 'PO ' + due + ' for need ' + needed).toEqual([expected[i][j]]);
    }
  }
});

it('shows MRP Date Lock only on a positively identified open PO line', () => {
  const source = repeatedSeals().evidence.supply[0];
  const label = () => renderToStaticMarkup(createElement(SupplyLabel, { source }));
  expect(label()).toContain('PO 100 · line 1');
  expect(label()).not.toContain('Lock');
  source.mrp_date_locked = 'true';
  expect(label()).not.toContain('Lock');
  source.mrp_date_locked = true;
  expect(label()).toContain('MRP Date Lock');
  source.open_commitment = false;
  expect(label()).not.toContain('Lock');
  Object.assign(source, { kind: 'inventory_area', open_commitment: true });
  expect(label()).not.toContain('Lock');
});

it.each(['2026-10-19', need])('a locked receipt due %s covers the order without a call', (due) => {
  const example = repeatedSeals();
  const { row, evidence } = example;
  delete row.delivery_risk;
  row.replenishment_basis = {
    part_assy: 'P',
    sourcing: 'buy',
    first_order_need: null,
    has_undated_order: false,
  };
  Object.assign(evidence.supply[0], {
    mrp_date_locked: true,
    available_date: due,
    timing_warnings: [],
  });
  for (const line of evidence.allocations)
    Object.assign(line, { timing_bucket: 'by_need', timing_reasons: [] });
  const shown = showReceipts(example);
  expect(shown).toContain('MRP Date Lock');
  expect(shown).toContain('Due by need');
  expect(shown).not.toContain('supplier');
});

it('distinguishes an overdue PO from an order with a missing need date', () => {
  const example = repeatedSeals();
  const { row, evidence } = example;
  const reasons = ['purchase_delivery_overdue'];
  const warning = {
    planning_demand_id: root,
    need_by_date: need as string | null,
    reason_codes: reasons,
  };
  Object.assign(evidence.supply[0], {
    mrp_date_locked: true,
    available_date: '2026-10-07',
    timing_warnings: [warning],
  });
  for (const line of evidence.allocations)
    Object.assign(line, { timing_bucket: 'overdue', timing_reasons: reasons });
  Object.assign(row.delivery_risk!, { after_need: 0, overdue: 10 });
  const overdue = showReceipts(example);
  expect(overdue).toContain('Overdue');
  expect(overdue).not.toContain('Check the order');
  expect(overdue).not.toContain('supplier');

  for (const demand of evidence.demands) demand.need_by_date = null;
  row.delivery_risk!.first_demand!.need_by_date = null;
  row.delivery_risk!.mrp_date_locked = true;
  warning.need_by_date = null;
  reasons.push('demand_need_date_missing');
  const undated = showReceipts(example);
  expect(undated).toContain('Check the order need date.');
  expect(undated).not.toContain('supplier');
});

it('a date lock warning must reconcile to a customer allocation, even if spare supply is locked', () => {
  const { row, detail, evidence } = repeatedSeals();
  row.delivery_risk!.mrp_date_locked = true;
  expect(deliveryLinks(row, detail)).toBeNull();
  row.open_purchase_supply = detail.open_purchase_supply = 11;
  row.onorder = detail.on_order = 11;
  evidence.supply.push({
    ...evidence.supply[0],
    supply_id: 'pcmrp-po-line:110:1',
    quantity: 1,
    mrp_date_locked: true,
  });
  expect(deliveryLinks(row, detail)).toBeNull();
  evidence.supply[0].mrp_date_locked = true;
  expect(deliveryLinks(row, detail)).not.toBeNull();
  delete row.delivery_risk!.mrp_date_locked; // An older summary can still explain valid details.
  expect(deliveryLinks(row, detail)).not.toBeNull();
});

it('asks for a current delivery date when both the promised and need dates have passed', () => {
  const example = repeatedSeals();
  const { row, detail, evidence } = example;
  detail.as_of_date = '2026-10-24';
  const reasons = ['purchase_delivery_overdue', 'purchase_delivery_after_need'];
  Object.assign(evidence.supply[0], {
    mrp_date_locked: true,
    timing_warnings: [{ planning_demand_id: root, need_by_date: need, reason_codes: reasons }],
  });
  for (const line of evidence.allocations)
    Object.assign(line, { timing_bucket: 'overdue', timing_reasons: reasons });
  Object.assign(row.delivery_risk!, { after_need: 0, overdue: 10, mrp_date_locked: true });
  const text = showReceipts(example);
  expect(text).toContain('Ask the supplier for the current status and a revised delivery date.');
  expect(text).not.toContain('earlier delivery');
});

it.each(['minimum_stock', 'inventory_deficit'] as const)(
  'a locked line applied to %s has no customer order to expedite',
  (kind) => {
    const example = repeatedSeals();
    const { row, evidence } = example;
    const parent = kind === 'minimum_stock' ? 'minimum-stock:FRAME' : 'inventory-deficit:FRAME';
    const target = { planning_demand_id: parent, kind, need_by_date: '2026-10-08' };
    for (const [index, demand] of evidence.demands.entries()) {
      const demand_id = parent + '/00' + (index + 1) + ':SEAL';
      Object.assign(demand, target, { demand_id });
      evidence.allocations[index].demand_id = demand_id;
    }
    row.order_demand = 0;
    row.shelf_demand = 10;
    Object.assign(row.delivery_risk!.first_demand!, target, {
      demand_id: evidence.demands[0].demand_id,
    });
    Object.assign(evidence.supply[0], {
      mrp_date_locked: true,
      timing_warnings: [{ ...target, reason_codes: ['purchase_delivery_after_need'] }],
    });
    const shown = showReceipts(example);
    expect(shown).toContain('MRP Date Lock');
    expect(shown).toContain('Stock target');
    expect(shown).not.toContain('supplier');
  },
);
