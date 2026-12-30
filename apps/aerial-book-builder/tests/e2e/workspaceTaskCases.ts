import { expect, test, type Page } from '@playwright/test';
import { pilotFor } from './pilotFixture';
import { registerLeanFixture } from './leanGuideFixture';
import { installDocumentLessonFixture } from './guideDocumentsFixture';
import { fixture as bomFixture, catalog } from './engineeringBomCases';
import { mockPurchaseOrders } from './purchaseOrderCases';
import { openServiceWorkflow } from './serviceNavigation';

const menu = (page: Page) => page.getByRole('navigation', { name: 'Workflows' });
const quick = (page: Page) => page.getByRole('dialog', { name: 'Quick access' });
const help = (page: Page) => page.getByRole('dialog', { name: 'Documentation & Tutorials' });
const back = (page: Page) => menu(page).getByRole('button', { name: 'Back', exact: true });
const buyer = { annotation: { type: 'purchasing-enabled' } };

async function topMenus(page: Page) {
  await openServiceWorkflow(page, 'Settings');
  await page.getByRole('button', { name: 'Navigation', exact: true }).click();
  await page.getByRole('checkbox', { name: 'Use Top Menus' }).check();
  await expect(menu(page)).toHaveAttribute('data-navigation', 'top');
  await back(page).click();
}

async function find(page: Page, text: string) {
  await page.keyboard.press('Control+k');
  // The sidebar can finish loading after the shortcut opens Quick access.
  // Keep working in the search box which actually received the shortcut.
  const search = menu(page).getByRole('searchbox', { name: /^Find a (page|record or page)$/ });
  const active = search.and(page.locator(':focus'));
  await expect(active).toBeFocused();
  const name = await active.getAttribute('aria-label');
  const field = menu(page).getByRole('searchbox', { name: name!, exact: true });
  await field.fill(text);
  return field;
}

