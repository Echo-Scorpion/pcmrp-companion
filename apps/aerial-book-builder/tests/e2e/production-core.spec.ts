import { expect, test } from '@playwright/test';
import './currentRefreshCases';
import { checkPanelRecovery } from './desktopRenderRecoveryCases';

declare global {
  interface Window {
    __coreCalls: string[];
    __coreRequests: { method: string; params: Record<string, unknown> }[];
    __coreResponses?: Record<string, unknown>;
    __coreRoutes?: Record<string, (params: Record<string, unknown>) => unknown>;
    __finishOldDrawings?: () => void;
    __emitCoreEvent: (name: string, payload?: unknown) => void;
  }
}

// Exercise the actual React application. This boundary supplies an empty test
// profile; Python/desktop acceptance separately verifies real IPC and documents.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('pcmrp-remember-user', 'true');
    localStorage.setItem(
      'pcmrp-current-user',
      JSON.stringify({
        id: 'test',
        display_name: 'Test Operator',
        role: 'admin',
        is_active: true,
      }),
    );
    let callbackId = 0;
    const callbacks = new Map<number, (event: unknown) => void>();
    const listeners = new Map<number, { name: string; callback: number }>();
    let listenerId = 0;
    window.__coreCalls = [];
    window.__coreRequests = [];
    window.__emitCoreEvent = (name, payload = {}) => {
      for (const [id, listener] of listeners) {
        if (listener.name === name)
          callbacks.get(listener.callback)?.({ event: name, id, payload });
      }
    };
    Object.defineProperty(window, '__TAURI_INTERNALS__', {
      value: {
        convertFileSrc: (path: string) => 'about:blank#' + encodeURIComponent(path),
        transformCallback: (callback: (event: unknown) => void) => {
          callbacks.set(++callbackId, callback);
          return callbackId;
        },
        unregisterCallback: (id: number) => callbacks.delete(id),
        invoke: async (command: string, args: Record<string, unknown>) => {
          if (command === 'plugin:event|listen') {
            listeners.set(++listenerId, {
              name: String(args.event),
              callback: Number(args.handler),
            });
            return listenerId;
          }
          if (command === 'plugin:event|unlisten') {
            listeners.delete(Number(args.eventId));
            return;
          }
          if (command.startsWith('plugin:event|')) return 1;
          if (command !== 'sidecar_call') throw new Error(`Unexpected native command: ${command}`);
          const method = args.method;
          window.__coreCalls.push(String(method));
          window.__coreRequests.push({
            method: String(method),
            params: args.params as Record<string, unknown>,
          });
          const route = window.__coreRoutes?.[String(method)];
          if (route) return route(args.params as Record<string, unknown>);
          if (Object.hasOwn(window.__coreResponses ?? {}, String(method)))
            return window.__coreResponses![String(method)];
          if (method === 'get_app_status') return { snapshot: { last_load: null, offline: false } };
          if (method === 'get_config') return '';
          if (method === 'get_user_preferences' || method === 'get_user_print_settings') return {};
          if (method === 'get_so_selector_data') return { orders: [] };
          if (method === 'query_inventory') return { items: [], total: 0, aggregates: {} };
          if (method === 'get_production_orders_data') return { items: [], aerials: [] };
          if (
            [
              'list_part_types',
              'list_drawings',
              'search_assemblies',
              'get_filter_values',
              'list_print_jobs',
            ].includes(String(method))
          )
            return [];
          if (['update_user_preferences', 'log_event', 'log_error'].includes(String(method)))
            return { ok: true };
          throw new Error(`Unexpected sidecar method: ${String(method)}`);
        },
      },
    });
  });
});

for (const workflow of ['Work Orders', 'Book Builder']) {
  for (const outcome of [
    {
      status: 'failed',
      retry_allowed: false,
      regenerate_allowed: false,
      label: 'uncertain failure',
    },
    {
      status: 'partial',
      retry_allowed: true,
      regenerate_allowed: false,
      label: 'mixed packet results',
    },
    {
      status: 'failed',
      retry_allowed: true,
      regenerate_allowed: true,
      label: 'unpublished failure',
    },
  ]) {
    test(`[P0] ${workflow} delivery recovery preserves request identity for ${outcome.label}`, async ({
      page,
    }) => {
      const method =
        workflow === 'Work Orders' ? 'deliver_individual_work_orders' : 'deliver_production_book';
      await page.addInitScript(
        ({ method, outcome }) => {
          localStorage.setItem(
            'print-settings',
            JSON.stringify({
              default: {
                printerName: 'Synthetic printer',
                copies: 1,
                staplePosition: 'StapleTopLeft',
                staple: true,
              },
              overrides: {},
            }),
          );
          window.__coreResponses = {
            get_app_status: { snapshot: { last_load: new Date().toISOString(), offline: false } },
            search_assemblies: [
              { partno: 'PART-1', descript: 'Synthetic assembly', parttype: 'WELD' },
              { partno: 'PART-2', descript: 'Different assembly', parttype: 'WELD' },
            ],
            get_so_selector_data: {
              orders: [
                {
                  sales_order: 'S2000',
                  order_type: 'A',
                  customer: 'Synthetic',
                  ship_date: null,
                  status: 'NO DATE',
                  description: 'Different book',
                  line_items: [],
                },
              ],
            },
            validate_aerial: { valid: true },
            explode_bom: [[]],
            preflight_check: { missing_drawings: [] },
            [method]: {
              ...outcome,
              message: 'Synthetic delivery recovery',
              delivery_id: 41,
              print_jobs: [],
            },
          };
        },
        { method, outcome },
      );
      await page.goto(
        workflow === 'Work Orders'
          ? '/production/one-off-work-orders'
          : '/production/books?aerial=UTLN1000',
      );
      if (workflow === 'Work Orders') {
        await page.getByRole('button', { name: /PART-1/ }).click();
        await page.getByRole('button', { name: 'Add to List', exact: true }).click();
      }
      const print = page.getByRole('button', {
        name: workflow === 'Work Orders' ? 'Print' : 'Print Book',
        exact: true,
      });
      await print.click();
      await expect(
        page.getByText('Print failed: Synthetic delivery recovery', { exact: true }),
      ).toBeVisible();
      await expect(print).toBeEnabled();
      await print.click();
      const keys = () =>
        page.evaluate(
          (method) =>
            window.__coreRequests
              .filter((request) => request.method === method)
              .map((request) => request.params.idempotency_key),
          method,
        );
      await expect.poll(async () => (await keys()).length).toBe(2);
      const [first, second] = await keys();
      expect(first).toEqual(expect.any(String));
      if (outcome.regenerate_allowed) expect(second).not.toBe(first);
      else expect(second).toBe(first);
      if (outcome.label === 'uncertain failure') {
        if (workflow === 'Work Orders') {
          await page.getByRole('button', { name: 'Clear all work orders from list' }).click();
          await page.getByRole('button', { name: /PART-2/ }).click();
          await page.getByRole('button', { name: 'Add to List', exact: true }).click();
        } else {
          await page
            .getByText('SO S2000', { exact: true })
            .locator('xpath=ancestor::div[input[@type="checkbox"]][1]')
            .getByRole('checkbox')
            .check();
        }
        await print.click();
        await expect.poll(async () => (await keys()).length).toBe(3);
        expect((await keys())[2]).not.toBe(first);
        if (workflow === 'Work Orders') {
          await page.getByRole('button', { name: 'Clear all work orders from list' }).click();
          await page.getByRole('button', { name: /PART-1/ }).click();
          await page.getByRole('button', { name: 'Add to List', exact: true }).click();
        } else {
          await page
            .getByText('SO S2000', { exact: true })
            .locator('xpath=ancestor::div[input[@type="checkbox"]][1]')
            .getByRole('checkbox')
            .uncheck();
        }
        await print.click();
        await expect.poll(async () => (await keys()).length).toBe(4);
        expect((await keys())[3]).toBe(first);
      }
    });
  }
}

test('[P0] Five core routes load in the real application shell', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/');
  const modules = page.getByRole('tablist', { name: 'Application modules' });
  await expect(modules.getByRole('tab')).toHaveCount(5);
  for (const [name, path] of [
    ['Book Builder', '/production/books'],
    ['Production Orders', '/production/one-off-production-orders'],
    ['Work Orders', '/production/one-off-work-orders'],
    ['Inventory', '/inventory'],
    ['Drawings', '/engineering/drawings'],
  ]) {
    await modules.getByRole('tab', { name, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`${path}$`));
    await expect(modules.getByRole('tab', { name, exact: true })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expect(page.getByText('Something went wrong', { exact: true })).toHaveCount(0);
  }
  expect(errors).toEqual([]);
});

test('[P0] Retired links return to Book Builder and cannot reopen removed screens', async ({
  page,
}) => {
  for (const route of [
    '/daily-start',
    '/schedule/overview',
    '/purchasing',
    '/inventory/cycle-count',
  ]) {
    await page.goto(route);
    await expect(page).toHaveURL(/\/production\/books$/);
    await expect(page.getByRole('tab', { name: 'Book Builder', exact: true })).toHaveAttribute(
      'aria-selected',
      'true',
    );
  }
});

test('[P0] Source completion and hidden database changes refresh the open Inventory screen', async ({
  page,
}) => {
  await page.goto('/inventory');
  const queries = () =>
    page.evaluate(() => window.__coreCalls.filter((method) => method === 'query_inventory').length);
  await expect.poll(queries).toBeGreaterThan(0);
  const initial = await queries();
  await page.evaluate(() => window.__emitCoreEvent('snapshot-updated'));
  await expect.poll(queries).toBeGreaterThan(initial);
  const visible = await queries();
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    window.__emitCoreEvent('db-change', { table: 'overrides' });
  });
  // The batch timer may run while hidden; the invalidation must remain pending.
  await page.waitForTimeout(400);
  expect(await queries()).toBe(visible);
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect.poll(queries).toBeGreaterThan(visible);
});

// Both screens still use this local desktop contract. The stub records every
// request, so bad paging or a renamed IPC parameter cannot pass by luck.
async function directComponents(page: import('@playwright/test').Page, book = false) {
  await page.addInitScript((withBook) => {
    const part = (partno: string, descript: string, parttype: string) => ({
      partno,
      descript,
      parttype,
      onhand: 0,
      area2qty: 0,
      onorder: 0,
      avail: 0,
      system_demand: 0,
      allocated_supply: 0,
      open_purchase_supply: 0,
      to_make: 0,
      locate: '',
    });
    const node = (
      part_number: string,
      level: number,
      qty_per: number,
    ): import('../../src/types').BomNode => ({
      part_number,
      description: 'Label for ' + part_number,
      model_no: '',
      rev_level: '',
      level,
      qty_per,
      qty_required: qty_per,
      on_hand: 0,
      on_order: 0,
      effective_available: 0,
      part_assy: 'P',
      locate: '',
      uom: 'EA',
      item_number: String(qty_per),
      refdesmemo: '',
      net_needed: qty_per,
      ticket_type: 'PURCHASED',
      is_override: false,
      avail: 0,
      system_demand: 0,
      override_notes: '',
      override_has_print: null,
      override_print_file: '',
      comment: '',
      children: [],
    });
    const assembly = part('FRAME-1001', 'Trial upper frame with CIS', 'WELD');
    const items = [assembly, part('STOCK-9', 'Purchased test stock', 'PURCHASED')];
    window.__coreResponses = {
      query_inventory: { items, total: items.length, aggregates: {} },
      get_where_used: [],
      get_inventory_part_planning: {
        freshness: { offline: false, is_stale: false, last_load: null },
        evidence: { supply: [] },
        system_demand: 0,
        allocated_supply: 0,
        inventory_deficit: 0,
        open_purchase_supply: 0,
        net_needed: 0,
        effective_available: 0,
        policy_version: 'Test',
      },
      search_assemblies: [
        ...Array.from({ length: 1000 }, (_, i) =>
          part('KIT-' + i, i % 2 ? 'Upper profile' : 'CIS part', 'WELD'),
        ),
        assembly,
      ],
      explode_bom: [
        [node('CLIP-8', 0, 3), node('HIDDEN-1', 1, 7), node('HIDDEN-2', 2, 9), node('PIN-5', 0, 2)],
      ],
    };
    if (withBook) {
      const names = [
        'WELD',
        'PURCHASED',
        ...Array.from({ length: 36 }, (_, n) => 'Coating ' + (n + 1)),
        'SAW SHOP',
      ];
      const catalog = names.map((name, i) => ({
        name,
        color: name === 'SAW SHOP' ? '#7ee7bd' : '#87cbff',
        is_work_order: i === 0,
        show_in_production_orders: true,
        show_in_shipout: false,
      }));
      const inner = { ...node('INNER-5', 1, 3), part_assy: 'A', children: [node('CLIP-8', 2, 6)] };
      const outer = {
        ...node('FRAME-1001', 0, 1),
        part_assy: 'A',
        ticket_type: 'WELD',
        children: [inner],
      };
      let refuse = true;
      window.__coreResponses!.validate_aerial = { valid: true };
      window.__coreResponses!.get_app_status = {
        snapshot: { last_load: new Date().toISOString(), offline: false },
      };
      window.__coreResponses!.list_part_types = catalog;
      window.__coreRoutes = {
        explode_bom: () => [[structuredClone(outer)]],
        set_override: ({ part_number, ticket_type }) => {
          if (refuse) {
            refuse = false;
            throw new Error('Fixture refused the change');
          }
          if (part_number !== 'CLIP-8' || ticket_type !== 'SAW SHOP')
            throw new Error('Unexpected assignment');
          outer.children[0].children[0].ticket_type =
            ticket_type as import('../../src/types').BomNode['ticket_type'];
          return { ok: true };
        },
      };
    }
  }, book);
}

