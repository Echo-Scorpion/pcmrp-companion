import { expect, test } from '@playwright/test';
import { openServiceWorkflow } from './serviceNavigation';

declare global {
  interface Window {
    __desktopUpdateFixture?: unknown;
    __detachedPreview?: boolean;
  }
}

export function serviceNavigationCases() {
  test(
    'the changelog finds the new multi-level export and linked folder instructions offline @unattended',
    { annotation: { type: 'desktop-version', description: '0.1.61' } },
    async ({ page }, info) => {
      await page.goto('/');
      await expect(page.getByRole('status')).toHaveText('Connected');
      const version = page.getByRole('button', { name: /^Companion version 0\.1\.61,/ });
      await page.context().setOffline(true);
      await version.click();
      const updates = page.getByRole('dialog', { name: 'Companion updates' });
      await updates.getByRole('button', { name: "What's new" }).click();
      const notes = page.getByRole('dialog', { name: "What's new" });
      const current = notes.getByRole('article', { name: 'Version 0.1.61' });
      await expect(current).toContainText('Running version');
      const field = notes.getByRole('searchbox', { name: 'Search changes' });
      await field.fill('0.1.61 & BOM Editor & level');
      await expect(current).toContainText('first level');
      await expect(current).not.toContainText('SharePoint');
      await field.fill('0.1.61 & SharePoint');
      await expect(current).toContainText('installed Word, Excel or PowerPoint');
      await page.screenshot({ path: info.outputPath('office-changes.png') });
      await field.fill('0.1.61 & courses');
      await expect(current).toContainText('14 complete jobs');
      await page.keyboard.press('Escape');
      await expect(version).toBeFocused();
    },
  );
  test(
    'the changelog reads the running version offline and returns to the same work @unattended',
    {
      annotation: { type: 'desktop-version', description: '0.1.60' },
    },
    async ({ page }, info) => {
      await page.goto('/');
      await expect(page.getByRole('status')).toHaveText('Connected');
      const version = page.getByRole('button', { name: /^Companion version 0\.1\.60,/ });
      await page.evaluate(() => {
        window.__desktopUpdateFixture = {
          channel: 'candidate',
          state: 'waiting',
          targetVersion: '0.1.61',
          checkedUtc: '2026-12-24T15:22:00.0000000Z',
        };
      });
      const inventory = page.getByRole('textbox', { name: 'Search inventory' });
      await inventory.fill('FAB-020');
      await page.context().setOffline(true);
      await version.press('Enter');
      const menu = page.getByRole('dialog', { name: 'Companion updates' });
      await expect(menu).toContainText('0.1.61');
      await menu.getByRole('button', { name: "What's new" }).click();
      const notes = page.getByRole('dialog', { name: "What's new" });
      await expect(notes).toBeVisible();
      const current = notes.getByRole('article', { name: 'Version 0.1.60' });
      await expect(current).toContainText('Running version');
      await expect(current).toContainText('Pick Lists');
      await expect(notes.getByRole('article', { name: 'Version 0.1.59' })).toContainText(
        'Private preview',
      );
      await expect(notes).not.toContainText('0.1.61');
      const search = notes.getByRole('searchbox', { name: 'Search changes' });
      await expect(search).toBeFocused();
      await page.screenshot({ path: info.outputPath('changelog-full.png') });
      await search.fill('0.1.54 & usage');
      await expect(notes.getByRole('article')).toHaveCount(1);
      await expect(notes.getByRole('article')).toContainText('plate');
      await search.fill('Retry preview');
      await expect(notes.getByRole('article')).toHaveCount(1);
      await expect(notes.getByRole('article')).toContainText('Internal trial');
      await search.fill('does not exist in the notes');
      await expect(notes.getByText('No matching changes')).toBeVisible();
      await notes.getByRole('button', { name: 'Clear filters' }).click();
      await expect(current).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(notes).not.toBeVisible();
      await expect(version).toBeFocused();
      await expect(inventory).toHaveValue('FAB-020');
    },
  );

  test(
    'the changelog filters older preview releases on compact top menus without reading updates @unattended',
    { annotation: { type: 'desktop-version', description: '0.1.59' } },
    async ({ page }, info) => {
      await page.addInitScript(() => {
        localStorage.setItem('companion.navigation.v1', 'top');
        window.__detachedPreview = true;
      });
      await page.setViewportSize({ width: 800, height: 600 });
      await page.goto('/');
      await expect(page.getByRole('status')).toHaveText('Connected');
      const version = page.getByRole('button', { name: 'Companion version 0.1.59, local preview' });
      await version.click();
      await page.getByRole('button', { name: "What's new" }).click();
      const notes = page.getByRole('dialog', { name: "What's new" });
      await expect(notes).not.toContainText('0.1.60');
      await expect(notes.getByRole('article').first()).toContainText('Running version');
      await notes.getByRole('combobox', { name: 'Filter by version' }).selectOption('0.1.33');
      const item = notes.getByRole('article');
      await expect(item).toHaveCount(1);
      await expect(item).toContainText('backlog');
      await expect(item).not.toContainText('Running version');
      await page.setViewportSize({ width: 480, height: 320 });
      await expect(notes.getByRole('button', { name: 'Close changelog' })).toBeInViewport();
      await expect(notes.getByRole('button', { name: 'Clear filters' })).toBeInViewport();
      expect(
        await notes.evaluate(
          (el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight,
        ),
      ).toBe(true);
      await page.screenshot({ path: info.outputPath('changelog-compact.png') });
      await notes.getByRole('button', { name: 'Close changelog' }).click();
      await expect(version).toBeFocused();
      expect(
        await page.evaluate(() =>
          window.__inventoryRequests.some(
            (request) => request.method === 'service.desktop.update-status',
          ),
        ),
      ).toBe(false);
    },
  );

  test('the detached preview names the local copy and never reads the regular update channel @unattended', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      window.__detachedPreview = true;
    });
    await page.goto('/');
    await expect(page.getByText(/separate copy of UTEM-Practice/)).toBeVisible();
    await expect(page.getByRole('status')).toHaveText('Connected');
    await page.getByRole('button', { name: 'Companion version 2.7.4, local preview' }).click();
    const dialog = page.getByRole('dialog', { name: 'Companion preview' });
    await expect(dialog).toContainText('Automatic updates are off for this preview');
    await expect(dialog.getByRole('button', { name: 'Refresh status' })).toHaveCount(0);
    expect(
      await page.evaluate(() =>
        window.__inventoryRequests.some(
          (request) => request.method === 'service.desktop.update-status',
        ),
      ),
    ).toBe(false);
  });

  test('the running version stays visible and update details work without the server @unattended', async ({
    page,
  }) => {
    await page.goto('/');
    await expect(page.getByRole('status')).toHaveText('Connected');
    const version = page.getByRole('button', { name: /Companion version 2\.7\.4/ });
    await expect(version).toHaveText('v2.7.4');
    await expect(version).toBeVisible();
    const reads = () =>
      page.evaluate(() =>
        window.__inventoryRequests.filter((r) => r.method === 'service.desktop.update-status'),
      );
    expect(await reads()).toHaveLength(0);
    await page.evaluate(() => {
      window.__desktopUpdateFixture = {
        channel: 'candidate',
        state: 'waiting',
        checkedUtc: '2026-12-11T18:22:09.0000000Z',
        targetVersion: '2.7.6',
      };
      window.__inventoryRefuse(403);
    });
    await expect(page.getByRole('status')).toHaveText('Access unavailable');
    await version.click();
    const dialog = page.getByRole('dialog', { name: 'Companion updates' });
    await expect(dialog).toContainText('2.7.4');
    await expect(dialog).toContainText('Trial');
    await expect(dialog).toContainText('2.7.6');
    await expect(dialog).toContainText(/close all Companion windows/i);
    expect(await reads()).toEqual([{ method: 'service.desktop.update-status', params: {} }]);
    await page.evaluate(() => {
      window.__desktopUpdateFixture = {
        channel: 'stable',
        state: 'current',
        checkedUtc: '2026-12-11T18:29:09.0000000Z',
        targetVersion: null,
      };
    });
    await dialog.getByRole('button', { name: 'Refresh status' }).click();
    await expect(dialog).toContainText('Stable');
    await expect(dialog).toContainText('Up to date');
    await expect(dialog).not.toContainText('2.7.6');
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(version).toBeFocused();
    await page.setViewportSize({ width: 480, height: 400 });
    await expect(version).toBeInViewport();
    await page.evaluate(() => {
      window.__desktopUpdateFixture = { state: 'Update check failed. Private machine path' };
    });
    await version.press('Enter');
    await expect(dialog).toContainText('Update status unavailable');
    await expect(dialog).not.toContainText('Private');
    await expect(dialog.getByRole('button', { name: 'Close updates' })).toBeInViewport();
    await dialog.getByRole('button', { name: 'Close updates' }).click();
    await expect(version).toHaveText('v2.7.4');
  });

  test('typing in Drawings sends just the final query and clearing restores results immediately @unattended', async ({
    page,
  }) => {
    await page.clock.install();
    await page.goto('/');
    await expect(page.getByRole('status')).toHaveText('Connected');
    await openServiceWorkflow(page, 'Drawings');
    const count = page.getByText('1–100 of 105', { exact: true });
    await expect(count).toBeVisible();
    const now = await page.evaluate(() => Date.now());
    await page.clock.pauseAt(new Date(now + 1000));
    const search = page.getByRole('textbox', { name: 'Search drawing filenames' });
    await search.fill('Drawing');
    await page.clock.runFor(65);
    await search.fill('Drawing 103');
    await page.clock.runFor(135);
    await expect(page.getByRole('button', { name: 'Drawing 103.pdf 2 pages' })).toBeVisible({
      timeout: 2000,
    });
    await search.clear();
    await page.clock.runFor(16);
    await expect(count).toBeVisible({ timeout: 2000 });
    const searches = await page.evaluate(() =>
      window.__inventoryRequests
        .filter((row) => row.params.path === '/library/query')
        .map((row) => JSON.parse(row.params.body).query),
    );
    expect(searches).toEqual(['', 'Drawing 103', '']);
  });

  test('waiting on a workflow warms only the intended screen code and no private data @unattended', async ({
    page,
  }) => {
    await page.addInitScript(() => localStorage.setItem('companion.navigation.v1', 'top'));
    const loaded: string[] = [];
    page.on('response', (response) => {
      const asset = new URL(response.url()).pathname.match(
        /\/(IndividualWorkOrders|ProductionBooks|EngineeringBomEditor)-[^/]+\.js$/,
      );
      if (asset && response.ok()) loaded.push(asset[1]);
    });
    await page.goto('/');
    await expect(page.getByRole('status')).toHaveText('Connected');
    const nav = page.getByRole('navigation', { name: 'Workflows' });
    const button = (name: string) => nav.getByRole('button', { name, exact: true });
    await button('Production').click();
    const orders = button('Work Orders');
    await orders.hover();
    await expect.poll(() => loaded, { timeout: 5000 }).toEqual(['IndividualWorkOrders']);
    await expect(page.getByLabel('Assembly part number', { exact: true })).toHaveCount(0);
    const reads = () =>
      page.evaluate(
        () =>
          window.__inventoryRequests.filter((r) => r.params.path === '/inventory/assemblies')
            .length,
      );
    expect(await reads()).toBe(0);
    await orders.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByLabel('Assembly part number', { exact: true })).toBeEditable();
    await expect.poll(reads).toBeGreaterThan(0);
    await button('Engineering').focus();
    await page.keyboard.press('ArrowUp');
    await expect(button('Vault')).toBeFocused();
    await page.keyboard.press('ArrowUp');
    await expect(button('ECNs')).toBeFocused();
    await page.keyboard.press('ArrowUp');
    await expect(button('BOMs')).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(button('BOM Editor')).toBeFocused();
    await expect.poll(() => loaded).toEqual(['IndividualWorkOrders', 'EngineeringBomEditor']);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await expect(button('Engineering')).toBeFocused();
    expect(
      await page.evaluate(() =>
        window.__inventoryRequests.some((r) => r.params.path?.startsWith('/engineering/bom/')),
      ),
    ).toBe(false);
    await expect(page.getByLabel('Assembly part number', { exact: true })).toBeEditable();
  });

  test('a slow first visit loads no hidden Drawing data and reuses the open screen later @unattended', async ({
    page,
  }) => {
    let release!: () => void;
    const delay = new Promise<void>((done) => {
      release = done;
    });
    const drawingCode = /\/DrawingLibrary-[^/]+\.js$/;
    await page.route(drawingCode, async (route) => {
      await delay;
      await route.continue();
    });
    await page.goto('/');
    await expect(page.getByRole('status')).toHaveText('Connected');
    const ready = page.waitForResponse((res) => drawingCode.test(res.url()));
    try {
      await openServiceWorkflow(page, 'Drawings');
      await expect(page.getByText('Opening drawings…')).toBeVisible();
      await openServiceWorkflow(page, 'Inventory');
      await expect(page.getByRole('heading', { name: 'Inventory Lookup' })).toBeVisible();
    } finally {
      release();
    }
    const response = await ready;
    await response.finished();
    await page.evaluate(async (url) => {
      await import(url);
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    }, response.url());
    const reads = () =>
      page.evaluate(
        () =>
          window.__inventoryRequests.filter((r) => r.params.path?.startsWith('/library/')).length,
      );
    expect(await reads()).toBe(0);
    await openServiceWorkflow(page, 'Drawings');
    await expect(page.getByText('1–100 of 105', { exact: true })).toBeVisible();
    const search = page.getByRole('textbox', { name: 'Search drawing filenames' });
    await search.fill('Drawing 103');
    await expect(page.getByRole('button', { name: 'Drawing 103.pdf 2 pages' })).toBeVisible();
    const before = await reads();
    await openServiceWorkflow(page, 'Inventory');
    await openServiceWorkflow(page, 'Drawings');
    await expect(search).toHaveValue('Drawing 103');
    expect(await reads()).toBe(before);
  });

  test('Parts opens the inventory list without a typing delay @unattended', async ({ page }) => {
    const start = new Date('2026-10-09T12:00:00Z');
    await page.clock.install({ time: start });
    await page.goto('/');
    await expect(page.getByRole('status')).toHaveText('Connected');
    await page.clock.pauseAt(new Date(start.getTime() + 60_000));
    await openServiceWorkflow(page, 'Parts');
    const parts = page.getByRole('region', { name: 'Engineering parts' });
    await expect(parts.getByRole('searchbox', { name: 'Search inventory' })).toBeVisible();
    await page.clock.runFor(32);
    await expect(parts.getByRole('option').first()).toBeVisible();
  });

  test('first Work Orders open needs no reveal timer after the screen code arrives @unattended', async ({
    page,
  }) => {
    const start = new Date('2026-10-09T12:00:00Z');
    await page.clock.install({ time: start });
    await page.goto('/');
    await expect(page.getByRole('status')).toHaveText('Connected');
    await page.clock.pauseAt(new Date(start.getTime() + 60_000));
    await openServiceWorkflow(page, 'Work Orders');
    // Local module loading can proceed with the clock stopped. No catalog
    // job, debounce or fallback timer is needed to make this field usable.
    await expect(page.getByLabel('Assembly part number', { exact: true })).toBeEditable();
  });

  test('opening Book Builder requests the first orders without waiting for typing @unattended', async ({
    page,
  }) => {
    await page.clock.install();
    await page.goto('/');
    await expect(page.getByRole('status')).toHaveText('Connected');
    await openServiceWorkflow(page, 'Book Builder');
    const search = page.getByRole('searchbox', { name: 'Find by order, customer or part' });
    await expect(search).toBeVisible();
    const requested = () =>
      page.evaluate(
        () =>
          window.__inventoryRequests.filter((r) => r.params.path === '/sales-orders/search').length,
      );
    await expect.poll(requested).toBe(1);
    const now = await page.evaluate(() => Date.now());
    await page.clock.pauseAt(new Date(now + 1000));
    await search.fill('TEST');
    await page.clock.runFor(30);
    expect(await requested()).toBe(1);
    await page.clock.runFor(200);
    await expect.poll(requested).toBe(2);
    await search.clear();
    await page.clock.runFor(30);
    await expect.poll(requested).toBe(3);
  });

  test('Engineering BOM submenu stays reachable when the window resizes @unattended', async ({
    page,
  }) => {
    await page.addInitScript(() => localStorage.setItem('companion.navigation.v1', 'top'));
    await page.goto('/');
    const nav = page.getByRole('navigation', { name: 'Workflows' });
    const engineering = nav.getByRole('button', { name: 'Engineering', exact: true });
    const boms = nav.getByRole('button', { name: 'BOMs', exact: true });
    const editor = nav.getByRole('button', { name: 'BOM Editor', exact: true });
    const bulk = nav.getByRole('button', { name: 'Bulk Changes', exact: true });
    await engineering.click();
    await boms.hover();
    for (const width of [1366, 1100, 1024, 1020, 960, 901, 900, 650, 375, 1366]) {
      await page.setViewportSize({ width, height: 768 });
      await boms.hover();
      for (const item of [editor, bulk]) {
        const reachable = () =>
          item.evaluate((button) => {
            const rect = button.getBoundingClientRect();
            const y = rect.top + rect.height / 2;
            return [rect.left + 1, rect.right - 1].every((x) =>
              button.contains(document.elementFromPoint(x, y)),
            );
          });
        await expect.poll(reachable, { message: `Submenu at ${width}px` }).toBe(true);
      }
      await bulk.hover();
      await expect(boms).toHaveAttribute('aria-expanded', 'true');
    }
    await boms.focus();
    await boms.press('ArrowRight');
    await expect(editor).toBeFocused();
    await editor.press('ArrowDown');
    await expect(bulk).toBeFocused();
    await bulk.press('ArrowLeft');
    await expect(boms).toBeFocused();
    await expect(editor).toBeHidden();
  });

  test('an open Production Report recalculates after changing a part type in Settings @unattended', async ({
    page,
  }) => {
    await page.goto('/');
    await expect(page.getByRole('status')).toHaveText('Connected');
    await page.evaluate(() => {
      window.__inventoryScenario.role = 'Administrator';
    });
    await page.getByRole('button', { name: 'Refresh', exact: true }).click();
    await openServiceWorkflow(page, 'Production Reports');
    await page.getByRole('textbox', { name: 'Sales Orders', exact: true }).fill('SO1');
    await expect(page.getByRole('button', { name: 'Generate PDF', exact: true })).toBeEnabled();
    await openServiceWorkflow(page, 'Settings');
    await page.getByRole('button', { name: 'Edit CNC Plasma', exact: true }).click();
    await page.getByLabel('Show in production orders', { exact: true }).uncheck();
    await page.getByRole('button', { name: 'Save Part Type', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Edit CNC Plasma', exact: true })).toBeVisible();
    await openServiceWorkflow(page, 'Production Reports');
    await expect
      .poll(() =>
        page.evaluate(() =>
          window.__inventoryRequests
            .filter((call) => call.params.path === '/reports/table')
            .map((call) => JSON.parse(call.params.body).policy_revision),
        ),
      )
      .toEqual(['1', '2']);
    await expect(page.getByRole('button', { name: 'Generate PDF', exact: true })).toBeEnabled();
    expect(
      await page.evaluate(() =>
        window.__inventoryRequests.some((call) => call.params.path === '/reports/generate'),
      ),
    ).toBe(false);
  });

  test('a temporary loss of web focus preserves the open workflow until another control takes focus @unattended', async ({
    page,
  }) => {
    await page.addInitScript(() => localStorage.setItem('companion.navigation.v1', 'top'));
    await page.goto('/');
    await openServiceWorkflow(page, 'Book Builder');
    const nav = page.getByRole('navigation', { name: 'Workflows' });
    const production = nav.getByRole('button', { name: 'Production', exact: true });
    const book = nav.getByRole('button', { name: 'Book Builder', exact: true });
    const reports = nav.getByRole('button', { name: 'Production Reports', exact: true });

    await production.press('ArrowDown');
    await expect(book).toBeFocused();
    // Blurring to no DOM target models focus leaving the web view for its native host.
    const lostFocusWithoutTarget = await book.evaluate((button) => {
      let leftWebControl = false;
      button.addEventListener(
        'focusout',
        (event) => {
          leftWebControl = event instanceof FocusEvent && event.relatedTarget === null;
        },
        { once: true },
      );
      button.blur();
      return leftWebControl;
    });
    expect(lostFocusWithoutTarget).toBe(true);
    await expect(production).toHaveAttribute('aria-expanded', 'true');
    await reports.click();
    await expect(
      page.getByRole('heading', { name: 'Production Reports', exact: true }),
    ).toBeVisible();

    await production.press('ArrowDown');
    await expect(book).toBeFocused();
    await nav.getByRole('button', { name: 'Inventory', exact: true }).focus();
    await expect(production).toHaveAttribute('aria-expanded', 'false');
  });

  test('workflow dropdowns stay visible and clickable on narrow workstations @unattended', async ({
    page,
  }, info) => {
    await page.addInitScript(() => localStorage.setItem('companion.navigation.v1', 'top'));
    await page.setViewportSize({ width: 800, height: 600 });
    await page.goto('/');
    const nav = page.getByRole('navigation', { name: 'Workflows' });
    const production = nav.getByRole('button', { name: 'Production', exact: true });
    await production.click();
    await expect(
      nav.getByRole('button', { name: 'Production Reports', exact: true }),
    ).toBeVisible();
    const capture = info.outputPath('production-navigation-800px.png');
    await page.screenshot({ path: capture });
    await info.attach('Production navigation at 800px', {
      path: capture,
      contentType: 'image/png',
    });
    await production.click();
    // The extra department must also leave Settings reachable between the compact and desktop layouts.
    for (const width of [320, 360, 375, 380, 480, 541, 601, 650, 701, 768, 801, 960, 1021]) {
      await page.setViewportSize({ width, height: 667 });
      const visible = await nav.getByRole('button').evaluateAll((buttons) =>
        buttons.every((button) => {
          const { left, right, top, height } = button.getBoundingClientRect();
          return (
            left >= 0 &&
            right <= innerWidth &&
            [left + 2, right - 2].every((x) =>
              button.contains(document.elementFromPoint(x, top + height / 2)),
            )
          );
        }),
      );
      expect(visible, `Workflow controls at ${width}px`).toBe(true);
    }
    await page.setViewportSize({ width: 375, height: 667 });
    await nav.getByRole('button', { name: 'Engineering', exact: true }).click();
    const drawings = nav.getByRole('button', { name: 'Drawings', exact: true });
    await expect(drawings).toBeVisible();
    expect(
      await drawings.evaluate((button) => {
        const rect = button.getBoundingClientRect();
        const y = rect.top + rect.height / 2;
        return (
          rect.left >= 0 &&
          rect.top >= 0 &&
          rect.right <= window.innerWidth &&
          rect.bottom <= window.innerHeight &&
          [rect.left + 2, rect.right - 2].every((x) =>
            button.contains(document.elementFromPoint(x, y)),
          )
        );
      }),
    ).toBe(true);
    await drawings.click();
    await expect(page.getByRole('heading', { name: 'Engineering Drawings' })).toBeVisible();
  });

  test('workflow dropdowns expose the active page and support keyboard navigation @unattended', async ({
    page,
  }) => {
    await page.addInitScript(() => localStorage.setItem('companion.navigation.v1', 'top'));
    await page.goto('/');
    const nav = page.getByRole('navigation', { name: 'Workflows' });
    const button = (name: string) => nav.getByRole('button', { name, exact: true });
    const production = button('Production'),
      engineering = button('Engineering');
    const inventory = button('Inventory'),
      book = button('Book Builder');
    const reports = button('Production Reports'),
      orders = button('Work Orders'),
      shortages = button('Shortages');

    await expect(button('Use side menu')).toHaveCount(0);
    const controls = nav.getByRole('button');
    const labels = [
      'Companion version 2.7.4, automatic updates',
      'Back',
      'Inventory',
      'Production',
      'Purchasing',
      'Engineering',
      'Quick access',
      'Documentation & Tutorials',
      'Review my work',
      'Settings',
    ];
    await expect(controls).toHaveCount(labels.length);
    for (const [index, label] of labels.entries()) {
      await expect(controls.nth(index)).toHaveAccessibleName(label);
    }
    await expect(button('Quick access').locator('kbd')).toHaveText('Ctrl K');
    await expect(inventory).toHaveAttribute('aria-current', 'page');
    await expect(production).toHaveAttribute('aria-expanded', 'false');
    await expect(engineering).toHaveAttribute('aria-expanded', 'false');

    await production.focus();
    await page.keyboard.press('ArrowDown');
    await expect(production).toHaveAttribute('aria-expanded', 'true');
    await expect(book).toBeFocused();
    expect(
      await production.evaluate((trigger) => {
        const panel = document.getElementById(trigger.getAttribute('aria-controls') ?? '');
        return panel?.contains(document.activeElement);
      }),
    ).toBe(true);
    await page.keyboard.press('ArrowUp');
    await expect(shortages).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(book).toBeFocused();
    await page.keyboard.press('End');
    await expect(shortages).toBeFocused();
    await page.keyboard.press('Home');
    await expect(book).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(production).toBeFocused();
    await expect(production).toHaveAttribute('aria-expanded', 'false');
    await expect(book).toBeHidden();

    await page.keyboard.press('ArrowUp');
    await expect(shortages).toBeFocused();
    await page.keyboard.press('ArrowUp');
    await expect(orders).toBeFocused();
    await page.keyboard.press('ArrowUp');
    await expect(reports).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(
      page.getByRole('heading', { name: 'Production Reports', exact: true }),
    ).toBeVisible();
    await expect(production).toBeFocused();
    await expect(production).toHaveAttribute('aria-expanded', 'false');
    await expect(production).toHaveAttribute('data-current', 'true');
    await expect(inventory).not.toHaveAttribute('aria-current', 'page');

    await page.keyboard.press('Space');
    await expect(reports).toHaveAttribute('aria-current', 'page');
    await expect(book).not.toHaveAttribute('aria-current', 'page');
    for (const child of [book, reports, orders, shortages, button('Purchasing'), engineering]) {
      await page.keyboard.press('Tab');
      await expect(child).toBeFocused();
    }
    await expect(production).toHaveAttribute('aria-expanded', 'false');

    await page.keyboard.press('Enter');
    const drawings = button('Drawings');
    await expect(drawings).toBeVisible();
    await page.keyboard.press('Tab');
    await expect(drawings).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(engineering).toBeFocused();
    await expect(engineering).toHaveAttribute('aria-expanded', 'false');
  });

  test('workflow dropdowns dismiss on click-away and switching groups preserves in-progress work @unattended', async ({
    page,
  }) => {
    await page.addInitScript(() => localStorage.setItem('companion.navigation.v1', 'top'));
    await page.goto('/');
    const nav = page.getByRole('navigation', { name: 'Workflows' });
    const button = (name: string) => nav.getByRole('button', { name, exact: true });
    const production = button('Production'),
      engineering = button('Engineering');

    await production.click();
    await expect(button('Work Orders')).toBeVisible();
    await engineering.click();
    await expect(production).toHaveAttribute('aria-expanded', 'false');
    await expect(button('Drawings')).toBeVisible();
    await page.getByRole('heading', { name: 'Inventory Lookup', exact: true }).click();
    await expect(engineering).toHaveAttribute('aria-expanded', 'false');
    await expect(button('Drawings')).toBeHidden();
    await expect(button('Inventory')).toHaveAttribute('aria-current', 'page');

    await openServiceWorkflow(page, 'Work Orders');
    await page.getByRole('button', { name: 'Search assemblies', exact: true }).click();
    await page.getByRole('option', { name: /UTLN-TEST/ }).click();
    await page.getByRole('spinbutton', { name: 'Manual quantity', exact: true }).fill('7');
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    const draft = page.getByRole('spinbutton', { name: 'Quantity for UTLN-TEST', exact: true });
    await expect(draft).toHaveValue('7');

    await openServiceWorkflow(page, 'Drawings');
    await expect(page.getByRole('heading', { name: 'Engineering Drawings' })).toBeVisible();
    await expect(engineering).toHaveAttribute('data-current', 'true');
    await engineering.click();
    await expect(button('Drawings')).toHaveAttribute('aria-current', 'page');
    await engineering.click();
    await openServiceWorkflow(page, 'Settings');
    await expect(button('Settings')).toHaveAttribute('aria-current', 'page');
    await expect(engineering).not.toHaveAttribute('data-current', 'true');
    await openServiceWorkflow(page, 'Work Orders');
    await expect(draft).toHaveValue('7');
    await expect(
      page.getByRole('region', { name: 'Selected assemblies' }).getByRole('spinbutton'),
    ).toHaveCount(1);
  });
}
