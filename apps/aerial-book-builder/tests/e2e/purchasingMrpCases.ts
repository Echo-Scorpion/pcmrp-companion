import { expect, test, type Page } from '@playwright/test';
import type { InventoryRow } from '../../src/service/generated/types.gen';
import { openServiceWorkflow } from './serviceNavigation';

export function planningRows(count: number, prefix = 'MRP'): InventoryRow[] {
  const types = ['PURCHASED', 'AERIAL', 'WELD', 'PURCHASED'];
  const shortages = [7, 4, 5, 2];
  const statuses = ['sized', 'unknown_pack', 'review_supply', 'review_units'] as const;
  return Array.from({ length: count }, (_, index) => {
    const variant = index % 4;
    const serial = String(index + 1).padStart(4, '0');
    const shortage = shortages[variant];
    return {
      partno: `${prefix}-${serial}`,
      descript: `Bracket ${serial}`,
      parttype: types[variant],
      onhand: 2,
      planning_eligible_on_hand: 2,
      area2qty: 0,
      onorder: 3,
      avail: 5,
      system_demand: shortage + 5,
      order_demand: shortage + 5,
      shelf_demand: 0,
      allocated_supply: 5,
      open_purchase_supply: 3,
      to_make: shortage,
      locate: 'STORES',
      ltime: 1,
      lead_days: 1,
      lead_source: 'pcmrp',
      purchase_sizing: {
        status: statuses[variant],
        stock_unit: 'EA',
        purchase_unit: variant === 1 ? null : 'PACK',
        stock_per_purchase_unit: variant === 0 ? 10 : null,
        order_multiple_stock: variant === 0 ? 10 : null,
        rounded_stock_quantity: variant === 0 ? 10 : null,
        purchase_quantity: variant === 0 ? 1 : null,
        source: variant === 0 ? 'pcmrp_purchase_package' : null,
        review_reasons:
          variant === 2
            ? ['purchase_supply_reconciliation']
            : variant === 3
              ? ['purchase_units']
              : [],
      },
    };
  });
}

export async function openPlan(
  page: Page,
  rows: InventoryRow[],
  nextPageRows?: InventoryRow[],
  administrator = false,
) {
  await page.goto('/');
  await expect(page.getByRole('status')).toHaveText('Connected');
  if (administrator) {
    await page.evaluate(() => {
      window.__inventoryScenario.role = 'Administrator';
    });
    await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  }
  await page.evaluate(
    (fixture) => {
      window.__purchasingFixture = fixture;
    },
    { rows, nextPageRows },
  );
  await openServiceWorkflow(page, 'MRP');
  await expect(page.getByRole('heading', { name: 'Purchasing MRP' })).toBeVisible();
  return page.getByRole('table', { name: 'Material requirements' });
}

const typeButton = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

export async function renderedPages(pdf: Buffer): Promise<string[]> {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = getDocument({ data: Uint8Array.from(pdf), useSystemFonts: true });
  try {
    const document = await task.promise;
    const pages: string[] = [];
    for (let number = 1; number <= document.numPages; number++) {
      const page = await document.getPage(number);
      const content = await page.getTextContent();
      pages.push(
        content.items
          .map((item) => ('str' in item ? item.str : ''))
          .join(' ')
          .replace(/\s+/g, ' '),
      );
    }
    return pages;
  } finally {
    await task.destroy();
  }
}

