import { expect, test, type Page } from '@playwright/test';
import type { Evidence, InventoryRow, PlanningDetail } from '../../src/service/generated/types.gen';
import { openPlan, planningRows } from './purchasingMrpCases';

export function planDetail(
  row: InventoryRow,
  evidence: Evidence,
  inventoryDeficit = 0,
): PlanningDetail {
  return {
    mode: 'canonical',
    authoritative_path: 'canonical',
    writes_permitted: false,
    snapshot_id: 'fixture',
    as_of_date: '2026-10-08',
    policy_version: 'fixture',
    freshness: { last_load: '2026-10-08T12:00:00Z', is_stale: false, offline: false },
    system_demand: row.system_demand,
    on_hand: row.planning_eligible_on_hand!,
    on_order: row.onorder ?? 0,
    allocated_supply: row.allocated_supply,
    // All open PO units in these two fixture cases have been applied.
    allocated_purchase_supply: row.open_purchase_supply,
    open_purchase_supply: row.open_purchase_supply,
    effective_available: 0,
    net_needed: row.to_make,
    inventory_deficit: inventoryDeficit,
    stock_targets: row.stock_targets,
    evidence,
  };
}

export function purchasedEvidence(part: string): Evidence {
  const root = 'demand:005201:UTLN00018:1';
  const component = root + '/A01:BOOM-42/B03:' + part;
  const direct = 'demand:005203:' + part + ':1';
  const parent = 'inventory-deficit:WELD-BASE';
  const shelf = parent + '/W01:' + part;
  const area = 'supply:area:' + part + ':STORES';
  const purchase = 'pcmrp-po-line:009701:003';
  return {
    demands: [
      {
        demand_id: component,
        planning_demand_id: root,
        part_number: part,
        quantity: 6,
        need_by_date: '2026-10-12',
      },
      {
        demand_id: direct,
        planning_demand_id: direct,
        part_number: part,
        quantity: 3,
        need_by_date: '2026-10-14',
      },
      {
        demand_id: shelf,
        planning_demand_id: parent,
        part_number: part,
        kind: 'inventory_deficit',
        quantity: 3,
        need_by_date: null,
      },
    ],
    supply: [
      {
        supply_id: area,
        part_number: part,
        kind: 'inventory_area',
        quantity: 2,
        remaining_quantity: 0,
        eligible: true,
        classification: 'AVAILABLE',
        reason_codes: [],
      },
      {
        supply_id: purchase,
        part_number: part,
        kind: 'purchase_line',
        quantity: 3,
        remaining_quantity: 0,
        eligible: true,
        open_commitment: true,
        available_date: '2026-10-09',
        status: 'open',
        peg_demand_id: root,
        reason_codes: [],
        timing_warnings: [],
      },
    ],
    allocations: [
      {
        allocation_id: component + ':' + area,
        part_number: part,
        demand_id: component,
        supply_id: area,
        quantity: 2,
        kind: 'selected_demand',
      },
      {
        allocation_id: component + ':' + purchase,
        part_number: part,
        demand_id: component,
        supply_id: purchase,
        quantity: 3,
        kind: 'selected_demand',
      },
    ],
    shortages: [
      {
        shortage_id: 'shortage:' + component,
        part_number: part,
        demand_id: component,
        quantity: 1,
      },
      { shortage_id: 'shortage:' + direct, part_number: part, demand_id: direct, quantity: 3 },
      { shortage_id: 'shortage:' + shelf, part_number: part, demand_id: shelf, quantity: 3 },
    ],
    inventory_deficits: [],
  };
}

async function supplyDetail(page: Page, row: InventoryRow, detail: PlanningDetail) {
  await page.evaluate(
    ({ part, detail }) => {
      (window.__purchasingDetails ??= {})[part] = detail;
    },
    { part: row.partno, detail },
  );
}

const detailCalls = (page: Page) =>
  page.evaluate(() =>
    window.__inventoryRequests
      .filter((call) => call.params.path === '/inventory/detail')
      .map((call) => JSON.parse(call.params.body).part_number),
  );

