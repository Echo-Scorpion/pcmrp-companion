import { expect, test, type Page } from '@playwright/test';
import type { Evidence, InventoryRow } from '../../src/service/generated/types.gen';
import { openPlan, planningRows } from './purchasingMrpCases';
import { planDetail } from './purchasingQuantityDetailCases';
import { openServiceWorkflow } from './serviceNavigation';
import { catalog, loadCatalog } from './supplierTermsFixture';

export function coveredSeals(): InventoryRow {
  const [row] = planningRows(1);
  return {
    ...row,
    partno: 'SEAL',
    descript: 'Cylinder seal',
    onhand: 0,
    planning_eligible_on_hand: 0,
    onorder: 10,
    avail: 0,
    system_demand: 10,
    order_demand: 10,
    allocated_supply: 10,
    open_purchase_supply: 10,
    to_make: 0,
    replenishment_basis: {
      part_assy: 'P',
      sourcing: 'buy',
      first_order_need: null,
      has_undated_order: false,
    },
    delivery_risk: {
      allocated_purchase_supply: 10,
      after_need: 10,
      overdue: 0,
      unknown_date: 0,
      held: 0,
      first_demand: {
        demand_id: 'demand:101:FRAME:1/001:SEAL',
        planning_demand_id: 'demand:101:FRAME:1',
        kind: null,
        need_by_date: '2026-10-20',
      },
    },
    purchase_sizing: {
      ...row.purchase_sizing!,
      status: 'no_shortage',
      rounded_stock_quantity: 0,
      purchase_quantity: 0,
    },
  };
}

export function sealEvidence(): Evidence {
  const planning_demand_id = 'demand:101:FRAME:1';
  const demand_id = planning_demand_id + '/001:SEAL';
  const supply_id = 'pcmrp-po-line:100:1';
  const common = { part_number: 'SEAL', quantity: 10 };
  const need_by_date = '2026-10-20';
  const reasons = ['purchase_delivery_after_need'];
  return {
    demands: [{ ...common, demand_id, planning_demand_id, need_by_date }],
    supply: [
      {
        ...common,
        supply_id,
        kind: 'purchase_line',
        eligible: true,
        reason_codes: [],
        open_commitment: true,
        remaining_quantity: 0,
        available_date: '2026-10-23',
        timing_warnings: [{ planning_demand_id, need_by_date, reason_codes: reasons }],
      },
    ],
    allocations: [
      {
        ...common,
        allocation_id: 'A',
        demand_id,
        supply_id,
        timing_bucket: 'after_need',
        timing_reasons: reasons,
      },
    ],
    shortages: [],
    inventory_deficits: [],
  };
}

