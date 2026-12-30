import { expect, test, type Page } from '@playwright/test';
import type { ExcelWorkbook } from '../../src/service/excelWorkbook';
import { openPlan, planningRows, renderedPages } from './purchasingMrpCases';
import { catalog, loadCatalog } from './supplierTermsFixture';
import { coveredSeals, sealEvidence } from './purchasingDeliveryCases';
import { planDetail } from './purchasingQuantityDetailCases';
import { demoQuote, mockPurchaseOrders } from './purchaseOrderCases';
import { mockQuoteService } from './supplierQuoteCases';
import { openServiceWorkflow } from './serviceNavigation';
import { activityPage } from '../fixtures/receiverEvidence';
import type { SupplyPreview, SupplyProposal } from '../../src/service/supplyPreview';
import type { PartFacts, Pending, ReviewCommand, ReviewPage } from '../../src/service/planReview';

declare global {
  interface Window {
    __planningReview?: (
      path: string,
      body: string,
      command: string,
    ) => Promise<Record<string, unknown>>;
  }
}

function coverage(proposal?: SupplyProposal): SupplyPreview {
  const open = Number(proposal?.open_quantity ?? 10);
  const moved = Number(proposal?.move_quantity ?? 0);
  const current = {
    applied: 10,
    moved: 0,
    short: 0,
    after_need: 10,
    overdue: 0,
    unknown_date: 0,
    line_warnings: ['purchase_delivery_after_need'],
  };
  return {
    snapshot_id: 'fixture',
    as_of_date: '2026-10-08',
    state: 'ready',
    part_number: 'SEAL',
    stock_unit: 'EA',
    supply_id: 'pcmrp-po-line:100:1',
    available_date: '2026-10-23',
    reasons: [],
    peg_demand_id: null,
    total: 1,
    current: { open_quantity: 10, unallocated: 0, short: 0 },
    proposed: proposal ? { open_quantity: open, unallocated: 0, short: 10 - open } : null,
    needs: [
      {
        demand_id: 'demand:101:FRAME:1/001:SEAL',
        planning_demand_id: 'demand:101:FRAME:1',
        sales_order: '101',
        root_part_number: 'FRAME',
        kind: null,
        quantity: 10,
        inventory_deficit: 0,
        need_by_date: '2026-10-20',
        current,
        proposed: proposal
          ? {
              ...current,
              applied: open,
              moved,
              short: 10 - open,
              after_need: open - moved,
              line_warnings: moved === open ? [] : current.line_warnings,
            }
          : null,
      },
    ],
  };
}