test('[P0] Classic Inventory retries offset 200 and shows all 350 parts in order', async ({
  page,
}) => {
  await directComponents(page);
  const numbers = Array.from({ length: 350 }, (_, i) => 'RETRY-' + String(i + 1).padStart(3, '0'));
  await page.addInitScript((partNumbers) => {
    let failOnce = true;
    window.__coreRoutes ??= {};
    window.__coreRoutes.query_inventory = ({ offset, limit }) => {
      if (typeof offset !== 'number' || typeof limit !== 'number') {
        throw new Error('Expected numeric inventory offset and limit');
      }
      if (offset === 200 && failOnce) {
        failOnce = false;
        throw new Error('Synthetic second page unavailable');
      }
      // Read the purchased part when the app calls the route, after all init scripts.
      const { items } = window.__coreResponses!.query_inventory as {
        items: Record<string, unknown>[];
      };
      return {
        items: partNumbers.slice(offset, offset + limit).map((partno) => ({
          ...items[1],
          partno,
          descript: 'Fixture ' + partno,
        })),
        total: partNumbers.length,
        aggregates: {},
      };
    };
  }, numbers);

  const requests = () =>
    page.evaluate(() =>
      window.__coreRequests
        .filter(({ method }) => method === 'query_inventory')
        .map(({ params }) => [params.offset, params.limit]),
    );
  const viewport = page.locator('.inventory-grid [role="grid"][tabindex="0"]');
  const footer = page.locator('.inventory-footer');
  const retry = page.getByRole('button', { name: 'Retry loading more', exact: true });
  const scrollToEnd = () =>
    viewport.evaluate((node) => {
      node.scrollTop = node.scrollHeight;
    });

  // Start at the end and work toward the top so checking retained rows never
  // scrolls back into the load-more threshold. Row 1 is the column header.
  async function expectLoadedParts(count: number) {
    const row = viewport.locator('[role="row"][aria-rowindex="' + (count + 1) + '"]');
    await expect(row.getByText(numbers[count - 1], { exact: true })).toBeVisible();
    const height = await row.evaluate((node) => node.getBoundingClientRect().height);
    expect(height).toBeGreaterThan(0);
    const perView = Math.floor((await viewport.evaluate((node) => node.clientHeight)) / height);
    expect(perView).toBeGreaterThan(0);
    for (let end = count; end > 0; end -= perView) {
      const start = Math.max(0, end - perView);
      if (end !== count) {
        await viewport.evaluate((node, top) => {
          node.scrollTop = top;
        }, start * height);
      }
      const expected = numbers.slice(start, end);
      const partCells = expected
        .map(
          (_, i) =>
            '[role="row"][aria-rowindex="' +
            (start + i + 2) +
            '"] > [role="gridcell"]:nth-child(2)',
        )
        .join(', ');
      await expect(viewport.locator(partCells)).toHaveText(expected);
    }
  }

  await page.goto('/inventory');
  await expect(footer).toContainText('Showing 200 of 350 parts');
  await expect(viewport.getByText('RETRY-001', { exact: true })).toBeVisible();
  await expect(retry).toHaveCount(0);
  expect(await requests()).toEqual([[0, 200]]);

  const failed = [
    [0, 200],
    [200, 200],
  ];
  await scrollToEnd();
  await expect.poll(requests).toEqual(failed);
  await expect(retry).toBeVisible();
  await expect(retry).toBeEnabled();
  await expect(footer).toContainText('Showing 200 of 350 parts');
  await expectLoadedParts(200);
  await scrollToEnd();
  await expect(viewport.getByText('RETRY-200', { exact: true })).toBeInViewport();
  expect(await requests()).toEqual(failed);

  const recovered = [...failed, [200, 200]];
  await retry.click();
  await expect.poll(requests).toEqual(recovered);
  await expect(footer).toContainText('Showing 350 of 350 parts');
  await expect(retry).toHaveCount(0);
  await expect(viewport.getByText('RETRY-200', { exact: true })).toBeInViewport();
  await scrollToEnd();
  await expectLoadedParts(350);
  expect(await requests()).toEqual(recovered);
});

async function openClassicInventorySelection(page: import('@playwright/test').Page) {
  await directComponents(page, true);
  await page.goto('/inventory');
  const cell = (name: string) => page.getByRole('gridcell', { name, exact: true });
  const checked = (id: string) => page.getByRole('checkbox', { name: 'Select ' + id, exact: true });
  const footer = page.locator('.inventory-footer');
  const apply = page.getByRole('button', { name: 'Apply', exact: true });
  // Install routes after directComponents has populated its type catalog and two original rows.
  await expect(cell('Purchased test stock')).toBeVisible();
  await page.evaluate(() => {
    const { items } = window.__coreResponses!.query_inventory as {
      items: Record<string, unknown>[];
    };
    const parts = Array.from({ length: 350 }, (_, i) => {
      const partno = 'RANGE-' + String(i + 1).padStart(3, '0');
      const onhand = i === 2 || i === 3 ? 5 : 0;
      return { ...items[1], partno, descript: 'Fixture ' + partno, onhand, avail: onhand };
    });
    const routes = window.__coreRoutes!;
    routes.query_inventory = ({ offset, limit, quick_filter }) => {
      if (typeof offset !== 'number' || limit !== 200) throw Error('Unexpected Inventory page');
      if (quick_filter !== undefined && quick_filter !== 'in_stock')
        throw Error('Unexpected stock filter');
      const rows = quick_filter === 'in_stock' ? parts.filter((p) => p.onhand > 0) : parts;
      return { items: rows.slice(offset, offset + limit), total: rows.length, aggregates: {} };
    };
    routes.set_overrides_batch = ({ overrides }) => {
      if (!Array.isArray(overrides)) throw Error('Missing type overrides');
      return { ok: true, count: overrides.length, failed: [] };
    };
    window.__emitCoreEvent('snapshot-updated');
  });
  await expect(footer).toContainText('Showing 200 of 350 parts');
  await expect(cell('Fixture RANGE-001')).toBeVisible();
  return { cell, checked, footer, apply };
}

async function selectLastInventoryPart(page: import('@playwright/test').Page) {
  const table = await openClassicInventorySelection(page);
  const { cell, checked, footer } = table;
  const viewport = page.locator('.inventory-grid [role="grid"][tabindex="0"]');
  async function scrollToEnd(previousHeight: number) {
    await expect
      .poll(() =>
        viewport.evaluate(
          (node, previous) =>
            node.clientHeight > 0 && node.scrollHeight > Math.max(previous, node.clientHeight),
          previousHeight,
        ),
      )
      .toBe(true);
    return viewport.evaluate((node) => {
      node.scrollTop = node.scrollHeight;
      return node.scrollHeight;
    });
  }
  const firstHeight = await scrollToEnd(0);
  await expect(footer).toContainText('Showing 350 of 350 parts');
  await scrollToEnd(firstHeight);
  await expect(checked('RANGE-350')).toBeInViewport({ ratio: 1 });
  await cell('Fixture RANGE-350').click();
  await expect(checked('RANGE-350')).toBeChecked();
  return { ...table, viewport };
}

test('[P0] Classic Inventory selection starts a new Shift range when a refresh removes its anchor', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const { cell, checked, footer, apply } = await selectLastInventoryPart(page);

  // Same criteria. Fall back to the two original rows through the real refresh listener.
  await page.evaluate(() => {
    delete window.__coreRoutes!.query_inventory;
    window.__emitCoreEvent('snapshot-updated');
  });
  await expect(footer).toContainText('Showing 2 of 2 parts');
  await cell('Purchased test stock').click({ modifiers: ['Shift'] });
  await expect(checked('STOCK-9')).toBeChecked();
  await expect(checked('FRAME-1001')).not.toBeChecked();
  await expect(apply).toHaveCount(0);
  await cell('Trial upper frame with CIS').click({ modifiers: ['Shift'] });
  await expect(checked('FRAME-1001')).toBeChecked();
  await expect(checked('STOCK-9')).toBeChecked();
  expect(errors).toEqual([]);
});

test('[P0] Classic Inventory selection keeps a later-page Shift anchor through a cached refresh and reorder', async ({
  page,
}) => {
  const { cell, checked, footer, viewport } = await selectLastInventoryPart(page);

  const start = await page.evaluate(() => {
    const routes = window.__coreRoutes!;
    const original = routes.query_inventory;
    // Move 350 and 004 to the front without adding or removing any parts.
    const rows = [0, 200].flatMap(
      (offset) => (original({ offset, limit: 200 }) as { items: unknown[] }).items,
    );
    const [anchor] = rows.splice(349, 1);
    const [middle] = rows.splice(3, 1);
    rows.unshift(anchor, middle);
    const release = new Promise<void>((done) =>
      window.addEventListener('release-range-reorder', () => done(), { once: true }),
    );
    routes.query_inventory = async ({ offset, limit, quick_filter }) => {
      if (typeof offset !== 'number' || limit !== 200 || quick_filter !== undefined)
        throw Error('Unexpected reorder query');
      await release;
      return { items: rows.slice(offset, offset + limit), total: rows.length, aggregates: {} };
    };
    const before = window.__coreRequests.length;
    window.__emitCoreEvent('snapshot-updated');
    return before;
  });
  const offsets = () =>
    page.evaluate(
      (from) =>
        window.__coreRequests
          .slice(from)
          .filter((r) => r.method === 'query_inventory')
          .map((r) => r.params.offset),
      start,
    );
  try {
    await expect.poll(offsets).toEqual([0]);
    await expect(footer).toContainText('Showing 350 of 350 parts');
    // Make the old first row visible while the replacement is still outstanding.
    await viewport.evaluate((node) => {
      node.scrollTop = 0;
    });
    await expect(checked('RANGE-001')).toBeInViewport({ ratio: 1 });
  } finally {
    await page.evaluate(() => window.dispatchEvent(new Event('release-range-reorder')));
  }

  await expect(footer).toContainText('Showing 200 of 350 parts');
  const head = ['RANGE-350', 'RANGE-004', 'RANGE-001', 'RANGE-002'];
  for (const [i, id] of head.entries()) {
    const row = viewport.locator('[role="row"][aria-rowindex="' + (i + 2) + '"]');
    await expect(row.locator(checked(id))).toBeInViewport({ ratio: 1 });
  }
  const selection = () => Promise.all(head.map((id) => checked(id).isChecked()));
  expect.soft(await selection()).toEqual([true, false, false, false]);
  await cell('Fixture RANGE-001').click({ modifiers: ['Shift'] });
  await expect.poll(selection).toEqual([true, true, true, false]);
  await expect(page.getByText('3 parts selected', { exact: true })).toBeVisible();
  expect(await offsets()).toEqual([0]);
});

async function restoreHeldInventoryPage(
  page: import('@playwright/test').Page,
  target: 'All' | 'In Stock',
) {
  const grid = await openClassicInventorySelection(page);
  const stock = page.getByRole('group', { name: 'Stock filter' });
  const choose = (name: string) => stock.getByRole('button', { name, exact: true }).click();

  // Prime both caches. Invalidate them while the other filter is open.
  await choose('In Stock');
  await expect(grid.footer).toContainText('Showing 2 of 2 parts');
  await expect(grid.cell('Fixture RANGE-003')).toBeVisible();
  if (target === 'In Stock') {
    await choose('All');
    await expect(grid.footer).toContainText('Showing 200 of 350 parts');
    await expect(grid.cell('Fixture RANGE-001')).toBeVisible();
  }
  await page.evaluate((label) => {
    const routes = window.__coreRoutes!;
    const read = routes.query_inventory;
    const filter = label === 'In Stock' ? 'in_stock' : undefined;
    let held = false;
    routes.query_inventory = (params) => {
      const result = read(params) as {
        items: { partno: string; descript: string }[];
        total: number;
        aggregates: object;
      };
      const restoring = params.quick_filter === filter;
      const items = result.items.map((row, index) => {
        if (!restoring && index === 0) return { ...row, descript: 'Snapshot received' };
        if (label === 'In Stock' && ['RANGE-003', 'RANGE-004'].includes(row.partno)) {
          const partno = row.partno.replace('RANGE-', 'LIVE-');
          return { ...row, partno, descript: 'Fixture ' + partno };
        }
        return row;
      });
      const response = { ...result, items };
      if (!restoring || params.offset !== 0 || held) return response;
      held = true;
      return new Promise((resolve, reject) => {
        window.addEventListener(
          'release-inventory-first-page',
          (event) => {
            event.preventDefault(); // Acknowledge that this request was actually waiting.
            if (label === 'In Stock') reject(new Error('Synthetic recheck failed'));
            else resolve(response);
          },
          { once: true },
        );
      });
    };
    window.__emitCoreEvent('snapshot-updated');
  }, target);
  await expect(grid.cell('Snapshot received')).toBeVisible();

  const start = await page.evaluate(() => window.__coreRequests.length);
  const reads = () =>
    page.evaluate(
      (from) =>
        window.__coreRequests
          .slice(from)
          .filter((r) => r.method === 'query_inventory')
          .map(({ params }) => [params.quick_filter ?? 'all', params.offset, params.limit]),
      start,
    );
  const release = async () => {
    const waiting = await page.evaluate(
      () => !window.dispatchEvent(new Event('release-inventory-first-page', { cancelable: true })),
    );
    expect(waiting, 'Expected a pending offset 0 request').toBe(true);
  };
  await choose(target);
  await expect.poll(reads).toEqual([[target === 'In Stock' ? 'in_stock' : 'all', 0, 200]]);
  return { ...grid, reads, release };
}

test('[P0] Classic Inventory selection keeps cached parts readable but blocks bulk saves until the live filter succeeds', async ({
  page,
}) => {
  const { cell, checked, footer, apply, reads, release } = await restoreHeldInventoryPage(
    page,
    'In Stock',
  );
  const type = page
    .locator('select')
    .filter({ has: page.locator('option', { hasText: 'Change type to...' }) });
  const writes = () =>
    page.evaluate(() =>
      window.__coreRequests.filter((r) => r.method === 'set_overrides_batch').map((r) => r.params),
    );
  const tryCachedSave = async (phase: string) => {
    await expect(footer).toContainText('Showing 2 of 2 parts');
    await expect(cell('Fixture RANGE-003')).toBeVisible();
    await expect(cell('Fixture RANGE-004')).toBeVisible();
    await cell('Fixture RANGE-003').click();
    await cell('Fixture RANGE-004').click({ modifiers: ['Control'] });
    await expect(checked('RANGE-003')).toBeChecked();
    await expect(checked('RANGE-004')).toBeChecked();
    await type.selectOption({ label: 'SAW SHOP' });
    await expect(apply).toBeDisabled();
    expect(await writes(), phase).toEqual([]);
  };

  const retry = page.getByRole('button', { name: 'Retry inventory', exact: true });
  await tryCachedSave('The current In Stock response is pending');
  await expect(retry).toHaveCount(0);
  await release();
  await expect(retry).toBeVisible();
  await tryCachedSave('The In Stock recheck failed');
  expect(await reads()).toEqual([['in_stock', 0, 200]]);
  await retry.click();
  await expect(cell('Fixture LIVE-003')).toBeVisible();
  await expect(cell('Fixture LIVE-004')).toBeVisible();
  await expect(cell('Fixture RANGE-003')).toHaveCount(0);
  await expect(cell('Fixture RANGE-004')).toHaveCount(0);
  await expect(retry).toHaveCount(0);
  expect(await reads()).toEqual([
    ['in_stock', 0, 200],
    ['in_stock', 0, 200],
  ]);
  await cell('Fixture LIVE-003').click();
  await cell('Fixture LIVE-004').click({ modifiers: ['Control'] });
  await expect(checked('LIVE-003')).toBeChecked();
  await expect(checked('LIVE-004')).toBeChecked();
  await type.selectOption({ label: 'SAW SHOP' });
  await apply.click();
  await expect.poll(writes).toEqual([
    {
      user_id: 'test',
      overrides: [
        { part_number: 'LIVE-003', ticket_type: 'SAW SHOP' },
        { part_number: 'LIVE-004', ticket_type: 'SAW SHOP' },
      ],
    },
  ]);
});

