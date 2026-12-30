import { expect, test, type Page } from '@playwright/test';
import { openServiceWorkflow } from './serviceNavigation';
import { planningRows } from './purchasingMrpCases';

const back = (page: Page) =>
  page
    .getByRole('navigation', { name: 'Workflows' })
    .getByRole('button', { name: 'Back', exact: true });
const link = (page: Page, part: string) =>
  page.getByRole('button', { name: `Find ${part} in Inventory`, exact: true });
const detail = (page: Page) => page.getByRole('complementary', { name: 'Part details' });
const counts = (page: Page) =>
  page.evaluate(
    () =>
      window.__inventoryRequests.filter((call) => call.params.path === '/inventory/query').length,
  );

export function workspaceBackCases(
  openAdmin: (page: Page) => Promise<void>,
  nestedBook: (page: Page) => Promise<void>,
) {
  test('Workspace Back follows menu visits without adding duplicate visits @unattended', async ({
    page,
  }) => {
    await page.goto('/');
    await expect(back(page)).toBeDisabled();
    await openServiceWorkflow(page, 'Inventory');
    await expect(back(page)).toBeDisabled();
    await openServiceWorkflow(page, 'Settings');
    await page
      .getByRole('navigation', { name: 'Settings sections' })
      .getByRole('button', { name: 'Printing' })
      .click();
    await openServiceWorkflow(page, 'Work Orders');
    await openServiceWorkflow(page, 'Drawings');
    await back(page).click();
    await expect(page.getByRole('heading', { name: 'Work Orders', exact: true })).toBeVisible();
    await back(page).click();
    await expect(
      page
        .getByRole('navigation', { name: 'Settings sections' })
        .getByRole('button', { name: 'Printing' }),
    ).toHaveAttribute('aria-current', 'page');
    await back(page).click();
    await expect(page.getByRole('heading', { name: 'Inventory Lookup' })).toBeVisible();
    await expect(back(page)).toBeDisabled();
  });

  test('Quick access returns through WO to checked Inventory rows after F1 crosses the drawer boundary @help @unattended', async ({
    page,
  }) => {
    const size = (width: number) => page.setViewportSize({ width, height: 670 });
    const nav = page.locator('nav.workspace-nav');
    const find = async (text: string) => {
      await page.keyboard.press('Control+k');
      const field = nav.getByRole('searchbox', { name: 'Find a page', exact: true });
      await expect(field).toBeFocused();
      await field.fill(text);
      await page.keyboard.press('Enter');
    };

    await size(1100);
    await openAdmin(page);
    await expect(nav).toHaveAttribute('data-navigation', 'side');
    const search = page.getByRole('textbox', { name: 'Search inventory' });
    const check = (part: string) =>
      page.getByRole('checkbox', { name: `Select ${part}`, exact: true });
    await search.fill('FAB-15');
    await check('FAB-151').check();
    await check('FAB-153').check();
    const selection = page.getByRole('form', { name: 'Assign selected part types' });
    await expect(selection.getByText('2 parts selected')).toBeVisible();

    await expect(check('FAB-153')).toBeFocused();
    await find('WO');
    const orders = page.getByRole('heading', { name: 'Work Orders', exact: true });
    await expect(orders).toBeVisible();
    await find('FAB-205');
    const quick = page.getByRole('dialog', { name: 'Quick access' });
    await quick.getByRole('button', { name: /Inventory.*FAB-205/ }).click();
    await expect(detail(page).getByRole('heading', { name: 'FAB-205', exact: true })).toBeVisible();
    await expect(search).toHaveValue('');
    await expect(selection).toHaveCount(0);

    await page.getByRole('button', { name: 'Advanced search' }).click();
    const edit = page.getByRole('dialog', { name: 'Advanced inventory search' });
    const draft = edit.getByLabel('Part number or description');
    await draft.fill('unsaved *UPR* & *CIS*');
    await expect(draft).toBeFocused();
    await page.keyboard.press('F1');
    const help = page.getByRole('dialog', { name: 'Documentation & Tutorials' });
    await expect(help).toBeVisible();
    await size(1099);
    await expect(nav).toHaveAttribute('data-navigation', 'drawer');
    await expect(help).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(help).toBeHidden();
    await expect(draft).toHaveValue('unsaved *UPR* & *CIS*');
    await expect(draft).toBeFocused();
    await size(1100);
    await expect(nav).toHaveAttribute('data-navigation', 'side');
    await expect(draft).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(edit).toBeHidden();
    await expect(search).toHaveValue('');

    await back(page).click();
    await expect(orders).toBeVisible();
    await back(page).click();
    await expect(search).toHaveValue('FAB-15');
    await expect(detail(page)).toHaveCount(0);
    await expect(check('FAB-151')).toBeChecked();
    await expect(check('FAB-152')).not.toBeChecked();
    await expect(check('FAB-153')).toBeChecked();
    await expect(selection.getByText('2 parts selected')).toBeVisible();
    await expect(back(page)).toBeDisabled();
    const middle = check('FAB-152');
    await middle.focus();
    await page.keyboard.press('Enter');
    await expect(middle).not.toBeChecked();
    await page.keyboard.press('Space');
    await expect(middle).toBeChecked();
    await page.keyboard.press('Control+Shift+k');
    await expect(quick).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(quick).toBeHidden();
    await expect(middle).toBeFocused();
    await page.keyboard.press('F1');
    await expect(help).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(help).toBeHidden();
    await expect(middle).toBeFocused();
    await expect(middle).toBeChecked();
  });

  for (const { width, height, reducedMotion } of [
    { width: 1440, height: 720, reducedMotion: 'reduce' },
    { width: 1024, height: 680, reducedMotion: 'reduce' },
    { width: 1440, height: 720, reducedMotion: 'no-preference' },
  ] as const) {
    test(`Workspace Back restores Inventory checks, search, scroll and an open where-used after an absent parent (${width}, ${reducedMotion}) @unattended`, async ({
      page,
    }) => {
      await page.emulateMedia({ reducedMotion });
      await page.setViewportSize({ width, height });
      await openAdmin(page);
      const search = page.getByRole('textbox', { name: 'Search inventory' });
      await search.fill('FAB');
      await expect(link(page, 'FAB-001')).toBeVisible();
      const list = page.locator('[role="grid"][aria-rowcount]');
      const scroller = list.locator('[tabindex="0"][aria-label="Inventory parts"]');
      await scroller.evaluate((node) => {
        node.scrollTop = 850;
      });
      const visiblePart = 'FAB-027';
      await expect(
        scroller.getByRole('button', { name: 'Find FAB-027 in Inventory' }),
      ).toBeInViewport();
      const row = list.getByRole('row').filter({ has: link(page, visiblePart) });
      const rowCheck = row.getByRole('checkbox');
      await rowCheck.check();
      const before = await counts(page);
      await link(page, visiblePart).click();
      await expect(
        detail(page).getByRole('heading', { name: visiblePart, exact: true }),
      ).toBeVisible();
      expect(await counts(page)).toBe(before);
      await expect(rowCheck).toBeChecked();
      await detail(page).getByRole('button', { name: 'Where this part is used' }).click();
      const beforeJump = await scroller.evaluate((node) => ({
        top: node.scrollTop,
        size: node.scrollHeight,
      }));
      expect(beforeJump.top).toBe(850);
      await detail(page).getByRole('button', { name: 'Find ASSEMBLY-1 in Inventory' }).click();
      await expect(
        page.getByText('ASSEMBLY-1 was not found in Inventory.', { exact: true }),
      ).toBeVisible();
      await expect(detail(page)).toHaveCount(0);
      await back(page).click();
      await expect(search).toHaveValue('FAB');
      await expect(
        detail(page).getByRole('heading', { name: visiblePart, exact: true }),
      ).toBeVisible();
      await expect(
        detail(page).getByRole('button', { name: 'Where this part is used' }),
      ).toHaveAttribute('aria-expanded', 'true');
      await expect(rowCheck).toBeChecked();
      await expect
        .poll(() => scroller.evaluate((node) => ({ top: node.scrollTop, size: node.scrollHeight })))
        .toEqual(beforeJump);
      await scroller.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          ),
      );
      expect(await scroller.evaluate((node) => node.scrollTop)).toBe(beforeJump.top);
      await back(page).click();
      await expect(detail(page)).toHaveCount(0);
      await expect(rowCheck).toBeChecked();
      await expect(back(page)).toBeDisabled();
      await expect(
        scroller.getByRole('button', { name: 'Find FAB-027 in Inventory' }),
      ).toBeInViewport();
      await scroller.evaluate((node) => {
        node.scrollTop = 5500;
      });
      await expect(
        scroller.getByRole('button', { name: 'Find FAB-156 in Inventory' }),
      ).toBeInViewport();
      await search.fill('FAB-001');
      await expect(link(page, 'FAB-001')).toBeVisible();
      await expect.poll(() => scroller.evaluate((node) => node.scrollTop)).toBe(0);
    });
  }

  test('Workspace Back restores the Book branch and selected parts through an unfinished Inventory read @unattended', async ({
    page,
  }) => {
    await openAdmin(page);
    await nestedBook(page);
    await openServiceWorkflow(page, 'Book Builder');
    const order = page.getByRole('checkbox', { name: 'Select Sales Order SO1' });
    await order.check();
    const tree = page.getByRole('region', { name: 'Book components' });
    const branch = tree.getByRole('button', { name: /components of FAB-002/ });
    await branch.click();
    const checked = tree.getByRole('checkbox', { name: 'Select FAB-001 for part type change' });
    await checked.check();
    await page.evaluate(() => {
      window.__inventoryScenario.queryDelayMs = 350;
    });
    await tree.getByRole('button', { name: 'Find FAB-001 in Inventory' }).click();
    await back(page).click();
    await expect(order).toBeChecked();
    await expect(branch).toHaveAttribute('aria-expanded', 'true');
    await expect(tree.getByRole('button', { name: 'Find FAB-001 in Inventory' })).toBeFocused();
    await expect(checked).toBeChecked();
    expect(
      await page.evaluate(
        () =>
          window.__inventoryRequests.filter((call) => call.params.path === '/books/prepare').length,
      ),
    ).toBe(1);
    await back(page).click();
    await expect(page.getByText('Totals (205 parts)')).toBeVisible();
    await expect(detail(page)).toHaveCount(0);
  });

  test('Workspace Back restores the filtered Purchasing rows, checked parts and scroll @unattended', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 720 });
    await openAdmin(page);
    const rows = planningRows(120).map((row, i) => ({
      ...row,
      partno: `FAB-${String(i + 1).padStart(3, '0')}`,
    }));
    await page.evaluate((rows) => {
      window.__purchasingFixture = { rows };
    }, rows);
    await openServiceWorkflow(page, 'MRP');
    const filter = page.getByRole('button', { name: 'PURCHASED', exact: true });
    await filter.click();
    const table = page.getByRole('table', { name: 'Material requirements' });
    const viewport = table.locator('..');
    await viewport.evaluate((node) => {
      node.scrollTop = 600;
    });
    const row = table.getByRole('row').filter({ hasText: 'FAB-025' });
    const check = row.getByRole('checkbox');
    await check.check();
    const top = await viewport.evaluate((node) => node.scrollTop);
    await row.getByRole('button', { name: 'Find FAB-025 in Inventory' }).click();
    await expect(detail(page).getByRole('heading', { name: 'FAB-025' })).toBeVisible();
    await back(page).click();
    await expect(filter).toHaveAttribute('aria-pressed', 'true');
    await expect(check).toBeChecked();
    await expect.poll(() => viewport.evaluate((node) => node.scrollTop)).toBe(top);
    expect(top).toBeGreaterThan(300);
  });

  for (const newLibrary of [false, true]) {
    test(`Workspace Back reopens the previous drawing only from its matching library (changed: ${newLibrary}) @unattended`, async ({
      page,
    }) => {
      await page.goto('/');
      await expect(page.getByRole('status')).toHaveText('Connected');
      await page.evaluate(() => {
        window.__libraryScenario.filenames = { 102: 'FAB-002.pdf' };
      });
      await openServiceWorkflow(page, 'Drawings');
      await page.getByRole('button', { name: 'Next', exact: true }).click();
      const result = page.getByRole('button', { name: 'FAB-002.pdf 2 pages' });
      await result.click();
      const preview = page.getByRole('region', { name: 'Drawing preview' });
      await preview.getByRole('button', { name: 'Next drawing page' }).click();
      await preview.getByRole('button', { name: 'Zoom in' }).click();
      await expect(preview.getByRole('img')).toHaveAttribute('data-rendered-page', '2');
      const viewer = page.getByRole('complementary', { name: 'Selected drawing' });
      await viewer.getByRole('button', { name: 'Find FAB-002 in Inventory' }).click();
      await detail(page).getByRole('button', { name: 'Find drawings for FAB-002' }).click();
      const search = page.getByRole('textbox', { name: 'Search drawing filenames' });
      await expect(search).toHaveValue('FAB-002');
      await expect(preview.getByRole('img')).toHaveAttribute('data-rendered-page', '1');
      await back(page).click();
      await expect(detail(page).getByRole('heading', { name: 'FAB-002' })).toBeVisible();
      if (newLibrary)
        await page.evaluate(() => {
          window.__libraryScenario.generation = 'e'.repeat(64);
        });
      await back(page).click();
      await expect(search).toHaveValue('');
      if (newLibrary) {
        await expect(viewer.getByText('Select a drawing to view it here.')).toBeVisible();
        await expect(page.getByRole('button', { name: 'Previous', exact: true })).toBeDisabled();
      } else {
        await expect(result).toHaveAttribute('aria-pressed', 'true');
        await expect(preview.getByRole('img')).toHaveAttribute('data-rendered-page', '2');
        await expect(preview.getByRole('button', { name: 'Fit drawing to width' })).toHaveText(
          '125%',
        );
      }
    });
  }

  test('Workspace Back discards saved part destinations when access is withdrawn @unattended', async ({
    page,
  }) => {
    await page.goto('/');
    await link(page, 'FAB-001').click();
    await expect(detail(page)).toBeVisible();
    await expect(back(page)).toBeEnabled();
    await page.evaluate(() => window.__inventoryRefuse(403));
    await expect(page.getByText('Access unavailable', { exact: true })).toBeVisible();
    await expect(back(page)).toBeDisabled();
    await expect(detail(page)).toHaveCount(0);
  });
}
