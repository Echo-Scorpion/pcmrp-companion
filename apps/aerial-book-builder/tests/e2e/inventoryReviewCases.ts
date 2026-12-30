import { expect, test, type Page } from '@playwright/test';
import type { CountCase, RecountCommand } from '../../src/service/generated/types.gen';

export async function lotTraceExample(page: Page) {
  await page.evaluate(() => {
    type Request = { method: string; params: Record<string, string> };
    const bridge = (
      window as unknown as {
        __TAURI_INTERNALS__: { invoke: (command: string, args: Request) => Promise<unknown> };
      }
    ).__TAURI_INTERNALS__;
    const original = bridge.invoke;
    bridge.invoke = async (command, args) => {
      const path = args?.params?.path;
      if (path === '/inventory/where-used') {
        const response = (await original(command, args)) as { bodyBase64: string };
        const current = JSON.parse(atob(response.bodyBase64));
        current.result = {
          total: 5,
          items: [1, 2, 3, 4, 5].map((i) => ({
            part_number: 'ROOT-' + i,
            description: 'Assembly ' + i,
          })),
        };
        return { ...response, bodyBase64: btoa(JSON.stringify(current)) };
      }
      if (path !== '/inventory/lot-trace') return original(command, args);
      window.__inventoryRequests.push(args);
      const { expected_context, generation_id, policy_revision, part_number, lot } = JSON.parse(
        args.params.body,
      );
      const shared = { part_number, lot, receipt_id: 'R1', unit: 'EA' };
      const trace =
        lot !== 'Batch-7'
          ? null
          : {
              source_reference: 'Reviewed sheet 102',
              receipts: [
                {
                  ...shared,
                  receiver: '000123',
                  po_number: '000516',
                  item_number: '0001',
                  quantity: '5',
                  state: 'accepted',
                },
              ],
              confirmed: [1, 2].map((i) => ({
                ...shared,
                issue_id: 'I' + i,
                job: 'WO-' + i,
                parent: 'ROOT-' + i,
                quantity: '2',
                state: 'issued',
              })),
              gaps: [],
            };
      return {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
        bodyBase64: btoa(
          JSON.stringify({
            contract: 'companion-v1',
            context: expected_context,
            generation_id,
            policy_revision,
            part_number,
            lot,
            trace,
          }),
        ),
      };
    };
  });
}

test(
  'Inventory distinguishes explicit lot issues from other design parents @unattended',
  { annotation: { type: 'purchasing-enabled' } },
  async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('status')).toHaveText('Connected');
    await lotTraceExample(page);
    await page.getByRole('button', { name: 'Find FAB-001 in Inventory', exact: true }).click();
    const drawer = page.getByRole('complementary', { name: 'Part details' });
    await drawer.getByRole('button', { name: 'Where this part is used' }).click();
    await drawer.getByText('Trace a receipt lot', { exact: true }).click();
    const input = drawer.getByLabel('Exact lot number');
    await input.fill('Batch-7');
    await drawer.getByRole('button', { name: 'Search lot' }).click();
    const evidence = drawer.getByRole('region', { name: 'Lot evidence' });
    await expect(evidence).toContainText('Confirmed issues in retained records (2)');
    await expect(evidence).toContainText('Other possible parents (3 unverified)');
    await expect(evidence).toContainText('WO-2');
    await input.fill('another');
    await expect(evidence).toHaveCount(0);
  },
);

test(
  'Inventory keeps design parents visible without granting lot access @unattended',
  { annotation: { type: 'purchasing-denied' } },
  async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Find FAB-001 in Inventory', exact: true }).click();
    const drawer = page.getByRole('complementary', { name: 'Part details' });
    await drawer.getByRole('button', { name: 'Where this part is used' }).click();
    await expect(drawer).toContainText('ASSEMBLY-1');
    await expect(drawer.getByText('Trace a receipt lot', { exact: true })).toHaveCount(0);
  },
);