test('[P0] Classic Inventory selection honors a bottom scroll during a stale first-page recheck exactly once', async ({
  page,
}) => {
  const { footer, reads, release } = await restoreHeldInventoryPage(page, 'All');
  const viewport = page.locator('.inventory-grid [role="grid"][tabindex="0"]');
  const last = viewport.getByText('RANGE-200', { exact: true });
  await expect(footer).toContainText('Showing 200 of 350 parts');
  await expect(viewport.getByText('RANGE-001', { exact: true })).toBeInViewport();
  await expect
    .poll(() =>
      viewport.evaluate((node) => node.clientHeight > 0 && node.scrollHeight > node.clientHeight),
    )
    .toBe(true);
  // Wait for the actual scroll event and the virtualized row before unblocking offset 0.
  await viewport.evaluate(
    (node) =>
      new Promise<void>((resolve) => {
        node.addEventListener('scroll', () => resolve(), { once: true });
        node.scrollTop = node.scrollHeight;
      }),
  );
  await expect(last).toBeInViewport();
  expect(await reads()).toEqual([['all', 0, 200]]);
  await release();
  const expected = [
    ['all', 0, 200],
    ['all', 200, 200],
  ];
  await expect.poll(reads).toEqual(expected);
  await expect(footer).toContainText('Showing 350 of 350 parts');
  await expect(last).toBeInViewport();
  expect(await reads()).toEqual(expected);
});

test('[P0] Classic Inventory selection excludes hidden parts from the next quick-filter bulk save', async ({
  page,
}) => {
  const { cell, checked, footer, apply } = await openClassicInventorySelection(page);
  const type = page
    .locator('select')
    .filter({ has: page.locator('option', { hasText: 'Change type to...' }) });
  await cell('Fixture RANGE-001').click();
  await cell('Fixture RANGE-002').click({ modifiers: ['Control'] });
  await expect(checked('RANGE-001')).toBeChecked();
  await expect(checked('RANGE-002')).toBeChecked();
  await type.selectOption({ label: 'SAW SHOP' });
  await expect(apply).toBeEnabled();
  await page
    .getByRole('group', { name: 'Stock filter' })
    .getByRole('button', { name: 'In Stock', exact: true })
    .click();
  await expect(footer).toContainText('Showing 2 of 2 parts');
  await expect(cell('Fixture RANGE-003')).toBeVisible();
  await expect(cell('Fixture RANGE-001')).toHaveCount(0);
  await expect(cell('Fixture RANGE-002')).toHaveCount(0);
  expect.soft(await apply.count(), 'Clear the previous bulk action').toBe(0);

  // Plain click would replace the old set and mask the bug. Add both visible parts instead.
  for (const id of ['RANGE-003', 'RANGE-004']) {
    await cell('Fixture ' + id).click({ modifiers: ['Control'] });
    await expect(checked(id)).toBeChecked();
  }
  await type.selectOption({ label: 'SAW SHOP' });
  await apply.click();
  const writes = () =>
    page.evaluate(() =>
      window.__coreRequests.filter((r) => r.method === 'set_overrides_batch').map((r) => r.params),
    );
  await expect.poll(writes).toHaveLength(1);
  expect(await writes()).toEqual([
    {
      user_id: 'test',
      overrides: [
        { part_number: 'RANGE-003', ticket_type: 'SAW SHOP' },
        { part_number: 'RANGE-004', ticket_type: 'SAW SHOP' },
      ],
    },
  ]);
});

test('[P0] Classic Inventory selection follows a part when the same rows change order', async ({
  page,
}) => {
  const { cell, checked, footer } = await openClassicInventorySelection(page);
  await cell('Fixture RANGE-003').click();
  await expect(checked('RANGE-003')).toBeChecked();
  await page.evaluate(() => {
    const earlier = window.__coreRoutes!.query_inventory;
    window.__coreRoutes!.query_inventory = (params) => {
      const result = earlier(params) as { items: unknown[]; total: number; aggregates: object };
      // Put the previous third part at the front and keep the fourth in the middle.
      return {
        ...result,
        items: [result.items[2], result.items[3], result.items[0], result.items[1]],
        total: 4,
      };
    };
    window.__emitCoreEvent('snapshot-updated');
  });
  await expect(footer).toContainText('Showing 4 of 4 parts');
  await expect(checked('RANGE-003')).toBeChecked();
  await cell('Fixture RANGE-001').click({ modifiers: ['Shift'] });
  await expect(checked('RANGE-001')).toBeChecked();
  await expect(checked('RANGE-003')).toBeChecked();
  await expect(checked('RANGE-004')).toBeChecked();
  await expect(checked('RANGE-002')).not.toBeChecked();
});

test('[P0] Classic Inventory keyboard waits for a new row move before Space acts after filtering', async ({
  page,
}) => {
  const { checked, footer } = await openClassicInventorySelection(page);
  const grid = page.locator('.inventory-grid [role="grid"][tabindex="0"]');
  await expect(checked('RANGE-001')).toBeInViewport({ ratio: 1 });
  await grid.press('Home');
  await expect(grid).toBeFocused();

  await page
    .getByRole('group', { name: 'Stock filter' })
    .getByRole('button', { name: 'In Stock', exact: true })
    .click();
  await expect(footer).toContainText('Showing 2 of 2 parts');
  await expect(checked('RANGE-001')).toHaveCount(0);
  for (const id of ['RANGE-003', 'RANGE-004']) {
    await expect(checked(id)).toBeInViewport({ ratio: 1 });
    await expect(checked(id)).not.toBeChecked();
  }

  // Refocusing the grid must not give RANGE-003 the old RANGE-001 cursor.
  await grid.focus();
  await expect(grid).toBeFocused();
  await page.keyboard.press('Space');
  await expect(checked('RANGE-003')).not.toBeChecked();
  await expect(checked('RANGE-004')).not.toBeChecked();
  await grid.press('ArrowDown');
  await grid.press('Space');
  await expect(checked('RANGE-003')).toBeChecked();
  await expect(checked('RANGE-004')).not.toBeChecked();
});

test('[P0] Classic Inventory keyboard never brings back the wrong editor for the sole checked row', async ({
  page,
}) => {
  const { checked } = await openClassicInventorySelection(page);
  const grid = page.locator('.inventory-grid [role="grid"][tabindex="0"]');
  const title = page.getByRole('heading', { level: 2, name: /^RANGE-\d{3}$/ });
  const close = page.getByRole('button', { name: 'Close detail panel', exact: true });
  const badges = (id: string) =>
    page.getByRole('button', { name: 'Change type for ' + id, exact: true });
  const multiple = page.getByText('2 parts selected', { exact: true });
  async function expectDetail(id: string) {
    await expect(close).toBeVisible();
    await expect(title).toHaveText(id);
    // One type control in the grid and another in the editable detail.
    await expect(badges(id)).toHaveCount(2);
    await expect(badges(id).last()).toBeEnabled();
  }

  await grid.press('Home');
  await grid.press('Enter');
  await expect(checked('RANGE-001')).toBeChecked();
  await expectDetail('RANGE-001');
  await grid.press('ArrowDown');
  await grid.press('Space');
  await expect(checked('RANGE-001')).toBeChecked();
  await expect(checked('RANGE-002')).toBeChecked();
  await expect(multiple).toBeVisible();
  await expect(close).toHaveCount(0);

  await grid.press('ArrowUp');
  await grid.press('Space');
  await expect(checked('RANGE-001')).not.toBeChecked();
  await expect(checked('RANGE-002')).toBeChecked();
  await expect(multiple).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'RANGE-001', exact: true })).toHaveCount(0);
  await expect(badges('RANGE-001')).toHaveCount(1);
  // The panel may follow 002 or close. Only reopen it if it closed.
  if (!(await close.isVisible())) {
    await grid.press('Home');
    await grid.press('ArrowDown');
    await grid.press('Enter');
  }
  await expectDetail('RANGE-002');
  await expect(checked('RANGE-001')).not.toBeChecked();
  await expect(checked('RANGE-002')).toBeChecked();
  const writes = await page.evaluate(() => {
    const edits = [
      'set_override',
      'set_overrides_batch',
      'set_part_lead_override',
      'delete_part_lead_override',
    ];
    return window.__coreCalls.filter((method) => edits.includes(method));
  });
  expect(writes).toEqual([]);
});

async function classicInventorySearch(page: import('@playwright/test').Page, failOnceFor = '') {
  await directComponents(page);
  await page.addInitScript((term) => {
    let pendingFailure = term;
    window.__coreRoutes ??= {};
    window.__coreRoutes.query_inventory = ({ search }) => {
      if (pendingFailure && search === pendingFailure) {
        pendingFailure = '';
        throw new Error('Synthetic first page unavailable');
      }
      // Read the fixture at request time, after all init scripts have run.
      const { items } = window.__coreResponses!.query_inventory as {
        items: { partno: string; descript: string }[];
      };
      const matches = items.filter(
        (row) => !search || row.partno === search || row.descript === search,
      );
      return { items: matches, total: matches.length, aggregates: {} };
    };
  }, failOnceFor);
  const queries = () =>
    page.evaluate(() =>
      window.__coreRequests
        .filter(({ method }) => method === 'query_inventory')
        .map(({ params }) => ({ search: params.search, offset: params.offset })),
    );
  return {
    queries,
    search: page.getByRole('textbox', { name: 'Search inventory', exact: true }),
    frame: page.getByRole('gridcell', { name: 'Trial upper frame with CIS', exact: true }),
    stock: page.getByRole('gridcell', { name: 'Purchased test stock', exact: true }),
  };
}

test('[P0] Classic Inventory search edits a part link by description and preserves Back', async ({
  page,
}) => {
  const { queries, search, frame, stock } = await classicInventorySearch(page);
  const previous = '/inventory?search=STOCK-9&from=orders&line=2';
  await page.goto(previous);
  await expect(stock).toBeVisible();
  await expect(frame).toHaveCount(0);

  await page.goto('/inventory?from=book&search=FRAME-1001&line=7');
  await expect(search).toHaveValue('FRAME-1001');
  await expect(frame).toBeVisible();
  await expect(stock).toHaveCount(0);
  expect((await queries()).at(-1)).toEqual({ search: 'FRAME-1001', offset: 0 });

  const clear = page.getByRole('button', { name: 'Clear inventory search', exact: true });
  await clear.focus();
  await expect(clear).toBeFocused();
  await page.keyboard.press('Control+f');
  await expect(search).toBeFocused();
  await page.keyboard.press('Control+a');
  await page.keyboard.insertText('Purchased test stock');
  await expect(search).toHaveValue('Purchased test stock');
  await expect(stock).toBeVisible();
  await expect(frame).toHaveCount(0);
  expect((await queries()).at(-1)).toEqual({ search: 'Purchased test stock', offset: 0 });

  await clear.click();
  await expect(search).toBeFocused();
  await expect(search).toHaveValue('');
  await expect(frame).toBeVisible();
  await expect(stock).toBeVisible();
  await expect(page).toHaveURL('/inventory?from=book&line=7');

  // One Back must reach the previous part, without replaying edits or the cleared link.
  await page.goBack();
  await expect(page).toHaveURL(previous);
  await expect(search).toHaveValue('STOCK-9');
  await expect(stock).toBeVisible();
  await expect(frame).toHaveCount(0);
  await page.getByRole('button', { name: 'Clear all', exact: true }).click();
  await expect(search).toHaveValue('');
  await expect(frame).toBeVisible();
  await expect(stock).toBeVisible();
  await expect(page).toHaveURL('/inventory?from=orders&line=2');
});

test('[P0] Classic Inventory search separates a failed search from zero matches on retry', async ({
  page,
}) => {
  const term = 'Missing yellow bracket';
  const { queries, search, frame, stock } = await classicInventorySearch(page, term);
  const attempts = async () => (await queries()).filter((query) => query.search === term);
  const retry = page.getByRole('button', { name: 'Retry inventory', exact: true });
  const failure = page.getByRole('alert').filter({ hasText: 'Could not load the latest' });
  const empty = page.getByRole('heading', { name: 'No parts match your filters', exact: true });
  const clear = page.getByRole('button', { name: 'Clear all filters', exact: true });
  const refreshHint = page.getByText(/Load data using the Refresh button/);
  const unloaded = page.getByRole('heading', { name: 'No parts loaded', exact: true });
  await page.goto('/inventory');
  await expect(frame).toBeVisible();
  await expect(stock).toBeVisible();

  await search.fill(term);
  await expect(failure).toBeVisible();
  await expect(retry).toBeVisible();
  await expect(frame).toHaveCount(0);
  await expect(stock).toHaveCount(0);
  await expect(empty).toHaveCount(0);
  await expect(unloaded).toHaveCount(0);
  await expect(refreshHint).toHaveCount(0);
  expect(await attempts()).toEqual([{ search: term, offset: 0 }]);

  await retry.click();
  await expect(empty).toBeVisible();
  await expect(search).toHaveValue(term);
  await expect(retry).toHaveCount(0);
  await expect(failure).toHaveCount(0);
  await expect(unloaded).toHaveCount(0);
  await expect(refreshHint).toHaveCount(0);
  expect(await attempts()).toEqual([
    { search: term, offset: 0 },
    { search: term, offset: 0 },
  ]);

  await clear.click();
  await expect(search).toHaveValue('');
  await expect(frame).toBeVisible();
  await expect(stock).toBeVisible();
  await expect(empty).toHaveCount(0);
  await expect(clear).toHaveCount(0);
});

test('[P0] Inventory shows level zero only and never requests a purchased BOM', async ({
  page,
}) => {
  await directComponents(page);
  await page.goto('/inventory');
  await page.getByText('Trial upper frame with CIS', { exact: true }).click();
  const expand = page.getByRole('button', { name: /BOM Children/ });
  await expand.click();
  await expect(expand).toContainText('BOM Children (2)');
  for (const [number, qty] of [
    ['CLIP-8', 'x3'],
    ['PIN-5', 'x2'],
  ]) {
    await expect(page.getByText(number, { exact: true })).toBeVisible();
    await expect(page.getByText(qty, { exact: true })).toBeVisible();
  }
  await expect(page.locator('body')).not.toContainText('HIDDEN-');
  await page.getByText('Purchased test stock', { exact: true }).click();
  await expand.click();
  await expect(page.getByText('Raw material — no BOM available')).toBeVisible();
  await expect(page.getByText('PIN-5', { exact: true })).toHaveCount(0);
  const requests = await page.evaluate(() =>
    window.__coreRequests.filter((r) => r.method === 'explode_bom'),
  );
  expect(requests.map((r) => r.params)).toEqual([{ aerials: ['FRAME-1001'] }]);
});

