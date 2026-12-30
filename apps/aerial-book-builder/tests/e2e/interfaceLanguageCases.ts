import { Buffer } from 'node:buffer';
import { documentLessonService, installDocumentLessonFixture } from './guideDocumentsFixture';
import { readFile } from 'node:fs/promises';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { button, home, nav } from './guideMovie';
import { pilotFor } from './pilotFixture';
import { taskFixture } from './taskGuideFixture';
import { localeCodes } from '../../src/localization/locales';
import { practiceVault } from './vaultCases';
import { catalog, loadCatalog } from './supplierTermsFixture';

// Check the rendered controls against authored text independently of the
// runtime lookup. A missing button must not look like a successful translation.
async function expectedLabel(
  code: (typeof localeCodes)[number],
  group: 'primary' | 'procedures',
  english: string,
  spanish: string,
): Promise<string> {
  if (code === 'en') return english;
  if (code === 'es') return spanish;
  const words: Record<string, string> = JSON.parse(
    await readFile(`src/localization/${group}/${code}.json`, 'utf8'),
  );
  const word = words[english];
  expect(word, `${english} in ${code}`).toMatch(/\S/);
  expect(word, `${english} in ${code}`).not.toBe(english);
  return word;
}

async function languageFixture(
  page: Page,
  mode: 'signed' | 'local' | 'lost' | 'conflict' | 'readonly' | 'expanded' = 'signed',
  library = false,
) {
  await pilotFor(page, library ? ['documents', 'forms'] : ['procedures', 'kanban', 'skills']);
  const fixture = taskFixture();
  await page.exposeFunction('__leanService', fixture.handle);
  await page.addInitScript((mode) => {
    const shared = mode === 'local' || mode === 'readonly';
    const other = location.search === '?other';
    const instance = location.search === '?instance';
    const actor = other ? 'S-1-5-21-1-2-3-1002' : 'S-1-5-21-1-2-3-1001';
    const server = instance
      ? '22222222-2222-4222-8222-222222222222'
      : '11111111-1111-4111-8111-111111111111';
    const key = 'fixture-language/' + server + '/' + actor;
    const saved = sessionStorage.getItem(key);
    window.__serviceContext = { practice: shared, instance_id: server, actor_sid: actor };
    if (mode === 'readonly') {
      const set = Storage.prototype.setItem;
      const get = Storage.prototype.getItem;
      Storage.prototype.setItem = function (key, value) {
        if (key.startsWith('companion.interface-language.'))
          throw new DOMException('Blocked', 'SecurityError');
        return set.call(this, key, value);
      };
      Storage.prototype.getItem = function (key) {
        if (key.startsWith('companion.interface-language.'))
          throw new DOMException('Blocked', 'SecurityError');
        return get.call(this, key);
      };
    }
    window.__personalSettings = saved
      ? JSON.parse(saved)
      : {
          default_menu: null,
          menu_revision: null,
          language_available: true,
          language_revision: null,
          interface_language: null,
          ...(mode === 'expanded' ? { supports_additional_languages: true } : {}),
        };
    let lost = mode === 'lost';
    let conflict = mode === 'conflict';
    let original = '';
    window.__personalReply = (params) => {
      if (params.path !== '/users/language') return;
      const input = JSON.parse(params.body);
      if (conflict) {
        conflict = false;
        window.__personalSettings = {
          ...window.__personalSettings!,
          interface_language: 'en',
          language_revision: '7',
        };
        sessionStorage.setItem(key, JSON.stringify(window.__personalSettings));
        return { status: 409, data: { error: 'stale_language' } };
      }
      if (lost) {
        lost = false;
        original = params.body;
        return { status: 503, data: { error: 'unavailable' } };
      }
      if (original && original !== params.body)
        return { status: 409, data: { error: 'changed_command' } };
      const prior = window.__personalSettings!;
      const additional = input.language !== 'en' && input.language !== 'es';
      if (additional && !prior.supports_additional_languages)
        return { status: 422, data: { error: 'unsupported_language' } };
      if (prior.language_revision !== input.expected_revision)
        return { status: 409, data: { error: 'stale_language' } };
      const revision = String(Number(prior.language_revision ?? 0) + 1);
      window.__personalSettings = {
        ...prior,
        language_revision: revision,
        interface_language: additional ? 'en' : input.language,
        interface_locale: additional ? input.language : undefined,
      };
      sessionStorage.setItem(key, JSON.stringify(window.__personalSettings));
      return { data: { revision } };
    };
  }, mode);
  if (mode === 'local' || mode === 'readonly') {
    await page.goto('/');
    await expect(
      page.getByText('Changes in this window apply to UTEM-Practice on this laptop.', {
        exact: true,
      }),
    ).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Workflows' })).toHaveAttribute(
      'data-navigation',
      'side',
    );
  } else await home(page);
}

