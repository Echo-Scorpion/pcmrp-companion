import { expect, test } from '@playwright/test';
import { openServiceWorkflow } from './serviceNavigation';
import { openPlan, planningRows } from './purchasingMrpCases';

export function workspacePresentationCases() {
  test(
    'Book Builder keeps the complete policy heading beside the sales orders on a laptop @unattended',
    {
      annotation: [{ type: 'event-poll' }, { type: 'signed-in-administrator' }],
    },
    async ({ page }) => {
      await page.setViewportSize({ width: 1280, height: 720 });
      await page.goto('/');
      await expect(page.getByRole('status')).toHaveText('Connected');
      await openServiceWorkflow(page, 'Book Builder');
      await page.getByLabel('Select Sales Order SO1', { exact: true }).check();
      const table = page.getByRole('table', { name: 'Book bill of materials' });
      const heading = table.getByRole('columnheader', { name: 'Shared policy' });
      await expect(heading).toBeVisible();
      const overflow = await table.evaluate((node) => {
        const viewport = node.parentElement!;
        return viewport.scrollWidth - viewport.clientWidth;
      });
      expect(overflow).toBe(0);
      await expect(heading).toBeInViewport({ ratio: 0.99 });
    },
  );

  test('Inventory preserves keyboard focus within a checked range @unattended', async ({
    page,
  }) => {
    await page.goto('/');
    await expect(page.getByRole('status')).toHaveText('Connected');
    const rows = page.getByRole('grid', { name: 'Inventory parts' }).last();
    const first = rows.getByRole('row').nth(0);
    const second = rows.getByRole('row').nth(1);
    await rows.focus();
    await page.keyboard.press('Control+a');
    await expect(second).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('ArrowDown');
    await expect(first).toHaveCSS('outline-style', 'solid');
    await page.keyboard.press('ArrowDown');
    await expect(second).toHaveCSS('outline-style', 'solid');
    await expect(first).toHaveCSS('outline-style', 'none');
    await page.keyboard.press('Space');
    await expect(second).toHaveAttribute('aria-selected', 'false');
    await expect(first).toHaveAttribute('aria-selected', 'true');
  });

  test('Production Report totals align below the individual quantities @unattended', async ({
    page,
  }) => {
    await page.goto('/');
    await openServiceWorkflow(page, 'Production Reports');
    await page.getByRole('textbox', { name: 'Sales Orders', exact: true }).fill('SO1');
    const report = page.getByRole('table').filter({ hasText: 'Filtered totals' });
    await expect(report).toBeVisible();
    const cells = await report.evaluate((table) => {
      const entries = Array.from(table.querySelectorAll('tbody tr:first-child td')).slice(3, 6);
      const totals = Array.from(table.querySelectorAll('tfoot td')).slice(0, 3);
      return entries.map((value, index) => [
        getComputedStyle(value).textAlign,
        getComputedStyle(totals[index]).textAlign,
      ]);
    });
    expect(cells).toEqual(Array(3).fill(['end', 'end']));
  });

  test('Inventory separates column controls and keeps negative stock and filters understandable @unattended', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/');
    await expect(page.getByRole('status')).toHaveText('Connected');
    const grid = page.locator('[role=grid][aria-rowcount]');
    const row = grid.getByRole('row').filter({ hasText: 'FAB-001' });
    await expect(row).toBeVisible();
    const metrics = await grid.evaluate((el) => {
      const headers = Array.from(el.querySelectorAll('[role=columnheader]'));
      const first = el.querySelector('[data-index="0"]')!;
      const cells = Array.from(first.querySelectorAll('[role=gridcell]'));
      const bounds = (node: Element) => node.getBoundingClientRect();
      const labels = headers.slice(1, -1).map((cell) => bounds(cell.querySelector('button')!));
      return {
        smallestGap: Math.min(...labels.slice(1).map((b, i) => b.left - labels[i].right)),
        inset: Math.abs(bounds(first).top - bounds(headers[0].parentElement!).bottom),
        drift: Math.max(
          ...cells.map((cell, i) => Math.abs(bounds(cell).right - bounds(headers[i]).right)),
        ),
      };
    });
    expect(metrics.smallestGap).toBeGreaterThanOrEqual(7);
    expect(metrics.inset).toBeLessThanOrEqual(1);
    expect(metrics.drift).toBeLessThanOrEqual(1);
    const stores = row.getByLabel('Stores: -2', { exact: true });
    const paint = row.getByLabel('Paint: 0', { exact: true });
    expect(await stores.evaluate((el) => getComputedStyle(el).color)).not.toBe(
      await paint.evaluate((el) => getComputedStyle(el).color),
    );
    const stock = page.getByRole('button', { name: 'Out of Stock', exact: true });
    await stock.click();
    await expect(stock).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('button', { name: 'Clear stock filter' }).click();
    await expect(page.getByRole('button', { name: 'All', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    const search = page.getByRole('textbox', { name: 'Search inventory' });
    await search.fill('001');
    await expect(row).toBeVisible();
    await page.getByRole('button', { name: 'Clear inventory search' }).click();
    await expect(search).toHaveValue('');
    await expect(search).toBeFocused();
  });

  test(
    'workspace actions fit the desktop from its minimum size through a wide monitor @unattended',
    {
      annotation: [{ type: 'signed-in-administrator' }],
    },
    async ({ page }) => {
      await page.addInitScript(() => localStorage.setItem('companion.navigation.v1', 'top'));
      await page.goto('/');
      await expect(page.getByRole('status')).toHaveText('Connected');
      const nav = page.getByRole('navigation', { name: 'Workflows' });
      for (const [width, height] of [
        [1920, 1080],
        [1600, 900],
        [1440, 900],
        [1341, 768],
        [1280, 720],
        [1240, 720],
        [1200, 720],
        [1041, 768],
        [960, 600],
        [1024, 768],
        [921, 600],
        [900, 600],
        [801, 600],
        [721, 480],
        [720, 480],
        [640, 480],
        [480, 320],
      ]) {
        await page.setViewportSize({ width, height });
        const clipped = await nav.evaluate((node) => {
          const items = Array.from(node.querySelectorAll('button')).filter(
            (el) => el.getClientRects().length,
          );
          return items
            .filter((el) => {
              const { left, top, right, bottom, width, height } = el.getBoundingClientRect();
              const atCenter = document.elementFromPoint(left + width / 2, top + height / 2);
              const overlaps = items.some((item) => {
                if (item === el) return false;
                const other = item.getBoundingClientRect();
                return (
                  Math.min(other.right, right) - Math.max(other.left, left) > 1 &&
                  Math.min(other.bottom, bottom) - Math.max(other.top, top) > 1
                );
              });
              return (
                overlaps ||
                left < 0 ||
                right > innerWidth ||
                top < 0 ||
                bottom > innerHeight ||
                !el.contains(atCenter)
              );
            })
            .map((el) => el.getAttribute('aria-label') ?? el.textContent);
        });
        expect(clipped, 'Workflow navigation at ' + width).toEqual([]);
        await expect(nav.getByRole('button', { name: /Companion version/ })).toBeInViewport();
        const engineering = nav.getByRole('button', { name: 'Engineering', exact: true });
        await engineering.focus();
        await page.keyboard.press('ArrowUp');
        await expect(nav.getByRole('button', { name: 'Vault', exact: true })).toBeFocused();
        await page.keyboard.press('ArrowUp');
        await page.keyboard.press('ArrowUp');
        await expect(nav.getByRole('button', { name: 'BOMs', exact: true })).toBeFocused();
        await page.keyboard.press('ArrowRight');
        const bulk = nav.getByRole('button', { name: 'Bulk Changes', exact: true });
        await expect(bulk).toBeInViewport({ ratio: 0.99 });
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');
        await expect(engineering).toBeFocused();
      }
      const first = page.getByRole('button', { name: 'Find FAB-001 in Inventory', exact: true });
      await first.click();
      const close = page.getByRole('button', { name: 'Close part details' });
      await expect(close).toBeInViewport();
      await close.click();
    },
  );

  test('Purchasing leaves space for descriptions and the full buying instruction @unattended', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const rows = planningRows(20);
    rows[0].descript = 'Platform leveling cylinder';
    rows[1].planning_eligible_on_hand = -2;
    const table = await openPlan(page, rows);
    const description = table.getByText(rows[0].descript!, { exact: true });
    await expect(description).toBeVisible();
    const widths = await table.evaluate((t) => {
      const descriptions = t.querySelector('tbody tr[data-index="0"] td')!;
      const instructions = Array.from(t.querySelectorAll('.mrp-explain > span:first-child'));
      return {
        description: descriptions.clientWidth,
        count: instructions.length,
        clipped: instructions.filter((n) => n.scrollWidth > n.clientWidth + 1).length,
      };
    });
    expect(widths.description).toBeGreaterThan(210);
    expect(widths.count).toBeGreaterThan(3);
    expect(widths.clipped).toBe(0);
    const negative = table
      .locator('[data-index="1"]')
      .getByRole('cell', { name: '-2', exact: true });
    await expect(negative).toHaveAttribute('data-negative', 'true');
  });

  test('an open purchase table keeps its focus and first data row inside the small window @unattended', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 800, height: 600 });
    const table = await openPlan(page, planningRows(80), undefined, true);
    const part = table.getByRole('button', { name: 'Find MRP-0001 in Inventory' });
    await expect(part).toBeInViewport({ ratio: 0.95 });
    const search = page.getByRole('searchbox', { name: 'Search shortages' });
    const documentOverflow = () =>
      page.evaluate(() => [
        document.documentElement.scrollWidth - window.innerWidth,
        document.documentElement.scrollHeight - window.innerHeight,
      ]);
    expect(await documentOverflow()).toEqual([0, 0]);
    await part.focus();
    await page.keyboard.press('Control+f');
    await expect(search).toBeFocused();
    await page.setViewportSize({ width: 480, height: 320 });
    expect(await documentOverflow()).toEqual([0, 0]);
    await page.setViewportSize({ width: 800, height: 600 });
    await openServiceWorkflow(page, 'Shortages');
    await expect(page.getByRole('heading', { name: 'Shortages', exact: true })).toBeVisible();
  });
}