test('[P0] Work Orders includes the assembly beyond row 1000 and shows its direct components', async ({
  page,
}) => {
  await directComponents(page);
  await page.goto('/production/one-off-work-orders');
  await page.getByPlaceholder('Filter assemblies...').fill('*upper* & *CIS*');
  await page.getByRole('button', { name: /FRAME-1001/ }).click();
  const calls = await page.evaluate(() =>
    window.__coreRequests.filter((r) => r.method === 'search_assemblies'),
  );
  expect(calls.length).toBeGreaterThan(0);
  for (const { params } of calls) expect(params).toEqual({ query: '', limit: 0 });
  await page.getByRole('button', { name: 'Add to List', exact: true }).click();
  await page.getByRole('button', { name: 'View components for FRAME-1001' }).click();
  for (const name of ['CLIP-8', 'PIN-5'])
    await expect(page.getByRole('button', { name, exact: true })).toBeVisible();
  await expect(page.locator('body')).not.toContainText('HIDDEN-');
  await expect(page.getByRole('button', { name: /^KIT-/ })).toHaveCount(0);
});

async function fixtureDrawings(
  page: import('@playwright/test').Page,
  mode: 'missing' | 'delayed' | 'retry' | 'cached' | 'resort',
) {
  await page.addInitScript((scenario) => {
    let folder = scenario === 'missing' ? '' : 'Example A';
    let rejected = false;
    let generation = 0;
    const drawing = (filename: string) => ({
      filename,
      matched: false,
      matched_part: '',
      part_description: '',
      file_size: 4096,
      modified_date: '2026-01-15',
    });
    window.__coreRoutes = {
      get_config: ({ key }) =>
        key === 'drawings_path'
          ? folder
          : key === 'pcmrp_path' || key === 'templates_path'
            ? 'Example'
            : '',
      set_config: ({ key, value }) => {
        if (key === 'drawings_path') {
          if (!rejected) {
            rejected = true;
            throw new Error('Example save refused');
          }
          folder = String(value);
        }
        return { ok: true };
      },
      list_drawings: ({ offset, drawings_path }) => {
        if (!folder) throw new Error('Drawings path not configured');
        if (!offset) generation++;
        if (generation === 1 && (scenario === 'delayed' || scenario === 'retry')) {
          if (!offset)
            return {
              items: Array.from({ length: 500 }, (_, i) => drawing('OLD-' + i + '.pdf')),
              total: 501,
            };
          if (scenario === 'retry') throw new Error('Example second page unavailable');
          folder = 'Example B';
          return new Promise((resolve) => {
            window.__finishOldDrawings = () =>
              resolve({ items: [drawing('LATE-501.pdf')], total: 501 });
          });
        }
        if (drawings_path !== undefined && drawings_path !== folder)
          throw new Error('Directory mismatch');
        const newFile =
          scenario === 'cached' && generation === 1 ? 'PREVIOUS.pdf' : 'UPR Boom CIS.pdf';
        const items = [drawing(newFile), drawing('Lower boom.pdf')];
        return {
          items: scenario === 'resort' && generation === 1 ? items.reverse() : items,
          total: items.length,
        };
      },
      open_file: () => ({ ok: true }),
      open_folder: () => ({ ok: true }),
    };
  }, mode);
  await page.goto('/engineering/drawings');
}

async function expectDrawingPath(page: import('@playwright/test').Page, folder: string) {
  await expect(page.getByTitle('Preview of UPR Boom CIS.pdf')).toHaveAttribute(
    'src',
    'about:blank#' + encodeURIComponent(folder + '\\UPR Boom CIS.pdf'),
  );
  await page.getByRole('button', { name: 'Open File', exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.__coreRequests.filter((r) => r.method === 'open_file').map((r) => r.params.path),
      ),
    )
    .toEqual([folder + '\\UPR Boom CIS.pdf']);
}

test('[P0] Drawings opens its folder setting, recovers a refused save and uses the new folder immediately', async ({
  page,
}) => {
  await fixtureDrawings(page, 'missing');
  await page.getByRole('button', { name: 'Go to Settings' }).click();
  const field = page.getByRole('textbox', { name: 'Engineering Drawings Path' });
  await expect(field).toBeVisible();
  await field.fill('Example C');
  const save = page.getByRole('button', { name: 'Save Settings' });
  await save.click();
  await expect(page.getByText(/Example save refused/)).toBeVisible();
  await expect(field).toHaveValue('Example C');
  await expect(page.getByTitle('Preview of UPR Boom CIS.pdf')).toHaveCount(0);
  await save.click();
  await expect(page.getByText('Settings saved.')).toBeVisible();
  await page.keyboard.press('Escape');
  await expectDrawingPath(page, 'Example C');
  await page.getByRole('button', { name: 'Open admin panel' }).click();
  await expect(page.getByRole('heading', { name: 'Part Types' })).toBeVisible();
});

test('[P0] Drawings keeps a late page out of the refreshed folder and its open command', async ({
  page,
}) => {
  await fixtureDrawings(page, 'delayed');
  await expect.poll(() => page.evaluate(() => Boolean(window.__finishOldDrawings))).toBe(true);
  await page.getByRole('button', { name: 'Refresh drawings' }).click();
  await expect(page.getByRole('button', { name: 'All (2)' })).toBeVisible();
  await page.evaluate(async () => {
    window.__finishOldDrawings!();
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
  });
  await expect(page.getByRole('button', { name: 'All (2)' })).toBeVisible();
  await expect(page.locator('body')).not.toContainText('LATE-501');
  await expectDrawingPath(page, 'Example B');
  expect(
    await page.evaluate(
      () => window.__coreRequests.filter((r) => r.method === 'list_drawings').at(-1)?.params,
    ),
  ).toMatchObject({ drawings_path: 'Example B', offset: 0 });
});

test('[P0] Drawings rescans a fresh list, finds by keyboard and opens the exact result', async ({
  page,
}) => {
  await fixtureDrawings(page, 'cached');
  await expect(page.getByTitle('Preview of PREVIOUS.pdf')).toBeAttached();
  await page.getByRole('button', { name: 'Refresh drawings' }).click();
  await expect(page.getByTitle('Preview of UPR Boom CIS.pdf')).toBeAttached();
  await page.keyboard.press('Control+f');
  const input = page.getByRole('textbox', { name: 'Search drawings' });
  await expect(input).toBeFocused();
  await input.fill('*UPR* & *CIS*');
  await expect(page.getByText('Lower boom.pdf', { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Unmatched (2)' }).click();
  await expectDrawingPath(page, 'Example A');
});

test('[P0] Drawings retries from page one when a later page fails', async ({ page }) => {
  await fixtureDrawings(page, 'retry');
  await expect(page.getByText(/Example second page unavailable/)).toBeVisible();
  await page.getByRole('button', { name: 'Retry' }).click();
  await expect(page.getByRole('button', { name: 'All (2)' })).toBeVisible();
  await expectDrawingPath(page, 'Example A');
});

test('[P0] Drawings keeps the selected file when a refresh changes its row number', async ({
  page,
}) => {
  await fixtureDrawings(page, 'resort');
  await expect(page.getByTitle('Preview of Lower boom.pdf')).toBeAttached();
  await page.getByText('UPR Boom CIS.pdf', { exact: true }).click();
  await expect(page.getByTitle('Preview of UPR Boom CIS.pdf')).toBeAttached();
  await page.getByRole('button', { name: 'Refresh drawings' }).click();
  await expect
    .poll(() =>
      page.evaluate(() => window.__coreRequests.filter((r) => r.method === 'list_drawings').length),
    )
    .toBe(2);
  await expectDrawingPath(page, 'Example A');
});

test('[P0] Admin opens and closes by keyboard and keeps each part type flag independent across Back', async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.__coreResponses = {
      list_part_types: [
        {
          name: 'LASER',
          color: '#4791a3',
          description: 'Laser cell',
          sort_order: 2,
          is_work_order: true,
          show_in_production_orders: false,
          show_in_shipout: true,
          default_lead_time_days: 5,
        },
      ],
      update_part_type: { ok: true },
    };
  });
  await page.goto('/inventory');
  const admin = page.getByRole('button', { name: 'Open admin panel' });
  await admin.focus();
  await page.keyboard.press('Enter');
  const edit = page.getByRole('button', { name: 'Edit part type' });
  await edit.click();
  const prod = page.getByRole('checkbox', { name: 'Show in Production Orders' });
  const wo = page.getByRole('checkbox', { name: 'Generates Work Orders' });
  const ship = page.getByRole('checkbox', { name: 'Show in Shipout List' });
  await expect(wo).toBeChecked();
  await expect(ship).toBeChecked();
  await expect(prod).not.toBeChecked();
  await wo.uncheck();
  await prod.check();
  await page.getByRole('button', { name: 'Back to Part Types' }).click();
  await edit.click();
  await expect(wo).toBeChecked();
  await expect(prod).not.toBeChecked();
  await prod.check();
  await ship.uncheck();
  await page.getByRole('button', { name: 'Save Changes' }).click();
  await expect(edit).toBeVisible();
  expect(
    await page.evaluate(() =>
      window.__coreRequests.filter((r) => r.method === 'update_part_type').map((r) => r.params),
    ),
  ).toEqual([
    {
      name: 'LASER',
      show_in_production_orders: true,
      show_in_shipout: false,
    },
  ]);
  await page.keyboard.press('Escape');
  await expect(edit).toHaveCount(0);
  await expect(page).toHaveURL(/inventory$/);
});

test('[P0] Empty pages fit the desktop and the named history action keeps the current module', async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.__coreResponses = { list_drawings: { items: [], total: 0 } };
  });
  await page.goto('/production/books');
  for (const [width, height] of [
    [1280, 720],
    [1440, 900],
  ]) {
    await page.setViewportSize({ width, height });
    for (const name of ['Production Orders', 'Work Orders', 'Inventory', 'Drawings']) {
      const tab = page.getByRole('tab', { name, exact: true });
      await tab.click();
      await expect(tab).toHaveAttribute('aria-selected', 'true');
      await expect(page.getByText('Something went wrong', { exact: true })).toHaveCount(0);
      const open = page.getByRole('button', { name: 'Open print history' });
      await expect(open).toBeInViewport();
      await open.click();
      await expect(page.getByText('No print history yet.')).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Print History' })).toHaveCSS(
        'text-transform',
        'uppercase',
      );
      await page.keyboard.press('Escape');
      await expect(page.getByRole('heading', { name: 'Print History' })).toHaveCount(0);
      await expect(tab).toHaveAttribute('aria-selected', 'true');
      expect(
        await page.evaluate(() => ({
          y: document.documentElement.scrollHeight - window.innerHeight,
          x: document.documentElement.scrollWidth - window.innerWidth,
        })),
      ).toEqual({ x: 0, y: 0 });
    }
  }
});

async function openFilteredOrders(
  page: import('@playwright/test').Page,
  additional = 0,
  book = false,
) {
  await page.addInitScript((extra) => {
    localStorage.removeItem('production-orders-types');
    const item = (part_number: string, ticket_type: string, net_needed: number) => ({
      part_number,
      ticket_type,
      description: 'Details of ' + part_number,
      net_needed,
      qty_required: 4,
      on_hand: 4 - net_needed,
      lead_days: 3,
      lead_source: 'fixture',
    });
    const parts = [
      item('FAB-1', 'FAB', 1),
      item('FAB-2', 'FAB', 0),
      item('WELD-3', 'WELD', 2),
      item('FAB-4', 'FAB', 3),
      ...Array.from({ length: extra }, (_, i) => item('SPARE-' + String(i + 1), 'FAB', 2)),
    ];
    const orders = ['S2000', 'S2001'].map((sales_order) => ({
      sales_order,
      order_type: 'A',
      customer: 'Synthetic',
      ship_date: null,
      status: 'NO DATE',
      description: 'Test ' + sales_order,
      line_items: [],
    }));
    let held = false;
    let lookups = 0;
    window.__coreResponses = {
      get_app_status: { snapshot: { last_load: new Date().toISOString(), offline: false } },
      get_so_selector_data: { orders },
      list_part_types: ['WELD', 'FAB'].map((name) => ({
        name,
        color: '#228899',
        show_in_production_orders: true,
      })),
      preflight_check: { missing_drawings: [], warning_ids: [], preparation_id: 'check-1' },
      generate_make_report: { output_path: 'synthetic-report.pdf' },
      deliver_production_book: { output_path: 'synthetic-book.pdf' },
      open_file: true,
    };
    window.__coreRoutes = {
      get_production_orders_data: ({ sales_order }) => {
        const second = (sales_order as string[]).includes('S2001');
        return {
          items: parts.map((part) =>
            second ? { ...part, description: 'Revised ' + part.part_number } : part,
          ),
          table_id: second ? 'table-two' : 'table-one',
          aerial_count: 1,
        };
      },
      explode_bom: ({ aerials, sales_order }) => {
        if (sales_order) return [[]];
        const part = (aerials as string[])[0];
        if (part === 'WELD-3' && !held) {
          held = true;
          return new Promise((resolve) =>
            window.addEventListener('finish-delayed-part', () => resolve([[]]), { once: true }),
          );
        }
        if (part === 'FAB-4' && lookups++ === 0) throw new Error('Fixture offline');
        return [[]];
      },
    };
  }, additional);
  await page.goto(book ? '/production/books' : '/production/one-off-production-orders');
  const order = (id: string) =>
    page
      .getByText('SO ' + id, { exact: true })
      .locator('xpath=ancestor::div[input[@type="checkbox"]][1]')
      .getByRole('checkbox');
  await order('S2000').check();
  const row = (id: string) =>
    page.getByRole('row').filter({ has: page.getByRole('button', { name: id, exact: true }) });
  const pick = (id: string) => row(id).getByRole('gridcell').nth(1);
  const lookups = () =>
    page.evaluate(() =>
      window.__coreRequests
        .filter((r) => r.method === 'explode_bom')
        .map((r) => (r.params.aerials as string[])[0]),
    );
  const close = page.getByRole('button', { name: 'Close BOM panel' });
  const empty = page.getByText('No BOM data available for this part.', { exact: true });
  if (!book) await expect(pick('FAB-1')).toBeVisible();
  return { order, row, pick, lookups, close, empty };
}

test('[P0] Production Orders returns to a cached part even when a later read is still pending', async ({
  page,
}) => {
  const { pick, lookups, empty, close } = await openFilteredOrders(page);
  await pick('FAB-1').click();
  await expect(empty).toBeVisible();
  await pick('WELD-3').click();
  await expect(page.getByText('Loading BOM...')).toBeVisible();
  await pick('FAB-1').click();
  await expect(empty).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event('finish-delayed-part')));
  await expect.poll(lookups).toEqual(['FAB-1', 'WELD-3']);
  await close.click();
  await pick('WELD-3').click();
  await expect.poll(lookups).toEqual(['FAB-1', 'WELD-3', 'WELD-3']);
  await expect(empty).toBeVisible();
});