export async function policyImpactExample(page: Page) {
  await page.evaluate(() => {
    window.__inventoryScenario.role = 'Administrator';
    type Request = { method: string; params: Record<string, string> };
    const bridge = (
      window as unknown as {
        __TAURI_INTERNALS__: { invoke: (command: string, args: Request) => Promise<unknown> };
      }
    ).__TAURI_INTERNALS__;
    const original = bridge.invoke;
    bridge.invoke = async (command, args) => {
      if (args?.params?.path !== '/inventory/policy-preview') return original(command, args);
      window.__inventoryRequests.push(args);
      const { change, expected_context, generation_id, policy_revision, snapshot_id } = JSON.parse(
        args.params.body,
      );
      const before = {
        part_type: 'CNC Plasma',
        sourcing: 'make',
        lead_days: 3,
        order_demand: 2,
        to_make: 2,
        production: true,
        work_order: true,
        mrp: true,
        shortages: true,
      };
      const data = {
        contract: 'companion-v1',
        context: expected_context,
        generation_id,
        policy_revision,
        impact: {
          snapshot_id,
          changed_parts: 2,
          new_buy: 0,
          hidden_parts: 2,
          hidden_mrp: 0,
          hidden_shortages: 2,
          order_count: 1,
          orders: ['5001'],
          next_book: { sales_order: '5001', root_part_number: 'UTLN-1', need_by: '2026-12-28' },
          rows: change.parts.map((row: { part_number: string }) => ({
            part_number: row.part_number,
            before,
            after: { ...before, part_type: 'FAB', shortages: false },
          })),
        },
      };
      return {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
        bodyBase64: btoa(JSON.stringify(data)),
      };
    };
  });
}

test('Inventory previews a checked selection across searches and clears it on change @unattended', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.getByRole('status')).toHaveText('Connected');
  await policyImpactExample(page);
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  const search = page.getByRole('textbox', { name: 'Search inventory' });
  for (const number of ['FAB-001', 'FAB-020']) {
    await search.fill(number);
    await page.getByRole('checkbox', { name: 'Select ' + number, exact: true }).check();
  }
  const form = page.getByRole('form', { name: 'Assign selected part types' });
  await form.getByRole('combobox').selectOption('FAB');
  await form.getByRole('button', { name: 'Preview impact' }).click();
  const result = form.getByRole('region', { name: 'Policy impact' });
  await expect(result.getByText('Newly hidden parts').locator('..').locator('dd')).toHaveText('2');
  await expect(result).toContainText('FAB-001');
  await expect(result).toContainText('FAB-020');
  await expect(result).toContainText('SO 5001');
  await expect(form.getByRole('button', { name: 'Apply to 2 parts' })).toBeEnabled();
  await form.getByRole('combobox').selectOption('CNC Plasma');
  await expect(result).toHaveCount(0);
  expect(
    await page.evaluate(
      () =>
        window.__inventoryRequests.filter((r) => r.params.path === '/policy/classifications')
          .length,
    ),
  ).toBe(0);
});

