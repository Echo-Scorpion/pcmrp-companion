import { expect, test, type Page } from '@playwright/test';

function menuControls(page: Page) {
  const nav = page.getByRole('navigation', { name: 'Workflows' });
  const settings = nav.getByRole('button', { name: 'Settings', exact: true });
  const navigation = page.getByRole('button', { name: 'Navigation', exact: true });
  const top = page.getByRole('checkbox', { name: 'Use Top Menus', exact: true });
  async function openNavigation() {
    await settings.click();
    await navigation.click();
  }
  return { nav, settings, navigation, top, openNavigation };
}

export function workspaceSidebarCases() {
  test('the open side menu shows Vault without scrolling beside another app @unattended', async ({
    page,
  }) => {
    // The snapped window has 607px below the title and banner. Reserve 30px for the source footer.
    await page.setViewportSize({ width: 961, height: 577 });
    await page.goto('/');
    await expect(page.getByRole('status')).toHaveText('Connected');
    const nav = page.getByRole('navigation', { name: 'Workflows' });
    await nav.getByRole('button', { name: 'Open side menu' }).click();
    const search = nav.getByRole('searchbox', { name: 'Find a page' });
    await expect(search).toBeFocused();
    const list = nav.locator('.workspace-sidebar-list');
    const vault = list.getByRole('button', { name: 'Vault', exact: true });
    const size = await list.evaluate((el) => ({
      overflow: el.scrollHeight - el.clientHeight,
      horizontal: el.scrollWidth - el.clientWidth,
      offset: el.scrollTop,
      shortest: Math.min(
        ...Array.from(el.querySelectorAll('button'), (b) => b.getBoundingClientRect().height),
      ),
    }));
    expect(size).toMatchObject({ horizontal: 0, offset: 0 });
    expect(size.shortest).toBeGreaterThanOrEqual(26);
    expect(size.overflow).toBeLessThanOrEqual(1);
    await expect(vault).toBeInViewport({ ratio: 0.99 });
    await page.screenshot({ path: test.info().outputPath('vault-menu-961.png') });
    await page.setViewportSize({ width: 961, height: 607 });
    expect(await list.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
    await expect(vault).toBeInViewport({ ratio: 0.99 });
    await page.setViewportSize({ width: 780, height: 510 });
    expect(await list.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
    await search.fill('vault');
    await search.press('Enter');
    await expect(page.getByRole('region', { name: 'Vault files' })).toBeVisible();
  });

  test('the side menu keeps Vault above Help on laptops @unattended', async ({ page }) => {
    await page.goto('/');
    const directory = page.getByRole('complementary', { name: 'Page directory' });
    const vault = directory.getByRole('button', { name: 'Vault', exact: true });
    const list = directory.locator('.workspace-sidebar-list');
    await expect(vault).toBeVisible();
    // Reserve an extra 32px for the detached practice banner on a 720p display.
    for (const height of [688, 720, 768, 840, 864, 900, 960, 1080]) {
      await page.setViewportSize({ width: 1366, height });
      expect(
        await list.evaluate((node) => node.scrollHeight - node.clientHeight),
        `Directory overflow at ${height}px`,
      ).toBeLessThanOrEqual(1);
      await expect(vault).toBeInViewport({ ratio: 0.98 });
    }
  });

  test('the side menu keeps Inventory headings and order identifiers readable on laptops @unattended', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto('/');
    await expect(page.getByRole('status')).toHaveText('Connected');
    const headings = page.locator('.inventory-grid [role="columnheader"]');
    await expect(headings.last()).toBeInViewport({ ratio: 0.98 });
    await page
      .getByRole('navigation', { name: 'Workflows' })
      .getByRole('button', { name: 'Book Builder', exact: true })
      .click();
    const order = page
      .locator('.order-identity')
      .filter({ has: page.locator('.order-due') })
      .first();
    await expect(order).toBeVisible();
    for (const width of [1280, 1366, 1536, 1920]) {
      await page.setViewportSize({ width, height: 720 });
      await expect
        .poll(async () =>
          order.evaluate((node) => {
            const a = node.querySelector('.order-number')!.getBoundingClientRect();
            const b = node.querySelector('.order-due')!.getBoundingClientRect();
            return a.bottom <= b.top || a.right <= b.left;
          }),
        )
        .toBe(true);
    }
  });
  test('the side menu finds pages by task and supports Back and keyboard selection @unattended', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1536, height: 864 });
    await page.goto('/');
    const nav = page.getByRole('navigation', { name: 'Workflows' });
    const search = nav.getByRole('searchbox', { name: 'Find a page' });
    await expect(search).toBeVisible();
    await expect(nav.getByRole('button', { name: 'Inventory', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await page.keyboard.press('Control+k');
    await expect(search).toBeFocused();
    await search.fill('PO & receiving');
    await expect(nav.getByRole('button', { name: 'Purchase orders', exact: true })).toBeVisible();
    await search.fill('orders work');
    await expect(nav.getByRole('button', { name: 'Drawings', exact: true })).toHaveCount(0);
    await search.press('ArrowDown');
    const work = nav.getByRole('button', { name: 'Work Orders', exact: true });
    await expect(work).toBeFocused();
    await work.press('Enter');
    await expect(work).toHaveAttribute('aria-current', 'page');
    await expect(search).toHaveValue('');
    await nav.getByRole('button', { name: 'Back', exact: true }).click();
    await expect(nav.getByRole('button', { name: 'Inventory', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await search.fill('not a page');
    await expect(nav.getByText('No matching pages')).toBeVisible();
    await search.press('Escape');
    await expect(search).toHaveValue('');
    await search.fill('engineering & bom');
    await search.press('Enter');
    await expect(nav.getByRole('button', { name: 'BOM Editor', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect(nav.getByRole('button', { name: 'Settings', exact: true })).toHaveCount(1);
  });

  test('an operator can collapse the side menu and change layouts in Settings without losing work @unattended', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 840 });
    await page.goto('/');
    const { nav, top, openNavigation } = menuControls(page);
    const search = nav.getByRole('searchbox', { name: 'Find a page' });
    const first = page.getByRole('button', { name: 'Find FAB-001 in Inventory', exact: true });
    await first.click();
    const detail = page.getByRole('button', { name: 'Close part details' });
    await expect(detail).toBeVisible();
    await nav.getByRole('button', { name: 'Collapse side menu' }).click();
    await expect(search).toBeHidden();
    await expect(nav.getByRole('button', { name: 'Inventory', exact: true })).toBeVisible();
    await expect(detail).toBeVisible();
    await page.reload();
    await expect(nav.getByRole('button', { name: 'Expand side menu' })).toBeVisible();
    await page.keyboard.press('Control+k');
    await expect(search).toBeFocused();
    await expect(nav.getByRole('button', { name: /Use top menus/i })).toHaveCount(0);
    await openNavigation();
    await expect(page.getByRole('button', { name: 'Users', exact: true })).toHaveCount(0);
    await expect(top).not.toBeChecked();
    await top.press('Space');
    await expect(top).toBeChecked();
    await expect(top).toBeFocused();
    await expect(nav.getByRole('button', { name: 'Engineering', exact: true })).toBeVisible();
    await expect(nav.getByRole('button', { name: /Use side menu/i })).toHaveCount(0);
    await expect(search).toHaveCount(0);
    await top.press('Space');
    await expect(search).toBeVisible();
    await expect(top).toBeFocused();
    await top.press('Space');
    await expect(top).toBeChecked();
    await page.reload();
    await expect(nav.getByRole('button', { name: 'Production', exact: true })).toBeVisible();
    await first.click();
    await openNavigation();
    await expect(top).toBeChecked();
    await top.uncheck();
    await expect(search).toBeVisible();
    await expect(nav.getByRole('button', { name: 'Engineering', exact: true })).toHaveCount(0);
    await nav.getByRole('button', { name: 'Back', exact: true }).click();
    await expect(detail).toBeVisible();
    await page.reload();
    await expect(search).toBeVisible();
  });

  test('two employees sharing a Windows profile keep independent menus across sign-out and reopen @unattended', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      const first = 'S-1-5-21-0-0-1-101';
      const second = 'S-1-5-21-0-0-1-102';
      window.__serviceContext = { actor_sid: first };
      window.__employeeAccountFixture = ({ action, username }) => {
        if (action === 'status') {
          return { status: window.__inventoryScenario.forbidden ? 'signed_out' : 'employee' };
        }
        if (action === 'sign-out') {
          window.__inventoryScenario.forbidden = true;
          return { status: 'signed_out' };
        }
        if (action !== 'sign-in') throw new Error('Unexpected account action');
        window.__inventoryScenario.forbidden = false;
        window.__serviceContext = { actor_sid: username === 'second' ? second : first };
        return { status: 'signed_in' };
      };
    });
    await page.goto('/');
    const { nav, settings, top, openNavigation } = menuControls(page);
    async function switchEmployee(username: string) {
      await settings.click();
      await page.getByRole('button', { name: 'My account' }).click();
      const dialog = page.getByRole('dialog');
      await dialog.getByRole('button', { name: 'Sign out' }).click();
      await expect(dialog.getByLabel('Companion username')).toBeVisible();
      await expect(nav).toHaveAttribute('data-navigation', 'side');
      await dialog.getByLabel('Companion username').fill(username);
      await dialog.getByLabel('Password', { exact: true }).fill('synthetic');
      await dialog.getByRole('button', { name: 'Sign in', exact: true }).click();
      await expect(dialog).toHaveCount(0);
      await expect(page.getByRole('status')).toHaveText('Connected');
    }
    await expect(page.getByRole('status')).toHaveText('Connected');
    await openNavigation();
    await top.check();
    await expect(nav).toHaveAttribute('data-navigation', 'top');
    await switchEmployee('second');
    await expect(nav).toHaveAttribute('data-navigation', 'side');
    await nav.getByRole('button', { name: 'Collapse side menu' }).click();
    await switchEmployee('first');
    await expect(nav).toHaveAttribute('data-navigation', 'top');
    await switchEmployee('second');
    await expect(nav).toHaveAttribute('data-navigation', 'compact');
    await page.reload();
    await expect(nav).toHaveAttribute('data-navigation', 'top');
  });

  test('one verified employee inherits the old menu without a sidebar flash or a practice claim @unattended', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      const mode = location.search;
      if (mode === '?invalid') {
        localStorage.setItem('companion.navigation.v1', 'top');
        window.__serviceContext = { actor_sid: '' };
      }
      if (mode === '?practice') window.__serviceContext = { practice: true };
      if (mode === '?preview') window.__detachedPreview = true;
      if (mode === '?other') window.__serviceContext = { actor_sid: 'S-1-5-21-1-2-3-1002' };
      if (mode === '?instance')
        window.__serviceContext = { instance_id: '22222222-2222-4222-8222-222222222222' };
      if (mode === '?connect') {
        window.__quantityGate = new Promise<void>((finish) => {
          window.__finishQuantities = finish;
        });
      }
    });
    const { nav, top, openNavigation } = menuControls(page);
    const connected = () => expect(page.getByRole('status')).toHaveText('Connected');
    await page.goto('/?invalid');
    await expect(page.getByRole('status')).toHaveText('Access unavailable');
    await expect(nav).toHaveAttribute('data-navigation', 'side');
    await openNavigation();
    await expect(top).toBeDisabled();
    await page.goto('/?preview');
    await connected();
    await expect(nav).toHaveAttribute('data-navigation', 'side');
    await nav.getByRole('button', { name: 'Collapse side menu' }).click();
    await page.goto('/?practice');
    await expect(nav).toHaveAttribute('data-navigation', 'side');
    await openNavigation();
    await expect(top).toBeEnabled();
    await expect(top).not.toBeChecked();
    await page.goto('/?connect');
    await expect(page.getByRole('status')).toHaveText('Connecting…');
    await expect(page.getByRole('complementary', { name: 'Page directory' })).toHaveCount(0);
    await expect(nav.getByRole('button', { name: 'Production', exact: true })).toHaveCount(0);
    await page.evaluate(() => window.__finishQuantities?.());
    await connected();
    await expect(nav).toHaveAttribute('data-navigation', 'top');
    for (const scenario of ['other', 'instance']) {
      await page.goto('/?' + scenario);
      await connected();
      await expect(nav).toHaveAttribute('data-navigation', 'side');
    }
    await page.goto('/?practice');
    await expect(nav).toHaveAttribute('data-navigation', 'side');
    await page.goto('/?preview');
    await connected();
    await expect(nav).toHaveAttribute('data-navigation', 'compact');
    await page.goto('/');
    await connected();
    await expect(nav).toHaveAttribute('data-navigation', 'top');
  });

  test('only one of two windows can adopt the previous compact layout @unattended', async ({
    context,
    page,
  }) => {
    await page.addInitScript(() => {
      if (location.search === '?seed') window.__detachedPreview = true;
    });
    await page.goto('/?seed');
    await page.evaluate(() => localStorage.setItem('companion.navigation.v1', 'compact'));
    const other = await context.newPage();
    await other.addInitScript(() => {
      window.__serviceContext = { actor_sid: 'S-1-5-21-1-2-3-1002' };
    });
    const windows = [page, other];
    const layouts = () =>
      Promise.all(
        windows.map(async (window) => {
          const nav = window.getByRole('navigation', { name: 'Workflows' });
          await expect(nav).toHaveAttribute('data-navigation', /^(side|compact)$/);
          return nav.getAttribute('data-navigation');
        }),
      );
    await Promise.all(windows.map((window) => window.goto('/')));
    const initial = await layouts();
    expect([...initial].sort()).toEqual(['compact', 'side']);
    // A previous desktop can still read and change v1 without overriding either employee.
    expect(await page.evaluate(() => localStorage.getItem('companion.navigation.v1'))).toBe(
      'compact',
    );
    await page.evaluate(() => localStorage.setItem('companion.navigation.v1', 'top'));
    await Promise.all(windows.map((window) => window.reload()));
    expect(await layouts()).toEqual(initial);
  });

  test('offline changes stay with the verified employee and access loss clears the visible layout @unattended', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      if (location.search === '?offline') window.__serviceContext = { offline: true };
    });
    await page.goto('/');
    const { nav, top, openNavigation } = menuControls(page);
    const refresh = page.getByRole('button', { name: 'Refresh', exact: true });
    await expect(page.getByRole('status')).toHaveText('Connected');
    await page.evaluate(() => {
      window.__inventoryScenario.offline = true;
    });
    await refresh.click();
    await expect(page.getByText('Offline · last received results', { exact: true })).toBeVisible();
    await openNavigation();
    await top.check();
    await expect(nav).toHaveAttribute('data-navigation', 'top');
    await page.goto('/?offline');
    await expect(page.getByRole('status')).toHaveText('Service unavailable');
    await expect(nav).toHaveAttribute('data-navigation', 'side');
    await nav.getByRole('button', { name: 'Collapse side menu' }).click();
    await openNavigation();
    await expect(top).toBeDisabled();
    await nav.getByRole('button', { name: 'Back', exact: true }).click();
    await page.evaluate(() => {
      window.__serviceContext = {};
    });
    await refresh.click();
    await expect(nav).toHaveAttribute('data-navigation', 'top');
    await page.evaluate(() => {
      window.__inventoryScenario.forbidden = true;
    });
    await refresh.click();
    await expect(nav).toHaveAttribute('data-navigation', 'side');
    await openNavigation();
    await expect(top).toBeDisabled();
    await expect(top).not.toBeChecked();
    await expect(page.getByText('Connect and sign in to choose your menu layout.')).toBeVisible();
    await page.goto('/');
    await expect(nav).toHaveAttribute('data-navigation', 'top');
  });

  test(
    'a manager can choose only their own menu and needs no user access change @unattended',
    { annotation: { type: 'manage-users' } },
    async ({ page }) => {
      await page.goto('/');
      const { nav, settings, navigation, top } = menuControls(page);
      await settings.click();
      await page.getByRole('button', { name: 'Users', exact: true }).click();
      await page
        .getByRole('button', { name: /Edit access for/ })
        .first()
        .click();
      await expect(page.getByRole('button', { name: 'Save access', exact: true })).toBeVisible();
      await expect(top).toHaveCount(0);
      await navigation.click();
      await top.check();
      await expect(nav).toHaveAttribute('data-navigation', 'top');
      expect(
        await page.evaluate(() =>
          window.__inventoryRequests.some((r) => r.params.path === '/users/save'),
        ),
      ).toBe(false);
      await page.addInitScript(() => {
        window.__serviceContext = { actor_sid: 'S-1-5-21-1-2-3-2009' };
      });
      await page.reload();
      await expect(page.getByRole('status')).toHaveText('Connected');
      await expect(nav).toHaveAttribute('data-navigation', 'side');
    },
  );

  test('unavailable local storage leaves the menu usable for this window only @unattended', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      Object.defineProperty(window, 'localStorage', {
        get() {
          throw new DOMException('Restricted', 'SecurityError');
        },
      });
    });
    await page.goto('/');
    const { nav, top, openNavigation } = menuControls(page);
    await expect(page.getByRole('status')).toHaveText('Connected');
    await openNavigation();
    await top.check();
    await expect(nav).toHaveAttribute('data-navigation', 'top');
    await expect(page.getByText(/applies only to this window/)).toBeVisible();
    await page.reload();
    await expect(nav).toHaveAttribute('data-navigation', 'side');
  });

  test('Larger text and high contrast keep both menu choices and keyboard shortcuts usable @unattended', async ({
    page,
  }, info) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto('/');
    const { nav, settings, top, openNavigation } = menuControls(page);
    await openNavigation();
    const panel = page.getByRole('region', { name: 'My navigation' });
    const hint = panel.getByText('Only for your sign-in on this computer.');
    await expect(top).toBeEnabled();
    // Check the actual colors selected by Companion, before the OS substitutes its own.
    for (const node of [top.locator('..'), hint]) {
      const ratio = await node.evaluate((element) => {
        const ctx = document
          .createElement('canvas')
          .getContext('2d', { willReadFrequently: true })!;
        function luminance() {
          const [r, g, b] = Array.from(ctx.getImageData(0, 0, 1, 1).data)
            .map((n) => n / 255)
            .map((v) => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)));
          return 0.2126 * r + 0.7152 * g + 0.0722 * b;
        }
        const layers = ['white'];
        for (let el: Element | null = element; el; el = el.parentElement)
          layers.splice(1, 0, getComputedStyle(el).backgroundColor);
        for (const color of layers) {
          ctx.fillStyle = color;
          ctx.fillRect(0, 0, 1, 1);
        }
        const background = luminance();
        ctx.fillStyle = getComputedStyle(element).color;
        ctx.fillRect(0, 0, 1, 1);
        const foreground = luminance();
        return (
          (Math.max(background, foreground) + 0.05) / (Math.min(background, foreground) + 0.05)
        );
      });
      expect(ratio).toBeGreaterThanOrEqual(4.5);
    }
    // Double the measured label and explanation sizes even where the desktop uses fixed px.
    // Also use the CSS viewport available to a 1280 x 720 screen at 200% zoom.
    const labelSize = await top
      .locator('..')
      .evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
    const noteSize = await hint.evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
    await page.addStyleTag({
      content: `
      .settings-personal-layout label {font-size:${labelSize * 2}px !important;line-height:1.3 !important}
      .settings-personal-layout p {font-size:${noteSize * 2}px !important;line-height:1.3 !important}`,
    });
    await page.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce' });
    await expect
      .poll(() => page.evaluate(() => matchMedia('(forced-colors: active)').matches))
      .toBe(true);
    for (const width of [1280, 640]) {
      await page.setViewportSize({ width, height: width === 1280 ? 720 : 360 });
      for (const useTop of [true, false]) {
        await top.focus();
        await top.press('Space');
        await expect(top).toBeChecked({ checked: useTop });
        await expect(nav).toHaveAttribute(
          'data-navigation',
          useTop ? 'top' : width < 1100 ? 'drawer' : 'side',
        );
        await expect(top).toBeFocused();
        await expect(top).toBeInViewport({ ratio: 1 });
        await expect(settings).toBeInViewport({ ratio: 1 });
        await expect(top.locator('..')).toHaveCSS('font-size', labelSize * 2 + 'px');
        const ink = await settings.evaluate((el) => getComputedStyle(el).color);
        expect
          .soft(await settings.locator('svg').evaluate((icon) => getComputedStyle(icon).stroke))
          .toBe(ink);
        for (const item of [top.locator('..'), hint]) {
          await item.scrollIntoViewIfNeeded();
          await expect(item).toBeInViewport({ ratio: 1 });
          expect(
            await item.evaluate((el) => [
              el.scrollWidth - el.clientWidth,
              el.scrollHeight - el.clientHeight,
            ]),
          ).toEqual([0, 0]);
        }
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
          width,
        );
        await page.screenshot({
          path: info.outputPath('contrast-' + width + '-' + (useTop ? 'top' : 'side') + '.png'),
          animations: 'disabled',
        });
        const quick = nav.getByRole('button', { name: 'Quick access', exact: true });
        await quick.focus();
        await quick.press('Enter');
        const search = page.getByRole('searchbox', { name: 'Find a record or page' });
        await expect(search).toBeFocused();
        await search.fill('inventory');
        await expect(search).toBeInViewport({ ratio: 1 });
        await search.press('Escape');
        await expect(search).toBeHidden();
        await expect(quick).toBeFocused();
      }
    }
  });

  test('Settings marks the current section in high contrast and leaves room between account actions @unattended', async ({
    page,
  }, info) => {
    await page.goto('/');
    const { navigation, top, openNavigation } = menuControls(page);
    await openNavigation();
    const sections = page.getByRole('navigation', { name: 'Settings sections' });
    const printing = sections.getByRole('button', { name: 'Printing' });
    const profile = page.getByRole('region', { name: 'Account profile' });
    const photo = profile.getByRole('button', { name: 'Edit my name and photo' });
    const removal = profile.getByRole('button', {
      name: 'Review contact email and account removal',
    });
    await expect(profile).toBeVisible();
    for (const width of [1280, 480]) {
      await page.setViewportSize({ width, height: width === 1280 ? 720 : 420 });
      for (const upper of [true, false]) {
        await top.setChecked(upper);
        await expect(top).toBeChecked({ checked: upper });
        await removal.scrollIntoViewIfNeeded();
        await expect(photo).toBeInViewport({ ratio: 1 });
        await expect(removal).toBeInViewport({ ratio: 1 });
        const bounds = await profile.evaluate((box) => {
          const prev = box.previousElementSibling!;
          return box.getBoundingClientRect().top - prev.getBoundingClientRect().bottom;
        });
        expect.soft(bounds).toBeGreaterThanOrEqual(8);
        const p = (await photo.boundingBox())!;
        const r = (await removal.boundingBox())!;
        const xGap = r.x - p.x - p.width;
        const yGap = r.y - p.y - p.height;
        expect.soft(width === 1280 ? xGap : yGap).toBeGreaterThanOrEqual(8);
        await page.screenshot({
          path: info.outputPath('account-' + width + '-' + (upper ? 'top' : 'side') + '.png'),
          animations: 'disabled',
        });
      }
    }
    await page.emulateMedia({ forcedColors: 'active' });
    await printing.focus();
    await expect(printing).toBeFocused();
    await expect(navigation).toHaveAttribute('aria-current', 'page');
    const marker = (element: Element) =>
      getComputedStyle(element).textDecorationLine.includes('underline');
    expect.soft(await navigation.evaluate(marker)).toBe(true);
    expect(await printing.evaluate(marker)).toBe(false);
    await printing.press('Enter');
    await expect(printing).toHaveAttribute('aria-current', 'page');
    await navigation.focus();
    await expect(navigation).toBeFocused();
    expect.soft(await printing.evaluate(marker)).toBe(true);
    expect(await navigation.evaluate(marker)).toBe(false);
  });

  test('personal menu settings fit a wide monitor and a small window @unattended', async ({
    page,
  }, info) => {
    await page.goto('/');
    const { nav, settings, navigation, top, openNavigation } = menuControls(page);
    await openNavigation();
    await expect(top).toBeEnabled();
    for (const [width, height] of [
      [1920, 1080],
      [1280, 720],
      [860, 540],
      [480, 320],
    ]) {
      await page.setViewportSize({ width, height });
      for (const useTop of [true, false]) {
        await top.setChecked(useTop);
        await expect(nav).toHaveAttribute(
          'data-navigation',
          useTop ? 'top' : width < 1100 ? 'drawer' : 'side',
        );
        for (const control of [
          settings,
          navigation,
          top,
          page.getByText('Only for your sign-in on this computer.'),
        ]) {
          await expect(control).toBeInViewport({ ratio: 1 });
        }
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
          width,
        );
        await page.mouse.move(width - 1, height - 1);
        await page.screenshot({
          path: info.outputPath(`menu-${width}-${useTop ? 'top' : 'left'}.png`),
        });
      }
    }
    await page.keyboard.press('Control+k');
    await expect(nav.getByRole('searchbox', { name: 'Find a page' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(nav.getByRole('button', { name: 'Open side menu' })).toBeFocused();
  });

  test('the side menu leaves room for work on a narrow display @unattended', async ({ page }) => {
    await page.setViewportSize({ width: 860, height: 540 });
    await page.goto('/');
    const nav = page.getByRole('navigation', { name: 'Workflows' });
    const toggle = nav.getByRole('button', { name: 'Open side menu' });
    await toggle.click();
    const search = nav.getByRole('searchbox', { name: 'Find a page' });
    await expect(search).toBeFocused();
    await search.press('Escape');
    await expect(toggle).toBeFocused();
    await page.keyboard.press('Control+k');
    await search.fill('mrp');
    await search.press('Enter');
    await expect(toggle).toBeVisible();
    await expect(search).toBeHidden();
    await expect(nav.getByRole('button', { name: 'Back', exact: true })).toBeEnabled();
  });
}