test('[P0] Production Orders refreshes open part details on a new table and discards late replies after close', async ({
  page,
}) => {
  const { order, pick, lookups, close, empty } = await openFilteredOrders(page);
  await pick('FAB-1').click();
  await expect(empty).toBeVisible();
  await order('S2001').check();
  await expect(pick('FAB-1')).toHaveText('Revised FAB-1');
  await expect.poll(lookups).toEqual(['FAB-1', 'FAB-1']);
  await expect(page.getByText('Revised FAB-1', { exact: true })).toHaveCount(2);
  await pick('WELD-3').click();
  await expect(page.getByText('Loading BOM...')).toBeVisible();
  await close.click();
  await page.evaluate(() => window.dispatchEvent(new Event('finish-delayed-part')));
  await expect(close).toHaveCount(0);
  await pick('FAB-1').click();
  await expect(empty).toBeVisible();
  expect(await lookups()).toEqual(['FAB-1', 'FAB-1', 'WELD-3']);
});

test('[P0] Production Orders distinguishes an unavailable BOM from a confirmed empty BOM and retries in place', async ({
  page,
}) => {
  const { pick, lookups, empty } = await openFilteredOrders(page);
  await pick('FAB-4').click();
  const retry = page.getByRole('button', { name: 'Retry BOM' });
  await expect(retry).toBeVisible();
  await expect(empty).toHaveCount(0);
  await retry.press('Enter');
  await expect(empty).toBeVisible();
  await expect(retry).toHaveCount(0);
  expect(await lookups()).toEqual(['FAB-4', 'FAB-4']);
});

test('[P0] Production Orders previews only the current sales order, types and visible parts', async ({
  page,
}) => {
  const { row } = await openFilteredOrders(page);
  const preview = page.getByRole('button', { name: 'Preview', exact: true });
  const exercise = async (ids: string[], types: string[], needs: boolean) => {
    const count = await page.evaluate(
      () => window.__coreCalls.filter((c) => c === 'generate_make_report').length,
    );
    await preview.click();
    const calls = () =>
      page.evaluate(() =>
        window.__coreRequests.filter((r) =>
          ['preflight_check', 'generate_make_report'].includes(r.method),
        ),
      );
    await expect.poll(async () => (await calls()).length).toBe((count + 1) * 2);
    const [review, generate] = (await calls()).slice(-2);
    const expected = {
      document_type: 'production_orders_report',
      sales_order: ['S2000'],
      filter_types: types,
      filter_needs_only: needs,
      table_id: 'table-one',
      visible_parts: ids,
    };
    expect(review).toEqual({ method: 'preflight_check', params: expected });
    expect(generate).toEqual({
      method: 'generate_make_report',
      params: { ...expected, preparation_id: 'check-1', accepted_warning_ids: [] },
    });
  };
  await page.getByRole('button', { name: 'Type: All', exact: true }).click();
  await page.getByRole('checkbox', { name: 'FAB', exact: true }).check();
  await page.getByPlaceholder('Search part number...').focus();
  await expect(row('WELD-3')).toHaveCount(0);
  await exercise(['FAB-1', 'FAB-4'], ['FAB'], true);
  await page.getByRole('checkbox', { name: 'Needs Only' }).uncheck();
  await expect(row('FAB-2')).toBeVisible();
  await exercise(['FAB-1', 'FAB-2', 'FAB-4'], ['FAB'], false);
  await page.getByPlaceholder('Search part number...').fill('*FAB* & *2*');
  await exercise(['FAB-2'], ['FAB'], false);
  expect(
    await page.evaluate(() => window.__coreCalls.filter((x) => x.startsWith('deliver_'))),
  ).toEqual([]);
});

test('[P0] Production Orders shift selection uses the current filtered rows even after the anchor disappears', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const { row, pick, close } = await openFilteredOrders(page);
  await pick('FAB-4').click({ modifiers: ['Control'] });
  const search = page.getByPlaceholder('Search part number...');
  await search.fill('FAB-1');
  await expect(row('FAB-4')).toHaveCount(0);
  await pick('FAB-1').click({ modifiers: ['Shift'] });
  await expect(close).toBeVisible();
  await expect(row('FAB-1')).toHaveAttribute('aria-selected', 'true');
  await close.click();
  await search.clear();
  await expect(row('FAB-4')).toBeVisible();
  await expect(row('FAB-4')).toHaveAttribute('aria-selected', 'false');
  await pick('FAB-4').click({ modifiers: ['Shift'] });
  for (const id of ['FAB-1', 'WELD-3', 'FAB-4'])
    await expect(row(id)).toHaveAttribute('aria-selected', 'true');
  expect(errors).toEqual([]);
});

test('[P0] Production Orders button activation by keyboard opens Inventory without a second row action', async ({
  page,
}) => {
  const { row, lookups } = await openFilteredOrders(page);
  await row('FAB-1').getByRole('button', { name: 'FAB-1', exact: true }).press('Enter');
  await expect(page).toHaveURL(/\/inventory\?search=FAB-1$/);
  expect(await lookups()).toEqual([]);
});

test('[P0] Production Orders sorted range follows the anchor part instead of its previous row number', async ({
  page,
}) => {
  const { row, pick } = await openFilteredOrders(page);
  await pick('WELD-3').click({ modifiers: ['Control'] });
  await page.getByRole('button', { name: 'Part Number', exact: true }).click();
  await page.getByRole('button', { name: 'Sort Z → A', exact: true }).click();
  const bodyRows = page.getByRole('row').filter({ has: page.getByRole('gridcell') });
  await expect(bodyRows.first().getByRole('gridcell').nth(1)).toHaveText('Details of WELD-3');
  await pick('FAB-4').click({ modifiers: ['Shift'] });
  for (const id of ['WELD-3', 'FAB-4'])
    await expect(row(id)).toHaveAttribute('aria-selected', 'true');
  await expect(row('FAB-1')).toHaveAttribute('aria-selected', 'false');
  await pick('FAB-1').click({ modifiers: ['Control'] });
  await pick('WELD-3').click({ modifiers: ['Shift'] });
  for (const id of ['WELD-3', 'FAB-4', 'FAB-1'])
    await expect(row(id)).toHaveAttribute('aria-selected', 'true');
});

test('[P0] Production Orders large tables scroll under a stationary header with one keyboard grid', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  const { row } = await openFilteredOrders(page, 120);
  const grid = page.getByRole('grid', { name: 'Production orders', exact: true });
  const header = grid.getByRole('columnheader').first();
  const top = await header.evaluate((e) => e.getBoundingClientRect().top);
  await expect(grid).toBeVisible();
  const last = await grid.evaluate((e) => {
    const list = e.querySelector<HTMLElement>('.overflow-auto')!;
    list.scrollTop = list.scrollHeight;
    return list.scrollTop;
  });
  expect(last).toBeGreaterThan(0);
  await expect(row('SPARE-120')).toBeInViewport();
  await expect(header).toBeInViewport();
  expect(await header.evaluate((e) => e.getBoundingClientRect().top)).toBe(top);
  await expect(grid.getByRole('grid')).toHaveCount(0);
  await expect(grid).toHaveAttribute('aria-rowcount', '124');
  await expect(row('SPARE-120')).toHaveAttribute('aria-rowindex', '124');
});

async function beginDocumentSelection(
  page: import('@playwright/test').Page,
  pageName: 'Book Builder' | 'Production Orders',
) {
  const book = pageName === 'Book Builder';
  const read = book ? 'explode_bom' : 'get_production_orders_data';
  const generate = book ? 'deliver_production_book' : 'generate_make_report';

  const { order } = await openFilteredOrders(page, 0, book);
  const actions = [book ? 'Print Book' : 'Print', 'Preview', 'Save PDF'].map((name) =>
    page.getByRole('button', { name, exact: true }),
  );
  const writes = () =>
    page.evaluate(
      (method) =>
        window.__coreRequests.filter((r) => ['preflight_check', method].includes(r.method)),
      generate,
    );
  for (const action of actions) await expect(action).toBeEnabled();
  await page.evaluate((read) => {
    const previous = window.__coreRoutes![read];
    let attempt = 0;
    window.__coreRoutes![read] = (params) => {
      const result = previous(params);
      if (!(params.sales_order as string[]).includes('S2001') || attempt++ > 0) return result;
      return new Promise((resolve, reject) =>
        window.addEventListener(
          'end-order-read',
          (e) => {
            if ((e as CustomEvent).detail === 'fail')
              reject(new Error('Synthetic order interrupted'));
            else resolve(result);
          },
          { once: true },
        ),
      );
    };
  }, read);
  const finish = (mode: 'done' | 'fail') =>
    page.evaluate(
      (mode) => window.dispatchEvent(new CustomEvent('end-order-read', { detail: mode })),
      mode,
    );
  const shortcut = () => page.evaluate(() => window.dispatchEvent(new Event('shortcut-print')));
  const waitForRead = () =>
    expect
      .poll(() =>
        page.evaluate(
          (read) =>
            window.__coreRequests.filter(
              (r) =>
                r.method === read &&
                (r.params.sales_order as string[] | undefined)?.includes('S2001'),
            ).length,
          read,
        ),
      )
      .toBe(1);
  return { order, actions, shortcut, finish, waitForRead, writes, book, generate };
}

for (const pageName of ['Book Builder', 'Production Orders'] as const) {
  test(`[P0] ${pageName} document actions wait for the selected order and recover on retry`, async ({
    page,
  }) => {
    const { order, actions, shortcut, finish, waitForRead, writes, book, generate } =
      await beginDocumentSelection(page, pageName);
    const immediate = await order('S2001').evaluate(async (box) => {
      (box as HTMLInputElement).click();
      await new Promise<void>((done) => requestAnimationFrame(() => done()));
      return [...document.querySelectorAll<HTMLButtonElement>('button[aria-label]')]
        .filter((btn) =>
          ['Print Book', 'Print', 'Preview', 'Save PDF'].includes(btn.ariaLabel ?? ''),
        )
        .map((btn) => btn.disabled);
    });
    expect(immediate).toEqual([true, true, true]);
    await shortcut();
    await waitForRead();
    for (const action of actions) await expect(action).toBeDisabled();
    await expect(page.getByText('Updating selected orders…', { exact: true })).toBeVisible();
    await shortcut();
    await finish('fail');
    await expect(page.getByText(/Synthetic order interrupted/).first()).toBeVisible();
    for (const action of actions) await expect(action).toBeDisabled();
    await shortcut();
    expect(await writes()).toEqual([]);
    await page.getByRole('button', { name: 'Retry selection', exact: true }).click();
    for (const action of actions) await expect(action).toBeEnabled();
    await actions[1].click();
    await expect.poll(async () => (await writes()).length).toBe(2);
    const params = { sales_order: ['S2000', 'S2001'], ...(book ? {} : { table_id: 'table-two' }) };
    expect(await writes()).toMatchObject([
      { method: 'preflight_check', params },
      { method: generate, params },
    ]);
  });
}

for (const pageName of ['Book Builder', 'Production Orders'] as const) {
  test(`[P0] ${pageName} document actions ignore a late order and a late preflight after returning`, async ({
    page,
  }) => {
    const { order, actions, finish, waitForRead, writes, book, generate } =
      await beginDocumentSelection(page, pageName);
    await page.evaluate(() => {
      window.__coreRoutes!.preflight_check = () =>
        new Promise((resolve) =>
          window.addEventListener(
            'end-document-review',
            () => {
              delete window.__coreRoutes!.preflight_check;
              resolve(window.__coreResponses!.preflight_check);
            },
            { once: true },
          ),
        );
    });
    await actions[1].click();
    await expect.poll(async () => (await writes()).length).toBe(1);
    await order('S2001').check();
    await waitForRead();
    for (const action of actions) await expect(action).toBeDisabled();
    await order('S2001').uncheck();
    for (const action of actions) await expect(action).toBeEnabled();
    await finish('done');
    await page.evaluate(() => window.dispatchEvent(new Event('end-document-review')));
    await actions[1].click();
    await expect.poll(async () => (await writes()).length).toBe(3);
    const params = { sales_order: ['S2000'], ...(book ? {} : { table_id: 'table-one' }) };
    expect(await writes()).toMatchObject([
      { method: 'preflight_check', params },
      { method: 'preflight_check', params },
      { method: generate, params },
    ]);
  });
}

async function typeList(
  page: import('@playwright/test').Page,
  fail: 'list' | 'move' | 'delete' | 'none' = 'none',
) {
  await page.goto('/inventory');
  const open = page.getByRole('button', { name: 'Open admin panel' });
  await expect(open).toBeVisible();
  await page.evaluate((fault) => {
    let types = ['CNC PLASMA', 'DECAL', 'WELD'].map((name, i) => ({
      name,
      color: '#59bbd5',
      sort_order: i + 1,
      description: 'Make ' + name,
      is_work_order: i === 0,
      show_in_production_orders: i !== 1,
      show_in_shipout: i === 2,
      default_lead_time_days: i + 1,
    }));
    window.__coreRoutes = {
      list_part_types: () => {
        if (fault === 'list') throw new Error('List unavailable');
        return types;
      },
      reorder_part_types: ({ ordered }) => {
        if (fault === 'move') {
          fault = 'none';
          types = [...types].reverse();
          throw new Error('The order changed. Check the latest list.');
        }
        types = (ordered as string[]).map((n, i) => ({
          ...types.find((t) => t.name === n)!,
          sort_order: i + 1,
        }));
        return { ok: true };
      },
      delete_part_type: ({ name }) => {
        if (fault === 'delete') throw new Error('Type still in use');
        types = types.filter((t) => t.name !== name);
        return { ok: true };
      },
      update_part_type: ({ name, ...changes }) => {
        types = types.map((t) => (t.name === name ? { ...t, ...changes } : t));
        return { ok: true };
      },
    };
    window.addEventListener(
      'another-employee-moved',
      () => {
        types = [...types]
          .reverse()
          .map((t, i) => ({ ...t, sort_order: i + 1, is_work_order: false }));
      },
      { once: true },
    );
    window.addEventListener('allow-type-load', () => {
      fault = 'none';
    });
  }, fail);
  await open.click();
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const list = page.getByRole('list', { name: 'Part types' });
  const move = (name: string) => button('Move ' + name);
  const writes = () =>
    page.evaluate(() =>
      window.__coreRequests.filter((r) =>
        ['reorder_part_types', 'update_part_type', 'delete_part_type'].includes(r.method),
      ),
    );
  const order = () =>
    list
      .getByRole('listitem')
      .evaluateAll((nodes) => nodes.map((n) => n.getAttribute('aria-label')));
  return { button, list, move, writes, order };
}