test('both boards show a late covered build without adding it to the shortage list @unattended', async ({
  page,
}) => {
  const sealed = coveredSeals();
  sealed.partno = 'Seal';
  const [, shortage] = planningRows(2);
  const regular = await openPlan(page, [shortage, sealed], undefined, true);
  await page.evaluate(
    (detail) => {
      window.__purchasingDetails = { SEAL: detail };
    },
    planDetail(sealed, sealEvidence()),
  );
  await expect(regular.getByRole('rowheader')).toHaveText([shortage.partno]);
  const review = page.getByRole('button', { name: 'Delivery risks (1)' });
  await expect(review).toBeVisible();
  const types = page.getByRole('group', { name: 'Part types' });
  await types.getByRole('button', { name: 'AERIAL', exact: true }).click();
  await expect(review).toHaveCount(0);
  await types.getByRole('button', { name: 'All part types' }).click();
  for (const board of ['MRP', 'Shortages'] as const) {
    if (board === 'Shortages') await openServiceWorkflow(page, board);
    await review.click();
    const risks = page.getByRole('dialog', { name: 'Delivery risks' });
    const seal = risks.getByRole('row', { name: /Seal/ });
    await expect(seal.getByRole('rowheader').locator('strong')).toHaveText('Seal');
    await expect(seal).toContainText('2026-10-20');
    await expect(seal).toContainText('SO 101 · FRAME → SEAL');
    await expect(seal).toContainText('10 EA after need');
    await expect(seal.getByRole('cell', { name: '0 EA', exact: true })).toBeVisible();
    await expect(risks.getByRole('checkbox')).toHaveCount(0);
    const why = seal.getByRole('button', { name: 'Why this quantity for Seal?' });
    await why.click();
    const detail = page.getByRole('dialog', { name: 'Why this quantity?' });
    await expect(detail.locator('header strong')).toHaveText('Seal');
    await expect(detail).toContainText('No shortage');
    await expect(detail).not.toContainText('MRP Date Lock');
    await expect(detail.locator('.mrp-quantity-recommendation')).toContainText(
      'Check delivery · 10 EA after need',
    );
    await expect(detail).not.toContainText('Buy 1 PACK');
    const allocation = detail
      .getByRole('table', { name: 'Delivery by demand' })
      .getByRole('row', { name: /PO 100/ });
    await expect(allocation).toContainText('SO 101');
    await expect(allocation).toContainText('FRAME → SEAL');
    await expect(allocation).toContainText('2026-10-20');
    await expect(allocation).toContainText('2026-10-23');
    await expect(allocation).toContainText('After need');
    await expect(allocation).toContainText('10 EA');
    await page.keyboard.press('Escape');
    await expect(why).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(review).toBeFocused();
  }
  const table = page.getByRole('table', { name: 'Production shortages' });
  await expect(table.getByRole('rowheader')).toHaveText([shortage.partno]);
  await page.emulateMedia({ media: 'print' });
  await page.evaluate(() => window.dispatchEvent(new Event('beforeprint')));
  await expect(table.getByRole('rowheader')).toHaveText([shortage.partno]);
  await expect(review).toBeHidden();
});

export async function dateLockExample(page: Page) {
  const row = coveredSeals();
  Object.assign(row, { onorder: 13, open_purchase_supply: 13, avail: 3 });
  Object.assign(row.delivery_risk!, { unknown_date: 4, after_need: 4, mrp_date_locked: true });
  const evidence = sealEvidence();
  const [first] = evidence.demands;
  first.quantity = 4;
  const next = 'demand:102:SEAL:1';
  const last = 'demand:103:SEAL:1';
  evidence.demands.push(
    {
      part_number: 'SEAL',
      planning_demand_id: next,
      demand_id: next,
      need_by_date: '2026-10-21',
      quantity: 4,
    },
    {
      part_number: 'SEAL',
      planning_demand_id: last,
      demand_id: last,
      need_by_date: '2026-10-23',
      quantity: 2,
    },
  );
  const missing = ['purchase_delivery_date_missing'];
  const late = ['purchase_delivery_after_need'];
  const [original] = evidence.supply;
  const locked = 'pcmrp-po-line:000202:004';
  const firstWarning = {
    planning_demand_id: first.planning_demand_id,
    need_by_date: first.need_by_date,
  };
  evidence.supply.push({
    ...original,
    supply_id: locked,
    status: 'PARTIAL',
    quantity: 6,
    mrp_date_locked: true,
    timing_warnings: [
      { ...firstWarning, reason_codes: late },
      { planning_demand_id: next, need_by_date: '2026-10-21', reason_codes: late },
    ],
  });
  // This locked balance mentions the same need but was never applied to it.
  evidence.supply.push({
    ...original,
    supply_id: 'pcmrp-po-line:000202:005',
    quantity: 3,
    remaining_quantity: 3,
    mrp_date_locked: true,
    available_date: '2026-10-26',
    timing_warnings: [{ ...firstWarning, reason_codes: late }],
  });
  Object.assign(original, {
    quantity: 4,
    available_date: null,
    timing_warnings: [{ ...firstWarning, reason_codes: missing }],
  });
  const [receipt] = evidence.allocations;
  Object.assign(receipt, { quantity: 4, timing_bucket: 'unknown_date', timing_reasons: missing });
  const applied = { part_number: 'SEAL', supply_id: locked };
  evidence.allocations.push(
    {
      ...applied,
      allocation_id: 'B',
      demand_id: next,
      quantity: 4,
      timing_bucket: 'after_need',
      timing_reasons: late,
    },
    {
      ...applied,
      allocation_id: 'C',
      demand_id: last,
      quantity: 2,
      timing_bucket: 'by_need',
      timing_reasons: [],
    },
  );
  await openPlan(page, [row]);
  await page.evaluate(
    (detail) => {
      window.__purchasingDetails = { SEAL: detail };
    },
    { ...planDetail(row, evidence), allocated_purchase_supply: 10, effective_available: 3 },
  );
}