test('Purchasing explains a quantity from its source orders, contributing assembly and open PO in place @unattended', async ({
  page,
}) => {
  const rows = planningRows(160);
  const part = rows[80];
  part.order_demand = 9;
  part.shelf_demand = 3;
  const table = await openPlan(page, rows, undefined, true);
  await supplyDetail(page, part, planDetail(part, purchasedEvidence(part.partno)));
  const list = page.getByRole('region', { name: 'Shortage list' });
  const search = page.getByRole('searchbox', { name: 'Search shortages' });
  await search.fill(part.partno);
  const row = table.getByRole('row', { name: new RegExp(part.partno) });
  const checkbox = row.getByRole('checkbox');
  await checkbox.check();
  const why = row.getByRole('button', { name: 'Why this quantity for ' + part.partno + '?' });
  await why.scrollIntoViewIfNeeded();
  const offset = await list.evaluate((el) => el.scrollTop);
  expect(offset).toBeGreaterThan(0);
  const requests = await detailCalls(page);
  await why.click();
  const dialog = page.getByRole('dialog', { name: 'Why this quantity?' });
  await expect(dialog).toContainText(part.partno);
  const orders = dialog.getByRole('table', { name: 'Order demand' });
  const assembly = orders.getByRole('row', { name: /SO 005201/ });
  await expect(assembly.getByRole('rowheader')).toContainText(
    'UTLN00018 → BOOM-42 → ' + part.partno,
  );
  await expect(assembly.getByRole('cell')).toHaveText(['2026-10-12', '6']);
  await expect(orders.getByRole('row', { name: /SO 005203/ }).getByRole('cell')).toHaveText([
    '2026-10-14',
    '3',
  ]);
  const shelf = dialog.getByRole('table', { name: 'Shelf requirement' });
  await expect(
    shelf.getByRole('row', { name: /Stock deficit for WELD-BASE/ }).getByRole('cell'),
  ).toHaveText(['No date', '3']);
  await expect(shelf.getByRole('row', { name: /Stock deficit for WELD-BASE/ })).toContainText(
    'WELD-BASE started below zero',
  );
  await expect(shelf).toContainText('components needed to rebuild it');
  const supply = dialog.getByRole('table', { name: 'Stock and purchase orders' });
  const po = supply.getByRole('row', { name: /PO 009701 · line 003/ });
  await expect(po.getByRole('cell')).toHaveText(['Reserved for SO 005201', '2026-10-09', '3']);
  await dialog.getByText('How supply was applied', { exact: true }).click();
  const allocations = dialog.getByRole('table', { name: 'How supply was applied' });
  await expect(allocations.getByRole('row', { name: /PO 009701/ })).toContainText('SO 005201');
  await expect(dialog).toContainText('Buy 1 PACK');
  await expect(dialog).toContainText('7 EA');
  expect(await detailCalls(page)).toEqual([...requests, part.partno]);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(why).toBeFocused();
  await expect(checkbox).toBeChecked();
  await expect(search).toHaveValue(part.partno);
  expect(await list.evaluate((el) => el.scrollTop)).toBe(offset);
});

test('Purchasing explains a negative shelf balance and rejects evidence from a different planning snapshot @unattended', async ({
  page,
}) => {
  const [decal] = planningRows(1);
  const part = 'DECAL-DEFICIT';
  Object.assign(decal, {
    partno: part,
    parttype: 'Shop decals',
    onhand: -2,
    planning_eligible_on_hand: -2,
    onorder: 0,
    open_purchase_supply: 0,
    allocated_supply: 0,
    order_demand: 0,
    shelf_demand: 0,
    system_demand: 0,
    to_make: 2,
  });
  decal.purchase_sizing = {
    ...decal.purchase_sizing!,
    status: 'make_in_house',
    purchase_quantity: null,
    rounded_stock_quantity: null,
    review_reasons: [],
  };
  const demand = 'inventory-deficit:' + part;
  const evidence: Evidence = {
    demands: [
      {
        demand_id: demand,
        planning_demand_id: demand,
        part_number: part,
        quantity: 0,
        kind: 'inventory_deficit',
        need_by_date: null,
      },
    ],
    supply: [
      {
        supply_id: 'supply:area:' + part + ':STORES',
        part_number: part,
        kind: 'inventory_area',
        eligible: true,
        classification: 'AVAILABLE',
        quantity: -2,
        remaining_quantity: 0,
        reason_codes: [],
      },
    ],
    allocations: [],
    inventory_deficits: [
      {
        deficit_id: demand,
        part_number: part,
        demand_id: demand,
        planning_demand_id: demand,
        quantity: 2,
        kind: 'selected_demand',
      },
    ],
    shortages: [
      { shortage_id: 'shortage:' + demand, part_number: part, demand_id: demand, quantity: 2 },
    ],
  };
  const table = await openPlan(page, [decal]);
  const detail = planDetail(decal, evidence, 2);
  await supplyDetail(page, decal, detail);
  const why = table.getByRole('button', { name: 'Why this quantity for ' + part + '?' });
  await why.click();
  const dialog = page.getByRole('dialog', { name: 'Why this quantity?' });
  await expect(dialog).toContainText(/Inventory deficit/i);
  await expect(dialog).toContainText('Eligible stock started below zero');
  await expect(dialog).toContainText(/[−-]2/);
  await expect(dialog).toContainText('Make 2 EA');
  await page.keyboard.press('Escape');

  await supplyDetail(page, decal, { ...detail, snapshot_id: 'different-run' });
  await why.click();
  await expect(dialog.getByRole('alert')).toBeVisible();
  await expect(dialog).not.toContainText('STORES');
  await supplyDetail(page, decal, detail);
  await dialog.getByRole('button', { name: 'Retry' }).click();
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  await expect(dialog.getByRole('table', { name: 'Stock and purchase orders' })).toContainText(
    'STORES',
  );
  await page.keyboard.press('Escape');
  await expect(table.getByRole('rowheader', { name: part })).toBeVisible();
});