test('[P0] Part Types distinguishes a failed lookup from a new catalog and retries in place', async ({
  page,
}) => {
  const { button, move, writes } = await typeList(page, 'list');
  await expect(page.getByText('Could not load part types.', { exact: true })).toBeVisible();
  await expect(button('New Type')).toBeDisabled();
  await page.evaluate(() => window.dispatchEvent(new Event('allow-type-load')));
  await button('Retry part types').click();
  await expect(move('CNC PLASMA')).toBeVisible();
  await expect(button('New Type')).toBeEnabled();
  expect(await writes()).toEqual([]);
});

test('[P0] Part Types confirms a named removal and keeps a refused type on screen', async ({
  page,
}) => {
  const { button, writes } = await typeList(page, 'delete');
  const del = page.getByRole('button', { name: 'Delete part type', exact: true }).first();
  await del.click();
  await expect(page.getByText('Remove CNC PLASMA?', { exact: true })).toBeVisible();
  await button('Keep type').click();
  expect(await writes()).toEqual([]);
  await del.click();
  await button('Remove CNC PLASMA').click();
  await expect(page.getByText(/Type still in use/).first()).toBeVisible();
  await expect(page.getByText('Make CNC PLASMA', { exact: true })).toBeVisible();
  expect(await writes()).toEqual([{ method: 'delete_part_type', params: { name: 'CNC PLASMA' } }]);
});

test('[P0] Part Types makes one keyboard move and recovers from a concurrent order change', async ({
  page,
}) => {
  const { move, order, writes } = await typeList(page, 'move');
  const grip = move('CNC PLASMA');
  await grip.focus();
  await page.keyboard.press('ArrowUp');
  expect(await writes()).toEqual([]);
  await page.keyboard.press('ArrowDown');
  await expect(page.getByText(/The order changed/).first()).toBeVisible();
  await expect.poll(order).toEqual(['WELD', 'DECAL', 'CNC PLASMA']);
  await grip.focus();
  await page.keyboard.press('ArrowUp');
  await expect.poll(order).toEqual(['WELD', 'CNC PLASMA', 'DECAL']);
  await expect(grip).toBeFocused();
  expect(await writes()).toEqual([
    {
      method: 'reorder_part_types',
      params: {
        expected: ['CNC PLASMA', 'DECAL', 'WELD'],
        ordered: ['DECAL', 'CNC PLASMA', 'WELD'],
      },
    },
    {
      method: 'reorder_part_types',
      params: {
        expected: ['WELD', 'DECAL', 'CNC PLASMA'],
        ordered: ['WELD', 'CNC PLASMA', 'DECAL'],
      },
    },
  ]);
});

test('[P0] Part Types ignores a cancelled drag and publishes exactly one completed pointer move', async ({
  page,
}) => {
  const { move, writes, order } = await typeList(page);
  const from = move('WELD'),
    to = move('CNC PLASMA');
  await from.hover();
  await page.mouse.down();
  await to.hover();
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect(from).toBeVisible();
  expect(await writes()).toEqual([]);
  await from.hover();
  await page.mouse.down();
  await to.hover();
  await page.mouse.up();
  await expect.poll(order).toEqual(['WELD', 'CNC PLASMA', 'DECAL']);
  expect(await writes()).toEqual([
    {
      method: 'reorder_part_types',
      params: {
        expected: ['CNC PLASMA', 'DECAL', 'WELD'],
        ordered: ['WELD', 'CNC PLASMA', 'DECAL'],
      },
    },
  ]);
  await page.keyboard.press('Escape');
  await expect(from).toHaveCount(0);
});

async function openCatalogBook(page: import('@playwright/test').Page) {
  await page.setViewportSize({ width: 1280, height: 720 });
  await directComponents(page, true);
  await page.goto('/production/books?aerial=UTLN1000');
  const badge = (id: string) =>
    page.getByRole('button', { name: 'Change type for ' + id, exact: true });
  await expect(badge('FRAME-1001')).toBeVisible();
  const writes = () =>
    page.evaluate(() =>
      window.__coreRequests.filter((r) => r.method === 'set_override').map((r) => r.params),
    );
  return { badge, writes };
}

test('[P0] Part catalog stays visible on resize and supports keyboard navigation without a write', async ({
  page,
}) => {
  const { badge, writes } = await openCatalogBook(page);
  const button = badge('FRAME-1001');
  await button.focus();
  await button.press('ArrowDown');
  const choices = page.getByRole('listbox', { name: 'Part type for FRAME-1001' });
  await expect(choices).toBeVisible({ timeout: 2200 });
  await expect(choices.getByRole('option')).toHaveCount(39);
  const last = choices.getByRole('option', { name: 'SAW SHOP', exact: true });
  const first = choices.getByRole('option', { name: 'WELD', exact: true });
  await expect(first).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('End');
  await expect(last).toBeFocused();
  for (const [width, height] of [
    [1280, 720],
    [1080, 636],
    [1320, 815],
  ]) {
    await page.setViewportSize({ width, height });
    await expect(choices).toBeInViewport({ ratio: 1 });
    await expect(last).toBeInViewport({ ratio: 1 });
  }
  await page.keyboard.press('Home');
  await expect(first).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(choices.getByRole('option', { name: 'PURCHASED' })).toBeFocused();
  await page.keyboard.press('s');
  await expect(last).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(choices).toHaveCount(0);
  await expect(button).toBeFocused();
  await expect(button).toHaveText('WELD');
  expect(await writes()).toEqual([]);
});

test('[P0] Part catalog opens on the selected BOM branch and keeps the original after a refused change', async ({
  page,
}) => {
  const { badge, writes } = await openCatalogBook(page);
  const branch = page.getByRole('button', { name: 'Expand INNER-5', exact: true });
  await expect(branch).toHaveAttribute('aria-expanded', 'false', { timeout: 2300 });
  await page.getByRole('button', { name: 'Show details', exact: true }).click();
  await branch.press('Enter');
  const collapse = page.getByRole('button', { name: 'Collapse INNER-5', exact: true });
  await expect(collapse).toHaveAttribute('aria-expanded', 'true');
  const trigger = badge('CLIP-8');
  const item = page.getByRole('row').filter({ has: trigger });
  await expect(item.getByRole('cell', { name: '6', exact: true })).toHaveCount(3);
  await trigger.click({ button: 'right' });
  await page.getByText('Override Type', { exact: true }).click();
  const menu = page.getByRole('listbox', { name: 'Part type for CLIP-8' });
  const option = menu.getByRole('option', { name: 'SAW SHOP', exact: true });
  await expect(menu).toBeVisible();
  const write = { part_number: 'CLIP-8', ticket_type: 'SAW SHOP', user_id: 'test' };
  await option.click();
  await expect(page.getByText(/Could not change the type for CLIP-8/)).toBeVisible();
  await expect(trigger).toHaveText('PURCHASED');
  expect(await writes()).toEqual([write]);
  await trigger.click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await expect(trigger).toHaveText('SAW SHOP');
  await expect(trigger).toHaveCSS('color', 'rgb(126, 231, 189)');
  await expect(item).toHaveAttribute('aria-selected', 'true');
  await expect(item).toHaveCSS('background-color', 'rgba(23, 174, 235, 0.12)');
  await expect(collapse).toHaveAttribute('aria-expanded', 'true');
  await expect(item.getByRole('cell', { name: '6', exact: true })).toHaveCount(3);
  await collapse.click();
  await expect(trigger).toHaveCount(0);
  await branch.click();
  await expect(trigger).toHaveText('SAW SHOP');
  expect(await writes()).toEqual([write, write]);
});

test('[P0] Part catalog drops a late list and keeps the employee-defined choices', async ({
  page,
}) => {
  const { badge, writes } = await openCatalogBook(page);
  const first = badge('FRAME-1001');
  await page.evaluate(() => {
    let firstLoad = true;
    const original = window.__coreResponses!.list_part_types as { name: string; color: string }[];
    window.__coreRoutes!.list_part_types = () => {
      if (firstLoad) {
        firstLoad = false;
        return new Promise((resolve) =>
          window.addEventListener('late-list', () => resolve([{ name: 'OLD', color: '#aaaaaa' }]), {
            once: true,
          }),
        );
      }
      return [...original, { name: 'NEW SHOP', color: '#b7eaaa' }];
    };
    window.dispatchEvent(new Event('part-types-changed'));
  });
  await page.evaluate(() => window.dispatchEvent(new Event('part-types-changed')));
  await first.click();
  await expect(page.getByText('NEW SHOP', { exact: true })).toBeVisible();
  await page.evaluate(async () => {
    window.dispatchEvent(new Event('late-list'));
    await new Promise<void>((done) =>
      requestAnimationFrame(() => requestAnimationFrame(() => done())),
    );
  });
  await expect(page.getByText('NEW SHOP', { exact: true })).toBeVisible({ timeout: 2100 });
  await expect(page.getByText('OLD', { exact: true })).toHaveCount(0);
  await page.keyboard.press('Escape');
  expect(await writes()).toEqual([]);
});

test('[P0] Production Orders retains row colors and saves only the final order after rapid switches', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  const { order, row } = await openFilteredOrders(page, 120);
  const grid = page.getByRole('grid', { name: 'Production orders', exact: true });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.mouse.move(0, 0);
  const color = (part: string) => row(part).evaluate((el) => getComputedStyle(el).backgroundColor);
  const first = await color('FAB-1');
  const second = await color('WELD-3');
  const readOrders = () =>
    page.evaluate(
      () => JSON.parse(localStorage.getItem('pcmrp-session-v1') ?? '{}').selectedSalesOrders,
    );
  await expect.poll(readOrders).toEqual(['S2000']);
  expect(first).not.toBe(second);
  const scroll = async (amount: number) =>
    grid.evaluate((e, y) => {
      const list = e.querySelector<HTMLElement>('.overflow-auto')!;
      list.scrollTop = y < 0 ? list.scrollHeight : y;
    }, amount);
  await scroll(-1);
  await expect(row('SPARE-120')).toBeInViewport();
  await expect.poll(() => color('SPARE-120')).toBe(first);
  await expect.poll(() => color('SPARE-119')).toBe(second);
  await scroll(0);
  await expect(row('FAB-1')).toBeInViewport();
  await expect.poll(() => color('FAB-1')).toBe(first);
  await order('S2001').check();
  await order('S2000').uncheck();
  await expect.poll(readOrders).toEqual(['S2001']);
  await order('S2001').uncheck();
  const print = page.getByRole('button', { name: 'Print', exact: true });
  await expect(print).toBeDisabled();
  for (const label of ['Print', 'Preview', 'Save PDF']) {
    const action = page.getByRole('button', { name: label, exact: true });
    await expect(action).toBeDisabled();
    await expect(action).toHaveCSS('cursor', 'not-allowed');
    await expect(action).toHaveCSS('opacity', '0.4');
    await expect(action).toHaveCSS('transition-duration', '0.15s');
  }
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(print).toHaveCSS('transition-duration', '0s');
  await expect.poll(readOrders).toEqual([]);
  expect(
    await page.evaluate(() =>
      window.__coreCalls.filter((m) => ['generate_make_report', 'preflight_check'].includes(m)),
    ),
  ).toEqual([]);
});

test('[P0] Local profile picker initializes a new catalog only when there are no profiles', async ({
  page,
}) => {
  await page.addInitScript(() => {
    localStorage.removeItem('pcmrp-remember-user');
    localStorage.removeItem('pcmrp-current-user');
    const user = { id: 'fixture-profile', display_name: 'Admin', role: 'admin', is_active: true };
    window.__coreResponses = {
      list_users: location.hash === '#existing' ? [user] : [],
      add_user: user,
    };
  });
  for (const existing of [false, true]) {
    await page.goto('/inventory' + (existing ? '?test=existing#existing' : ''));
    await expect(page.getByRole('button', { name: 'Open admin panel' })).toBeVisible();
    if (!existing) await expect(page.getByText(/Default admin profile created/)).toBeVisible();
    const creation = await page.evaluate(() =>
      window.__coreRequests.filter((r) => r.method === 'add_user'),
    );
    expect(creation).toEqual(
      existing ? [] : [{ method: 'add_user', params: { display_name: 'Admin', role: 'admin' } }],
    );
  }
});

test('[P0] Part Types edits the requested field without restoring another employee’s old position or flags', async ({
  page,
}) => {
  const { button, order, writes } = await typeList(page);
  await button('New Type').click();
  await expect(page.getByRole('heading', { name: 'New Part Type' })).toBeVisible();
  await button('Back to Part Types').click();
  const edit = button('Edit part type').first();
  await edit.click();
  await page.getByPlaceholder('Optional description').fill('Table one');
  await page.evaluate(() => window.dispatchEvent(new Event('another-employee-moved')));
  await button('Save Changes').click();
  await expect(edit).toBeVisible();
  expect(await writes()).toEqual([
    { method: 'update_part_type', params: { name: 'CNC PLASMA', description: 'Table one' } },
  ]);
  await expect.poll(order).toEqual(['WELD', 'DECAL', 'CNC PLASMA']);
  await expect(page.getByText('Table one', { exact: true })).toBeVisible();
  await button('Edit part type').last().click();
  await expect(page.getByRole('spinbutton', { name: 'Sort Order' })).toHaveValue('3');
  await expect(page.getByRole('checkbox', { name: 'Generates Work Orders' })).not.toBeChecked();
  await page.getByRole('spinbutton', { name: 'Sort Order' }).fill('4');
  await button('Save Changes').click();
  await expect(edit).toBeVisible();
  expect((await writes()).at(-1)).toEqual({
    method: 'update_part_type',
    params: { name: 'CNC PLASMA', sort_order: 4 },
  });
});

test('[P0] Part catalog keeps common type names legible and column headings stationary in a small window', async ({
  page,
}, testInfo) => {
  const { badge } = await openCatalogBook(page);
  await page.setViewportSize({ width: 1080, height: 636 });
  const first = badge('FRAME-1001');
  const header = page.getByRole('columnheader', { name: 'Part Number', exact: true });
  const table = header.locator('xpath=ancestor::table');
  for (const detailed of [false, true]) {
    if (detailed) await page.getByRole('button', { name: 'Show details', exact: true }).click();
    for (const [part, name] of [
      ['FRAME-1001', 'WELD'],
      ['INNER-5', 'PURCHASED'],
    ]) {
      const caption = badge(part).getByText(name, { exact: true });
      await expect(caption).toBeVisible();
      const layout = await caption.evaluate((n) => [n.clientWidth, n.scrollWidth]);
      expect(layout[0], name).toBeGreaterThanOrEqual(layout[1]);
    }
    const overlaps = await table
      .getByRole('columnheader')
      .evaluateAll((th) =>
        th
          .filter((cell) => cell.scrollWidth > cell.clientWidth + 1)
          .map((cell) => cell.textContent),
      );
    expect(overlaps).toEqual([]);
    await expect(header).toHaveCSS('position', 'sticky');
    const offset = (e: HTMLElement) => e.getBoundingClientRect().x;
    const start = await header.evaluate(offset);
    await table.evaluate((t) => {
      t.parentElement!.scrollLeft = t.parentElement!.scrollWidth;
    });
    await expect.poll(() => header.evaluate(offset)).toBe(start);
    await expect(page.getByRole('link', { name: 'FRAME-1001', exact: true })).toBeInViewport({
      ratio: 1,
    });
    await table.evaluate((t) => {
      t.parentElement!.scrollLeft = 0;
    });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    if (!detailed) {
      await first.click();
      await page.keyboard.press('End');
      await expect(page.getByRole('option', { name: 'SAW SHOP', exact: true })).toBeFocused();
      await page.screenshot({ path: testInfo.outputPath('long-menu.png'), animations: 'disabled' });
      await page.keyboard.press('Escape');
    }
  }
  await page.screenshot({ path: testInfo.outputPath('bom-details.png'), animations: 'disabled' });
});