test('MRP Date Lock follows the allocated PO line and order on both boards @unattended', async ({
  page,
}) => {
  await dateLockExample(page);
  const review = page.getByRole('button', { name: 'Delivery risks (1)' });
  for (const board of ['MRP', 'Shortages']) {
    if (board === 'Shortages') await openServiceWorkflow(page, 'Shortages');
    await expect(review).toBeEnabled();
    await review.press('Enter');
    const risks = page.getByRole('dialog', { name: 'Delivery risks' });
    await expect(risks.getByRole('rowheader')).toContainText('Check MRP Date Lock');
    if (process.env.COMPANION_PO_SCREENSHOTS === '1' && board === 'MRP')
      await page.screenshot({ path: test.info().outputPath('date-lock-review.png') });
    await expect(risks.getByRole('cell', { name: /SO 101/ })).not.toContainText('Date Lock');
    const why = risks.getByRole('button', { name: 'Why this quantity for SEAL?' });
    await why.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Why this quantity?' });
    await expect(dialog).toContainText('No shortage');
    await expect(dialog).toContainText('Companion counts the open quantity.');
    const dates = dialog.getByRole('table', { name: 'Delivery by demand' });
    await expect(dates).not.toContainText('line 005');
    await expect(dates.getByText(/Ask the supplier/)).toHaveCount(1);
    const other = dates.getByRole('row', { name: /SO 101/ });
    await expect(other).toContainText('PO date unknown');
    await expect(other).not.toContainText('MRP Date Lock');
    const earlier = dates.getByRole('row', { name: /SO 102/ });
    await expect(earlier).toContainText('PO 000202 · line 004');
    await expect(earlier).toContainText('MRP Date Lock');
    await expect(earlier).toContainText('Ask the supplier about earlier delivery');
    await expect(earlier).toContainText('4 EA');
    const onTime = dates.getByRole('row', { name: /SO 103/ });
    await expect(onTime).toContainText('Due by need');
    await expect(onTime).not.toContainText('Ask the supplier');
    const stock = dialog.getByRole('table', { name: 'Stock and purchase orders' });
    await expect(stock.getByRole('row', { name: /PO 000202 · line 005/ })).toContainText(
      'MRP Date Lock',
    );
    const line = stock.getByRole('row', { name: /PO 000202 · line 004/ });
    await expect(line).toContainText('MRP Date Lock');
    await expect(line).toContainText('Eligible');
    await expect(line).not.toContainText('On hold');
    if (process.env.COMPANION_PO_SCREENSHOTS === '1' && board === 'MRP') {
      await earlier.scrollIntoViewIfNeeded();
      await page.screenshot({ path: test.info().outputPath('date-lock-allocations.png') });
      await line.scrollIntoViewIfNeeded();
      await page.screenshot({ path: test.info().outputPath('date-lock-stock.png') });
    }
    await page.keyboard.press('Escape');
    await expect(why).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(review).toBeFocused();
  }
});