test('Purchasing explains an exact part with zero shortage without adding it to the printed shortage list @unattended', async ({
  page,
}) => {
  const [bought, decal] = planningRows(2);
  const part = '617894';
  Object.assign(decal, {
    partno: part,
    parttype: 'Shop decals',
    onhand: 135,
    planning_eligible_on_hand: 135,
    onorder: 0,
    open_purchase_supply: 0,
    allocated_supply: 135,
    order_demand: 88,
    shelf_demand: 47,
    system_demand: 135,
    to_make: 0,
    stock_targets: { minimum: 35, maximum: 70, replenishment_quantity: 0, shortage_to_minimum: 0 },
  });
  decal.purchase_sizing = {
    ...decal.purchase_sizing!,
    status: 'no_shortage',
    purchase_quantity: 0,
    rounded_stock_quantity: 0,
    review_reasons: [],
  };
  const table = await openPlan(page, [bought, decal]);
  await expect(table.getByRole('rowheader')).toHaveText([bought.partno]);
  const order = 'demand:005202:UTLN00019:1';
  const minimum = 'minimum-stock:' + part;
  const parent = 'inventory-deficit:UPPER-ASSY';
  const area = 'supply:area:' + part + ':STORES';
  const amounts = [
    {
      planning_demand_id: order,
      demand_id: order + '/A01:' + part,
      quantity: 88,
      need_by_date: '2026-10-12',
    },
    {
      planning_demand_id: minimum,
      demand_id: minimum,
      kind: 'minimum_stock',
      quantity: 35,
      need_by_date: '2026-10-08',
    },
    {
      planning_demand_id: parent,
      demand_id: parent + '/B01:' + part,
      kind: 'inventory_deficit',
      quantity: 12,
      need_by_date: null,
    },
  ];
  await supplyDetail(
    page,
    decal,
    planDetail(decal, {
      demands: amounts.map((d) => ({ ...d, part_number: part })),
      supply: [
        {
          supply_id: area,
          kind: 'inventory_area',
          quantity: 135,
          remaining_quantity: 0,
          eligible: true,
          classification: 'AVAILABLE',
          part_number: part,
          reason_codes: [],
        },
      ],
      allocations: amounts.map(({ demand_id, quantity }) => ({
        allocation_id: demand_id + ':' + area,
        supply_id: area,
        demand_id,
        quantity,
        part_number: part,
        kind: 'selected_demand',
      })),
      shortages: [],
      inventory_deficits: [],
    }),
  );

  const search = page.getByRole('search', { name: 'Find in Purchasing' });
  await search.getByRole('searchbox').fill(part);
  const exact = search.getByRole('button', { name: /Explain exact part/i });
  await expect(exact).toBeEnabled();
  await exact.click();
  const dialog = page.getByRole('dialog', { name: 'Why this quantity?' });
  await expect(dialog).toContainText(/No shortage/i);
  await expect(dialog.getByRole('heading', { name: /Order demand 88 EA/ })).toBeVisible();
  await expect(dialog.getByRole('heading', { name: /Shelf requirement 47 EA/ })).toBeVisible();
  const shelf = dialog.getByRole('table', { name: 'Shelf requirement' });
  await expect(
    shelf
      .getByRole('row', { name: /Shelf minimum for 617894/ })
      .getByRole('cell')
      .last(),
  ).toHaveText('35');
  await expect(
    shelf
      .getByRole('row', { name: /Stock deficit for UPPER-ASSY/ })
      .getByRole('cell')
      .last(),
  ).toHaveText('12');
  const lookup = await page.evaluate(() =>
    window.__inventoryRequests
      .filter((r) => r.params.path === '/inventory/query')
      .map((r) => JSON.parse(r.params.body))
      .filter((query) => query.include_purchase_sizing && query.column_filters?.partno),
  );
  expect(lookup).toHaveLength(1);
  expect(lookup[0].column_filters).toEqual({ partno: { type: 'set', values: [part] } });
  await dialog.getByRole('button', { name: 'Close quantity breakdown' }).click();
  await expect(table.getByRole('rowheader')).toHaveText([bought.partno]);
  await page.emulateMedia({ media: 'print' });
  await page.evaluate(() => window.dispatchEvent(new Event('beforeprint')));
  await expect(table.getByRole('rowheader')).toHaveText([bought.partno]);
});