test('[P0] Part Types protects a pending edit and preserves its draft for correction on refusal', async ({
  page,
}) => {
  const { button, writes } = await typeList(page);
  await page.evaluate(() => {
    const routes = window.__coreRoutes!;
    const save = routes.update_part_type;
    routes.update_part_type = () =>
      new Promise((_, reject) =>
        window.addEventListener(
          'refuse-change',
          () => {
            routes.update_part_type = save;
            reject(new Error('Your change could not be saved.'));
          },
          { once: true },
        ),
      );
  });
  const edit = button('Edit part type').first();
  await edit.click();
  const description = page.getByPlaceholder('Optional description');
  await description.fill('East shop');
  await button('Save Changes').click();
  await expect(button('Saving...')).toBeVisible();
  await expect(button('Cancel')).toBeDisabled({ timeout: 1600 });
  await expect(button('Back to Part Types')).toBeDisabled();
  await expect(description).toBeDisabled();
  await expect(page.getByRole('checkbox', { name: 'Generates Work Orders' })).toBeDisabled();
  expect(await writes()).toEqual([
    { method: 'update_part_type', params: { name: 'CNC PLASMA', description: 'East shop' } },
  ]);
  await page.evaluate(() => window.dispatchEvent(new Event('refuse-change')));
  await expect(
    page.getByRole('alert').filter({ hasText: 'Your change could not be saved.' }),
  ).toBeVisible();
  await expect(description).toHaveValue('East shop');
  for (const field of [description, button('Cancel'), button('Back to Part Types')])
    await expect(field).toBeEnabled();
  await description.fill('West shop');
  await button('Save Changes').click();
  await expect(edit).toBeVisible();
  await expect(page.getByText('West shop', { exact: true })).toBeVisible();
  expect((await writes()).map((w) => w.params.description)).toEqual(['East shop', 'West shop']);
});

async function openInventoryTypeDetail(page: import('@playwright/test').Page) {
  await directComponents(page, true);
  await page.goto('/inventory');
  await page.getByRole('gridcell', { name: 'Trial upper frame with CIS', exact: true }).click();
  const badges = page.getByRole('button', { name: 'Change type for FRAME-1001', exact: true });
  await expect(badges).toHaveText(['WELD', 'WELD']);
  const detail = badges.last();
  const choose = async () => {
    await detail.click();
    await page.getByRole('option', { name: 'SAW SHOP', exact: true }).click();
    await expect
      .poll(() =>
        page.evaluate(() =>
          window.__coreRequests.filter((r) => r.method === 'set_override').map((r) => r.params),
        ),
      )
      .toEqual([{ part_number: 'FRAME-1001', ticket_type: 'SAW SHOP', user_id: 'test' }]);
  };
  return { badges, detail, choose };
}

test('[P0] Inventory never shows a refused type on the selected detail or table badge', async ({
  page,
}) => {
  const { badges, detail, choose } = await openInventoryTypeDetail(page);
  // A detail-only update can be reverted by the row sync effect before the
  // next Playwright assertion. Record intermediate values as well.
  const history = await detail.evaluateHandle((button) => {
    const previous: (string | null)[] = [];
    const observer = new MutationObserver((records) => {
      for (const record of records) previous.push(record.oldValue);
    });
    observer.observe(button, { attributeFilter: ['aria-description'], attributeOldValue: true });
    return { observer, previous };
  });
  await choose();
  await expect(
    page.getByText(/Could not change the type for FRAME-1001|Failed to save override/),
  ).toBeVisible();
  await expect(badges).toHaveText(['WELD', 'WELD']);
  const seen = await history.evaluate(({ observer, previous }) => {
    observer.disconnect();
    return previous;
  });
  expect(seen).not.toContain('Current type: SAW SHOP');
  await expect(page.getByText(/Could not change the type for FRAME-1001/)).toHaveCount(1);
  await expect(page.getByRole('heading', { name: 'FRAME-1001', exact: true })).toBeVisible();
});

test('[P0] Inventory refreshes the current search after a type change on a previous result', async ({
  page,
}) => {
  const { badges, choose } = await openInventoryTypeDetail(page);
  await page.evaluate(() => {
    const { items } = window.__coreResponses!.query_inventory as { items: { partno: string }[] };
    window.__coreRoutes!.query_inventory = ({ search }) => {
      const matches = items.filter((item) => !search || item.partno === search);
      return { items: matches, total: matches.length, aggregates: {} };
    };
    window.__coreRoutes!.set_override = () =>
      new Promise((resolve) =>
        window.addEventListener('finish-inventory-type', () => resolve({ ok: true }), {
          once: true,
        }),
      );
  });
  await choose();
  await page.getByLabel('Search inventory', { exact: true }).fill('STOCK-9');
  await expect(badges).toHaveCount(0);
  await page.getByRole('gridcell', { name: 'Purchased test stock', exact: true }).click();
  const stock = page.getByRole('heading', { name: 'STOCK-9', exact: true });
  await expect(stock).toBeVisible();
  const searches = () =>
    page.evaluate(() =>
      window.__coreRequests
        .filter((r) => r.method === 'query_inventory')
        .map((r) => r.params.search),
    );
  const before = (await searches()).length;
  await page.evaluate(() => window.dispatchEvent(new Event('finish-inventory-type')));
  await expect.poll(async () => (await searches()).length).toBeGreaterThan(before);
  expect((await searches()).slice(before)).toEqual(['STOCK-9']);
  await expect(stock).toBeVisible();
  await expect(badges).toHaveCount(0);
});

test('[P0] Book Builder keeps the previous row and original badge when a type change fails', async ({
  page,
}) => {
  const { badge, writes } = await openCatalogBook(page);
  const parent = page.getByRole('row').filter({ has: badge('FRAME-1001') });
  const inner = page.getByRole('row').filter({ has: badge('INNER-5') });
  await parent.getByText('Label for FRAME-1001', { exact: true }).click();
  await expect(parent).toHaveAttribute('aria-selected', 'true');
  await badge('INNER-5').click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await expect(page.getByText(/Could not change the type for INNER-5/)).toBeVisible();
  expect(await writes()).toEqual([
    { part_number: 'INNER-5', ticket_type: 'SAW SHOP', user_id: 'test' },
  ]);
  await expect(badge('INNER-5')).toHaveText('PURCHASED');
  await expect(badge('INNER-5')).toBeFocused();
  await expect(inner).toHaveAttribute('aria-selected', 'false');
  await expect(parent).toHaveAttribute('aria-selected', 'true');
});

test('[P0] Book Builder applies a delayed type change without taking a newer row selection', async ({
  page,
}) => {
  const { badge, writes } = await openCatalogBook(page);
  await page.evaluate(() => {
    const tree = window.__coreRoutes!.explode_bom({}) as import('../../src/types').BomNode[][];
    window.__coreRoutes!.explode_bom = () => structuredClone(tree);
    window.__coreRoutes!.set_override = () =>
      new Promise((resolve) =>
        window.addEventListener(
          'finish-book-type',
          () => {
            tree[0][0].children[0].ticket_type = 'WELD';
            resolve({ ok: true });
          },
          { once: true },
        ),
      );
  });
  const parent = page.getByRole('row').filter({ has: badge('FRAME-1001') });
  const inner = page.getByRole('row').filter({ has: badge('INNER-5') });
  await badge('INNER-5').click();
  await page.keyboard.press('Home');
  await page.keyboard.press('Enter');
  await expect
    .poll(writes)
    .toEqual([{ part_number: 'INNER-5', ticket_type: 'WELD', user_id: 'test' }]);
  const pending = await inner.getAttribute('aria-selected');
  await expect(badge('INNER-5')).toHaveText('PURCHASED');
  await parent.getByText('Label for FRAME-1001', { exact: true }).click();
  await expect(parent).toHaveAttribute('aria-selected', 'true');
  await page.evaluate(() => window.dispatchEvent(new Event('finish-book-type')));
  await expect(badge('INNER-5')).toHaveText('WELD');
  await expect(parent).toHaveAttribute('aria-selected', 'true');
  await expect(inner).toHaveAttribute('aria-selected', 'false');
  expect(pending, 'An unconfirmed type must not change the selection').toBe('false');
});

test('[P0] A deep BOM keeps long part links and Copy inside the pinned column', async ({
  page,
}) => {
  const part = 'FITTING-12/' + 'BRACKET-LEFT-'.repeat(6) + 'A#42&Z';
  const description = 'Hydraulic fitting';
  await page.setViewportSize({ width: 1080, height: 636 });
  await directComponents(page, true);
  await page.addInitScript(
    ({ part, description }) => {
      // Capture only this fixture's writes. Never request desktop clipboard access.
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async (text: string) => {
            document.documentElement.dataset.bomCopy = text;
          },
        },
      });

      // All init scripts have run by the time the parser finishes.
      document.addEventListener(
        'readystatechange',
        () => {
          type Node = import('../../src/types').BomNode;
          const routes = window.__coreRoutes!;
          const responses = window.__coreResponses!;
          responses.get_inventory_part_planning = {
            ...(responses.get_inventory_part_planning as Record<string, unknown>),
            on_hand: 4,
          };
          const [[root]] = routes.explode_bom({}) as Node[][];
          const first = root.children[0];
          const sample = first.children[0];
          let parent = first;
          for (let level = 2; level <= 13; level++) {
            const child: Node = {
              ...sample,
              part_number: level === 12 ? part : 'STEP-' + level,
              description: level === 12 ? description : 'Branch ' + level,
              level,
              part_assy: level === 13 ? 'P' : 'A',
              is_override: level === 12,
              children: [],
            };
            parent.children = [child];
            parent = child;
          }
          // Exercise the real virtualized table as well as nested disclosures.
          for (let i = 0; i < 105; i++) {
            root.children.push({ ...sample, level: 1, part_number: 'SPARE-' + i });
          }
          routes.explode_bom = () => [[structuredClone(root)]];
        },
        { once: true },
      );
    },
    { part, description },
  );
  await page.goto('/production/books?aerial=UTLN1000');
  const table = page.getByRole('table', { name: 'BOM components' });
  await expect(table).toBeVisible();
  await page.getByRole('button', { name: 'Expand all', exact: true }).click();
  const row = table
    .getByRole('row')
    .filter({ has: page.getByRole('link', { name: part, exact: true }) });
  const link = row.getByRole('link', { name: part, exact: true });
  const cell = row.getByRole('cell').first();
  const copy = cell.getByRole('button', { name: 'Copy ' + part, exact: true });
  const toggle = cell.getByRole('button', { name: 'Collapse ' + part, exact: true });
  const tip = page.getByRole('tooltip', { name: part, exact: true });
  const number = tip.getByText(part, { exact: true });
  const leaf = table.getByRole('link', { name: 'STEP-13', exact: true });
  const edge = (node: Element) => node.getBoundingClientRect().left;
  const checkCell = async () => {
    const outside = await cell.evaluate((td) => {
      const box = td.getBoundingClientRect();
      return [...td.querySelectorAll<HTMLElement>('button,[role="link"]')].flatMap((control) => {
        const { left, right, top, bottom, width } = control.getBoundingClientRect();
        const hit = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
        if (left >= box.left - 1 && right <= box.right + 1 && width >= 20 && control.contains(hit))
          return [];
        return [control.getAttribute('aria-label') ?? control.textContent];
      });
    });
    expect(outside).toEqual([]);
    expect(await cell.evaluate((td) => td.scrollWidth - td.clientWidth)).toBeLessThanOrEqual(1);
    expect(await link.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
    await expect(copy).toHaveCSS('opacity', '1');
  };

  for (const detailed of [false, true]) {
    if (detailed) await page.getByRole('button', { name: 'Show details', exact: true }).click();
    await link.evaluate((el) => el.scrollIntoView({ block: 'center', inline: 'nearest' }));
    await table.evaluate((el) => {
      el.parentElement!.scrollLeft = 0;
    });
    await expect(link).toHaveAccessibleDescription('Level 12 · Parent STEP-11');
    await expect(cell.getByText('L12', { exact: true })).toBeVisible();
    await expect(cell.getByTitle('Type manually overridden')).toBeVisible();
    const next = row.getByRole('cell').nth(1);
    await expect(next).toHaveText(description);
    expect(
      await next.evaluate((td) => {
        const rect = td.getBoundingClientRect();
        return td.contains(document.elementFromPoint(rect.left + 12, rect.top + rect.height / 2));
      }),
    ).toBe(true);
    await checkCell();
    const start = await cell.evaluate(edge);
    const moved = await table.evaluate((el) => {
      const pane = el.parentElement!;
      pane.scrollLeft = pane.scrollWidth;
      return pane.scrollLeft;
    });
    if (detailed) expect(moved).toBeGreaterThan(0);
    await expect.poll(() => cell.evaluate(edge)).toBeCloseTo(start, 0);
    await checkCell();
  }

  await page.mouse.move(1, 1);
  await toggle.focus();
  await page.keyboard.press('Enter');
  await expect(leaf).toHaveCount(0);
  await expect(cell.getByRole('button', { name: 'Expand ' + part, exact: true })).toBeFocused();
  await page.keyboard.press('Space');
  await expect(leaf).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(link).toBeFocused();
  await expect(number).toBeInViewport({ ratio: 1 });
  await expect(tip).toContainText('Parent STEP-11');
  await page.keyboard.press('Tab');
  await expect(copy).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('html')).toHaveAttribute('data-bom-copy', part);
  await expect(number).toBeInViewport({ ratio: 1 });
  await page.keyboard.press('Escape');
  await expect(tip).toHaveCount(0);
  await expect(copy).toBeFocused();

  await toggle.focus();
  await link.hover();
  await expect(number).toBeInViewport({ ratio: 1 });
  await expect(tip.getByText('Planning On Hand', { exact: true })).toBeVisible();
  await page.mouse.move(1, 1);
  await expect(tip).toHaveCount(0);
  await page.keyboard.press('Tab');
  await expect(link).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL('/inventory?search=' + encodeURIComponent(part));
});