test('MRP Date Lock keeps the buy quantity in a narrow undated PO review @unattended', async ({
  page,
}) => {
  const row = coveredSeals();
  Object.assign(row, { onorder: 5, open_purchase_supply: 5, allocated_supply: 5, to_make: 5 });
  row.replenishment_basis!.first_order_need = '2026-10-20';
  Object.assign(row.delivery_risk!, {
    allocated_purchase_supply: 5,
    after_need: 0,
    unknown_date: 5,
    mrp_date_locked: true,
  });
  Object.assign(row.purchase_sizing!, {
    status: 'sized',
    purchase_quantity: 1,
    rounded_stock_quantity: 10,
  });
  const evidence = sealEvidence();
  const { planning_demand_id, demand_id, part_number, need_by_date } = evidence.demands[0];
  const reasons = ['purchase_delivery_date_missing'];
  Object.assign(evidence.supply[0], {
    quantity: 5,
    available_date: null,
    mrp_date_locked: true,
    timing_warnings: [{ planning_demand_id, need_by_date, reason_codes: reasons }],
  });
  Object.assign(evidence.allocations[0], {
    quantity: 5,
    timing_bucket: 'unknown_date',
    timing_reasons: reasons,
  });
  evidence.shortages.push({ part_number, demand_id, shortage_id: 'gap', quantity: 5 });
  const table = await openPlan(page, [row]);
  await page.evaluate(
    (detail) => {
      window.__purchasingDetails = { SEAL: detail };
    },
    planDetail(row, evidence),
  );
  await expect(table).toContainText('Buy 1 PACK');
  await expect(table.getByRole('cell', { name: /Check MRP Date Lock/ })).toContainText('No date');
  const why = table.getByRole('button', { name: /Why this quantity for SEAL/ });
  await why.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Why this quantity?' });
  await expect(dialog).toContainText('Buy 1 PACK');
  await page.setViewportSize({ width: 390, height: 720 });
  const dates = dialog.getByRole('table', { name: 'Delivery by demand' });
  const allocation = dates.getByRole('row', { name: /PO 100 · line 1/ });
  await expect(allocation).toContainText('MRP Date Lock');
  await expect(allocation).toContainText('PO date unknown');
  await expect(allocation).toContainText('Confirm the delivery date with the supplier.');
  await expect(allocation).not.toContainText('After need');
  await expect(allocation).toContainText('5 EA');
  await expect(dialog).not.toContainText('on hold');
  expect(
    await dates.evaluate((table) => table.scrollWidth <= table.parentElement!.clientWidth),
  ).toBe(true);
  expect(
    await dialog.evaluate((panel) => {
      const header = panel.querySelector('header')!;
      const term = panel.querySelector('.mrp-quantity-balances [data-operation]')!;
      const title = header.getBoundingClientRect();
      const before = term.getBoundingClientRect();
      panel.scrollTop += before.top + before.height / 2 - (title.top + title.height / 2);
      const { x, y, width, height } = term.getBoundingClientRect();
      return header.contains(document.elementFromPoint(x + width / 2, y + height / 2));
    }),
  ).toBe(true);
  await allocation.scrollIntoViewIfNeeded();
  if (process.env.COMPANION_PO_SCREENSHOTS === '1') {
    await page.screenshot({ path: test.info().outputPath('date-lock-narrow.png') });
  }
  await page.keyboard.press('Escape');
  await expect(why).toBeFocused();
});

test('exact lookup finds a covered mixed-case part outside both lists and skips near matches @unattended', async ({
  page,
}) => {
  const [kit, described] = planningRows(2);
  kit.partno = '00ABC-KIT';
  described.partno = 'ABC';
  described.descript = 'For 00ABC';
  const covered = coveredSeals();
  covered.partno = '00Abc';
  delete covered.delivery_risk;
  const evidence = sealEvidence();
  const demand_id = 'demand:101:FRAME:1/001:00ABC';
  Object.assign(evidence.demands[0], { part_number: '00ABC', demand_id });
  Object.assign(evidence.supply[0], {
    part_number: '00ABC',
    available_date: '2026-10-20',
    timing_warnings: [],
  });
  Object.assign(evidence.allocations[0], {
    part_number: '00ABC',
    demand_id,
    timing_bucket: 'by_need',
    timing_reasons: [],
  });
  const table = await openPlan(page, [kit, described, covered]);
  await page.evaluate(
    (detail) => {
      window.__purchasingDetails = { '00ABC': detail };
    },
    planDetail(covered, evidence),
  );
  await expect(table.getByRole('rowheader')).toHaveText(['00ABC-KIT', 'ABC']);
  const search = page.getByRole('search', { name: 'Find in Purchasing' });
  await search.getByRole('searchbox').fill('00abc');
  await search.getByRole('button', { name: /Explain exact part/i }).click();
  const dialog = page.getByRole('dialog', { name: 'Why this quantity?' });
  await expect(dialog.locator('header strong')).toHaveText('00Abc');
  await expect(dialog).toContainText('FRAME → 00ABC');
  await expect(dialog).toContainText('No shortage');
  await page.keyboard.press('Escape');
  await search.getByRole('searchbox').fill('0abc');
  await search.getByRole('button', { name: /Explain exact part/i }).click();
  await expect(dialog).toContainText('No inventory part matches 0ABC.');
  await expect(dialog).not.toContainText('No shortage');
});