const requests = (page: Page) =>
  page.evaluate(() =>
    window.__inventoryRequests
      .filter(({ params }) => params.path === '/users/language')
      .map(({ params }) => params),
  );

const storedChoices = (page: Page) =>
  page.evaluate(() =>
    Object.entries(localStorage)
      .filter(([key]) => key.startsWith('companion.interface-language.'))
      .map(([, value]) => value),
  );

test('Personal preferences · keyboard layout choices and language retry stay in Settings @unattended', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await languageFixture(page, 'lost');
  const workflows = page.getByRole('navigation', { name: 'Workflows' });
  await button(workflows, 'Settings').click();
  await button(page, 'Navigation').click();
  const settings = page.getByRole('region', { name: 'My navigation' });
  const compact = settings.getByRole('checkbox', { name: 'Collapsed left menu' });
  const top = settings.getByRole('checkbox', { name: 'Use Top Menus' });
  await compact.press('Space');
  await expect(workflows).toHaveAttribute('data-navigation', 'compact');
  await expect(compact).toBeChecked();
  await expect(compact).toBeFocused();
  await top.press('Space');
  await expect(workflows).toHaveAttribute('data-navigation', 'top');
  await expect(compact).toHaveCount(0);
  await top.press('Space');
  await expect(workflows).toHaveAttribute('data-navigation', 'side');
  await expect(compact).not.toBeChecked();

  const panel = page.locator('.settings-language-choice');
  const picker = panel.getByRole('combobox');
  await picker.focus();
  await picker.selectOption('es');
  const retry = button(panel, 'Volver a guardar');
  await expect(retry).toBeFocused();
  await retry.press('Enter');
  await expect(picker).toBeEnabled();
  await expect(picker).toBeFocused();
  await expect(panel.getByRole('status')).toHaveText('Guardado para su cuenta.');
  const saved = await requests(page);
  expect(saved).toHaveLength(2);
  expect(saved[0]).toEqual(saved[1]);
});