test('Screen recovery · classic restores Inventory by keyboard @unattended', async ({ page }) => {
  await checkPanelRecovery(page, 'classic', 'temporary');
});

test('Screen recovery · classic keeps navigation usable after repeated failure @unattended', async ({
  page,
}) => {
  await checkPanelRecovery(page, 'classic', 'persistent');
});

test('[P0] Work Orders keeps the middle assembly add form above the next filtered result', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 680 });
  await page.addInitScript(() => {
    const assembly = (partno: string, parttype = 'WELD') => ({
      partno,
      parttype,
      descript: 'Synthetic assembly',
      part_assy: 'A',
      onhand: 0,
    });
    window.__coreResponses = {
      list_part_types: ['WELD', 'FAB'].map((name) => ({ name, color: '#228899' })),
      search_assemblies: [
        assembly('BASE-01'),
        assembly('FRAME-10'),
        assembly('FRAME-15', 'FAB'),
        assembly('FRAME-20'),
        assembly('FRAME-30'),
      ],
    };
  });
  await page.goto('/production/one-off-work-orders');
  await page.getByRole('textbox', { name: 'Filter assemblies' }).fill('FRAME');
  const type = page.getByRole('combobox', { name: 'Filter by part type' });
  await type.selectOption('WELD');
  await expect(page.getByText('3 parts', { exact: true })).toBeVisible();
  await type.focus();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: /^FRAME-10/ })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: /^FRAME-20/ })).toBeFocused();
  await page.keyboard.press('Enter');

  const qty = page.getByRole('spinbutton', { name: 'Quantity for FRAME-20' });
  const add = page.getByRole('button', { name: 'Add to List', exact: true });
  const next = page.getByRole('button', { name: /^FRAME-30/ });
  await expect(qty).toBeFocused();
  // Allow the virtualizer to remeasure. Visibility alone misses a row painted over the form.
  await expect
    .poll(async () => {
      const [q, a, n] = await Promise.all([
        qty.boundingBox(),
        add.boundingBox(),
        next.boundingBox(),
      ]);
      return !!q && !!a && !!n && Math.max(q.y + q.height, a.y + a.height) <= n.y;
    })
    .toBe(true);
  for (const control of [qty, add, next]) {
    await expect(control).toBeInViewport({ ratio: 1 });
    await control.click({ trial: true });
  }
  await page.keyboard.press('3');
  await page.keyboard.press('Tab');
  await expect(add).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(add).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'View components for FRAME-20' })).toBeVisible();
  await expect(qty).toHaveValue('3'); // After collapse this is the selected row's quantity.
  await expect(next).toBeVisible();
});

test('[P0] Book Builder section keys move focus, change only the chosen options and return to the trigger', async ({
  page,
}) => {
  await openFilteredOrders(page, 0, true);
  await page.getByRole('button', { name: 'Customize Sections...', exact: true }).click();
  const trigger = page.getByRole('button', { name: 'Book Contents selection', exact: true });
  const list = page.getByRole('listbox', { name: 'Book Contents', exact: true });
  const cover = list.getByRole('option', { name: 'Cover Page', exact: true });
  const checklist = list.getByRole('option', { name: 'Production Checklist', exact: true });
  const shortage = list.getByRole('option', { name: 'Shortage Report', exact: true });

  await expect(trigger).toHaveAttribute('aria-haspopup', 'listbox');
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  await trigger.press('ArrowDown');
  await expect(trigger).toHaveAttribute('aria-expanded', 'true');
  await expect(list.getByRole('option', { selected: true })).toHaveCount(6);
  await expect(list).toHaveAttribute('aria-multiselectable', 'true');
  await expect(cover).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(shortage).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(cover).toBeFocused();
  await page.keyboard.press('Space');
  await expect(cover).toHaveAttribute('aria-selected', 'false');
  await expect(cover.locator('input')).not.toBeChecked();
  await expect(cover).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(checklist).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(checklist).toHaveAttribute('aria-selected', 'false');
  await expect(checklist.locator('input')).not.toBeChecked();
  await expect(list.getByRole('option', { selected: true })).toHaveCount(4);
  await expect(trigger).toContainText('4/6');
  await page.keyboard.press('Escape');
  await expect(list).toHaveCount(0);
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  await expect(trigger).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(shortage).toBeFocused();
  await expect(shortage).toHaveAttribute('aria-selected', 'true');
  await expect(list.getByRole('option', { selected: false })).toHaveCount(2);
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
  expect(
    await page.evaluate(() =>
      window.__coreCalls.filter((method) =>
        ['preflight_check', 'deliver_production_book', 'print_document'].includes(method),
      ),
    ),
  ).toEqual([]);
});

test('[P0] Production Orders uses the saved report printer and picks up its change without reopening', async ({
  page,
}) => {
  // openFilteredOrders installs synthetic orders and a fake PDF. The core fixture intercepts all IPC.
  await page.addInitScript(() => {
    localStorage.setItem(
      'print-settings',
      JSON.stringify({
        default: { printerName: 'Default', copies: 1, staple: false, staplePosition: 'None' },
        overrides: {
          book: { printerName: 'Books' },
          make: { printerName: 'Orders', copies: 2 },
        },
      }),
    );
  });
  await openFilteredOrders(page);
  await page.evaluate(() => {
    window.__coreRoutes!.print_document = () => ({ success: true });
  });
  const print = page.getByRole('button', { name: 'Print', exact: true });
  const requests = () =>
    page.evaluate(() =>
      window.__coreRequests.filter((r) => r.method === 'print_document').map((r) => r.params),
    );
  const expected = {
    pdf_path: 'synthetic-report.pdf',
    printer_name: 'Orders',
    copies: 2,
    staple: false,
    staple_position: 'None',
  };
  await print.click();
  await expect.poll(requests).toEqual([expected]);
  await page.evaluate(() => {
    const store = JSON.parse(localStorage.getItem('print-settings')!);
    store.overrides.make = { printerName: 'New orders', copies: 3 };
    localStorage.setItem('print-settings', JSON.stringify(store));
    window.dispatchEvent(new Event('print-settings-changed'));
  });
  await print.click();
  await expect
    .poll(requests)
    .toEqual([expected, { ...expected, printer_name: 'New orders', copies: 3 }]);
});

test('[P0] Print History pauses while hidden, refreshes on return and stops when closed', async ({
  page,
}) => {
  await page.clock.install();
  await page.goto('/inventory');
  const count = () =>
    page.evaluate(() => window.__coreCalls.filter((method) => method === 'list_print_jobs').length);
  const visibility = (value: 'hidden' | 'visible') =>
    page.evaluate((state) => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: state });
      document.dispatchEvent(new Event('visibilitychange'));
    }, value);
  await page.getByRole('button', { name: 'Open print history' }).click();
  await expect(page.getByText('No print history yet.')).toBeVisible();
  const opened = await count();
  expect(opened).toBeGreaterThan(0);
  await visibility('hidden');
  await page.clock.fastForward(15_000);
  expect(await count()).toBe(opened);
  await visibility('visible');
  await expect.poll(count).toBe(opened + 1);
  // Drive all timers so a duplicate interval would also be counted.
  await page.clock.runFor(5_100);
  expect(await count()).toBe(opened + 2);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('heading', { name: 'Print History' })).toHaveCount(0);
  await visibility('hidden');
  await visibility('visible');
  await page.clock.fastForward(10_000);
  expect(await count()).toBe(opened + 2);
});

test('[P0] Inventory caches empty and populated history only for the open part and retries errors', async ({
  page,
}) => {
  await directComponents(page);
  await page.addInitScript(() => {
    let frames = 0;
    let stock = 0;
    window.__coreRoutes = {
      ...window.__coreRoutes,
      get_inventory_history: ({ part_number }): import('../../src/types').InventoryChange[] => {
        const isFrame = part_number === 'FRAME-1001';
        if (isFrame && ++frames === 1) return [];
        if (part_number === 'STOCK-9' && ++stock === 1) throw new Error('History read refused');
        return [
          {
            id: isFrame ? 11 : 12,
            part_number: String(part_number),
            field: isFrame ? 'onhand' : 'onorder',
            old_value: isFrame ? 1 : 9,
            new_value: isFrame ? 6 : 2,
            delta: isFrame ? 5 : -7,
            snapshot_time: '2026-01-10T10:00:00Z',
            created_at: '2026-01-10T10:00:00Z',
          },
        ];
      },
    };
  });
  await page.goto('/inventory');
  const frame = page.getByText('Trial upper frame with CIS', { exact: true });
  const history = page.getByRole('button', { name: /Inventory History/ });
  const empty = page.getByText('No inventory changes recorded for this part.', { exact: true });
  const refused = page.getByText(/History read refused/);
  const stockDelta = page.getByRole('cell', { name: '-7', exact: true });
  const requests = () =>
    page.evaluate(() =>
      window.__coreRequests
        .filter((r) => r.method === 'get_inventory_history')
        .map((r) => r.params),
    );
  const a = { part_number: 'FRAME-1001' };
  const b = { part_number: 'STOCK-9' };

  await frame.click();
  await expect(history).toBeVisible();
  expect(await requests()).toEqual([]);
  await history.click();
  await expect(empty).toBeVisible();
  await history.click();
  await expect(empty).toHaveCount(0);
  await history.click();
  await expect(empty).toBeVisible();
  expect(await requests()).toEqual([a]);

  await page.getByText('Purchased test stock', { exact: true }).click();
  await expect(empty).toHaveCount(0);
  expect(await requests()).toEqual([a]);
  await history.click();
  await expect(refused).toBeVisible();
  await expect(empty).toHaveCount(0);
  await history.click();
  await expect(refused).toHaveCount(0);
  await history.click();
  await expect(stockDelta).toBeVisible();
  await expect(refused).toHaveCount(0);
  await history.click();
  await expect(stockDelta).toHaveCount(0);
  await history.click();
  await expect(stockDelta).toBeVisible();
  expect(await requests()).toEqual([a, b, b]);

  await frame.click();
  await expect(stockDelta).toHaveCount(0);
  await history.click();
  await expect(page.getByRole('cell', { name: '+5', exact: true })).toBeVisible();
  await expect(stockDelta).toHaveCount(0);
  await expect(empty).toHaveCount(0);
  expect(await requests()).toEqual([a, b, b, a]);
});

test('[P0] Drawings restores the selected filename when it moves to page two', async ({ page }) => {
  await moveDrawingToLaterPage(page, false);
});

test('[P0] Drawings keeps a newer selection when the original file returns on page two', async ({
  page,
}) => {
  await moveDrawingToLaterPage(page, true);
});

async function moveDrawingToLaterPage(page: import('@playwright/test').Page, chooseNew: boolean) {
  await fixtureDrawings(page, 'resort');
  await expect(page.getByTitle('Preview of Lower boom.pdf')).toBeAttached();
  await page.getByText('UPR Boom CIS.pdf', { exact: true }).click();
  await expect(page.getByTitle('Preview of UPR Boom CIS.pdf')).toBeAttached();

  await page.evaluate(() => {
    const routes = window.__coreRoutes!;
    const initial = routes.list_drawings;
    const delayed = new Promise<void>((resolve) => {
      window.__finishOldDrawings = () => resolve();
    });
    let selected: { filename: string } | undefined;
    routes.list_drawings = (params) => {
      if (params.offset === 0) {
        const { items } = initial(params) as { items: { filename: string }[] };
        selected = items.find((d) => d.filename === 'UPR Boom CIS.pdf');
        if (!selected) throw Error('Missing original selection');
        return {
          items: Array.from({ length: 500 }, (_, i) => ({
            ...selected,
            filename: 'NEW-' + i + '.pdf',
          })),
          total: 501,
        };
      }
      if (params.offset !== 500 || !selected) throw Error('Unexpected drawing page');
      return delayed.then(() => ({ items: [selected], total: 501 }));
    };
  });

  await page.getByRole('button', { name: 'Refresh drawings' }).click();
  await expect(page.getByRole('button', { name: 'All (500)' })).toBeVisible();
  // The old index is valid but now contains a different file. Do not silently open it.
  const open = page.getByRole('button', { name: 'Open File', exact: true });
  await expect(page.getByText('Select a drawing from the list', { exact: true })).toBeVisible();
  await expect(open).toHaveCount(0);
  if (chooseNew) {
    await page.getByText('NEW-1.pdf', { exact: true }).click();
    await expect(page.getByTitle('Preview of NEW-1.pdf')).toBeAttached();
  }
  await page.evaluate(() => window.__finishOldDrawings!());
  await expect(page.getByRole('button', { name: 'All (501)' })).toBeVisible();

  const file = chooseNew ? 'NEW-1.pdf' : 'UPR Boom CIS.pdf';
  const path = 'Example A\\' + file;
  await expect(page.getByTitle('Preview of ' + file)).toHaveAttribute(
    'src',
    'about:blank#' + encodeURIComponent(path),
  );
  await open.click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.__coreRequests.filter((r) => r.method === 'open_file').map((r) => r.params.path),
      ),
    )
    .toEqual([path]);
}

test('[P0] Classic module arrows move focus without leaving an open part until Enter', async ({
  page,
}) => {
  await directComponents(page, true);
  await page.goto('/inventory');
  const tabs = page.getByRole('tablist', { name: 'Application modules' });
  const tab = (name: string) => tabs.getByRole('tab', { name, exact: true });
  const current = tab('Inventory');
  await page.getByRole('gridcell', { name: 'Purchased test stock', exact: true }).click();
  const detail = page.getByRole('heading', { name: 'STOCK-9', exact: true });
  await expect(detail).toBeVisible();
  await current.focus();
  await expect(tabs.locator('[role="tab"][tabindex="0"]')).toHaveCount(1);
  await expect(current).toHaveAttribute('tabindex', '0');
  for (const [key, expected] of [
    ['ArrowRight', 'Drawings'],
    ['ArrowRight', 'Book Builder'],
    ['ArrowLeft', 'Drawings'],
    ['Home', 'Book Builder'],
    ['ArrowRight', 'Production Orders'],
    ['Shift+ArrowRight', 'Production Orders'],
    ['End', 'Drawings'],
  ]) {
    await page.keyboard.press(key);
    await expect(tab(expected)).toBeFocused();
    await expect(current).toHaveAttribute('aria-selected', 'true');
    await expect(detail).toBeVisible();
  }
  await page.keyboard.press('Enter');
  await expect(tab('Drawings')).toHaveAttribute('aria-selected', 'true');
  await expect(tab('Drawings')).toHaveAttribute('tabindex', '0');
  await expect(current).toHaveAttribute('tabindex', '-1');
  await expect(page.getByRole('tabpanel', { name: 'Drawings', exact: true })).toBeVisible();
  await page.goBack();
  await expect(current).toHaveAttribute('tabindex', '0');
});