test('a covered build never shows a safe receipt on incomplete or contradictory evidence @unattended', async ({
  page,
}) => {
  const row = coveredSeals();
  await openPlan(page, [row]);
  await page.getByRole('button', { name: 'Delivery risks (1)' }).click();
  const why = page.getByRole('button', { name: 'Why this quantity for SEAL?' });
  const dialog = page.getByRole('dialog', { name: 'Why this quantity?' });
  const changedDate = sealEvidence();
  Object.assign(changedDate.supply[0], { available_date: '2026-10-20', timing_warnings: [] });
  Object.assign(changedDate.allocations[0], { timing_reasons: [], timing_bucket: 'by_need' });
  const changedOccurrence = sealEvidence();
  changedOccurrence.demands[0].demand_id = 'demand:101:FRAME:1/002:SEAL';
  changedOccurrence.allocations[0].demand_id = changedOccurrence.demands[0].demand_id;
  const changedDemand = sealEvidence();
  changedDemand.demands[0].quantity = 2;
  const foreign = sealEvidence();
  foreign.supply[0].part_number = 'SEAL-2';
  const broken = [
    { supply_id: 'missing' },
    { demand_id: 'missing' },
    { timing_reasons: undefined },
    { timing_reasons: [], timing_bucket: 'by_need' },
    { quantity: 9 },
  ].map((change) => {
    const evidence = sealEvidence();
    Object.assign(evidence.allocations[0], change);
    return evidence;
  });
  for (const evidence of [...broken, changedDate, changedOccurrence, changedDemand, foreign]) {
    await page.evaluate(
      (detail) => {
        window.__purchasingDetails = { SEAL: detail };
      },
      planDetail(row, evidence),
    );
    await why.click();
    await expect(dialog.getByRole('alert')).toContainText('Timing unverified');
    await expect(dialog).not.toContainText('Due by need');
    await expect(dialog).not.toContainText('No shortage');
    await page.keyboard.press('Escape');
    await expect(why).toBeFocused();
  }
});

for (const late of [false, true]) {
  test(`a two-unit order with a three-unit deficit explains five ${late ? 'late' : 'short'} @unattended`, async ({
    page,
  }) => {
    const row = coveredSeals();
    const evidence = sealEvidence();
    const demand_id = 'demand:101:SEAL:1';
    const root = { demand_id, planning_demand_id: demand_id };
    Object.assign(row, {
      onhand: -3,
      planning_eligible_on_hand: -3,
      system_demand: 2,
      order_demand: 2,
      to_make: late ? 0 : 5,
      open_purchase_supply: late ? 5 : 0,
      allocated_supply: late ? 5 : 0,
      onorder: late ? 5 : 0,
      avail: late ? 2 : -3,
    });
    Object.assign(evidence.demands[0], root, { quantity: 2 });
    evidence.inventory_deficits = [
      {
        ...root,
        part_number: 'SEAL',
        quantity: 3,
        required_quantity: 5,
        deficit_id: 'inventory-deficit:SEAL',
      },
    ];
    if (late) {
      const risk = row.delivery_risk!;
      risk.allocated_purchase_supply = 5;
      risk.after_need = 5;
      Object.assign(risk.first_demand!, root, { inventory_deficit: 3, required_quantity: 5 });
      Object.assign(evidence.allocations[0], { demand_id, quantity: 5 });
      Object.assign(evidence.supply[0], {
        quantity: 5,
        timing_warnings: [
          {
            planning_demand_id: demand_id,
            need_by_date: '2026-10-20',
            reason_codes: ['purchase_delivery_after_need'],
          },
        ],
      });
    } else {
      row.delivery_risk = null;
      row.replenishment_basis!.first_order_need = '2026-10-20';
      Object.assign(row.purchase_sizing!, {
        status: 'sized',
        rounded_stock_quantity: 10,
        purchase_quantity: 1,
      });
      evidence.allocations = [];
      evidence.supply = [];
      evidence.shortages = [{ demand_id, shortage_id: 'short', part_number: 'SEAL', quantity: 5 }];
    }
    evidence.supply.push({
      supply_id: 'supply:area:SEAL:STORES',
      kind: 'inventory_area',
      part_number: 'SEAL',
      quantity: -3,
      eligible: true,
    });
    await openPlan(page, [row]);
    await page.evaluate(
      (detail) => {
        window.__purchasingDetails = { SEAL: detail };
      },
      planDetail(row, evidence, 3),
    );
    if (late) {
      await page.getByRole('button', { name: 'Delivery risks (1)' }).click();
      const review = page.getByRole('dialog', { name: 'Delivery risks' });
      await expect(review).toContainText('5 EA after need');
      await expect(review).toContainText('Inventory deficit 3 EA');
      await expect(review).toContainText('Combined requirement 5 EA');
    }
    await page.getByRole('button', { name: /Why this quantity for SEAL/ }).click();
    const dialog = page.getByRole('dialog', { name: 'Why this quantity?' });
    const order = dialog.getByRole('table', { name: 'Order demand' });
    await expect(order.getByRole('cell').last()).toHaveText('2');
    await expect(order).toContainText('Inventory deficit 3 EA');
    await expect(order).toContainText('Combined requirement 5 EA');
    if (late) {
      await expect(dialog).toContainText('No shortage');
      await expect(dialog.locator('.mrp-quantity-recommendation')).toContainText(
        'Check delivery · 5 EA after need',
      );
      await expect(dialog).not.toContainText('Buy 1 PACK');
      await expect(dialog.getByRole('table', { name: 'Delivery by demand' })).toContainText(
        'Combined requirement 5 EA',
      );
    } else {
      await expect(order).toContainText('Short 5 EA');
      await expect(dialog).toContainText('Buy 1 PACK');
    }
  });
}