test('Tutorial language · Help follows employee languages and preserves the English exercise @help-locale @unattended', async ({
  page,
}) => {
  await languageFixture(page, 'expanded');
  const select = page.locator('.workspace-language select');
  const dialog = page.locator('dialog.guide-window');
  const search = dialog.getByRole('searchbox');
  const notice = dialog.locator('.guide-content-language');
  const article = dialog.locator('.guide-reader');
  const sizes = [
    ['es', 1440, 900],
    ['de', 740, 610],
    ['ar', 1024, 720],
    ['my', 430, 720],
  ] as const;
  for (const [code, width, height] of sizes) {
    await page.setViewportSize({ width: 1440, height: 900 });
    await select.selectOption(code);
    await expect(select).toBeEnabled();
    await page.keyboard.press('F1');
    await expect(dialog).toHaveAttribute('lang', code);
    await expect(dialog).toHaveAttribute('dir', code === 'ar' ? 'rtl' : 'ltr');
    await page.setViewportSize({ width, height });
    await expect(notice).toBeVisible();
    await expect(notice).not.toHaveText('Lesson content is in English.');
    await expect(search).not.toHaveAttribute('aria-label', 'Search guides');
    await expect(dialog.locator('.guide-shelves button')).toHaveCount(9);
    await expect(dialog.locator('.guide-shelves')).not.toContainText('Handbook');
    await dialog.locator('.guide-prompts button').nth(1).click();
    await expect(search).toHaveValue('Find a part');
    await search.press('Enter');
    await expect(article).toBeVisible();
    await expect(article.locator('.guide-steps')).toHaveAttribute('lang', 'en');
    const title = await article.locator('h2').innerText();
    const scroll = await dialog.evaluate((element) =>
      [
        element,
        ...element.querySelectorAll('.guide-reader, .guide-head, .guide-reader .guide-scroll'),
      ].map((el) => el.scrollWidth - el.clientWidth),
    );
    expect(Math.max(...scroll), code).toBeLessThanOrEqual(2);
    await page.setViewportSize({ width: 1440, height: 900 });
    // A saved account preference can resolve while the dialog is modal.
    // Exercise the actual language controller, leaving the dialog mounted.
    await select.evaluate((element: HTMLSelectElement) => {
      element.value = 'en';
      element.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await expect(dialog).toHaveAttribute('lang', 'en');
    await expect(article.locator('h2')).toHaveText(title);
    await expect(article.getByRole('button', { name: 'Back to guides' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(select).toBeEnabled();
  }
});

test('Interface language · all 21 choices switch signed navigation in place and preserve literal work @unattended', async ({
  page,
}) => {
  await languageFixture(page, 'expanded');
  await nav(page, 'Procedures').click();
  const area = page.locator('.lean-area');
  const shell = page.locator('.workspace-shell');
  const choice = page.locator('.workspace-language select');
  const sidebar = page.locator('.workspace-sidebar');
  await expect(button(area, 'Track tasks')).toBeVisible();
  await expect(button(area, 'New procedure')).toBeVisible();
  const literal = 'SOP/INS-10';
  await area.getByLabel('Scan station code or enter procedure ID').fill(literal);
  await expect(area).toContainText('Verify clip spacing');
  await expect(choice.locator('option')).toHaveCount(21);
  const order = [...localeCodes.filter((code) => code !== 'en' && code !== 'ar'), 'ar'] as const;
  for (const code of order) {
    await choice.selectOption(code);
    await expect(choice).toBeEnabled();
    await expect(shell).toHaveAttribute('lang', code);
    await expect(shell).toHaveAttribute('dir', code === 'ar' ? 'rtl' : 'ltr');
    await expect(choice).not.toHaveAttribute('aria-label', 'Change interface language');
    const tasks = await expectedLabel(code, 'primary', 'Track tasks', 'Seguimiento de tareas');
    const create = await expectedLabel(code, 'primary', 'New procedure', 'Nuevo procedimiento');
    const scan = await expectedLabel(
      code,
      'procedures',
      'Scan station code or enter procedure ID',
      'Escanee el código de la estación o escriba el ID del procedimiento',
    );
    await expect(button(area, tasks), code).toBeVisible();
    await expect(button(area, create), code).toBeVisible();
    const entry = area.getByLabel(scan, { exact: true });
    await expect(entry, code).toBeVisible();
    await expect(entry, code).toHaveValue(literal);
    await expect(area).toContainText('Verify clip spacing');
    const geometry = await sidebar.evaluate((element) => ({
      distance:
        element.getBoundingClientRect().left -
        (window.innerWidth - element.getBoundingClientRect().right),
      spill: element.scrollWidth - element.clientWidth,
    }));
    expect(geometry.distance > 0, code).toBe(code === 'ar');
    expect(geometry.spill, code).toBeLessThanOrEqual(2);
  }
  const saved = await requests(page);
  expect(saved.map(({ body }) => JSON.parse(body).language)).toEqual(order);
  expect(await storedChoices(page)).toEqual([]);
  await page.reload();
  await expect(choice).toHaveValue('ar');
  await expect(shell).toHaveAttribute('dir', 'rtl');
  await expect(page.getByRole('navigation', { name: 'سير العمل' })).toBeVisible();
  await choice.selectOption('en');
  await expect(choice).toBeEnabled();
  await expect(shell).toHaveAttribute('dir', 'ltr');
  await expect(page.getByRole('navigation', { name: 'Workflows' })).toBeVisible();
});

test('Interface language · a supervisor can find Set target in all 21 languages @unattended', async ({
  page,
}) => {
  await languageFixture(page, 'expanded');
  await nav(page, 'Skills').click();
  const area = page.locator('.lean-area');
  const choice = page.locator('.workspace-language select');
  for (const code of localeCodes) {
    if (code !== 'en') await choice.selectOption(code);
    await expect(choice).toBeEnabled();
    await expect(page.locator('.workspace-shell')).toHaveAttribute('lang', code);
    const label = await expectedLabel(code, 'primary', 'Set target', 'Definir objetivo');
    await expect(button(area, label), code).toBeVisible();
    await expect(button(area, label), code).toBeEnabled();
    await expect(area).toContainText('Sample Trainee');
  }
});

test(
  'Workflow header · drawer and top layouts keep tools reachable across narrow sizes and locales @unattended',
  { annotation: { type: 'signed-in-administrator' } },
  async ({ page }) => {
    test.setTimeout(120000);
    await page.setViewportSize({ width: 1280, height: 740 });
    await languageFixture(page, 'expanded');
    const menu = page.locator('.workspace-nav');
    const language = menu.locator('.workspace-language select');
    await expect(button(menu, 'Suggest an improvement')).toBeVisible();
    const widths = [
      320, 375, 420, 421, 459, 460, 472, 480, 495, 496, 510, 539, 540, 541, 559, 560, 561, 574, 600,
      620, 621, 650, 720, 721, 800, 801, 920, 921, 935, 936, 959, 960, 1020, 1021, 1099, 1100, 1101,
      1199, 1200, 1280, 1321, 1440, 1599, 1600, 1680, 1759, 1760, 1800, 1920,
    ];
    const misses: string[] = [];
    const check = async (top: boolean, locale: string) => {
      for (const width of widths) {
        await page.setViewportSize({ width, height: 700 });
        await expect(menu).toHaveAttribute(
          'data-navigation',
          top ? 'top' : width < 1100 ? 'drawer' : 'side',
        );
        const reasons = await menu.evaluate(async (nav) => {
          await new Promise<void>((done) => requestAnimationFrame(() => done()));
          const rect = nav.getBoundingClientRect();
          const failures = [];
          for (const el of nav.querySelectorAll<HTMLElement>('button,select')) {
            const box = el.getBoundingClientRect();
            if (!box.width || !box.height || el.closest('.workspace-sidebar')) continue;
            const label = el.getAttribute('aria-label') ?? el.innerText.slice(0, 26);
            const outside =
              box.left < -0.5 ||
              box.right > innerWidth + 0.5 ||
              box.top < rect.top - 0.5 ||
              box.bottom > rect.bottom + 0.5;
            const center = (box.top + box.bottom) / 2;
            const hit = [box.left + 3, box.right - 3].every((x) =>
              el.contains(document.elementFromPoint(x, center)),
            );
            if (outside || !hit)
              failures.push(
                [
                  label,
                  Math.round(box.left),
                  Math.round(box.right),
                  Math.round(box.bottom),
                  Math.round(rect.bottom),
                ].join(':'),
              );
          }
          return failures;
        });
        if (reasons.length)
          misses.push([top ? 'top' : 'drawer', locale, width, ...reasons].join(' '));
        if (!top && locale === 'en' && width === 460) {
          const toggle = button(menu, 'Open side menu');
          await toggle.press('Enter');
          const sidebar = menu.locator('.workspace-sidebar');
          await expect(sidebar).toBeVisible();
          const [bar, drawer] = await Promise.all([menu.boundingBox(), sidebar.boundingBox()]);
          expect(drawer!.y).toBeGreaterThanOrEqual(bar!.y + bar!.height - 1);
          await page.keyboard.press('Escape');
          await expect(toggle).toBeFocused();
        }
        if (locale === 'en' && [320, 460, 621, 1600].includes(width))
          await menu.screenshot({
            path: test.info().outputPath((top ? 'top' : 'drawer') + '-' + width + '.png'),
          });
      }
    };
    for (const top of [false, true]) {
      if (top) {
        await button(menu, 'Settings').press('Enter');
        await button(page, 'Navigation').click();
        await page.getByRole('checkbox', { name: 'Use Top Menus' }).press('Space');
        await expect(menu).toHaveAttribute('data-navigation', 'top');
      }
      for (const locale of ['en', 'de', 'ar']) {
        if (locale !== 'en') await language.selectOption(locale);
        await expect(language).toHaveValue(locale);
        await expect(language).toBeEnabled();
        await check(top, locale);
      }
      await language.selectOption('en');
      await expect(button(menu, 'Settings')).toBeVisible();
    }
    expect(misses).toEqual([]);
  },
);

async function checkVisibleTabs(page: Page, panel: Locator, count: number, name: string) {
  const list = panel.getByRole('tablist');
  const tabs = list.getByRole('tab');
  const choice = page.locator('.workspace-nav .workspace-language select');
  await expect(tabs).toHaveCount(count);
  const active = async (index: number) => {
    const target = tabs.nth(index);
    await expect(target).toBeFocused();
    await expect(target).toHaveAttribute('aria-selected', 'true');
    await expect(target).toHaveAttribute('tabindex', '0');
    await expect(list.getByRole('tab', { selected: true })).toHaveCount(1);
    const id = await target.getAttribute('aria-controls');
    if (!id) throw Error('The selected tab must identify its panel');
    await expect(panel.getByRole('tabpanel')).toHaveAttribute('id', id);
  };
  await tabs.nth(1).click();
  for (const [locale, direction] of [
    ['en', 'ltr'],
    ['ar', 'rtl'],
    ['en', 'ltr'],
  ] as const) {
    if ((await choice.inputValue()) !== locale) await choice.selectOption(locale);
    await expect(choice).toBeEnabled();
    await expect(choice).toHaveValue(locale);
    await expect(list).toHaveCSS('direction', direction);
    await expect(panel.getByRole('heading', { name, exact: true })).toBeVisible();
    await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true');
    // Measure the physical neighbors independently of how the component maps an arrow.
    const [one, two, three] = await tabs.evaluateAll((nodes) =>
      nodes.slice(0, 3).map((node) => node.getBoundingClientRect().left),
    );
    expect(one < two && two < three).toBe(direction === 'ltr');
    expect(one > two && two > three).toBe(direction === 'rtl');
    const prior = one < two ? 'ArrowLeft' : 'ArrowRight';
    const forward = one < two ? 'ArrowRight' : 'ArrowLeft';
    await tabs.nth(1).focus();
    await page.keyboard.press(prior);
    await active(0);
    await page.keyboard.press(forward);
    await active(1);
    await page.keyboard.press('End');
    await active(count - 1);
    await page.keyboard.press(forward);
    await active(0);
    await page.keyboard.press(prior);
    await active(count - 1);
    await page.keyboard.press('Home');
    await active(0);
    await page.keyboard.press(forward);
    await active(1);
  }
}

test(
  'Interface language · Inventory arrows follow the visible tabs when the open part changes direction @unattended',
  { annotation: { type: 'purchasing-enabled' } },
  async ({ page }) => {
    await languageFixture(page, 'expanded');
    await loadCatalog(page, catalog('FAB-001'));
    await button(page, 'Find FAB-001 in Inventory').click();
    const panel = page.locator('aside.inventory-detail-drawer');
    await expect(panel.getByRole('tab')).toHaveText(['Inventory', 'Pricing', 'Purchasing']);
    await checkVisibleTabs(page, panel, 3, 'FAB-001');
  },
);

test('Interface language · Vault file arrows follow the visible tabs after switching languages @unattended', async ({
  page,
}) => {
  await practiceVault(page);
  await languageFixture(page, 'expanded');
  await nav(page, 'Vault').click();
  const view = page.getByRole('region', { name: 'Vault files' });
  await button(view, 'Use open Vault').click();
  await button(view, 'Controls').click();
  await button(view, 'CAB VALVE.ipt').click();
  await checkVisibleTabs(
    page,
    view.getByRole('complementary', { name: 'File details' }),
    5,
    'CAB VALVE.ipt',
  );
});

test('Interface language · Vault item arrows follow the visible tabs after switching languages @unattended', async ({
  page,
}) => {
  await practiceVault(page);
  await languageFixture(page, 'expanded');
  await nav(page, 'Vault').click();
  const view = page.getByRole('region', { name: 'Vault files' });
  await button(view, 'Use open Vault').click();
  await button(view, 'Items').click();
  await view.getByRole('searchbox', { name: 'Search Vault items' }).fill('DEMO-010');
  await button(view, 'DEMO-010').click();
  await checkVisibleTabs(
    page,
    view.getByRole('complementary', { name: 'Item details' }),
    5,
    'DEMO-010',
  );
});

test('Interface language · long top menus fit and the BOM submenu follows reading direction @unattended', async ({
  page,
}) => {
  await languageFixture(page, 'expanded');
  const menu = page.locator('.workspace-nav');
  const choice = menu.locator('.workspace-language select');
  await button(menu, 'Settings').click();
  await button(page, 'Navigation').click();
  await page.getByRole('checkbox', { name: 'Use Top Menus' }).check();
  await expect(menu).toHaveAttribute('data-navigation', 'top');
  for (const [locale, department, boms, editor, bulk] of [
    ['de', 'Konstruktion', 'Stücklisten', 'Stücklisteneditor', 'Sammeländerungen'],
    ['fr', 'Bureau d’études', 'Nomenclatures', 'Éditeur de nomenclatures', 'Modifications en lot'],
    ['si', 'ඉංජිනේරු', 'ද්‍රව්‍ය ලැයිස්තු', 'ද්‍රව්‍ය ලැයිස්තු සංස්කාරකය', 'සමූහ වෙනස්කම්'],
    ['ar', 'الهندسة', 'قوائم المواد', 'محرر قوائم المواد', 'تعديلات جماعية'],
  ] as const) {
    await choice.selectOption(locale);
    await expect(choice).toBeEnabled();
    const rtl = locale === 'ar';
    const engineering = button(menu, department);
    const submenu = button(menu, boms);
    for (const width of [1366, 1000, 496]) {
      await page.setViewportSize({ width, height: 768 });
      await engineering.focus();
      await page.keyboard.press('ArrowDown');
      await submenu.focus();
      await page.keyboard.press(rtl ? 'ArrowLeft' : 'ArrowRight');
      await expect(button(menu, editor)).toBeFocused();
      await expect(button(menu, bulk)).toBeInViewport({ ratio: 0.99 });
      const overflow = await menu
        .locator('button:visible, select:visible')
        .evaluateAll((controls) =>
          controls
            .filter((control) => {
              const { left, right } = control.getBoundingClientRect();
              return (
                left < -1 || right > innerWidth + 1 || control.scrollWidth > control.clientWidth + 2
              );
            })
            .map((control) => control.getAttribute('aria-label') ?? control.textContent),
        );
      expect(overflow, locale + ' at ' + width).toEqual([]);
      if (width === 496) {
        // The credential-free fixture runs keyboard and pointer input together.
        // A pointer over an adjacent row must not hide a focused inline item.
        await menu.locator('.workspace-submenu + button:visible').hover();
        await expect(button(menu, editor)).toBeFocused();
      }
      await page.keyboard.press(rtl ? 'ArrowRight' : 'ArrowLeft');
      await expect(submenu).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(engineering).toBeFocused();
    }
  }
});

test('Interface language · extra languages on an older service keep the account preference intact @unattended', async ({
  page,
}) => {
  await languageFixture(page);
  const choice = page.locator('.workspace-language select');
  await choice.selectOption('es');
  await expect(choice).toBeEnabled();
  await choice.selectOption('ja');
  await expect(page.getByRole('navigation', { name: 'ワークフロー' })).toBeVisible();
  expect(await requests(page)).toHaveLength(1);
  expect(await storedChoices(page)).toEqual([]);
  await page.reload();
  await expect(choice).toHaveValue('es');
  await expect(page.getByRole('navigation', { name: 'Flujos de trabajo' })).toBeVisible();
});

test('Interface language · signed Spanish preserves a procedure entry, task search and employee data @unattended', async ({
  page,
}) => {
  await languageFixture(page);
  const area = page.locator('.lean-area');
  await nav(page, 'Procedures').click();
  await area.getByLabel('Scan station code or enter procedure ID').fill('SOP/INS-10');
  await page.getByLabel('Change interface language', { exact: true }).selectOption('es');
  const spanish = page.getByRole('navigation', { name: 'Flujos de trabajo' });
  await expect(spanish).toBeVisible();
  await expect(
    area.getByLabel('Escanee el código de la estación o escriba el ID del procedimiento'),
  ).toHaveValue('SOP/INS-10');
  await expect(area).toContainText('Verify clip spacing');
  await button(area, 'Seguimiento de tareas').click();
  await area.getByLabel('Buscar trabajo').fill('INS-10');
  await spanish.getByLabel('Cambiar el idioma de la interfaz').selectOption('en');
  await expect(area.getByLabel('Find work')).toHaveValue('INS-10');
  await page.getByLabel('Change interface language', { exact: true }).selectOption('es');
  await button(spanish, 'Competencias').click();
  await expect(button(area, 'Definir objetivo')).toBeVisible();
  await expect(area).toContainText('Sample Trainee');
  await button(spanish, 'Kanban').click();
  await expect(button(area, 'Nueva tarjeta')).toBeVisible();
  await expect(area).toContainText('Retaining clip');
  await expect(spanish.getByLabel('Cambiar el idioma de la interfaz')).toBeEnabled();
  const saved = await requests(page);
  expect(await storedChoices(page)).toEqual([]);
  expect(saved.map(({ body }) => JSON.parse(body))).toEqual(
    ['es', 'en', 'es'].map((language, i) => ({
      expected_context: expect.objectContaining({ actor_sid: 'S-1-5-21-1-2-3-1001' }),
      expected_revision: i ? String(i) : null,
      language,
    })),
  );
  await page.reload();
  await expect(spanish).toBeVisible();
  await spanish.getByLabel('Buscar una página').fill('procedimientos');
  await expect(button(spanish, 'Procedimientos')).toBeVisible();
  await button(spanish, 'Configuración').click();
  await button(page, 'Navegación').click();
  await expect(
    page.getByRole('combobox', { name: 'Idioma de la interfaz', exact: true }),
  ).toHaveValue('es');
});

test(
  'Interface language · changing sign-in help preserves account links and the contact draft @unattended',
  { annotation: { type: 'signed-in-administrator' } },
  async ({ page }) => {
    await languageFixture(page);
    await page.evaluate(() => {
      const pass = window.__personalReply;
      window.__personalReply = (params) => {
        if (params.path !== '/profile/status') return pass?.(params);
        const details = JSON.parse(params.body).include_sign_in === true;
        return {
          data: {
            account_kind: 'windows',
            revision: '1',
            contact: 'owner@example.invalid',
            pending_contact: null,
            mail_ready: true,
            can_invite: true,
            can_remove: true,
            removal_reason: null,
            ...(details && {
              sign_in: {
                method: 'windows',
                mode: 'optional',
                mapped: true,
                readiness: {
                  enabled: 6,
                  mapped: 5,
                  unassigned: 1,
                  mapped_administrators: 2,
                  inactive: 0,
                },
              },
            }),
          },
        };
      };
    });
    await nav(page, 'Settings').click();
    await button(page, 'Navigation').click();
    await button(page, 'Check sign-in and recovery').click();
    await expect(page.getByRole('region', { name: 'Sign-in details' })).toContainText(
      'Windows account',
    );
    await page.getByLabel('Change interface language', { exact: true }).selectOption('es');
    const translated = page.getByRole('region', { name: 'Detalles de acceso' });
    await expect(translated).toContainText('Cuenta de Windows');
    await expect(translated).toContainText('Sin asignar');
    await expect(
      translated.getByRole('region', { name: 'Revisión para administradores' }).locator('dd'),
    ).toHaveText(['6', '5', '1', '2', '0']);
    await button(page, 'Revisar correo de contacto y eliminación de la cuenta').click();
    await expect(page.getByText('owner@example.invalid', { exact: true })).toBeVisible();
    await page.getByLabel('Nuevo correo de contacto').fill('retained@example.invalid');
    await page.getByLabel('Cambiar el idioma de la interfaz', { exact: true }).selectOption('en');
    await expect(page.getByLabel('New contact email')).toHaveValue('retained@example.invalid');
    await expect(button(page, 'Request both verification codes')).toBeEnabled();
    expect(
      await page.evaluate(() =>
        window.__inventoryRequests
          .filter(({ params }) => params.path?.startsWith('/profile/'))
          .map(({ params }) => params.path),
      ),
    ).toEqual(['/profile/status', '/profile/status']);
  },
);

test('Interface language · practice stays local and keeps its language on reload @unattended', async ({
  page,
}) => {
  await languageFixture(page, 'local');
  await page.getByLabel('Change interface language', { exact: true }).selectOption('es');
  const spanish = page.getByRole('navigation', { name: 'Flujos de trabajo' });
  await expect(spanish).toBeVisible();
  await page.reload();
  await expect(spanish).toBeVisible();
  expect(await requests(page)).toEqual([]);
  expect(await storedChoices(page)).toEqual(['es']);
  for (const path of ['/?other', '/?instance']) {
    await page.goto(path);
    const picker = page.getByLabel('Change interface language', { exact: true });
    await expect(picker).toBeEnabled();
    await expect(picker).toHaveValue('en');
    expect(await requests(page)).toEqual([]);
  }
  await page.goto('/');
  await expect(spanish).toBeVisible();
  expect(await storedChoices(page)).toEqual(['es']);
});

test('Interface language · two employees can share a computer without adopting the other signed preference @unattended', async ({
  page,
}) => {
  await languageFixture(page);
  const english = page.getByLabel('Change interface language', { exact: true });
  const spanish = page.getByLabel('Cambiar el idioma de la interfaz', { exact: true });
  await english.selectOption('es');
  await expect(spanish).toBeEnabled();
  await page.goto('/?other');
  await expect(english).toBeEnabled();
  await expect(english).toHaveValue('en');
  expect(await requests(page)).toEqual([]);
  await page.goto('/');
  await expect(spanish).toBeEnabled();
  await expect(spanish).toHaveValue('es');
  expect(await storedChoices(page)).toEqual([]);
});

test('Interface language · blocked local storage keeps practice choice in this window only @unattended', async ({
  page,
}) => {
  await languageFixture(page, 'readonly');
  const english = page.getByLabel('Change interface language', { exact: true });
  await english.selectOption('es');
  await expect(page.getByRole('navigation', { name: 'Flujos de trabajo' })).toBeVisible();
  expect(await storedChoices(page)).toEqual([]);
  expect(await requests(page)).toEqual([]);
  await page.reload();
  await expect(english).toBeEnabled();
  await expect(english).toHaveValue('en');
});

test('Interface language · a stale signed choice refreshes the saved revision before a new selection @unattended', async ({
  page,
}) => {
  await languageFixture(page, 'conflict');
  await nav(page, 'Settings').click();
  await button(page, 'Navigation').click();
  const english = page.getByLabel('Change interface language', { exact: true });
  const spanish = page.getByLabel('Cambiar el idioma de la interfaz', { exact: true });
  await english.selectOption('es');
  await expect.poll(async () => (await requests(page)).length).toBe(1);
  await expect(english).toBeEnabled();
  await expect(english).toHaveValue('en');
  await expect(page.locator('.settings-language-choice').getByRole('status')).toHaveText(
    'Your saved language changed. Check your selection again.',
  );
  await english.selectOption('es');
  await expect(spanish).toBeEnabled();
  const writes = await requests(page);
  expect(writes.map(({ body }) => JSON.parse(body).expected_revision)).toEqual([null, '7']);
  expect(writes[0].commandId).not.toBe(writes[1].commandId);
  expect(await storedChoices(page)).toEqual([]);
});

test('Interface language · retry keeps the same signed request after an unconfirmed reply @unattended', async ({
  page,
}) => {
  await languageFixture(page, 'lost');
  await page.getByLabel('Change interface language', { exact: true }).selectOption('es');
  const spanish = page.getByRole('navigation', { name: 'Flujos de trabajo' });
  await button(spanish, 'Volver a guardar').click();
  await expect(spanish.getByLabel('Cambiar el idioma de la interfaz')).toBeEnabled();
  const saved = await requests(page);
  expect(saved).toHaveLength(2);
  expect(saved[0]).toEqual(saved[1]);
});

test('Direction keys follow visible Documents and Forms tiles after a language change @unattended', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1920, height: 950 });
  const documents = documentLessonService();
  const actions: string[] = [];
  await installDocumentLessonFixture(page, (path, raw, id) => {
    if (id) actions.push(path);
    const response = documents(path, raw, id);
    if (!path.endsWith('/list') || JSON.parse(raw).view !== 'catalog') return response;
    const rows = JSON.parse(Buffer.from(response.bodyBase64, 'base64').toString('utf8'));
    const seed = rows.items[0];
    if (!seed || seed.link) throw new Error('Expected an unlinked catalog record');
    rows.items = [
      seed,
      ...Array.from({ length: 12 }, (_, n) => ({
        ...seed,
        publication: {
          ...seed.publication,
          code: 'REF-' + String(n + 2).padStart(2, '0'),
          title: 'Assembly check ' + (n + 2),
        },
      })),
    ];
    return { ...response, bodyBase64: Buffer.from(JSON.stringify(rows)).toString('base64') };
  });
  await languageFixture(page, 'expanded', true);
  const choice = page.locator('.workspace-nav .workspace-language select');
  for (const area of ['Documents', 'Dynamic Forms'] as const) {
    await nav(page, area).click();
    const desk = page.locator('.cd-workspace:visible');
    const forms = area === 'Dynamic Forms';
    if (forms) await button(desk, 'Templates').click();
    await expect(button(desk, forms ? 'Templates' : 'Library')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await button(desk, 'Grid view').click();
    const grid = desk.locator('.cd-tiles:visible');
    const tiles = grid.locator('button.cd-item');
    await expect(tiles).toHaveCount(13);
    const assertSelection = async () => {
      await expect(grid.locator('button.cd-item[aria-pressed="true"]')).toHaveCount(1);
      await expect(tiles.first()).toHaveAttribute('aria-pressed', 'true');
      const name = forms ? 'Bracket inspection' : 'Bracket orientation';
      await expect(
        desk.locator('.cd-detail').getByRole('heading', { name, exact: true }),
      ).toBeVisible();
    };
    await assertSelection();
    for (const language of ['en', 'ar', 'en']) {
      if ((await choice.inputValue()) !== language) await choice.selectOption(language);
      await expect(choice).toBeEnabled();
      await expect(choice).toHaveValue(language);
      await expect(grid).toHaveCSS('direction', language === 'ar' ? 'rtl' : 'ltr');
      // Measure the rendered row. Do not infer left/right from the language code.
      const positions = await tiles.evaluateAll((nodes) =>
        nodes.map((node) => {
          const { x, y } = node.getBoundingClientRect();
          return { x, y };
        }),
      );
      const columns = positions.findIndex((p) => p.y !== positions[0].y);
      expect(columns).toBeGreaterThanOrEqual(3);
      expect(columns + 1).toBeLessThan(positions.length);
      expect(positions[columns + 1].x).toBeCloseTo(positions[1].x, 0);
      const right = positions[2].x > positions[1].x ? 2 : 0;
      const second = tiles.nth(1);
      await second.focus();
      await page.keyboard.press('ArrowRight');
      await expect(tiles.nth(right)).toBeFocused();
      await assertSelection();
      await page.keyboard.press('ArrowLeft');
      await expect(second).toBeFocused();
      await page.keyboard.press('ArrowDown');
      await expect(tiles.nth(columns + 1)).toBeFocused();
      await page.keyboard.press('ArrowUp');
      await expect(second).toBeFocused();
      for (const flags of [
        { altKey: true },
        { isComposing: true },
        { shiftKey: true },
        { ctrlKey: true },
        { metaKey: true },
      ]) {
        const consumed = await second.evaluate(
          (node, modifiers) =>
            !node.dispatchEvent(
              new KeyboardEvent('keydown', {
                bubbles: true,
                cancelable: true,
                key: 'ArrowLeft',
                ...modifiers,
              }),
            ),
          flags,
        );
        expect(consumed).toBe(false);
        await expect(second).toBeFocused();
      }
      await page.keyboard.press('End');
      await expect(tiles.last()).toBeFocused();
      await assertSelection();
      await page.keyboard.press('Home');
      await expect(tiles.first()).toBeFocused();
      await assertSelection();
    }
  }
  expect(actions).toEqual([]);
});