export async function countReviewExample(
  page: Page,
  scenario: 'lost-reply' | 'timeline' = 'lost-reply',
) {
  await page.evaluate((timeline) => {
    const stores = timeline ? '5' : '-2';
    type Request = { method: string; params: Record<string, string> };
    const bridge = (
      window as unknown as {
        __TAURI_INTERNALS__: { invoke: (command: string, args: Request) => Promise<unknown> };
      }
    ).__TAURI_INTERNALS__;
    const original = bridge.invoke;
    let opened: CountCase | undefined;
    let first = '';
    const reply = (data: unknown) => ({
      status: 200,
      headers: { 'Content-Type': 'application/json' },
      bodyBase64: btoa(JSON.stringify(data)),
    });
    bridge.invoke = async (command, args) => {
      if (!['/inventory/count-reviews', '/inventory/recount'].includes(args?.params?.path))
        return original(command, args);
      window.__inventoryRequests.push(args);
      const { params } = args;
      const body: RecountCommand = JSON.parse(params.body);
      const envelope = { contract: 'companion-v1', context: body.expected_context };
      const basis = { generation_id: body.generation_id, policy_revision: body.policy_revision };
      if (params.path === '/inventory/count-reviews')
        return reply({
          ...envelope,
          ...basis,
          part_number: body.part_number,
          areas: timeline ? { STORES: stores, AREA7: '3' } : { STORES: stores, AREA2: '0' },
          cases: opened ? [opened] : [],
          more_cases: false,
        });
      if (body.operation === 'request' && !first) {
        first = params.commandId;
        opened = {
          ...basis,
          case_id: '31',
          area: 'STORES',
          reason: body.reason!,
          requested_at: timeline ? '2026-10-08T12:00:00Z' : '2026-12-17T12:00:00Z',
          mine: true,
          opening_balance: stores,
          current_balance: stores,
          changed: false,
          movements: [],
          more_movements: false,
          receipts: [],
          receipts_complete: true,
          observation: null,
        };
        if (!timeline) throw new Error('Lost reply after commit');
      }
      if (body.operation === 'request' && params.commandId !== first)
        throw new Error('Duplicate request');
      if (body.operation === 'observe' && opened) {
        opened.observation = {
          ...basis,
          balance: stores,
          quantity: body.quantity!,
          variance: timeline ? '-1' : '5.5',
          recorded_at: timeline ? '2026-10-08T12:01:00Z' : '2026-12-17T12:01:00Z',
        };
      }
      return reply({
        ...envelope,
        command_id: params.commandId,
        case_id: '31',
        status: body.operation === 'request' ? 'requested' : 'observed',
      });
    };
  }, scenario === 'timeline');
}

test('Inventory recount recovers the same note then records a fresh observation without posting @unattended', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.getByRole('status')).toHaveText('Connected');
  await countReviewExample(page);
  await page.getByRole('button', { name: 'Find FAB-001 in Inventory', exact: true }).click();
  const drawer = page.getByRole('complementary', { name: 'Part details' });
  await drawer.getByText('Review a balance or request a recount', { exact: true }).click();
  await expect(drawer.getByLabel('Inventory area')).toHaveValue('STORES');
  await drawer.getByLabel('Reason to check').selectOption('possible_transfer');
  await drawer.getByRole('button', { name: 'Request recount', exact: true }).click();
  const retry = drawer.getByRole('button', { name: 'Retry the same count request' });
  await expect(retry).toBeFocused();
  await retry.click();
  await expect(drawer).toContainText('Case 31 · Stores · Open');
  await expect(drawer.getByLabel('Observed stock units')).toHaveCount(0);
  const compare = drawer.getByRole('button', { name: 'Compare current capture for case 31' });
  await expect(compare).toBeFocused();
  await compare.click();
  const units = drawer.getByLabel('Observed stock units');
  await expect(units).toBeFocused();
  const record = drawer.getByRole('button', { name: 'Record count only' });
  for (const invalid of ['-2', '123456789012.1234567']) {
    await units.fill(invalid);
    await expect(units).toHaveValue(invalid);
    await expect(units).toHaveAttribute('aria-invalid', 'true');
    await expect(record).toBeDisabled();
  }
  await units.fill('3.5');
  await expect(units).toHaveAccessibleDescription(/Variance \+5\.5/);
  await units.press('Enter');
  await expect(drawer).toContainText('Counted 3.5 against -2 · variance +5.5');
  await expect(drawer.getByRole('listitem').filter({ hasText: 'Case 31' })).toBeFocused();
  await expect(drawer.getByLabel('To Make: 7', { exact: true })).toBeVisible();
  const writes = await page.evaluate(() =>
    window.__inventoryRequests
      .filter((r) => r.params.path === '/inventory/recount')
      .map((r) => r.params),
  );
  expect(writes).toHaveLength(3);
  expect(writes[0].commandId).toBe(writes[1].commandId);
  expect(JSON.parse(writes[2].body)).toMatchObject({
    case_id: '31',
    expected_balance: '-2',
    quantity: '3.5',
    operation: 'observe',
  });
});