test('a held balance explains review while supplier leads stay separate from the order need @unattended', async ({
  page,
}) => {
  const row = coveredSeals();
  row.allocated_supply = 0;
  row.to_make = 10;
  row.purchase_sizing = {
    ...row.purchase_sizing!,
    status: 'review_supply',
    rounded_stock_quantity: null,
    purchase_quantity: null,
    review_reasons: ['purchase_supply_hold'],
  };
  row.replenishment_basis!.first_order_need = '2026-10-20';
  row.delivery_risk = {
    allocated_purchase_supply: 0,
    after_need: 0,
    overdue: 0,
    unknown_date: 0,
    held: 10,
    first_demand: null,
  };
  const table = await openPlan(page, [row], undefined, true);
  const evidence = sealEvidence();
  const [{ demand_id, part_number, quantity }] = evidence.allocations;
  evidence.allocations = [];
  evidence.shortages = [{ demand_id, part_number, quantity, shortage_id: 'short' }];
  Object.assign(evidence.supply[0], {
    remaining_quantity: 10,
    eligible: false,
    reason_codes: ['purchase_supply_hold'],
  });
  await page.evaluate(
    (detail) => {
      window.__purchasingDetails = { SEAL: detail };
    },
    { ...planDetail(row, evidence), allocated_purchase_supply: 0 },
  );
  await loadCatalog(page, catalog('SEAL'));
  await expect(table).toContainText('Review open PO');
  await expect(table).toContainText('2026-10-20');
  await page.getByRole('button', { name: 'Delivery risks (1)' }).click();
  const held = page.getByRole('dialog', { name: 'Delivery risks' });
  await expect(held).toContainText('Need 2026-10-20');
  await expect(held).toContainText('Held supply excluded');
  await expect(held).not.toContainText('10 EA after need');
  await page.keyboard.press('Escape');
  await table.getByRole('button', { name: /Why this quantity for SEAL/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Why this quantity?' });
  await expect(dialog).toContainText('10 EA on hold, excluded from supply applied.');
  await expect(dialog).not.toContainText('MRP Date Lock');
  await expect(dialog).toContainText('Short 10 EA');
  await expect(dialog).toContainText('1 day · pc/MRP');
  await expect(dialog).toContainText('2026-10-20');
  await expect(dialog.getByRole('table', { name: 'Delivery by demand' })).toHaveCount(0);
  await dialog.getByText('Supplier lead times', { exact: true }).click();
  const leads = dialog.getByRole('table', { name: 'Supplier lead times' });
  await expect(leads.getByRole('row', { name: /First Supply/ })).toContainText('8 days');
  await expect(leads.getByRole('row', { name: /Second Supply/ })).toContainText('Unknown');
  await expect(dialog).not.toContainText('Buy 1 PACK');
});

test('a covered-only plan distinguishes overdue receipts from unknown dates @unattended', async ({
  page,
}) => {
  const unknown = coveredSeals();
  unknown.delivery_risk = {
    mrp_date_locked: true,
    allocated_purchase_supply: 10,
    after_need: 0,
    overdue: 0,
    unknown_date: 10,
    held: 0,
    first_demand: {
      demand_id: 'demand:101:FRAME:1/001:SEAL',
      planning_demand_id: 'demand:101:FRAME:1',
      kind: null,
      need_by_date: null,
    },
  };
  const overdue = {
    ...coveredSeals(),
    partno: 'GASKET',
    descript: 'Cylinder gasket',
    delivery_risk: {
      allocated_purchase_supply: 10,
      after_need: 0,
      overdue: 10,
      unknown_date: 0,
      held: 0,
      first_demand: {
        demand_id: 'demand:102:FRAME:1/001:GASKET',
        planning_demand_id: 'demand:102:FRAME:1',
        kind: null,
        need_by_date: '2026-10-20',
      },
    },
  };
  const reserve: InventoryRow = {
    ...coveredSeals(),
    partno: 'SPACER',
    descript: 'Spacer',
    order_demand: 0,
    shelf_demand: 10,
    stock_targets: { minimum: 10, maximum: 12, shortage_to_minimum: 0, replenishment_quantity: 0 },
    delivery_risk: {
      allocated_purchase_supply: 10,
      after_need: 10,
      overdue: 0,
      unknown_date: 0,
      held: 0,
      first_demand: {
        demand_id: 'minimum-stock:SPACER',
        planning_demand_id: 'minimum-stock:SPACER',
        kind: 'minimum_stock',
        need_by_date: '2026-10-08',
      },
    },
  };
  const table = await openPlan(page, [unknown, overdue, reserve]);
  await expect(table).toHaveAttribute('aria-rowcount', '1');
  await expect(page.getByText(/Quantities are covered/)).toBeVisible();
  const evidence = sealEvidence();
  evidence.demands[0].need_by_date = null;
  evidence.supply[0].available_date = null;
  evidence.supply[0].mrp_date_locked = true;
  const reasons = ['purchase_delivery_date_missing', 'demand_need_date_missing'];
  evidence.allocations[0].timing_reasons = reasons;
  evidence.allocations[0].timing_bucket = 'unknown_date';
  evidence.supply[0].timing_warnings = [
    {
      planning_demand_id: evidence.demands[0].planning_demand_id,
      need_by_date: null,
      reason_codes: reasons,
    },
  ];
  await page.evaluate(
    (detail) => {
      window.__purchasingDetails = { SEAL: detail };
    },
    planDetail(unknown, evidence),
  );
  await page.getByRole('button', { name: 'Delivery risks (3)' }).click();
  const risks = page.getByRole('dialog', { name: 'Delivery risks' });
  const rows = risks.getByRole('rowheader');
  await expect(rows.first()).toContainText('SPACER');
  await expect(risks).toContainText('Shelf minimum for SPACER');
  await expect(rows.nth(1)).toContainText('GASKET');
  await expect(risks).toContainText('10 EA overdue');
  await risks.getByRole('searchbox').fill('seal');
  await expect(rows).toHaveCount(1);
  await expect(risks).toContainText('10 EA date unknown');
  await risks.getByRole('button', { name: 'Why this quantity for SEAL?' }).click();
  const dates = page.getByRole('table', { name: 'Delivery by demand' });
  await expect(dates).toContainText('PO date unknown');
  await expect(dates).toContainText('Need date unknown');
  await expect(dates).toContainText(
    'Check the order need date and confirm delivery with the supplier.',
  );
  await expect(dates).not.toContainText('Due by need');
  await expect(dates).not.toContainText('2026-10-08');
});