test('Buyers can preview a date or quantity from a covered build without placing another order @unattended', async ({
  page,
}) => {
  const calls: { part_number: string; supply_id: string; proposal?: SupplyProposal }[] = [];
  await page.exposeFunction('__planningReview', (_path: string, body: string, command: string) => {
    expect(command).toBe('');
    const query = JSON.parse(body);
    calls.push(query);
    return { result: coverage(query.proposal) };
  });
  const row = coveredSeals();
  await openPlan(page, [row], undefined, true);
  await page.evaluate(
    (result) => {
      window.__purchasingDetails = { SEAL: result };
    },
    planDetail(row, sealEvidence()),
  );
  await page.getByRole('button', { name: 'Delivery risks (1)' }).click();
  await page.getByRole('button', { name: 'Why this quantity for SEAL?' }).click();
  const trace = page.getByRole('button', {
    name: 'Builds and proposed changes for PO 100 · line 1',
  });
  await trace.press('Enter');
  const preview = page.getByRole('dialog', { name: /Build coverage/ });
  await expect(preview).toContainText('10 EA late');
  await expect(preview).toContainText('SO 101 · FRAME');
  await page.setViewportSize({ width: 405, height: 732 });
  await preview.getByRole('button', { name: 'Use 10 EA by 2026-10-20' }).click();
  await preview.getByLabel('Move quantity').fill('4');
  await preview.getByRole('button', { name: 'Preview change' }).press('Enter');
  await expect(preview).toContainText('6 EA late');
  await expect(preview).toContainText('4 EA on the new date');
  expect(calls[1]).toEqual({
    part_number: 'SEAL',
    supply_id: 'pcmrp-po-line:100:1',
    proposal: {
      snapshot_id: 'fixture',
      open_quantity: '10',
      move_quantity: '4',
      move_date: '2026-10-20',
    },
  });
  expect(await preview.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
  await preview.getByLabel('New open quantity').fill('3');
  await expect(preview.getByRole('button', { name: 'Preview change' })).toBeDisabled();
  await expect(preview).not.toContainText('6 EA late');
  await page.keyboard.press('Escape');
  await expect(trace).toBeFocused();
  await expect(page.getByRole('dialog', { name: 'Why this quantity?' })).toContainText(
    'No shortage',
  );
  expect(calls).toHaveLength(2);
});

test(
  'Buyer report traces an exact PO line and refuses cross-snapshot allocation @unattended',
  { annotation: { type: 'purchasing-enabled' } },
  async ({ page }) => {
    const report = Object.assign(activityPage(2), {
      planning_snapshot: 'fixture',
      planning_day: '2026-10-08',
    });
    Object.assign(report.items[0], {
      part_number: 'SEAL',
      po_number: '100',
      item_number: '1',
      status: 'partial',
      stock_open: '10',
      stock_unit: 'EA',
      due_date: '2026-10-23',
    });
    Object.assign(report.items[1], { status: 'excluded', stock_open: null });
    await mockPurchaseOrders(page, { report: () => report });
    let stale = false;
    await page.exposeFunction('__planningReview', (_path: string, body: string) => {
      expect(JSON.parse(body)).toEqual({ part_number: 'SEAL', supply_id: 'pcmrp-po-line:100:1' });
      return {
        result: coverage(),
        role: 'Operator',
        generation_id: (stale ? '2' : '1').repeat(64),
        freshness: { last_load: '2026-12-09T13:00:00Z', is_stale: false, offline: false },
      };
    });
    await page.goto('/');
    await openServiceWorkflow(page, 'Purchase orders');
    await page.getByRole('button', { name: 'Buyer report', exact: true }).click();
    const grid = page.getByRole('table', { name: 'pc/MRP purchase activity' });
    await expect(grid).toContainText('No allocation · Part absent from inventory.');
    const builds = grid.getByRole('button', { name: /Builds and proposed changes for PO 100/ });
    await builds.click();
    const preview = page.getByRole('dialog', { name: /Build coverage/ });
    await expect(preview).toContainText('10 EA from this PO');
    await page.keyboard.press('Escape');
    stale = true;
    await builds.click();
    await expect(preview.getByRole('alert')).toContainText('The plan changed');
    await expect(preview).not.toContainText('SO 101');
  },
);

export async function splitArrivalExample(page: Page) {
  const report = Object.assign(activityPage(1), {
    planning_snapshot: 'fixture',
    planning_day: '2026-10-08',
    partial_count: 1,
    undated_count: 0,
  });
  const portions = ['2026-10-23', '2026-10-25'].map((day, i) => ({
    day,
    stock_quantity: i ? '4' : '6',
    supply_id: 'pcmrp-po-line:100:1:arrival:' + day,
  }));
  Object.assign(report.items[0], {
    part_number: 'SEAL',
    po_number: '100',
    item_number: '1',
    status: 'partial',
    order_date: '2026-10-01',
    last_receipt: '2026-10-07',
    ordered: '12',
    received: '2',
    unit: 'EA',
    stock_open: '10',
    stock_unit: 'EA',
    due_date: '2026-11-03',
    planning_arrivals: portions,
  });
  await mockPurchaseOrders(page, { report: () => report });
  await page.exposeFunction('__planningReview', (_path: string, raw: string, key: string) => {
    expect(key).toBe('');
    const { supply_id, proposal } = JSON.parse(raw);
    const portion = portions.find((item) => item.supply_id === supply_id)!;
    const result = coverage();
    result.supply_id = portion.supply_id;
    result.available_date = portion.day;
    result.mrp_date_locked = true;
    const applied = Number(portion.stock_quantity);
    result.current = { open_quantity: applied, unallocated: 0, short: 0 };
    const need = result.needs[0];
    need.current.applied = applied;
    if (proposal) {
      expect(proposal).toEqual({
        snapshot_id: 'fixture',
        move_quantity: '6',
        open_quantity: '6',
        move_date: '2026-10-20',
      });
      result.proposed = { ...result.current };
      need.proposed = {
        ...need.current,
        moved: applied,
        after_need: 10 - applied,
        line_warnings: [],
      };
    }
    return {
      result,
      role: 'Operator',
      generation_id: '1'.repeat(64),
      freshness: { last_load: '2026-12-09T13:00:00Z', is_stale: false, offline: false },
    };
  });
}

test(
  'Buyer report previews one accepted arrival and keeps the other portion late @unattended',
  { annotation: { type: 'purchasing-enabled' } },
  async ({ page }) => {
    await splitArrivalExample(page);
    await page.goto('/');
    await openServiceWorkflow(page, 'Purchase orders');
    await page.getByRole('button', { name: 'Buyer report', exact: true }).click();
    const grid = page.getByRole('table', { name: 'pc/MRP purchase activity' });
    const builds = grid.getByRole('button', { name: /Builds and proposed changes for PO 100/ });
    await expect(builds).toHaveCount(2);
    await expect(builds.first()).toContainText('2026-10-23 · 6 EA');
    await builds.first().press('Enter');
    const preview = page.getByRole('dialog', { name: /Build coverage/ });
    await expect(preview).toContainText('MRP Date Lock');
    await expect(preview).toContainText('6 EA from this PO');
    await preview.getByRole('button', { name: 'Use 6 EA by 2026-10-20' }).click();
    await preview.getByRole('button', { name: 'Preview change' }).press('Enter');
    await expect(preview).toContainText('4 EA late');
    await page.keyboard.press('Escape');
    await builds.last().press('Enter');
    await expect(preview).toContainText('4 EA from this PO');
    await expect(preview).toContainText('2026-10-25');
  },
);

export async function openPriorityExample(page: Page) {
  const [row] = planningRows(1);
  const [later] = planningRows(1, 'AUX');
  later.descript = 'Clamp ring';
  row.lead_days = 10;
  row.ltime = 10;
  row.replenishment_basis = {
    part_assy: 'P',
    sourcing: 'buy',
    first_order_need: '2026-12-28',
    has_undated_order: false,
  };
  later.replenishment_basis = { ...row.replenishment_basis, first_order_need: '2027-01-05' };
  const part_number = row.partno;
  const stamp = {
    generation_id: 'a'.repeat(64),
    policy_revision: '1',
    policy_version: 'fixture',
    snapshot_id: 'fixture',
    as_of_date: '2026-10-08',
  };
  const facts: PartFacts = {
    part_number,
    stock_unit: 'EA',
    sourcing: 'buy',
    orders: 12,
    shelf: 0,
    deficit: 0,
    eligible_stock: 2,
    open_purchases: 3,
    applied_stock: 2,
    applied_purchases: 3,
    gap: 7,
    after_need: 0,
    unknown_date: 0,
    overdue: 0,
    held: 0,
    first_order_need: row.replenishment_basis.first_order_need,
    first_open_receipt: null,
    demand_signature: 'e'.repeat(64),
    supply_signature: 'f'.repeat(64),
  };
  const link = {
    key: 'b'.repeat(64),
    demand_id: 'demand:A:' + part_number + ':1',
    planning_demand_id: 'demand:A:' + part_number + ':1',
    quantity: 7,
    need_by_date: facts.first_order_need,
    available_date: null,
    kind: null,
    supply_id: null,
    reason: 'shortage' as const,
  };
  let reviewed: ReviewPage['reviewed'] = null;
  let follow: Pending | null = null;
  let refreshed = false;
  const commands: ReviewCommand[] = [];
  await page.exposeFunction('__planningReview', (path: string, raw: string, id: string) => {
    const body = JSON.parse(raw);
    const activeStamp = refreshed ? { ...stamp, generation_id: 'c'.repeat(64) } : stamp;
    if (path === '/inventory/plan-action') {
      expect(id).toMatch(/^[0-9a-f-]{36}$/);
      expect(body.stamp).toEqual(activeStamp);
      commands.push(body);
      if (body.action === 'review')
        reviewed = { stamp, revision: '1', saved_at: '2026-10-08T12:12:00Z' };
      if (body.action === 'assign')
        follow = {
          revision: '2',
          state: 'changed',
          details: { ...body.handoff, stamp, link, gap: 7, stock_unit: 'EA' },
        };
      if (body.action === 'resolve') follow = null;
      return { revision: String(commands.length) };
    }
    const after = refreshed;
    if (body.part_number) expect(body.part_number).toBe(part_number);
    const current = after
      ? { ...facts, gap: 3.5, orders: 8.5, demand_signature: 'd'.repeat(64) }
      : facts;
    const result: ReviewPage = {
      stamp: activeStamp,
      reviewed,
      total: 2,
      complete: true,
      index: [
        {
          part_number,
          unit: 'EA',
          prior_unit: 'EA',
          previous_gap: reviewed ? 7 : null,
          previous_risk: reviewed ? 0 : null,
          gap: current.gap,
          risk: 0,
          changed: after,
          pending: follow ? 1 : 0,
          next_check: follow?.details.next_check ?? null,
        },
        {
          part_number: later.partno,
          unit: 'EA',
          prior_unit: reviewed ? 'EA' : null,
          previous_gap: reviewed ? later.to_make : null,
          previous_risk: reviewed ? 0 : null,
          gap: later.to_make,
          risk: 0,
          changed: false,
          pending: 0,
          next_check: null,
        },
      ],
      focus: body.part_number
        ? {
            part_number,
            current,
            prior: reviewed ? facts : null,
            links: [{ ...link, quantity: current.gap }],
            link_count: 1,
            pending: follow ? [{ ...follow, state: refreshed ? 'changed' : 'open' }] : [],
            change: {
              state: 'comparable',
              orders: after ? -3.5 : 0,
              shelf: 0,
              deficit: 0,
              stock: 0,
              purchases: 0,
              remainder: 0,
            },
          }
        : null,
    };
    return { result };
  });
  await openPlan(page, [later, row]);
  async function reduceDemand() {
    refreshed = true;
    await page.evaluate(
      ({ part, unchanged }) => {
        window.__inventoryScenario.generation = 'c'.repeat(64);
        window.__purchasingFixture = {
          rows: [unchanged, { ...part, system_demand: 8.5, order_demand: 8.5, to_make: 3.5 }],
        };
      },
      { part: row, unchanged: later },
    );
  }
  return { part_number, later: later.partno, link, commands, reduceDemand };
}

test('Plan review keeps a shared follow-up when a saved gap halves on the other board @unattended', async ({
  page,
}) => {
  const { part_number, link, commands, reduceDemand } = await openPriorityExample(page);
  const trigger = page.getByRole('button', { name: 'Plan review', exact: true });
  await trigger.press('Enter');
  const dialog = page.getByRole('dialog', { name: /Plan review/ });
  await dialog.getByRole('button', { name: 'Mark plan reviewed' }).click();
  await expect(dialog).toContainText('Plan saved for comparison');
  await dialog.getByRole('button', { name: part_number }).click();
  await dialog.getByLabel('Next check (local)').fill('2032-10-08T12:00');
  await dialog.getByLabel('Shift note').fill('Check a revised delivery date.');
  await dialog.getByRole('button', { name: 'Save follow-up' }).click();
  await expect(dialog).toContainText('Follow-up saved for both shifts');
  await page.keyboard.press('Escape');
  await reduceDemand();
  await page.getByRole('button', { name: 'Refresh Inventory', exact: true }).click();
  await expect(page.getByRole('group', { name: 'Planning source' })).toContainText('cccccccccc');
  await openServiceWorkflow(page, 'Shortages');
  await expect(trigger).toHaveCount(1);
  await trigger.click();
  await dialog.getByRole('combobox', { name: 'Show', exact: true }).selectOption('pending');
  await dialog.getByRole('button', { name: part_number }).press('Enter');
  await expect(dialog).toContainText('3.5 EA less order demand');
  await expect(dialog).toContainText('Short at assignment 7 EA · Now 3.5 EA');
  await expect(dialog).toContainText('Plan changed · review needed');
  await expect(dialog).toContainText('Check a revised delivery date.');
  await dialog.getByRole('button', { name: 'Resolve follow-up' }).click();
  await expect(dialog).toContainText('Follow-up resolved.');
  expect(commands.map((command) => command.action)).toEqual(['review', 'assign', 'resolve']);
  expect(commands[1].link_key).toBe(link.key);
  expect(commands[2].expected_revision).toBe('2');
});

export async function revisedPromiseExample(page: Page) {
  await mockPurchaseOrders(page);
  const first = {
    reference: 'ACK-A',
    revision: '2',
    promised: '2026-10-18',
    acknowledged: '2026-10-10',
    split: false,
  };
  const latest = { ...first, reference: 'ACK-B', revision: '3', promised: '2026-10-20' };
  const line = {
    supplier_id: '007',
    order_id: '1',
    po_number: '002071',
    part_number: 'SEAL',
    line_id: '00000000-0000-4000-8000-000000000001',
    issued_revision: '1',
    stock_quantity: '10',
    stock_unit: 'EA',
    completed: '2026-10-20',
    first,
    latest,
    status: 'scored',
  };
  const overall = { lines: 3, eligible: 2, first_on_time: 1, latest_on_time: 2, changed: 1 };
  await page.exposeFunction('__planningReview', (path: string, _body: string, command: string) => {
    expect(path).toBe('/purchase-orders/promise-score');
    expect(command).toBe('');
    return {
      overall,
      as_of: '2026-10-31',
      order_count: 1,
      limited: false,
      suppliers: [{ ...overall, supplier_id: '007', supplier_name: 'Sample supply' }],
      items: [
        line,
        {
          ...line,
          part_number: 'PLATE',
          line_id: '00000000-0000-4000-8000-000000000002',
          first: latest,
        },
        {
          ...line,
          part_number: 'PIN',
          line_id: '00000000-0000-4000-8000-000000000003',
          first: null,
          latest: null,
          status: 'missing_promise',
        },
      ],
    };
  });
}

test(
  'Supplier promises compares a common cohort and drills into the shifted line @unattended',
  { annotation: { type: 'purchasing-enabled' } },
  async ({ page }) => {
    await revisedPromiseExample(page);
    await page.goto('/');
    await openServiceWorkflow(page, 'Purchase orders');
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    await button('Buyer report').click();
    await button('Supplier delivery').click();
    await button('Supplier promises').press('Enter');
    const score = page.getByRole('table', { name: 'Supplier promise performance' });
    await expect(score).toContainText('1 of 2 · 50%');
    await expect(score).toContainText('2 of 2 · 100%');
    await expect(score).toContainText('Small sample');
    await button('Changed promises for Sample supply').press('Enter');
    const evidence = page.getByRole('table', { name: 'Delivery against recorded promises' });
    await expect(evidence).toContainText('002071 · SEAL');
    await expect(evidence).toContainText('ACK-A');
    await expect(evidence).toContainText('ACK-B');
    await expect(evidence).toContainText('Missed first');
    await expect(evidence).toContainText('Met latest');
    await expect(evidence).not.toContainText('PLATE');
    await button('Back to supplier scores').click();
    await button('Excluded lines for Sample supply').click();
    await expect(evidence).toContainText('Missing commitment');
    await expect(evidence).toContainText('PIN');
    await button('Back to supplier scores').click();
    await button('Back to requested dates').click();
    await expect(page.getByRole('region', { name: 'Supplier delivery' })).toBeVisible();
  },
);

test('Latest start ranks and prints the same cutoff without losing undated work @unattended', async ({
  page,
}) => {
  const rows = planningRows(4);
  rows.forEach((row, i) => {
    row.lead_days = [2, 10, 1, 2][i];
    row.replenishment_basis = {
      part_assy: 'P',
      sourcing: 'buy',
      first_order_need: ['2027-01-13', '2026-12-30', null, '2027-01-15'][i],
      has_undated_order: i >= 2,
    };
  });
  const table = await openPlan(page, rows);
  const parts = table.getByRole('rowheader');
  await expect(parts).toHaveText(rows.map((row) => row.partno));
  await page.getByRole('button', { name: 'Sort by latest start' }).press('Enter');
  await expect(parts).toHaveText(['MRP-0002', 'MRP-0001', 'MRP-0004', 'MRP-0003']);
  await page.getByLabel('Start by', { exact: true }).fill('2026-12-20');
  await expect(parts).toHaveText(['MRP-0002', 'MRP-0004', 'MRP-0003']);
  await expect(table).toContainText('10 d · pc/MRP');
  await expect(table).toContainText('No dated start');
  await expect(table).toContainText('2027-01-15 · also undated');
  await page.getByRole('button', { name: 'Export Excel', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Excel workbook saved.' })).toBeVisible();
  const [exported, selection] = await page.evaluate(
    () =>
      (
        window.__inventoryRequests.find((req) => req.method === 'service.export-excel')!
          .params as unknown as ExcelWorkbook
      ).sheets,
  );
  expect(exported.rows.map((r) => r[0])).toEqual(['MRP-0002', 'MRP-0004', 'MRP-0003']);
  expect(
    exported.rows.map((r) => r[exported.columns.indexOf('Undated order outstanding')]),
  ).toEqual(['No', 'Yes', 'Yes']);
  expect(exported.rows.map((r) => r[exported.columns.indexOf('Latest start (calendar)')])).toEqual([
    '2026-12-20',
    '2027-01-13',
    null,
  ]);
  expect(selection.rows).toContainEqual([
    'Filter',
    expect.stringContaining('Latest start through 2026-12-20'),
  ]);
  const printed = (await renderedPages(await page.pdf({ preferCSSPageSize: true }))).join(' ');
  expect(printed).toContain('2026-12-20');
  expect(printed).toContain('MRP-0002');
  expect(printed).toContain('MRP-0004');
  expect(printed).toContain('also undated');
  expect(printed).not.toContain('MRP-0001');
  await page.getByRole('button', { name: 'Restore full list' }).click();
  await expect(parts).toHaveText(rows.map((row) => row.partno));
});

export async function openMinimumsExample(page: Page) {
  const [part] = planningRows(1);
  const terms = structuredClone(catalog(part.partno));
  Object.assign(part.purchase_sizing!, {
    purchase_unit: 'BOX',
    stock_per_purchase_unit: 12,
    order_multiple_stock: 12,
    rounded_stock_quantity: 12,
  });
  Object.assign(terms.options[1], {
    selectable: true,
    review_reason: null,
    price_breaks: terms.options[0].price_breaks,
  });
  terms.options.push(
    { ...terms.options[0], supplier_id: 'V4', name: 'Changed spec' },
    { ...terms.options[0], supplier_id: 'V5', name: 'Declined source' },
  );
  const initial = {
    ...demoQuote,
    lines: [{ ...demoQuote.lines[0], part_number: part.partno }],
    suppliers: terms.options.map(({ supplier_id, name }) => ({ supplier_id, name })),
    activities: [
      {
        supplier_id: 'V5',
        part_number: part.partno,
        kind: 'decline' as const,
        event_id: '8',
        reply_revision: null,
        counter_price: null,
      },
    ],
    replies: terms.options.slice(0, 4).map(({ supplier_id }, i) => ({
      ...demoQuote.replies[0],
      part_number: part.partno,
      supplier_id,
      units_per_pack: i === 2 ? '10' : '12',
      minimum_units: i === 0 ? '2' : '1',
      order_units: i === 0 ? '2' : '1',
      quoted_total: i === 0 ? '36.50' : '18.25',
      reference: 'Q-' + supplier_id,
      ...(i === 3 && { award_block: 'specification' as const }),
      revision: String(i + 1),
    })),
  };
  await mockQuoteService(page, { initial });
  const table = await openPlan(page, [part], undefined, true);
  await loadCatalog(page, terms);
  return { table, part };
}

test('Quoted minimums separate the saved pack from another offer and a conflicting conversion @unattended', async ({
  page,
}) => {
  const { table, part } = await openMinimumsExample(page);
  await table.getByRole('button', { name: 'Suppliers for ' + part.partno }).click();
  const dialog = page.getByRole('dialog', { name: 'Supplier terms' });
  await dialog.getByRole('button', { name: 'Use this supplier' }).click();
  await page.setViewportSize({ width: 390, height: 750 });
  const panel = dialog.getByRole('region', { name: 'Quoted minimums' });
  await panel.getByRole('button', { name: 'Check quoted minimums' }).press('Enter');
  await panel
    .getByRole('combobox', { name: 'Quote request for ' + part.partno })
    .selectOption('103');
  const offers = panel.getByRole('listitem');
  await expect(offers.nth(0)).toContainText('Saved here');
  await expect(offers.nth(0)).toContainText('Below minimum');
  await expect(offers.nth(0)).toContainText('Minimum 2 × 12 EA');
  await expect(offers.nth(1)).toContainText('Meets minimum');
  await expect(offers.nth(2)).toContainText('Check the quoted pack conversion');
  await expect(offers.nth(3)).toContainText('Specification changed · award blocked.');
  await expect(offers.nth(3)).not.toContainText('Meets minimum');
  await expect(offers.nth(4)).toContainText('Supplier declined');
  await expect(offers.nth(4)).not.toContainText('Awaiting reply');
  await expect(panel).toContainText('Agreement eligibility is unverified');
  expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
});

test('Catalog fit explains pack and pricing changes without replacing a saved choice @unattended', async ({
  page,
}) => {
  const [part] = planningRows(1);
  const terms = structuredClone(catalog(part.partno));
  Object.assign(part.purchase_sizing!, {
    purchase_unit: 'BOX',
    stock_per_purchase_unit: 12,
    order_multiple_stock: 12,
    rounded_stock_quantity: 12,
  });
  const table = await openPlan(page, [part], undefined, true);
  await loadCatalog(page, terms);
  const suppliers = table.getByRole('button', { name: 'Suppliers for ' + part.partno });
  await suppliers.click();
  const dialog = page.getByRole('dialog', { name: 'Supplier terms' });
  const fit = dialog.getByRole('region', { name: 'Supplier comparison' });
  await expect(fit).toContainText('Plan to buy 1 BOX for 12 EA');
  await expect(fit).toContainText('Pack matches');
  await dialog.getByRole('button', { name: 'Use this supplier' }).click();
  await expect(fit).toContainText('Saved here');
  await page.keyboard.press('Escape');
  terms.options[0].price_breaks.shift();
  await loadCatalog(page, terms);
  await suppliers.click();
  await expect(fit).toContainText('Saved terms changed');
  await fit.locator('summary').press('Enter');
  await expect(fit).toContainText('Conflicting supplier records');
  await expect(fit).toContainText('Third Supply');
  await dialog.getByRole('button', { name: 'Confirm updated terms' }).click();
  await expect(fit).toContainText('Catalog pricing starts at 2 BOX');
  await page.keyboard.press('Escape');
  terms.stock_per_purchase_unit = null;
  await loadCatalog(page, terms);
  await suppliers.click();
  await dialog.getByRole('combobox', { name: 'Supplier for this part' }).selectOption('V3');
  await expect(fit.locator('li').first()).toContainText(
    'Check the purchase unit and pack conversion',
  );
});