test.describe('Task search @unattended', () => {
  test('department shortcuts move between headings and return from nested BOM choices', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto('/');
    await expect(menu(page).getByRole('button', { name: 'Quick access' })).toBeVisible();
    await topMenus(page);
    const button = (name: string) => menu(page).getByRole('button', { name, exact: true });
    await button('Inventory').press('ArrowRight');
    await expect(button('Production')).toBeFocused();
    await page.keyboard.press('Shift+ArrowRight');
    await expect(button('Production')).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(button('Purchasing')).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(button('Engineering')).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(button('Drawings')).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await expect(button('BOMs')).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(button('BOM Editor')).toBeFocused();
    await page.keyboard.press('End');
    await expect(button('Bulk Changes')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(button('BOMs')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(button('Engineering')).toBeFocused();
    await page.keyboard.press('Home');
    await expect(button('Inventory')).toBeFocused();
  });

  for (const layout of ['side', 'top']) {
    test(
      layout + ' recovers an unmatched question and arrows continue from Find steps',
      async ({ page }) => {
        await page.setViewportSize({ width: 960, height: 600 });
        await page.emulateMedia({ colorScheme: layout === 'top' ? 'light' : 'dark' });
        await page.goto('/');
        await expect(menu(page).getByRole('button', { name: 'Quick access' })).toBeVisible();
        if (layout === 'top') await topMenus(page);
        const field = await find(page, 'every moon looks blue');
        if (layout === 'side') {
          await page.evaluate(() =>
            document.body.dispatchEvent(new FocusEvent('focusin', { bubbles: true })),
          );
          await expect(field).toBeVisible();
        }
        const examples = menu(page).getByRole('group', { name: 'Search examples' });
        await examples.getByRole('button', { name: 'Where is a part used?', exact: true }).click();
        await expect(field).toBeFocused();
        await expect(field).toHaveValue('Where is a part used?');
        const results = menu(page).getByRole('group', { name: 'Task results' });
        const result = (name: string) => results.getByRole('button', { name, exact: true });
        await field.press('ArrowDown');
        await expect(result('Inventory')).toBeFocused();
        await page.keyboard.press('Tab');
        await expect(result('Find steps for Inventory')).toBeFocused();
        await page.keyboard.press('ArrowDown');
        await expect(result('BOM Editor')).toBeFocused();
        await page.keyboard.press('ArrowUp');
        await expect(result('Inventory')).toBeFocused();
        await page.keyboard.press('ArrowUp');
        await expect(field).toBeFocused();
        await field.press('Escape');
        if (layout === 'side') {
          await expect(field).toHaveValue('');
          await field.press('Escape');
        }
        await expect(field).toHaveCount(0);
      },
    );

    test(
      layout + ' finds a buyer’s first step and Help returns to unfinished terms',
      buyer,
      async ({ page }, info) => {
        await page.setViewportSize({ width: 1366, height: 768 });
        await page.emulateMedia({ colorScheme: layout === 'top' ? 'light' : 'dark' });
        const service = await mockPurchaseOrders(page);
        await page.goto('/');
        await expect(menu(page).getByRole('button', { name: 'Quick access' })).toBeVisible();
        if (layout === 'top') await topMenus(page);
        const input = await find(page, 'I need to order a part');
        const results = menu(page).getByRole('group', { name: 'Task results' });
        const po = results.getByRole('button', { name: 'Purchase orders', exact: true });
        await expect(po).toHaveAccessibleDescription(/Start from a quote/);
        await expect(menu(page).getByText(/Looking up|No exact records/)).toHaveCount(0);
        await page.screenshot({ path: info.outputPath('buy.png') });
        await input.press('Enter');
        await expect(page.getByRole('group', { name: 'Purchase orders workspace' })).toBeFocused();
        await page.getByRole('button', { name: 'Start from a quote' }).click();
        await page.getByRole('button', { name: /RFQ 103/ }).click();
        await page.getByRole('button', { name: 'Create draft PO for North Supply' }).click();
        const terms = page.getByLabel('Payment terms');
        await terms.fill('Net 30');
        const question = await find(page, 'order a part');
        await question.press('ArrowDown');
        await expect(po).toBeFocused();
        await page.keyboard.press('Tab');
        await expect(
          results.getByRole('button', { name: 'Find steps for Purchase orders' }),
        ).toBeFocused();
        await page.keyboard.press('Enter');
        await expect(quick(page)).toHaveCount(0);
        await help(page)
          .getByRole('button', { name: /Create a draft PO from a quote/ })
          .first()
          .click();
        await expect(
          help(page).getByRole('heading', { name: 'Start with the supplier reply' }),
        ).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(terms).toBeFocused();
        await expect(terms).toHaveValue('Net 30');
        await (await find(page, 'approve a PO')).press('Enter');
        const prompt = page.getByRole('dialog', { name: 'Discard unsaved order edits?' });
        await prompt.getByRole('button', { name: 'Keep editing' }).click();
        await expect(terms).toHaveValue('Net 30');
        await (await find(page, 'print a book')).press('Enter');
        await expect(
          page.getByRole('heading', { name: 'Select a sales order or aerial' }),
        ).toBeVisible();
        await expect(
          page.getByRole('button', { name: 'Find an order', exact: true }),
        ).toBeEnabled();
        await expect(
          page.getByRole('button', { name: 'Paste numbers', exact: true }),
        ).toBeEnabled();
        await page.getByLabel('Select Sales Order SO1', { exact: true }).check();
        await expect(page.getByRole('region', { name: 'Unit readiness' })).toBeVisible();
        await expect(page.getByRole('button', { name: 'Print', exact: true })).toBeDisabled();
        await back(page).click();
        await expect(terms).toHaveValue('Net 30');
        expect(service.writes).toHaveLength(1);
      },
    );

    test(
      layout + ' distinguishes labels, training, files and where a part is used',
      buyer,
      async ({ page }, info) => {
        await page.setViewportSize({ width: 961, height: 577 });
        await pilotFor(page, ['skills', 'documents', 'kanban', 'procedures']);
        await registerLeanFixture(page);
        await installDocumentLessonFixture(page);
        await page.goto('/');
        await expect(menu(page).getByRole('button', { name: 'Quick access' })).toBeVisible();
        if (layout === 'top') await topMenus(page);
        const field = await find(page, 'make a label');
        const results = menu(page).getByRole('group', { name: 'Task results' });
        const bin = results.getByRole('button', { name: 'Kanban', exact: true });
        await expect(bin).toHaveAccessibleDescription(/Preview labels/);
        await expect(
          results.getByRole('button', { name: 'Purchase orders', exact: true }),
        ).toHaveAccessibleDescription(/Box labels/);
        await field.press('ArrowDown');
        await expect(bin).toBeFocused();
        await page.screenshot({ path: info.outputPath('label.png') });
        await page.keyboard.press('Enter');
        await page.getByRole('button', { name: 'BIN-24', exact: true }).click();
        await page.getByRole('button', { name: 'Preview labels' }).click();
        await expect(page.getByRole('img', { name: 'KB/BIN-24/2' }).first()).toBeVisible();
        await (await find(page, 'check who is trained')).press('Enter');
        await expect(
          page.getByRole('table', { name: 'Skills by employee and station' }),
        ).toContainText('Sample Trainee');
        await page.getByRole('button', { name: /Re-verify/ }).click();
        await expect(
          page.getByText(/Current revision 3 · Last assessment on revision 2/),
        ).toBeVisible();
        await expect(page.getByText('Morgan Park', { exact: true })).toHaveCount(2);
        await (await find(page, 'where the files are')).press('Enter');
        await expect(
          page.getByRole('heading', { name: 'Bracket orientation', exact: true }),
        ).toBeVisible();
        const used = await find(page, 'see where a bolt is used');
        await expect(
          results.getByRole('button', { name: 'Inventory', exact: true }),
        ).toHaveAccessibleDescription(/Where this part is used/);
        await used.press('Enter');
        await expect(page.getByRole('textbox', { name: 'Search inventory' })).toBeFocused();
        await page.getByRole('button', { name: 'Find FAB-001 in Inventory', exact: true }).click();
        const detail = page.getByLabel('Part details', { exact: true });
        await detail.getByRole('button', { name: 'Where this part is used' }).click();
        await expect(detail.getByText('ASSEMBLY-1')).toBeVisible();
      },
    );
  }

  test(
    'a buyer can jump to the right order queue without issuing or receiving anything',
    buyer,
    async ({ page }) => {
      const service = await mockPurchaseOrders(page);
      await page.goto('/');
      await expect(menu(page).getByRole('button', { name: 'Quick access' })).toBeVisible();
      const views = page.getByRole('navigation', { name: 'Purchase order views' });
      await (await find(page, 'approve a PO')).press('Enter');
      await expect(views.getByRole('button', { name: 'Awaiting approval' })).toHaveAttribute(
        'aria-current',
        'page',
      );
      await page.keyboard.press('Control+Shift+k');
      const entry = quick(page).getByRole('searchbox');
      await entry.fill('receive a PO');
      await entry.press('Enter');
      await expect(views.getByRole('button', { name: 'Receiving' })).toHaveAttribute(
        'aria-current',
        'page',
      );
      expect(service.writes).toHaveLength(0);
    },
  );

  test(
    'removing approval rights closes the active queue result but keeps ordinary PO lookup',
    buyer,
    async ({ page }) => {
      await page.clock.install();
      await pilotFor(page, []);
      await page.goto('/');
      await expect(menu(page).getByRole('button', { name: 'Quick access' })).toBeVisible();
      await page.keyboard.press('Control+Shift+k');
      const dialog = quick(page);
      await dialog.getByRole('searchbox').fill('approve a PO');
      await expect(
        dialog.getByRole('button', { name: 'Review purchase orders', exact: true }),
      ).toBeVisible();
      await page.evaluate(() => {
        window.__inventoryScenario.permissions.approve_purchases = false;
      });
      await page.clock.fastForward(31000);
      await expect(dialog).toHaveCount(0);
      const entry = await find(page, 'approve a PO');
      await expect(menu(page).getByText('No matching pages')).toBeVisible();
      await entry.fill('PO');
      const order = menu(page).getByRole('button', { name: 'Purchase orders', exact: true });
      await expect(order).toHaveAccessibleDescription(/purchase order/);
      await menu(page).getByRole('button', { name: 'Look up as a record' }).click();
      await expect(dialog.getByRole('searchbox')).toHaveValue('PO');
      await expect(dialog.getByRole('heading', { name: 'Exact records' })).toBeVisible();
      await expect(dialog.getByRole('group', { name: 'Task results' })).toHaveCount(0);
    },
  );

  test(
    'restricted search offers no buying action, guide or example',
    { annotation: { type: 'purchasing-denied' } },
    async ({ page }) => {
      await pilotFor(page, ['lead-times', 'kanban']);
      await page.goto('/');
      await expect(menu(page).getByRole('button', { name: 'Quick access' })).toBeVisible();
      const input = await find(page, 'order a part');
      await expect(menu(page).getByText('No matching pages')).toBeVisible();
      await expect(
        menu(page).getByRole('button', { name: /Purchase orders|Start from a quote/ }),
      ).toHaveCount(0);
      await input.fill('print a box label');
      await expect(menu(page).getByText('No matching pages')).toBeVisible();
      await input.fill('make a label');
      await expect(menu(page).getByRole('button', { name: 'Find steps for Kanban' })).toBeVisible();
      await input.press('Escape');
      await page.keyboard.press('Control+Shift+k');
      const dialog = quick(page);
      await expect(dialog.getByRole('button', { name: 'Make a label' })).toBeVisible();
      await expect(dialog.getByRole('button', { name: 'Order a part' })).toHaveCount(0);
      await dialog.getByRole('searchbox').fill('approve a PO');
      await expect(dialog.getByText(/No matching pages/)).toBeVisible();
      await expect(
        dialog.getByRole('button', { name: /Review purchase orders|Find steps/ }),
      ).toHaveCount(0);
    },
  );

  for (const editable of [false, true]) {
    test(
      'BOM search explains the term and the next step for ' + (editable ? 'an editor' : 'a reader'),
      { annotation: editable ? [{ type: 'signed-in-administrator' }] : [] },
      async ({ page }) => {
        const service = await bomFixture(page);
        await page.goto('/');
        await expect(menu(page).getByRole('button', { name: 'Quick access' })).toBeVisible();
        const input = await find(page, 'What is a BOM?');
        await expect(
          menu(page)
            .getByRole('group', { name: 'Task results' })
            .getByRole('button', { name: 'BOM Editor', exact: true }),
        ).toHaveAccessibleDescription(/bill of materials/);
        await input.press('Enter');
        await page.getByRole('searchbox', { name: 'Find a BOM' }).fill('UNKNOWN-234');
        const empty = page.getByText(/No matches. Try part of the assembly number/);
        await expect(empty).toBeVisible();
        if (editable) await expect(empty).toContainText('choose All inventory parts');
        else await expect(empty).not.toContainText('choose All inventory parts');
        await catalog(page, 'FAB-001');
        await expect(page.getByRole('row', { name: /Line 2, FAB-003/ })).toBeVisible();
        expect(service.saves).toHaveLength(0);
      },
    );
  }

  test('an expert can use WO, add two assemblies, and keep them while looking up a part', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1024, height: 640 });
    await page.goto('/');
    await expect(menu(page).getByRole('button', { name: 'Quick access' })).toBeVisible();
    await (await find(page, 'WO')).press('Enter');
    await expect(page.getByText(/To build two, enter 2/)).toBeVisible();
    await page.getByRole('button', { name: 'Search assemblies', exact: true }).click();
    await page.getByRole('option', { name: /UTLN-TEST/ }).click();
    await page.getByRole('spinbutton', { name: 'Manual quantity' }).fill('2');
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    const quantity = page.getByRole('spinbutton', { name: 'Quantity for UTLN-TEST' });
    await expect(quantity).toHaveValue('2');
    await quantity.focus();
    const number = await find(page, 'FAB-205');
    await expect(menu(page).getByText('Press Enter to find this record.')).toBeVisible();
    await number.press('Enter');
    await expect(quick(page).getByRole('button', { name: /Inventory.*FAB-205/ })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(quantity).toBeFocused();
    await expect(quantity).toHaveValue('2');
    await (await find(page, 'where can I start on Monday')).press('Enter');
    await expect(help(page).getByRole('searchbox')).toHaveValue('where can I start on Monday');
    await page.keyboard.press('Escape');
    await expect(quantity).toBeFocused();
  });

  test('retiring an optional page removes its active question, guides and shortcuts', async ({
    page,
  }) => {
    await page.clock.install();
    await pilotFor(page, ['skills', 'documents']);
    await page.goto('/');
    await expect(menu(page).getByRole('button', { name: 'Skills', exact: true })).toBeVisible();
    const input = await find(page, 'who is trained?');
    await expect(menu(page).getByRole('button', { name: 'Find steps for Skills' })).toBeVisible();
    await page.evaluate(() => {
      window.__pilotSettings!.settings = window.__pilotSettings!.settings.filter(
        (r) => r.system !== 'skills',
      );
      window.__pilotSettings!.revision = '2';
    });
    await page.clock.fastForward(31000);
    await expect(input).toHaveValue('');
    await input.fill('who is trained?');
    await expect(menu(page).getByText('No matching pages')).toBeVisible();
    await expect(menu(page).getByRole('button', { name: 'Find steps for Skills' })).toHaveCount(0);
    await input.press('Escape');
    await page.keyboard.press('Control+Shift+k');
    await quick(page).getByRole('searchbox').fill('where the files are');
    await expect(
      quick(page).getByRole('button', { name: 'Find steps for Documents' }),
    ).toBeVisible();
    await page.evaluate(() => {
      window.__pilotSettings!.settings = [];
      window.__pilotSettings!.revision = '3';
    });
    await page.clock.fastForward(31000);
    await expect(quick(page)).toHaveCount(0);
    await page.keyboard.press('Control+Shift+k');
    await quick(page).getByRole('searchbox').fill('where the files are');
    await expect(quick(page).getByRole('button', { name: 'Find steps for Documents' })).toHaveCount(
      0,
    );
    await expect(quick(page).getByRole('button', { name: 'Vault', exact: true })).toBeVisible();
  });

  test('a focused part lookup crosses the drawer boundary without losing text or keyboard focus', async ({
    page,
  }) => {
    const nav = menu(page);
    const size = (width: number) => page.setViewportSize({ width, height: 670 });
    await size(1100);
    await page.goto('/');
    await expect(nav).toHaveAttribute('data-navigation', 'side');
    const inventory = page.getByRole('textbox', { name: 'Search inventory' });
    await inventory.fill('UTLN');
    const input = nav.getByRole('searchbox', { name: 'Find a page' });
    await input.fill('FAB-20');
    await size(1099);
    await expect(nav).toHaveAttribute('data-navigation', 'drawer');
    await expect(input).toBeFocused();
    await expect(input).toHaveValue('FAB-20');
    await page.keyboard.type('5');
    await size(1100);
    await expect(nav).toHaveAttribute('data-navigation', 'side');
    await expect(input).toBeFocused();
    await expect(input).toHaveValue('FAB-205');
    await page.keyboard.press('Enter');
    await expect(quick(page).getByRole('button', { name: /Inventory.*FAB-205/ })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(inventory).toHaveValue('UTLN');
    await inventory.focus();
    await size(1099);
    await expect(nav).toHaveAttribute('data-navigation', 'drawer');
    await expect(nav.getByRole('button', { name: 'Open side menu' })).toBeVisible();
    await expect(input).toBeHidden();
    await expect(inventory).toBeFocused();
  });

  test('a narrow menu can finish a lookup on a wider screen without replacing the collapsed preference', async ({
    page,
  }) => {
    const nav = menu(page);
    await page.setViewportSize({ width: 1100, height: 670 });
    await page.goto('/');
    await nav.getByRole('button', { name: 'Collapse side menu' }).click();
    await expect(nav).toHaveAttribute('data-navigation', 'compact');
    await page.setViewportSize({ width: 1099, height: 670 });
    await nav.getByRole('button', { name: 'Open side menu' }).click();
    const input = nav.getByRole('searchbox', { name: 'Find a page' });
    await input.fill('help print a book');
    await page.setViewportSize({ width: 1100, height: 670 });
    await expect(input).toBeFocused();
    await expect(input).toHaveValue('help print a book');
    await page.keyboard.press('Enter');
    await expect(help(page).getByRole('searchbox')).toHaveValue('print a book');
    await page.keyboard.press('Escape');
    await expect(nav).toHaveAttribute('data-navigation', 'compact');
    await expect(nav.getByRole('button', { name: 'Expand side menu' })).toBeVisible();
    await page.reload();
    await expect(nav).toHaveAttribute('data-navigation', 'compact');
  });

  test('top menu search survives the same width changes while an Inventory filter stays in place', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1100, height: 670 });
    await page.goto('/');
    await expect(menu(page)).toHaveAttribute('data-navigation', 'side');
    await topMenus(page);
    const inventory = page.getByRole('textbox', { name: 'Search inventory' });
    await inventory.fill('UTLN');
    const field = await find(page, 'FAB-205');
    const hit = quick(page).getByRole('button', { name: /Inventory.*FAB-205/ });
    await expect(hit).toBeVisible();
    for (const width of [1099, 1100]) {
      await page.setViewportSize({ width, height: 670 });
      await expect(menu(page)).toHaveAttribute('data-navigation', 'top');
      await expect(field).toBeFocused();
      await expect(field).toHaveValue('FAB-205');
      await expect(hit).toBeInViewport();
    }
    await page.keyboard.press('Escape');
    await expect(inventory).toHaveValue('UTLN');
    await expect(inventory).toBeFocused();
  });

  test('keyboard shortcuts preserve typed text, examples, record lookup and Help on a small screen', async ({
    page,
  }, info) => {
    await page.setViewportSize({ width: 860, height: 540 });
    await page.goto('/');
    await expect(menu(page).getByRole('button', { name: 'Quick access' })).toBeVisible();
    const search = page.getByRole('textbox', { name: 'Search inventory' });
    await search.fill('FAB-205');
    await page.keyboard.press('Control+Shift+k');
    const dialog = quick(page);
    const field = dialog.getByRole('searchbox');
    await field.press('ArrowDown');
    await expect(dialog.getByRole('button', { name: 'Print a book' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(field).toBeFocused();
    await field.press('ArrowDown');
    await expect(dialog.getByRole('button', { name: 'Book Builder', exact: true })).toBeFocused();
    await page.keyboard.press('Control+k');
    await expect(field).toBeFocused();
    await field.fill('FAB-205');
    await expect(dialog.getByRole('button', { name: /Inventory.*FAB-205/ })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(search).toBeFocused();
    await expect(search).toHaveValue('FAB-205');
    await (await find(page, 'switch to top menus')).press('Enter');
    const setting = page.getByRole('checkbox', { name: 'Use Top Menus' });
    await expect(setting).toBeVisible();
    await setting.check();
    await back(page).click();
    const question = await find(page, 'help print a book');
    await question.press('Enter');
    await expect(help(page).getByRole('searchbox')).toHaveValue('print a book');
    await page.keyboard.press('Escape');
    await expect(search).toHaveValue('FAB-205');
    await page.keyboard.press('Control+k');
    await expect(dialog.getByRole('group', { name: 'Search examples' })).toBeVisible();
    await page.screenshot({ path: info.outputPath('examples.png') });
    await page.setViewportSize({ width: 460, height: 460 });
    await field.fill('This search did not match any page');
    await expect(dialog.getByRole('button', { name: 'Search Help' })).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Look up as a record' })).toBeVisible();
    expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await page.screenshot({ path: info.outputPath('no-match.png') });
  });

  test('an empty Inventory search keeps the filters editable and offers a way back', async ({
    page,
  }) => {
    await page.goto('/');
    const search = page.getByRole('textbox', { name: 'Search inventory' });
    await expect(search).toHaveAttribute('placeholder', /bracket/);
    await search.fill('no matching bracket number 999999');
    await expect(page.getByRole('heading', { name: 'No parts match your filters' })).toBeVisible();
    await expect(page.getByText('No parts loaded')).toHaveCount(0);
    const locale = page.locator('.workspace-language select');
    await locale.selectOption('es');
    await expect(
      page.getByRole('heading', { name: 'Ninguna pieza coincide con los filtros' }),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'Editar búsqueda y filtros' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Borrar filtros', exact: true })).toBeVisible();
    await locale.selectOption('en');
    await expect(search).toHaveValue('no matching bracket number 999999');
    await page.getByRole('button', { name: 'Edit search and filters' }).click();
    const edit = page.getByRole('dialog', { name: 'Advanced inventory search' });
    await expect(edit.getByLabel('Part number or description')).toHaveAccessibleDescription(
      /both UPR and CIS/,
    );
    await expect(edit.getByLabel('Part number or description')).toHaveValue(
      'no matching bracket number 999999',
    );
    await edit.getByLabel('Part number or description').fill('FAB-205');
    await edit.getByRole('button', { name: 'Show matching parts' }).click();
    await expect(page.getByText('Test bracket 205', { exact: true }).first()).toBeVisible();
    await page.getByRole('button', { name: 'Clear filters', exact: true }).click();
    await expect(search).toBeFocused();
    await expect(page.getByText('Boom mounting bracket', { exact: true }).first()).toBeVisible();
  });
});