test(
  'Inventory lot lookup never sends a trimmed or clipped substitute @unattended',
  { annotation: { type: 'purchasing-enabled' } },
  async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('status')).toHaveText('Connected');
    await lotTraceExample(page);
    await page.getByRole('button', { name: 'Find FAB-001 in Inventory', exact: true }).click();
    const drawer = page.getByRole('complementary', { name: 'Part details' });
    await drawer.getByRole('button', { name: 'Where this part is used' }).click();
    await drawer.getByText('Trace a receipt lot', { exact: true }).click();
    const input = drawer.getByLabel('Exact lot number');
    const evidence = drawer.getByRole('region', { name: 'Lot evidence' });
    const limit = 'A'.repeat(256);
    // Each invalid entry could turn into a valid but different identifier.
    // Follow it with a valid search to prove the control is still usable.
    for (const [invalid, exact] of [
      [' Batch-7', 'batch-7'],
      [limit + 'Z', limit],
      ['Batch-7 ', 'Batch-7'],
    ]) {
      await input.fill(invalid);
      await expect(evidence).toHaveCount(0);
      await input.press('Enter');
      await input.fill(exact);
      await input.press('Enter');
      await expect(evidence).toContainText('Lot ' + exact + ' ·');
    }
    await expect(evidence).toContainText('WO-2');
    const lots = await page.evaluate(() =>
      window.__inventoryRequests
        .filter((r) => r.params.path === '/inventory/lot-trace')
        .map((r) => JSON.parse(r.params.body).lot),
    );
    expect(lots).toEqual(['batch-7', limit, 'Batch-7']);
  },
);

test('Inventory recount retains the original attempt through ambiguous conflicts @unattended', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.getByRole('status')).toHaveText('Connected');
  await countReviewExample(page);
  await page.getByRole('button', { name: 'Find FAB-001 in Inventory', exact: true }).click();
  const drawer = page.getByRole('complementary', { name: 'Part details' });
  await drawer.getByText('Review a balance or request a recount', { exact: true }).click();
  const request = drawer.getByRole('button', { name: 'Request recount', exact: true });
  await request.click();
  const retry = drawer.getByRole('button', { name: 'Retry the same count request' });
  await expect(retry).toBeEnabled();

  // The fixture committed the request but lost its reply. Neither of these
  // responses to retry identifies what happened to that original command.
  const conflicts = [{}, { error: 'unknown_recount_outcome' }];
  await page.evaluate((pending) => {
    type Request = (typeof window.__inventoryRequests)[number];
    const bridge = (
      window as unknown as {
        __TAURI_INTERNALS__: { invoke: (command: string, args: Request) => Promise<unknown> };
      }
    ).__TAURI_INTERNALS__;
    const original = bridge.invoke;
    bridge.invoke = async (command, args) => {
      if (args?.params?.path !== '/inventory/recount' || !pending.length)
        return original(command, args);
      window.__inventoryRequests.push(args);
      return {
        status: 409,
        headers: { 'Content-Type': 'application/json' },
        bodyBase64: btoa(JSON.stringify(pending.shift())),
      };
    };
  }, conflicts);
  for (let i = 0; i < conflicts.length; i++) {
    await retry.click();
    await expect(retry).toBeEnabled();
    await expect(request).toHaveCount(0);
  }
  await retry.click();
  await expect(drawer).toContainText('Case 31 · Stores · Open');
  await expect(retry).toHaveCount(0);
  const writes = await page.evaluate(() =>
    window.__inventoryRequests
      .filter((r) => r.params.path === '/inventory/recount')
      .map(({ params }) => ({ id: params.commandId, body: params.body })),
  );
  expect(writes).toHaveLength(conflicts.length + 2);
  expect(writes[0].id).toBeTruthy();
  for (const write of writes.slice(1)) expect(write).toEqual(writes[0]);
});