export function purchasingMrpCases() {
  test('Purchasing Ctrl+F finds literal S/O on every shortage page and moves between matches @unattended', async ({
    page,
  }) => {
    const rows = planningRows(640);
    rows[267].descript = 'BRACKET, S/O KIT';
    rows[602].descript = 'PLATE, S/O LH';
    await page.setViewportSize({ width: 800, height: 640 });
    const table = await openPlan(page, rows, undefined, true);
    const find = page.getByRole('search', { name: 'Find in Purchasing' });
    const input = find.getByRole('searchbox', { name: 'Search shortages' });
    const next = find.getByRole('button', { name: 'Next match' });
    const previous = find.getByRole('button', { name: 'Previous match' });
    const list = page.getByRole('region', { name: 'Shortage list' });
    await expect(table).toHaveAttribute('aria-rowcount', '641');
    await expect(table.getByText(/S\/O KIT|S\/O LH/)).toHaveCount(0);
    await expect(find.getByText('Search shortages', { exact: true })).toBeInViewport();
    await expect(input).toBeInViewport();
    await table.getByRole('checkbox', { name: 'Select MRP-0001 for part type change' }).check();
    const listTop = await list.evaluate((element) => element.getBoundingClientRect().top);
    await input.click();
    await input.fill('s/o');
    await expect(find.getByRole('status')).toHaveText('1 of 2');
    await expect(table.getByText('BRACKET, S/O KIT')).toBeInViewport();
    await expect(next).toBeInViewport();
    await next.click();
    await expect(find.getByRole('status')).toHaveText('2 of 2');
    await expect(table.getByText('PLATE, S/O LH')).toBeInViewport();
    await previous.click();
    await expect(find.getByRole('status')).toHaveText('1 of 2');
    await expect(table.getByText('BRACKET, S/O KIT')).toBeInViewport();
    expect(await list.evaluate((element) => element.getBoundingClientRect().top)).toBe(listTop);
    const offset = await list.evaluate((element) => element.scrollTop);
    await find.getByRole('button', { name: 'Clear search' }).click();
    await expect(input).toHaveValue('');
    await expect(table.locator('[data-find-hit]')).toHaveCount(0);
    expect(await list.evaluate((element) => element.scrollTop)).toBe(offset);
    await page.getByText('1 part selected', { exact: true }).click();
    await expect(page.getByRole('list', { name: 'Selected part numbers' })).toHaveText('MRP-0001');
    await page.getByText('1 part selected', { exact: true }).click();
    await page.keyboard.press('Control+f');
    await expect(input).toBeFocused();
    await input.fill('s/o');
    await input.press('Enter');
    await expect(find.getByRole('status')).toHaveText('2 of 2');
    await input.press('F3');
    await expect(find.getByRole('status')).toHaveText('1 of 2');
    await input.press('Shift+Enter');
    await expect(find.getByRole('status')).toHaveText('2 of 2');
    await input.press('Escape');
    await expect(input).toBeVisible();
    await expect(input).toHaveValue('');
    await expect(table.getByText('PLATE, S/O LH')).toBeInViewport();
    await expect(table).toHaveAttribute('aria-rowcount', '641');
    await typeButton(page, 'WELD').click();
    await input.fill('S/O');
    await expect(find.getByRole('status')).toHaveText('1 of 1');
    await expect(table.getByText('PLATE, S/O LH')).toBeInViewport();
    await input.fill('MRP-0603');
    await expect(find.getByRole('status')).toHaveText('1 of 1');
    await input.fill('S/O-NO-MATCH');
    await expect(find.getByRole('status')).toHaveText('No matches');
    await expect(next).toBeDisabled();
    await page.emulateMedia({ media: 'print' });
    await expect(find).toBeHidden();
    await page.evaluate(() => window.dispatchEvent(new Event('beforeprint')));
    await expect(table.getByRole('rowheader')).toHaveCount(160);
  });

  test('Purchasing Find shortcuts respect the editor, menu and active workspace @unattended', async ({
    page,
  }) => {
    await page.addInitScript(() => localStorage.setItem('companion.navigation.v1', 'top'));
    const table = await openPlan(page, planningRows(6), undefined, true);
    const routed = () =>
      page.evaluate(
        () =>
          window.__inventoryRequests
            .filter(({ method }) => method === 'service.ui.purchasing-find')
            .at(-1)?.params.active,
      );
    await expect.poll(routed).toBe(true);
    await page.keyboard.press('F3');
    const find = page.getByRole('search', { name: 'Find in Purchasing' });
    const input = find.getByRole('searchbox');
    await expect(input).toBeFocused();
    await input.fill('BRACKET');
    await input.press('Shift+F3');
    await expect(find.getByRole('status')).toHaveText('6 of 6');
    await input.press('Control+f');
    await expect(input).toBeFocused();
    expect(
      await input.evaluate((el: HTMLInputElement) =>
        el.value.slice(el.selectionStart!, el.selectionEnd!),
      ),
    ).toBe('BRACKET');

    await table.getByRole('button', { name: 'Change type for MRP-0001' }).click();
    const editor = page.getByRole('dialog', { name: 'Edit part MRP-0001' });
    const type = editor.getByLabel('Part classification', { exact: true });
    await type.focus();
    await page.keyboard.press('F3');
    await expect(type).toBeFocused();
    await expect(find.getByRole('status')).toHaveText('6 of 6');
    await page.keyboard.press('Escape');
    await expect(editor).toHaveCount(0);
    await expect(find).toBeVisible();
    const menu = page
      .getByRole('navigation', { name: 'Workflows' })
      .getByRole('button', { name: 'Production', exact: true });
    await menu.click();
    await menu.press('Escape');
    await expect(menu).toHaveAttribute('aria-expanded', 'false');
    await expect(input).toHaveValue('BRACKET');
    await page.keyboard.press('Escape');
    await expect(input).toBeVisible();
    await expect(input).toHaveValue('');

    await openServiceWorkflow(page, 'Inventory');
    await expect.poll(routed).toBe(false);
    const consumed = await page.evaluate(
      () =>
        !window.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'f',
            ctrlKey: true,
            bubbles: true,
            cancelable: true,
          }),
        ),
    );
    expect(consumed).toBe(false);
    await expect(find).toHaveCount(0);
  });

  test('Purchasing keeps each visible shortage stripe when rows scroll in or out @unattended', async ({
    page,
  }) => {
    const table = await openPlan(page, planningRows(160));
    const viewport = page.getByRole('region', { name: 'Shortage list' });
    const rows = table.locator('tbody tr[data-index]');
    await viewport.evaluate((element) => element.scrollTo(0, 2500));
    await expect
      .poll(async () => Number(await rows.first().getAttribute('data-index')))
      .toBeGreaterThan(10);
    const start = Number(await rows.first().getAttribute('data-index'));
    const offset = await viewport.evaluate((element) => element.scrollTop);
    const rowHeight = (await rows.nth(12).boundingBox())!.height;
    const row = table.locator(`tr[data-index="${start + 12}"]`);
    const neighbor = table.locator(`tr[data-index="${start + 13}"]`);
    const color = await row.evaluate((element) => getComputedStyle(element).backgroundColor);
    const adjacentColor = await neighbor.evaluate(
      (element) => getComputedStyle(element).backgroundColor,
    );
    expect(adjacentColor).not.toBe(color);
    for (const direction of [1, 0, -1]) {
      await viewport.evaluate(
        (element, top) => element.scrollTo(0, top),
        offset + direction * rowHeight,
      );
      await expect(rows.first()).toHaveAttribute('data-index', String(start + direction));
      await expect(row).toHaveCSS('background-color', color);
      await expect(neighbor).toHaveCSS('background-color', adjacentColor);
    }
  });

  for (const tools of ['quote only', 'quote and type change'] as const) {
    test(`Purchasing holds the visible list while selecting and clearing parts for ${tools} @unattended`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 800, height: 640 });
      const editor = tools === 'quote and type change';
      const table = await openPlan(page, planningRows(200), undefined, editor);
      const list = page.getByRole('region', { name: 'Shortage list' });
      await list.evaluate((el) => el.scrollTo(0, 5000));
      const rows = table.locator('tbody tr[data-index]');
      await expect
        .poll(async () => Number(await rows.first().getAttribute('data-index')))
        .toBeGreaterThan(10);

      const part = await list.evaluate((el) => {
        const top = el.querySelector('thead')!.getBoundingClientRect().bottom;
        const bottom = el.getBoundingClientRect().bottom;
        const visible = [...el.querySelectorAll('tr.mrp-row')].filter((row) => {
          const rect = row.getBoundingClientRect();
          return rect.top >= top && rect.bottom <= bottom;
        });
        if (visible.length < 2) throw new Error('Expected two fully visible shortage rows');
        const [neighbor, selected] = visible;
        const box = selected.querySelector<HTMLInputElement>('input[type=checkbox]')!;
        const sample = () => {
          performance.mark('quote-position', {
            detail: {
              top: el.getBoundingClientRect().top,
              row: neighbor.getBoundingClientRect().top,
              scroll: el.scrollTop,
              attached: neighbor.isConnected && box.isConnected,
              checked: box.checked,
            },
          });
          if (!performance.getEntriesByName('quote-complete').length) requestAnimationFrame(sample);
        };
        sample();
        return box.dataset.partNumber!;
      });
      const box = table.getByRole('checkbox', { name: 'Select ' + part });
      await box.check();
      const quote = typeButton(page, 'Quote selected (1)');
      await expect(quote).toBeEnabled();
      await typeButton(page, editor ? 'Clear checkboxes' : 'Clear selection').click();
      await expect(quote).toHaveCount(0);
      await expect(box).not.toBeChecked();
      const frames = await page.evaluate(async () => {
        await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
        performance.mark('quote-complete');
        return performance.getEntriesByName('quote-position').map(
          (entry) =>
            (entry as PerformanceMark).detail as {
              top: number;
              row: number;
              scroll: number;
              attached: boolean;
              checked: boolean;
            },
        );
      });
      expect(frames.some((frame) => frame.checked)).toBe(true);
      expect(frames.at(-1)?.checked).toBe(false);
      expect(frames.every((frame) => frame.attached)).toBe(true);
      for (const key of ['top', 'row', 'scroll'] as const)
        expect(new Set(frames.map((frame) => frame[key])).size, key).toBe(1);
    });
  }

  test('Purchasing separates order demand and shelf requirements for in-house and purchased parts on screen and on paper @unattended', async ({
    page,
  }) => {
    const [bought, decal, shelfOnly] = planningRows(3);
    Object.assign(decal, {
      parttype: 'Shop decals',
      system_demand: 26,
      order_demand: 16,
      shelf_demand: 10,
      planning_eligible_on_hand: 24,
      allocated_supply: 24,
      open_purchase_supply: 0,
      to_make: 2,
      stock_targets: {
        minimum: 10,
        maximum: 30,
        shortage_to_minimum: 2,
        replenishment_quantity: 2,
      },
    });
    decal.purchase_sizing = {
      ...decal.purchase_sizing!,
      status: 'make_in_house',
      purchase_quantity: null,
      rounded_stock_quantity: null,
      review_reasons: [],
      stock_unit: 'EA',
    };
    Object.assign(shelfOnly, {
      ...decal,
      partno: shelfOnly.partno,
      descript: 'Shelf only',
      order_demand: 0,
      system_demand: 10,
      planning_eligible_on_hand: 8,
      allocated_supply: 8,
    });
    const table = await openPlan(page, [bought, decal, shelfOnly]);
    await expect(table.getByRole('columnheader', { name: 'Order demand' })).toBeVisible();
    await expect(table.getByRole('columnheader', { name: 'Shelf requirement' })).toBeVisible();
    const made = table.getByRole('row', { name: /MRP-0002/ });
    await expect(made.getByRole('cell', { name: '16', exact: true })).toBeVisible();
    await expect(made.getByRole('cell', { name: '10', exact: true })).toBeVisible();
    await expect(made).toContainText('2 EA to min');
    await expect(made).toContainText('Make 2 EA');
    await expect(made).not.toContainText('Make 22 EA');
    await expect(made).not.toContainText(/Min\. order|over max|Pack size unknown/);
    await expect(table.getByRole('row', { name: /MRP-0001/ })).toContainText('Buy 1 PACK');
    await typeButton(page, 'Shop decals').click();
    const printed = (await renderedPages(await page.pdf({ preferCSSPageSize: true }))).join(' ');
    expect(printed).toContain('Order demand Shelf requirement');
    expect(printed).toContain('16 10 24 0 24 2 EA to min');
    expect(printed).toContain('0 10 8 0 8 2 EA to min');
    expect(printed).toContain('10 / 30 Make 2 EA');
    expect(printed).not.toContain('Make 22 EA');
    expect(printed).not.toContain('Buy 1 PACK');
    await typeButton(page, 'All part types').click();
    await typeButton(page, 'PURCHASED').click();
    await expect(made).toHaveCount(0);
    expect(
      (await renderedPages(await page.pdf({ preferCSSPageSize: true }))).join(' '),
    ).not.toContain('MRP-0002');
  });

  test('Purchasing shows and prints negative stock without order or shelf demand @unattended', async ({
    page,
  }) => {
    const [decal] = planningRows(1);
    Object.assign(decal, {
      partno: 'DECAL-NEG',
      parttype: 'Shop decals',
      onhand: -2,
      planning_eligible_on_hand: -2,
      order_demand: 0,
      shelf_demand: 0,
      system_demand: 0,
      onorder: 0,
      open_purchase_supply: 0,
      allocated_supply: 0,
      to_make: 2,
    });
    decal.purchase_sizing = {
      ...decal.purchase_sizing!,
      status: 'make_in_house',
      purchase_quantity: null,
      rounded_stock_quantity: null,
      review_reasons: [],
    };
    const table = await openPlan(page, [decal]);
    await typeButton(page, 'Shop decals').click();
    const row = table.getByRole('row', { name: /DECAL-NEG/ });
    await expect(row.getByRole('cell', { name: '-2', exact: true })).toBeVisible();
    await expect(row.getByText('Make 2 EA', { exact: true })).toBeVisible();
    const printed = (await renderedPages(await page.pdf({ preferCSSPageSize: true }))).join(' ');
    expect(printed).toContain('DECAL-NEG');
    expect(printed).toMatch(/0 0 [−-]2 0 0 2 EA Make 2 EA/);
  });

  test('Purchasing displays and prints shelf limits, shortage and replenishment separately @unattended', async ({
    page,
  }) => {
    const [part, unknownPack, conflicting, minimumOnly] = planningRows(4);
    part.to_make = 2;
    part.stock_targets = {
      minimum: 5,
      maximum: 12,
      shortage_to_minimum: 2,
      replenishment_quantity: 2,
    };
    part.purchase_sizing!.above_maximum_stock = 1;
    unknownPack.stock_targets = {
      minimum: 10,
      maximum: 20,
      shortage_to_minimum: 2,
      replenishment_quantity: 2,
    };
    unknownPack.to_make = 2;
    unknownPack.purchase_sizing!.standard_order_stock = 100;
    unknownPack.purchase_sizing!.above_maximum_stock = 88;
    minimumOnly.stock_targets = {
      minimum: 3,
      maximum: null,
      shortage_to_minimum: 2,
      replenishment_quantity: 2,
    };
    conflicting.stock_targets = {
      minimum: 10,
      maximum: 5,
      shortage_to_minimum: 5,
      replenishment_quantity: 5,
    };
    const table = await openPlan(page, [part, unknownPack, conflicting, minimumOnly]);
    const row = table.getByRole('row', { name: /MRP-0001/ });
    await expect(row.getByRole('cell', { name: /5 \/ 12.*1 EA over max/ })).toBeVisible();
    await expect(row.getByRole('cell', { name: '2 EA to min', exact: true })).toBeVisible();
    await expect(row.getByText('Buy 1 PACK', { exact: true })).toBeVisible();
    const uncertain = table.getByRole('row', { name: /MRP-0002/ });
    await expect(uncertain).toContainText('At least 88 EA over max');
    await expect(uncertain).toContainText('Pack size unknown');
    const minimumRow = table.getByRole('row', { name: /MRP-0004/ });
    await expect(minimumRow.getByRole('cell', { name: '3 / —', exact: true })).toBeVisible();
    await expect(minimumRow.getByText(/Replenish/)).toHaveCount(0);
    await expect(table.getByRole('row', { name: /MRP-0003/ })).toContainText(
      'Maximum below minimum',
    );
    const printed = (await renderedPages(await page.pdf({ preferCSSPageSize: true }))).join(' ');
    expect(printed).toContain('Shelf min / max');
    expect(printed).toContain('2 EA to min');
    expect(printed).toContain('5 / 12');
    expect(printed).toContain('1 EA over max');
    expect(printed).toContain('Maximum below minimum');
    expect(printed).toContain('At least 88 EA over max');
  });

  for (const bulk of [false, true]) {
    test(`Purchasing keeps the scrolled shortage list after a confirmed ${bulk ? 'filtered bulk' : 'single'} assignment @unattended`, async ({
      page,
    }) => {
      // A compact Windows window at higher display scaling leaves less room for the toolbar.
      if (bulk) await page.setViewportSize({ width: 800, height: 640 });
      const rows = planningRows(200).map((row) => ({ ...row, parttype: 'PURCHASED' }));
      const table = await openPlan(page, rows, undefined, true);
      if (bulk) await typeButton(page, 'PURCHASED').click();
      const list = page.getByRole('region', { name: 'Shortage list' });
      await expect(table).toHaveAttribute('aria-rowcount', '201');
      await list.evaluate((el) => {
        el.scrollTop = 5000;
      });
      const topPart = () =>
        list.evaluate((el) => {
          const top = el.querySelector('thead')!.getBoundingClientRect().bottom;
          const row = [...el.querySelectorAll('tr.mrp-row')].find(
            (r) => r.getBoundingClientRect().bottom > top + 1,
          );
          return row?.querySelector('th')?.textContent;
        });
      await expect.poll(topPart).toMatch(/MRP-0[01]\d\d/);
      const anchor = (await topPart())!;
      const index = rows.findIndex((row) => row.partno === anchor);
      expect(index).toBeGreaterThan(50);
      // Edit just below the top row so clicking does not scroll a partially visible control.
      const parts = rows.slice(index + 1, index + (bulk ? 3 : 2)).map((row) => row.partno);
      const badge = (part: string) =>
        table.getByRole('button', { name: 'Change type for ' + part });
      const changedRow = table.locator('tr.mrp-row').filter({ hasText: parts[0] });
      // A retained table can still look like a full reload when banners displace it or
      // the action column blanks. Observe every painted frame across the ordinary edit.
      await list.evaluate((viewport, part) => {
        const table = viewport.querySelector('table')!;
        const anchor = [...table.querySelectorAll('tr.mrp-row')].find(
          (row) => row.querySelector('th')?.textContent === part,
        )!;
        const sample = () => {
          const rect = viewport.getBoundingClientRect();
          const action = anchor.lastElementChild?.textContent ?? '';
          performance.mark('mrp-edit-frame', {
            detail: {
              top: rect.top,
              row: anchor.getBoundingClientRect().top,
              scroll: viewport.scrollTop,
              outer: window.scrollY,
              present: table.isConnected && anchor.isConnected,
              action,
            },
          });
          if (!performance.getEntriesByName('mrp-edit-sampled').length)
            requestAnimationFrame(sample);
        };
        sample();
      }, anchor);
      if (bulk) {
        for (const part of parts)
          await table
            .getByRole('checkbox', { name: 'Select ' + part + ' for part type change' })
            .check();
        await page.getByLabel('Part type for selected parts').selectOption('FAB');
      } else {
        await badge(parts[0]).click();
        await page.getByLabel('Part classification', { exact: true }).selectOption('FAB');
      }
      // Hold the real UI's write acknowledgement and subsequent reads independently.
      await page.evaluate(
        ({ bulk, part, anchor }) => {
          type Native = (
            cmd: string,
            args: { params: { path?: string; commandId?: string } },
          ) => Promise<unknown>;
          const native = (window as unknown as { __TAURI_INTERNALS__: { invoke: Native } })
            .__TAURI_INTERNALS__;
          const invoke = native.invoke;
          const gate = (name: string) =>
            new Promise<void>((done) =>
              window.addEventListener(name, () => done(), { once: true }),
            );
          const read = gate('release-plan');
          const write = gate('confirm-assignment');
          let occupied = true;
          native.invoke = async (cmd, args) => {
            if (args.params.path === '/policy/classifications') {
              performance.mark('assignment-attempt', { detail: args.params.commandId });
              if (occupied) {
                occupied = false;
                throw 'Native service capacity occupied';
              }
              await write;
            }
            if (args.params.path === '/inventory/query') await read;
            const reply = await invoke(cmd, args);
            if (args.params.path === '/policy/classifications') {
              performance.mark('assignment-reply');
              const frame = () => {
                const list = document.querySelector('.mrp-viewport');
                const visible = Array.from(list?.querySelectorAll('tr.mrp-row') ?? []);
                const row = visible.find((el) => el.querySelector('th')?.textContent === part);
                if (
                  visible.some((el) => el.querySelector('th')?.textContent === anchor) &&
                  (bulk ? !row : row?.querySelector('[data-part-type="FAB"]'))
                ) {
                  performance.measure('assignment-visible', 'assignment-reply');
                } else requestAnimationFrame(frame);
              };
              requestAnimationFrame(frame);
            }
            return reply;
          };
        },
        { bulk, part: parts[0], anchor },
      );
      await page
        .getByRole('button', { name: bulk ? 'Apply to 2 parts' : 'Apply change', exact: true })
        .click();
      // A requested type is visible immediately. Until confirmation the
      // filtered row and its last verified quantities must stay put.
      for (const part of parts) {
        await expect(badge(part)).toHaveText('FAB');
        await expect(badge(part)).toHaveAttribute('aria-busy', 'true');
        await expect(badge(part)).toHaveAccessibleDescription('Saving FAB');
      }
      await expect(changedRow).toBeVisible();
      await expect(typeButton(page, 'Print')).toBeDisabled();
      const independentBox = table.getByRole('checkbox', {
        name: 'Select ' + rows[index + 3].partno + ' for part type change',
      });
      if (bulk) await independentBox.check();
      await page.evaluate(() => window.dispatchEvent(new Event('confirm-assignment')));
      await expect(page.getByText('Change confirmed.', { exact: true }).first()).toBeVisible();
      await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 1800 });
      if (bulk) await expect(changedRow).toHaveCount(0, { timeout: 1800 });
      else await expect(changedRow).toContainText('FAB', { timeout: 1800 });
      await expect(typeButton(page, 'Print')).toBeDisabled();
      await expect.poll(topPart).toBe(anchor);
      if (bulk) await expect(independentBox).toBeChecked();
      else await expect(list).toBeFocused();
      const frames = await page.evaluate(() => {
        performance.mark('mrp-edit-sampled');
        return performance.getEntriesByName('mrp-edit-frame').map(
          (entry) =>
            (entry as PerformanceMark).detail as {
              top: number;
              row: number;
              scroll: number;
              outer: number;
              present: boolean;
              action: string;
            },
        );
      });
      const distinct = (key: keyof (typeof frames)[number]) => [
        ...new Set(frames.map((frame) => frame[key])),
      ];
      await test.info().attach('Rendered shortage during edit', {
        body: JSON.stringify(
          Object.fromEntries(
            Object.keys(frames[0]).map((key) => [
              key,
              distinct(key as keyof (typeof frames)[number]),
            ]),
          ),
        ),
        contentType: 'application/json',
      });
      expect(frames.length).toBeGreaterThan(2);
      expect(distinct('present')).toEqual([true]);
      expect(distinct('outer')).toHaveLength(1);
      expect(distinct('top'), 'physical position of shortage list').toHaveLength(1);
      expect(distinct('row'), 'physical position of unaffected shortage').toHaveLength(1);
      expect(distinct('action'), 'unaffected recommendation remains readable').toHaveLength(1);
      const frameTime = () =>
        page.evaluate(() => performance.getEntriesByName('assignment-visible')[0]?.duration);
      await expect.poll(frameTime).toBeGreaterThan(0);
      await test.info().attach('Assignment confirmation to visible frame', {
        body: JSON.stringify({ milliseconds: await frameTime() }),
        contentType: 'application/json',
      });
      // Scrolling during replanning supersedes the old anchor. If the new anchor also leaves
      // the plan, the next remaining shortage takes its position.
      if (bulk)
        await list.evaluate((el) => {
          el.scrollTop += 650;
        });
      else {
        await page.keyboard.press('PageDown');
        // Native keyboard scrolling can animate across several frames.
        await list.evaluate(
          (el) =>
            new Promise<void>((resolve) => {
              let previous = el.scrollTop;
              let stable = 0;
              const settled = () => {
                stable = previous === el.scrollTop ? stable + 1 : 0;
                previous = el.scrollTop;
                if (stable > 3 && previous > 5000) resolve();
                else requestAnimationFrame(settled);
              };
              requestAnimationFrame(settled);
            }),
        );
      }
      await expect.poll(topPart).not.toBe(anchor);
      const next = (await topPart())!;
      const nextIndex = rows.findIndex((row) => row.partno === next);
      const expectedAnchor = bulk ? rows[nextIndex + 1].partno : next;
      const neighbour = rows[nextIndex + 3].partno;
      const nextBox = table.getByRole('checkbox', {
        name: 'Select ' + neighbour + ' for part type change',
      });
      await nextBox.check();
      await expect(badge(neighbour)).toBeEnabled();
      const beforeReplacement = await list.boundingBox();
      await page.evaluate(
        ({ part, remove }) => {
          const plan = window.__purchasingFixture!;
          plan.rows = plan.rows.slice(40).filter((row) => row.partno !== remove);
          const affected = plan.rows.find((row) => row.partno === part)!;
          affected.to_make = 37;
          affected.purchase_sizing = {
            ...affected.purchase_sizing!,
            status: 'make_in_house',
            purchase_quantity: null,
            rounded_stock_quantity: null,
            review_reasons: [],
          };
          window.dispatchEvent(new Event('release-plan'));
        },
        { part: neighbour, remove: bulk ? next : null },
      );
      await expect(typeButton(page, 'Print')).toBeEnabled();
      await expect(table.getByRole('row').filter({ hasText: neighbour })).toContainText(
        'Make 37 EA',
      );
      await expect.poll(topPart).toBe(expectedAnchor);
      await expect(nextBox).toBeChecked();
      await expect(badge(neighbour)).toBeEnabled();
      expect((await list.boundingBox())!.y).toBe(beforeReplacement!.y);
      await expect(table).toHaveAttribute('aria-rowcount', bulk ? '158' : '161');
      const writes = await page.evaluate(() => ({
        attempts: performance
          .getEntriesByName('assignment-attempt')
          .map((e) => (e as PerformanceMark).detail),
        applied: window.__inventoryRequests
          .filter((r) => r.params.path === '/policy/classifications')
          .map((r) => r.params.commandId),
      }));
      expect(writes.applied).toHaveLength(1);
      expect(writes.attempts).toEqual([writes.applied[0], writes.applied[0]]);
    });
  }

  test('Purchasing confirms consecutive single and bulk type edits before the first Inventory or MRP refresh completes @unattended', async ({
    page,
  }) => {
    const table = await openPlan(
      page,
      planningRows(75).map((row) => ({ ...row, parttype: 'PURCHASED' })),
      undefined,
      true,
    );
    await expect(table).toHaveAttribute('aria-rowcount', '76');
    const region = page.getByRole('region', { name: 'Shortage list' });
    const badge = (part: string) => table.getByRole('button', { name: 'Change type for ' + part });
    const box = (part: string) =>
      table.getByRole('checkbox', { name: 'Select ' + part + ' for part type change' });
    const parts = ['MRP-0021', 'MRP-0022', 'MRP-0023'];
    await region.evaluate((el) => {
      el.scrollTop = 1000;
    });
    await expect(badge(parts[0])).toBeVisible();
    const top = await region.evaluate((el) => el.scrollTop);
    const screenPosition = (await badge(parts[0]).boundingBox())!.y;
    await page.evaluate(() => {
      const bridge = window.__TAURI_INTERNALS__ as unknown as {
        invoke: (cmd: string, args: { params: { path?: string } }) => Promise<unknown>;
      };
      const original = bridge.invoke;
      const resume = new Promise<void>((r) =>
        window.addEventListener('finish-purchasing-calculations', () => r(), { once: true }),
      );
      bridge.invoke = async (cmd, args) => {
        if (args.params.path === '/inventory/query') await resume;
        return original(cmd, args);
      };
    });
    const assignOne = async (part: string, previous: string, next: string) => {
      await expect(badge(part)).toBeEnabled({ timeout: 2000 });
      await badge(part).click();
      const editor = page.getByRole('dialog', { name: 'Edit part ' + part });
      const choice = editor.getByLabel('Part classification', { exact: true });
      await expect(choice).toHaveValue(previous);
      await choice.selectOption(next);
      await editor.getByRole('button', { name: 'Apply change' }).click();
      await expect(editor).toHaveCount(0, { timeout: 2000 });
      await expect(badge(part)).toHaveText(next);
      await expect(typeButton(page, 'Print')).toBeDisabled();
    };
    await assignOne(parts[0], '', 'FAB');
    await assignOne(parts[1], '', 'FAB');
    await expect(badge(parts[0])).toHaveText('FAB');
    await box(parts[1]).check();
    await box(parts[2]).check();
    const form = page.getByRole('form', { name: 'Assign selected part types' });
    await form.getByLabel('Part type for selected parts').selectOption('CNC Plasma');
    await form.getByRole('button', { name: 'Apply to 2 parts' }).click();
    await expect(form).toHaveCount(0, { timeout: 2000 });
    await expect(badge(parts[0])).toHaveText('FAB');
    await expect(badge(parts[1])).toHaveText('CNC Plasma');
    await expect(badge(parts[2])).toHaveText('CNC Plasma');
    // Grants may change without a policy revision, even while quantities are pending.
    const accessReads = () =>
      page.evaluate(
        () => window.__inventoryRequests.filter((r) => r.params.path === '/users/access').length,
      );
    const opened = await accessReads();
    await page.evaluate(() => {
      window.__inventoryScenario.role = 'Operator';
    });
    await badge(parts[0]).click();
    await expect.poll(accessReads).toBeGreaterThan(opened);
    const readOnly = page.getByRole('dialog');
    await expect(
      readOnly.getByText('Your current role can view policy but cannot change it.'),
    ).toBeVisible();
    await readOnly.getByLabel('Part classification', { exact: true }).selectOption('CNC Plasma');
    await expect(readOnly.getByRole('button', { name: 'Apply change' })).toBeDisabled();
    await readOnly.getByRole('button', { name: 'Close policy editor' }).click();
    await page.evaluate(() => {
      window.__inventoryScenario.role = 'Administrator';
    });
    await assignOne(parts[2], 'CNC Plasma', 'FAB');
    await expect(badge(parts[0])).toHaveText('FAB');
    await expect(badge(parts[1])).toHaveText('CNC Plasma');
    expect(await region.evaluate((el) => el.scrollTop)).toBe(top);
    expect((await badge(parts[0]).boundingBox())!.y).toBe(screenPosition);
    await typeButton(page, 'FAB').click();
    await expect(table.getByRole('rowheader')).toHaveText([parts[0], parts[2]]);
    await badge(parts[2]).click();
    const correction = page.getByRole('dialog');
    await correction.getByLabel('Part classification', { exact: true }).selectOption('CNC Plasma');
    await page.evaluate(() => {
      window.__inventoryScenario.loseWrite = true;
    });
    await correction.getByRole('button', { name: 'Apply change' }).click();
    const retry = typeButton(page, 'Retry same change');
    await expect(retry).toBeEnabled();
    await correction.getByRole('button', { name: 'Close policy editor' }).click();
    await expect(badge(parts[0])).toBeDisabled();
    await expect(table.getByRole('rowheader')).toHaveText([parts[0], parts[2]]);
    await retry.click();
    await expect(table.getByRole('rowheader')).toHaveText([parts[0]]);
    await expect(typeButton(page, 'Print')).toBeDisabled();
    await typeButton(page, 'All part types').click();
    await page.evaluate(() => window.dispatchEvent(new Event('finish-purchasing-calculations')));
    await expect(typeButton(page, 'Print')).toBeEnabled();
    await region.evaluate((el) => {
      el.scrollTop = 1000;
    });
    await expect(badge(parts[0])).toHaveText('FAB');
    await expect(badge(parts[1])).toHaveText('CNC Plasma');
    await expect(badge(parts[2])).toHaveText('CNC Plasma');
    const writes = await page.evaluate(() =>
      window.__inventoryRequests
        .filter(({ params }) => params.path === '/policy/classifications')
        .map(({ params }) => ({
          id: params.commandId,
          revision: JSON.parse(params.body).expected_revision,
        })),
    );
    expect(writes.map((write) => write.revision)).toEqual(['1', '2', '3', '4', '5', '5']);
    expect(new Set(writes.map((write) => write.id)).size).toBe(5);
    expect(writes[5].id).toBe(writes[4].id);
  });

  test('Purchasing reads each shortage page once after a part assignment changes the planning snapshot @unattended', async ({
    page,
  }) => {
    const table = await openPlan(page, planningRows(510), undefined, true);
    await expect(table).toHaveAttribute('aria-rowcount', '511');
    const offsets = () =>
      page.evaluate(() =>
        window.__inventoryRequests
          .filter(({ params }) => params.path === '/inventory/query')
          .map(({ params }) => JSON.parse(params.body))
          .filter((query) => query.include_purchase_sizing)
          .map((query) => query.offset),
      );
    expect(await offsets()).toEqual([0, 500]);
    await table.getByRole('button', { name: 'Change type for MRP-0001' }).click();
    const editor = page.getByRole('dialog', { name: 'Edit part MRP-0001' });
    await editor.getByLabel('Part classification', { exact: true }).selectOption('FAB');
    await page.evaluate(() => {
      window.__inventoryScenario.queryDelayMs = 120;
    });
    await editor.getByRole('button', { name: 'Apply change' }).click();
    await expect(editor).toHaveCount(0);
    await expect(table.getByRole('button', { name: 'Change type for MRP-0001' })).toHaveText('FAB');
    await expect(typeButton(page, 'Print')).toBeEnabled();
    expect(await offsets()).toEqual([0, 500, 0, 500]);
  });

  test('Purchasing bulk Shift-click spans virtual rows in the filtered order @unattended', async ({
    page,
  }) => {
    const table = await openPlan(page, planningRows(120), undefined, true);
    await typeButton(page, 'PURCHASED').click();
    const viewport = page.locator('.mrp-viewport');
    const box = (part: string) =>
      table.getByRole('checkbox', { name: `Select ${part} for part type change` });
    const form = page.getByRole('form', { name: 'Assign selected part types' });
    await box('MRP-0001').check();
    await viewport.evaluate((element) => element.scrollTo(0, element.scrollHeight));
    await expect(box('MRP-0001')).toHaveCount(0);
    await box('MRP-0120').click({ modifiers: ['Shift'] });
    await expect(form.getByText('60 parts selected')).toBeVisible();
    await box('MRP-0120').uncheck();
    await viewport.evaluate((element) => element.scrollTo(0, 0));
    await box('MRP-0001').click({ modifiers: ['Shift'] });
    await expect(form).toHaveCount(0);
  });

  test('Purchasing changes one or several shared part types in place while the active filter follows the saved assignments @unattended', async ({
    page,
  }) => {
    const rows = planningRows(4).map((row, i) => ({ ...row, partno: 'FAB-00' + (i + 1) }));
    const table = await openPlan(page, rows, undefined, true);
    await typeButton(page, 'PURCHASED').click();
    await table.getByRole('button', { name: 'Change type for FAB-001' }).click();
    const dialog = page.getByRole('dialog', { name: 'Edit part FAB-001' });
    await dialog.getByLabel('Part classification', { exact: true }).selectOption('FAB');
    await dialog.getByRole('button', { name: 'Apply change' }).click();
    await expect(dialog).toBeHidden();
    await expect(table.getByRole('rowheader')).toHaveText(['FAB-004']);
    await typeButton(page, 'All part types').click();
    for (const number of ['FAB-001', 'FAB-002']) {
      await table.getByRole('checkbox', { name: `Select ${number} for part type change` }).check();
    }
    const form = page.getByRole('form', { name: 'Assign selected part types' });
    await form.getByLabel('Part type for selected parts').selectOption('CNC Plasma');
    await form.getByRole('button', { name: 'Apply to 2 parts' }).click();
    await typeButton(page, 'CNC Plasma').click();
    await expect(table.getByRole('rowheader')).toHaveText(['FAB-001', 'FAB-002']);
    await expect(table.getByText('7 EA', { exact: true })).toBeVisible();
    await expect(table.getByRole('checkbox', { checked: true })).toHaveCount(0);
    await openServiceWorkflow(page, 'Inventory');
    await expect(
      page.getByRole('button', { name: 'Change type for FAB-001', exact: true }),
    ).toContainText('CNC Plasma');
    const writes = await page.evaluate(() =>
      window.__inventoryRequests
        .filter((r) => r.params.path === '/policy/classifications')
        .map((r) => JSON.parse(r.params.body).parts),
    );
    expect(writes).toEqual([
      [{ part_number: 'FAB-001', ticket_type: 'FAB' }],
      [
        { part_number: 'FAB-001', ticket_type: 'CNC Plasma' },
        { part_number: 'FAB-002', ticket_type: 'CNC Plasma' },
      ],
    ]);
  });
  test('Purchasing MRP shows the standard order floor in both the reviewed row and the printout @unattended', async ({
    page,
  }) => {
    const [part] = planningRows(1);
    part.system_demand = 22;
    part.order_demand = 22;
    part.to_make = 17;
    part.purchase_sizing = {
      ...part.purchase_sizing!,
      stock_per_purchase_unit: 2,
      order_multiple_stock: 2,
      standard_order_stock: 50,
      rounded_stock_quantity: 50,
      purchase_quantity: 25,
    };
    const table = await openPlan(page, [part]);
    const row = table.getByRole('row', { name: /MRP-0001/ });
    await expect(row.getByRole('cell', { name: '17 EA', exact: true })).toBeVisible();
    await expect(
      row.getByRole('cell', { name: /^Buy 25 PACK 2 EA \/ PACK Min\. order 50 EA\b/ }),
    ).toBeVisible();
    const pages = await renderedPages(await page.pdf({ preferCSSPageSize: true }));
    expect(pages).toHaveLength(1);
    expect(pages[0]).toContain('17 EA Buy 25 PACK 2 EA / PACK Min. order 50 EA');
  });

  test('Purchasing MRP includes all needs, combines type filters and keeps shortage separate from pack quantity @unattended', async ({
    page,
  }) => {
    const data = planningRows(8);
    const table = await openPlan(page, data);
    await expect(table.getByRole('checkbox', { name: /for quote$/ })).toHaveCount(data.length);
    await expect(table.getByRole('button', { name: /Change type for/ })).toHaveCount(0);
    await expect(typeButton(page, 'All part types')).toHaveAttribute('aria-pressed', 'true');
    await expect(table).toHaveAttribute('aria-rowcount', '9');
    const pack = table.getByRole('row', { name: /MRP-0001/ });
    await expect(pack.getByRole('cell', { name: '7 EA', exact: true })).toBeVisible();
    await expect(pack.getByRole('cell', { name: /1 PACK.*10 EA \/ PACK/ })).toBeVisible();
    await expect(table.getByRole('columnheader', { name: 'Eligible stock' })).toBeVisible();
    await expect(pack.getByRole('cell', { name: '2', exact: true })).toBeVisible();
    await expect(table.getByRole('row', { name: /MRP-0002/ })).toContainText('Pack size unknown');
    await expect(table.getByRole('row', { name: /MRP-0003/ })).toContainText('Review PO balance');
    await expect(table.getByRole('row', { name: /MRP-0004/ })).toContainText(
      'Verify purchase units',
    );

    await typeButton(page, 'PURCHASED').click();
    await expect(table).toHaveAttribute('aria-rowcount', '5');
    await typeButton(page, 'AERIAL').click();
    await expect(table).toHaveAttribute('aria-rowcount', '7');
    await expect(table.getByRole('rowheader')).toHaveText(
      data.filter((row) => row.parttype !== 'WELD').map((row) => row.partno),
    );
    await expect(pack.getByText('7 EA', { exact: true })).toBeVisible();
    await openServiceWorkflow(page, 'Inventory');
    await openServiceWorkflow(page, 'MRP');
    await expect(typeButton(page, 'AERIAL')).toHaveAttribute('aria-pressed', 'true');
    await typeButton(page, 'All part types').click();
    await expect(table).toHaveAttribute('aria-rowcount', '9');
    await typeButton(page, 'CNC Plasma').click();
    await expect(table).toHaveAttribute('aria-rowcount', '1');
    await expect(page.getByText('No shortages for the selected part types.')).toBeVisible();
    const empty = (await renderedPages(await page.pdf({ preferCSSPageSize: true }))).join(' ');
    expect(empty).toContain('No shortages for the selected part types.');
    expect(empty).not.toMatch(/MRP-\d{4}/);
  });

  test('Purchasing MRP prints every filtered row and its reviewed figures across a multi-page PDF @unattended', async ({
    page,
  }, info) => {
    const data = planningRows(96);
    const selected = data.filter((row) => row.parttype !== 'WELD');
    const table = await openPlan(page, data);
    await typeButton(page, 'PURCHASED').click();
    await typeButton(page, 'AERIAL').click();
    await expect(table).toHaveAttribute('aria-rowcount', String(selected.length + 1));
    expect(await table.getByRole('rowheader').count()).toBeLessThan(selected.length);
    const screenshot = info.outputPath('purchasing-filtered-screen.png');
    await page.screenshot({ path: screenshot });
    await info.attach('Reviewed purchasing rows', { path: screenshot, contentType: 'image/png' });
    // The source has moved, but the shared client has not received a new published run.
    // Sending the reviewed list to the print dialog must not query it again.
    await page.evaluate(() => {
      window.__purchasingFixture!.rows = [];
      window.print = () => {
        document.body.dataset.nativePrintRequested = 'yes';
      };
    });
    await typeButton(page, 'Print').click();
    await expect(page.locator('body')).toHaveAttribute('data-native-print-requested', 'yes');
    const path = info.outputPath('purchasing-filtered-list.pdf');
    const pdf = await page.pdf({ path, preferCSSPageSize: true, printBackground: true });
    await info.attach('Purchasing multi-page printout', { path, contentType: 'application/pdf' });
    const pages = await renderedPages(pdf);
    expect(pages.length).toBeGreaterThan(1);
    for (const pageText of pages) {
      expect(pageText).toContain('Part number');
      expect(pageText).toContain('Make or buy');
      expect(pageText).not.toContain('Export Excel');
      expect(pageText).toMatch(/MRP-\d{4}/);
    }
    const text = pages.join(' ');
    expect(text.match(/MRP-\d{4}/g)).toEqual(selected.map((row) => row.partno));
    for (const [index, row] of selected.entries()) {
      const start = text.indexOf(row.partno);
      const end =
        index + 1 < selected.length ? text.indexOf(selected[index + 1].partno) : text.length;
      const record = text.slice(start, end);
      expect(record).toContain(
        `${row.partno} ${row.descript} ${row.parttype} ${row.order_demand} 0 2 3 5 ${row.to_make} EA`,
      );
      const expectedOrder =
        row.purchase_sizing!.status === 'sized'
          ? '1 PACK 10 EA / PACK'
          : row.purchase_sizing!.status === 'unknown_pack'
            ? 'Pack size unknown'
            : 'Verify purchase units';
      expect(record).toContain(expectedOrder);
    }
    const calls = await page.evaluate(() =>
      window.__inventoryRequests
        .filter(
          (r) =>
            r.params.path === '/inventory/query' &&
            JSON.parse(r.params.body).include_purchase_sizing,
        )
        .map((r) => JSON.parse(r.params.body)),
    );
    expect(calls).toHaveLength(1);
    expect(calls[0].shortages_and_delivery_risks).toBe(true);
  });

  test('Purchasing MRP restarts an interrupted multi-page read at the new planning generation @unattended', async ({
    page,
  }) => {
    const table = await openPlan(page, planningRows(503, 'OLD'), planningRows(503, 'NEW'));
    await expect(table).toHaveAttribute('aria-rowcount', '504');
    await expect(table.getByRole('rowheader', { name: 'NEW-0001' })).toBeVisible();
    await expect(page.getByText('Planning date 2026-10-09', { exact: true })).toBeVisible();
    const list = page.getByRole('region', { name: 'Shortage list' });
    await list.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await expect(table.getByRole('rowheader', { name: 'NEW-0503' })).toBeVisible();
    const offsets = await page.evaluate(() =>
      window.__inventoryRequests
        .filter(
          (r) =>
            r.params.path === '/inventory/query' &&
            JSON.parse(r.params.body).include_purchase_sizing,
        )
        .map((r) => JSON.parse(r.params.body).offset),
    );
    expect(offsets).toEqual([0, 500, 0, 500]);
  });

  test('Purchasing MRP keeps Print unavailable with an incomplete old-service row and recovers after Retry @unattended', async ({
    page,
  }) => {
    const rows = planningRows(2);
    const incomplete = rows.map(({ purchase_sizing: _sizing, ...row }) => row);
    const table = await openPlan(page, incomplete);
    await expect(page.getByRole('alert')).toContainText('incomplete purchasing row');
    await expect(typeButton(page, 'Print')).toBeDisabled();
    await expect(table).toHaveCount(0);
    await page.evaluate((complete) => {
      window.__purchasingFixture!.rows = complete;
    }, rows);
    await typeButton(page, 'Retry').click();
    await expect(table).toHaveAttribute('aria-rowcount', '3');
    await expect(typeButton(page, 'Print')).toBeEnabled();
  });

  test('Purchasing keeps an incomplete recalculation off paper and withdraws old rows on access loss @unattended', async ({
    page,
  }) => {
    const rows = planningRows(7);
    const table = await openPlan(page, rows, undefined, true);
    const row = table.locator('tr.mrp-row').filter({ hasText: 'MRP-0001' });
    await row.getByRole('button', { name: 'Change type for MRP-0001' }).click();
    await page.getByLabel('Part classification', { exact: true }).selectOption('FAB');
    await page.evaluate(() => {
      delete window.__purchasingFixture!.rows[0].purchase_sizing;
    });
    await page.getByRole('button', { name: 'Apply change', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('incomplete purchasing row');
    await expect(row).toContainText('FAB');
    await expect(typeButton(page, 'Print')).toBeDisabled();
    const paper = (await renderedPages(await page.pdf({ preferCSSPageSize: true }))).join(' ');
    expect(paper).not.toMatch(/MRP-\d{4}/);
    await page.evaluate((good) => {
      window.__purchasingFixture!.rows = good;
    }, rows);
    await typeButton(page, 'Retry').click();
    await expect(typeButton(page, 'Print')).toBeEnabled();
    await expect(row).toContainText('FAB');
    await page.evaluate(() => {
      window.__inventoryScenario.forbidden = true;
      window.__inventoryRefuse(403);
    });
    await expect(table).toHaveCount(0);
    await expect(typeButton(page, 'Print')).toBeDisabled();
    await expect(
      page.getByText('Access to the shared purchasing plan is unavailable.'),
    ).toBeVisible();
  });
}
