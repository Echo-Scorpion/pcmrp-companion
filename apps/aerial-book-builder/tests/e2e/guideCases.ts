import { expect, test } from '@playwright/test';
import './handbookCases';
import { pilotFor } from './pilotFixture';
import { learnerPractice } from './guideLearnerCourse';
import { recording, timecode } from '../../src/service/guides/recordings';
import { workflowLabels } from '../../src/service/workspacePages';
import { catalog, fixture, openEditor } from './engineeringBomCases';
import { mockPurchaseOrders } from './purchaseOrderCases';
import { openServiceWorkflow } from './serviceNavigation';

const title = 'Documentation & Tutorials';

test('F1 keeps supervisor training out of Help while learner access loads @help @guide-access', async ({
  page,
}) => {
  const practice = await learnerPractice(page);
  // Hold only the access reply. The shared fixture still builds the learner's actual grants.
  await page.addInitScript(() => {
    document.addEventListener(
      'readystatechange',
      () => {
        const api = window.__TAURI_INTERNALS__ as {
          invoke(command: string, args: { params?: { path?: string } }): Promise<unknown>;
        };
        const original = api.invoke;
        const gate = new Promise<void>((release) => {
          window.addEventListener(
            'release-learner-access',
            () => {
              api.invoke = original;
              release();
            },
            { once: true },
          );
        });
        api.invoke = async (command, args) => {
          const reply = await original(command, args);
          if (args.params?.path === '/users/access') {
            document.documentElement.dataset.learnerAccess = 'pending';
            await gate;
            delete document.documentElement.dataset.learnerAccess;
          }
          return reply;
        };
      },
      { once: true },
    );
  });
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('data-learner-access', 'pending');
  const opener = page.getByRole('button', { name: title, exact: true });
  const help = page.getByRole('dialog', { name: title });
  const search = help.getByRole('searchbox', { name: 'Search guides' });
  const skills = help.getByLabel('Filter guides by page').locator('option[value="skills"]');
  const learnerTitle = 'Complete your training and check your result';
  const personal = help.getByRole('listitem').filter({ hasText: learnerTitle });
  // Observe the transition too. A supervisor result could disappear before the next assertion.
  const watch = await page.evaluateHandle((allowed) => {
    const restricted =
      /Skills overview|Re-verify a skill|Set a skill target|Train a shift|Assign a group training quiz|Share a course and file signed training records/i;
    const exposed = new Set<string>();
    let sawLearner = false;
    const observer = new MutationObserver(() => {
      const text = document.querySelector('dialog.guide-window')?.textContent ?? '';
      if (text.includes(allowed)) sawLearner = true;
      const match = text.match(restricted);
      if (match) exposed.add(match[0]);
    });
    observer.observe(document.body, { childList: true, characterData: true, subtree: true });
    return () => {
      observer.disconnect();
      return { sawLearner, exposed: [...exposed] };
    };
  }, learnerTitle);
  try {
    await opener.focus();
    await page.keyboard.press('F1');
    await expect(search).toBeFocused();
    await search.fill('training');
    await expect(skills).toHaveCount(0);
    await expect(personal).toHaveCount(0);
  } finally {
    await page.evaluate(() => window.dispatchEvent(new Event('release-learner-access')));
  }
  await expect(skills).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(opener).toBeFocused();
  await page.keyboard.press('F1');
  await expect(search).toBeFocused();
  await search.fill('training');
  await expect(personal).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(help).toBeHidden();
  await expect(opener).toBeFocused();
  const observations = await watch.evaluate((finish) => finish());
  await watch.dispose();
  expect(observations).toEqual({ sawLearner: true, exposed: [] });
  expect(practice.denied).toEqual([]);
  expect(practice.submissions).toEqual([]);
});

test('A learner opens personal Help through the real Skills page and F1 @help @guide-access', async ({
  page,
}) => {
  const practice = await learnerPractice(page);
  await page.goto('/');
  await expect(page.getByRole('status')).toHaveText('Connected');
  const menu = page.getByRole('navigation', { name: 'Workflows' });
  await menu.getByRole('button', { name: 'Skills', exact: true }).click();
  const area = page.locator('.lean-area');
  await expect(area.getByRole('heading', { name: 'My training' })).toBeVisible();
  await expect(area.getByRole('navigation', { name: 'Skills tools' })).toHaveCount(0);
  const opener = area.getByRole('button', { name: 'Help for My training' });
  await opener.click();
  const help = page.getByRole('dialog', { name: title });
  const results = help.getByRole('listitem');
  const personal = 'Complete your training and check your result';
  await expect(help.getByRole('combobox', { name: 'Filter guides by page' })).toHaveValue('skills');
  await expect(results).toHaveCount(1);
  await expect(results).toContainText(personal);
  await help.getByRole('button', { name: 'Videos', exact: true }).click();
  await expect(results).toHaveCount(1);
  await expect(results).toContainText(personal);
  await help.getByRole('button', { name: 'Recovery', exact: true }).click();
  await expect(results).toHaveCount(0);
  await help.getByRole('button', { name: 'Handbook', exact: true }).click();
  await expect(results).toHaveCount(2);
  const slip = results.filter({ hasText: 'Open a training slip and sign your own work' });
  const reminders = results.filter({
    hasText: 'Return to your unfinished lesson from Shop reminders',
  });
  await expect(slip).toHaveCount(1);
  await expect(reminders).toHaveCount(1);
  await slip.getByRole('button').click();
  await expect(help.getByText('Compare the labels', { exact: true })).toBeVisible();
  await expect(help.getByText('Skills overview', { exact: true })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(opener).toBeFocused();
  await page.keyboard.press('F1');
  const search = help.getByRole('searchbox', { name: 'Search guides' });
  await search.fill('training');
  await expect(results.filter({ hasText: personal })).toHaveCount(1);
  await expect(
    results.filter({
      hasText:
        /Skills overview|Re-verify a skill|Set a skill target|Train a shift|Assign a group training quiz/,
    }),
  ).toHaveCount(0);
  await page.keyboard.press('Escape');
  await area.getByRole('button', { name: 'Start course' }).click();
  await area.getByRole('button', { name: 'Help for My course' }).click();
  await expect(results).toHaveCount(1);
  await expect(results).toContainText(personal);
  expect(practice.denied).toEqual([]);
  expect(practice.submissions).toEqual([]);
});

test(
  'Each working page opens its own guides, overview and recovery steps @help @guide-pages',
  { annotation: { type: 'purchasing-enabled' } },
  async ({ page }) => {
    test.setTimeout(240_000);
    await pilotFor(page);
    await page.goto('/');
    await expect(page.getByRole('status')).toHaveText('Connected');
    const menu = page.getByRole('navigation', { name: 'Workflows' });
    const help = page.getByRole('dialog', { name: title });
    const opener = page.getByRole('button', { name: /^Help for / });
    for (const [key, label] of Object.entries(workflowLabels)) {
      await test.step(label, async () => {
        const link = menu.getByRole('button', { name: label, exact: true });
        await link.click();
        await expect(link).toHaveAttribute('aria-current', 'page');
        await expect(opener).toBeInViewport();
        if (key === 'inventory') {
          await page.emulateMedia({ media: 'print' });
          await expect(opener).toBeHidden();
          await page.emulateMedia({ media: 'screen' });
        }
        await opener.click();
        await expect(help.getByRole('combobox', { name: 'Filter guides by page' })).toHaveValue(
          key,
        );
        await help.getByRole('button', { name: 'Overviews', exact: true }).click();
        await expect(help.getByRole('listitem')).toHaveCount(1);
        await expect(help.getByRole('listitem')).toContainText(label + ' overview');
        await help.getByRole('button', { name: 'Recovery', exact: true }).click();
        await expect(help.getByRole('listitem').first()).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(opener).toBeFocused();
      });
    }
  },
);

test(
  'A denied purchasing page explains access without requesting order data @help @guide-access',
  { annotation: { type: 'purchasing-denied' } },
  async ({ page }) => {
    const service = await mockPurchaseOrders(page);
    await page.goto('/');
    await expect(page.getByRole('status')).toHaveText('Connected');
    for (const destination of ['Purchase orders', 'Quotes'] as const) {
      await openServiceWorkflow(page, destination);
      const link = page.getByRole('button', { name: 'Help with Purchasing access' });
      await link.click();
      const help = page.getByRole('dialog', { name: title });
      await expect(help.getByRole('heading', { name: 'Check your own access' })).toBeFocused();
      await help.getByRole('button', { name: 'Return to task' }).click();
      await expect(link).toBeFocused();
      await expect(
        page
          .getByRole('status')
          .filter({ hasText: /Ask your administrator for Purchasing access/ }),
      ).toBeVisible();
    }
    expect(service.searches).toHaveLength(0);
    expect(service.writes).toHaveLength(0);
    expect(service.actions).toHaveLength(0);
  },
);

test('Browse overviews by page and find a task from its tutorial wording @help @guide-tours', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.getByRole('status')).toHaveText('Connected');
  await page.getByRole('button', { name: 'Help for Inventory Lookup' }).click();
  const help = page.getByRole('dialog', { name: title });
  await help.getByRole('button', { name: 'Overviews', exact: true }).click();
  await expect(help.getByRole('listitem')).toHaveCount(1);
  await help.getByRole('button', { name: /Inventory overview/ }).click();
  await expect(help.getByRole('heading', { name: 'Inventory overview' })).toBeFocused();
  await expect(help.getByRole('button', { name: /Watch tutorial/ })).toBeVisible();
  await help.getByRole('button', { name: 'Back to guides' }).click();
  await help.getByRole('combobox', { name: 'Filter guides by page' }).selectOption('');
  await help.getByRole('button', { name: 'All guides' }).click();
  const question = help.getByRole('searchbox');
  const chapter = recording('quote-cost')!.chapters[1];
  let clips = 0;
  await page.route('**/companion-guides/quote-cost.webm', async (route) => {
    clips++;
    await route.fulfill({ status: 404, body: '' });
  });
  await question.fill('North quotes five per pack');
  await expect(help.getByRole('listitem').first()).toContainText(chapter.text);
  await expect(help.getByRole('listitem').first()).toContainText(timecode(chapter.start));
  await question.press('Enter');
  await expect(
    help.getByRole('heading', { name: 'Compare pack prices, freight and the cost of a delivery' }),
  ).toBeFocused();
  await help.getByText('Read video steps').click();
  await expect(help.getByRole('listitem').filter({ hasText: chapter.text })).toHaveCount(1);
  expect(clips).toBe(0);
  await help.getByRole('button', { name: 'Watch from ' + timecode(chapter.start) }).click();
  await expect(help.getByText(/The video could not open/)).toBeVisible();
  expect(clips).toBe(1);
  await help.getByText('Read video steps').click();
  await expect(help.getByRole('listitem').filter({ hasText: chapter.text })).toHaveCount(1);
});

test('Page help and Recovery open local instructions without running the task @help-recovery', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.getByRole('status')).toHaveText('Connected');
  const opener = page.getByRole('button', { name: 'Help for Inventory Lookup' });
  await expect(opener).toBeVisible();
  await opener.click();
  const help = page.getByRole('dialog', { name: title });
  const pageFilter = help.getByRole('combobox', { name: 'Filter guides by page' });
  await expect(pageFilter).toHaveValue('inventory');
  await help.getByRole('button', { name: 'Recovery', exact: true }).click();
  await expect(
    help.getByRole('button', { name: /Inventory shows too many matches/ }),
  ).toBeVisible();
  await pageFilter.selectOption('');
  const search = help.getByRole('searchbox');
  await search.fill('lost receipt reply');
  await search.press('Enter');
  await expect(help.getByRole('heading', { name: 'Check the original order' })).toBeFocused();
  await help.getByRole('button', { name: 'Back to guides' }).click();
  await expect(search).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(opener).toBeFocused();
  await page.evaluate(() =>
    window.dispatchEvent(
      new CustomEvent('companion:help', { detail: { recovery: 'constructor' } }),
    ),
  );
  await expect(search).toBeFocused();
  await expect(pageFilter).toHaveValue('');
  await expect(help.getByRole('article')).toHaveCount(0);
});

test('Help flags changed lessons for their reader only @help @guide-update', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('status')).toHaveText('Connected');
  await page.evaluate(() => {
    const owner = '11111111-1111-4111-8111-111111111111/S-1-5-21-1-2-3-1001';
    localStorage.setItem(
      'companion.guides.v1/' + owner,
      JSON.stringify(['find-part', 'book-print']),
    );
  });
  const help = page.getByRole('dialog', { name: title });
  await page.keyboard.press('F1');
  await help.getByRole('button', { name: /^Review updates/ }).click();
  await expect(help.getByRole('listitem')).toHaveCount(1);
  await help.getByRole('button', { name: /Save, print or recover a Book/ }).click();
  await help.getByRole('button', { name: 'Show changed step' }).click();
  await expect(help.getByRole('heading', { name: 'Preview a production checklist' })).toBeFocused();
  await help.getByRole('button', { name: 'Mark reviewed' }).click();
  await page.keyboard.press('Escape');
  await page.reload();
  await expect(page.getByRole('status')).toHaveText('Connected');
  await page.keyboard.press('F1');
  await help.getByRole('button', { name: /^Completed/ }).click();
  await expect(help.getByRole('listitem')).toHaveCount(2);
  await page.addInitScript(() => {
    window.__serviceContext = { actor_sid: 'S-1-5-21-1-2-3-1002' };
  });
  await page.reload();
  await expect(page.getByRole('status')).toHaveText('Connected');
  await page.keyboard.press('F1');
  await help.getByRole('button', { name: /^Completed/ }).click();
  await expect(help.getByText('No completed guides yet')).toBeVisible();
});

test('Help fits long titles and keeps the original BOM table in place @help @unattended', async ({
  page,
}) => {
  const { doc } = await fixture(page, 18);
  const assembly = doc('FAB-001');
  const name = 'Spanish aerial · Conjunto de calcomanías de seguridad para el brazo superior';
  const component = 'Instrucciones de seguridad e inspección de la plataforma';
  assembly.description = name;
  assembly.source_lines[0].description = component;
  await openEditor(page);
  await catalog(page, 'FAB-001');
  await expect(page.getByRole('heading').getByText(name, { exact: true })).toBeVisible();
  const grid = page.locator('[aria-label="BOM components"]');
  const table = grid.getByRole('table');
  await expect(table.getByText(component, { exact: true })).toBeVisible();
  const metrics = () =>
    grid.evaluate((node) => ({
      viewport: node.clientWidth,
      content: node.scrollWidth,
      x: node.scrollLeft,
      y: node.scrollTop,
      table: node.querySelector('table')!.offsetWidth,
    }));
  const help = page.getByRole('dialog', { name: title });
  const clipped = () =>
    help.evaluate((dialog) =>
      [...dialog.querySelectorAll('.guide-scroll, summary, button, .guide-course')]
        .filter((item) => item.clientWidth && item.scrollWidth > item.clientWidth + 1)
        .map((item) => item.textContent?.slice(0, 60)),
    );
  for (const [width, layout] of [
    [1440, 'side'],
    [940, 'drawer'],
    [480, 'drawer'],
  ] as const) {
    await page.setViewportSize({ width, height: 720 });
    await expect(page.locator('nav.workspace-nav')).toHaveAttribute('data-navigation', layout);
    await page.evaluate(async () => {
      await document.fonts.ready;
    });
    await grid.focus();
    await grid.evaluate((node) => node.scrollTo(100, 90));
    const before = await metrics();
    expect(before.y).toBeGreaterThan(0);
    await page.keyboard.press('F1');
    await expect(help.locator('summary').filter({ hasText: 'Current page' })).toContainText(
      'BOM Editor',
    );
    await help
      .getByRole('combobox', { name: 'Learning path' })
      .selectOption('Purchase order approvals');
    await help.getByText(/^See all \d+ lessons$/).click();
    await expect.poll(clipped).toEqual([]);
    await help.getByRole('button', { name: /^Videos/ }).click();
    await expect.poll(clipped).toEqual([]);
    await page.keyboard.press('Escape');
    await expect(help).toHaveCount(0);
    await expect(grid).toBeFocused();
    await expect.poll(metrics).toEqual(before);
  }
});

test(
  'F1 answers the 10 received and 2 rejected question without altering the PO @help @unattended',
  { annotation: { type: 'purchasing-enabled' } },
  async ({ page }) => {
    const service = await mockPurchaseOrders(page);
    await page.goto('/');
    await expect(page.getByRole('status')).toHaveText('Connected');
    await openServiceWorkflow(page, 'Purchase orders');
    const filter = page.getByRole('searchbox', { name: 'Find purchase orders' });
    await filter.fill('004159');
    await page.keyboard.press('F1');
    const help = page.getByRole('dialog', { name: title });
    await expect(help.locator('summary').filter({ hasText: 'Current page' })).toContainText(
      'Purchase orders',
    );
    const search = help.getByRole('searchbox');
    await search.fill('We received ten and rejected two');
    await search.press('Enter');
    await expect(help.getByRole('heading', { name: /Received 10 and rejected 2/ })).toBeVisible();
    await expect(
      help.getByText(/8 usable, 2 returned, 0 in inspection and 0 remaining/),
    ).toBeVisible();
    await help
      .getByRole('button', { name: /Track a supplier credit or reorder returned parts/ })
      .click();
    await expect(help.getByText('Supplier credit reference', { exact: true })).toBeVisible();
    await expect(help.getByText('Agreement reference', { exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(filter).toHaveValue('004159');
    expect(service.writes).toHaveLength(0);
    expect(service.actions).toHaveLength(0);
  },
);

test('Help survives the sidebar changing to a drawer @help @unattended', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await expect(page.getByRole('status')).toHaveText('Connected');
  const launcher = page.getByRole('button', { name: title });
  await expect(launcher).toHaveCount(1);
  await page.getByRole('button', { name: 'Collapse side menu' }).click();
  await launcher.click();
  const help = page.getByRole('dialog', { name: title });
  await help.getByRole('searchbox').fill('pasword');
  await page.setViewportSize({ width: 740, height: 610 });
  await expect(page.locator('nav.workspace-nav')).toHaveAttribute('data-navigation', 'drawer');
  await expect(help.getByRole('searchbox')).toHaveValue('pasword');
  await page.keyboard.press('Escape');
  await expect(launcher).toBeFocused();
  // Replacing the focused launcher just after dismissal can also happen
  // when the initial menu choice arrives after an employee signs in.
  for (const [width, layout] of [
    [1440, 'compact'],
    [740, 'drawer'],
  ] as const) {
    await page.setViewportSize({ width, height: 720 });
    await expect(page.locator('nav.workspace-nav')).toHaveAttribute('data-navigation', layout);
    await expect(launcher).toBeFocused();
  }
  await page.keyboard.press('Control+k');
  const search = page.getByRole('searchbox', { name: 'Find a page' });
  await search.fill('help part types');
  await search.press('Enter');
  await expect(help.getByRole('searchbox')).toHaveValue('part types');
  await page.keyboard.press('Escape');
  await expect(launcher).toHaveCount(1);
});

test('Guides still teach the task when the local recording cannot load @help @unattended', async ({
  page,
}) => {
  let reads = 0;
  await page.route('**/companion-guides/find-part.webm', async (route) => {
    reads++;
    await route.fulfill({ status: 404, body: '' });
  });
  await page.goto('/');
  await expect(page.getByRole('status')).toHaveText('Connected');
  await page.keyboard.press('F1');
  const help = page.getByRole('dialog', { name: title });
  await help.getByRole('button', { name: /^Videos/ }).click();
  await help.getByRole('searchbox').fill('find a part by number');
  expect(reads).toBe(0);
  await help.getByRole('button', { name: /Find a part by number or description/ }).click();
  await expect(help.getByText(/The video could not open/)).toBeVisible();
  await expect(help.getByRole('heading', { name: 'Narrow the list' })).toBeVisible();
  expect(reads).toBe(1);
  await help.getByRole('button', { name: 'Try video again' }).click();
  await expect.poll(() => reads).toBe(2);
  await help.getByRole('button', { name: 'Back to guides' }).click();
  await expect(help.getByRole('button', { name: /^Videos/ })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
});

test('Help searches real guides and returns to an unchanged open part @help @unattended', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.getByRole('status')).toHaveText('Connected');
  const number = page.getByRole('button', { name: 'Find FAB-001 in Inventory', exact: true });
  await number.click();
  await expect(page.getByRole('complementary', { name: 'Part details' })).toBeVisible();
  await page.getByRole('button', { name: title, exact: true }).click();
  const dialog = page.getByRole('dialog', { name: title });
  const search = dialog.getByRole('searchbox', { name: 'Search guides' });
  await expect(search).toBeFocused();
  await search.fill('where are my supplir prices?');
  await search.press('Enter');
  await expect(
    dialog.getByRole('heading', { name: 'Compare supplier prices on a part' }),
  ).toBeVisible();
  await expect(dialog.getByText('Supplier data as of', { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: 'Mark complete' }).click();
  await dialog.getByRole('button', { name: 'Back to guides' }).click();
  await expect(search).toHaveValue('where are my supplir prices?');
  await dialog.getByRole('button', { name: 'Clear search' }).click();
  await dialog.getByRole('button', { name: /^Completed/ }).click();
  await expect(
    dialog.getByRole('button', { name: /Compare supplier prices on a part/ }),
  ).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('complementary', { name: 'Part details' })).toBeVisible();
  await expect(page.getByRole('button', { name: title, exact: true })).toBeFocused();
  await page.reload();
  await expect(page.getByRole('status')).toHaveText('Connected');
  await page.keyboard.press('F1');
  await dialog.getByRole('button', { name: /^Completed/ }).click();
  await expect(
    dialog.getByRole('button', { name: /Compare supplier prices on a part/ }),
  ).toBeVisible();
});

test('Help opens over an unfinished form and keeps an offline task in focus @help @unattended', async ({
  page,
}) => {
  await page.setViewportSize({ width: 480, height: 360 });
  await page.goto('/');
  await expect(page.getByRole('status')).toHaveText('Connected');
  await page.getByRole('button', { name: 'Advanced search' }).click();
  const draft = page.getByLabel('Part number or description');
  await draft.fill('unsaved *UPR* & *CIS*');
  await page.keyboard.press('F1');
  const library = page.getByRole('dialog', { name: title });
  await library.getByRole('searchbox').fill('zzxqmy');
  await expect(library.getByText('No matching guides')).toBeVisible();
  await library.getByRole('button', { name: 'Show all guides' }).click();
  const fits = () => library.evaluate((node) => node.scrollWidth <= node.clientWidth);
  await expect.poll(fits).toBe(true);
  await page.keyboard.press('Escape');
  await expect(draft).toHaveValue('unsaved *UPR* & *CIS*');
  await expect(draft).toBeFocused();
  await page.keyboard.press('Escape');
  await page.evaluate(() => window.__inventoryRefuse(403));
  await expect(page.getByRole('status')).toHaveText('Access unavailable');
  await page.evaluate(() =>
    window.dispatchEvent(new CustomEvent('companion:help', { detail: { query: 'offline' } })),
  );
  await expect(library.getByRole('searchbox')).toHaveValue('offline');
  await library
    .getByRole('button', { name: /Check the connection and the age of inventory/ })
    .click();
  await expect(
    library.getByRole('heading', { name: 'Check the connection and the age of inventory' }),
  ).toBeVisible();
  await expect.poll(fits).toBe(true);
  await library.getByRole('button', { name: 'Close help' }).click();
  await expect(page.getByRole('status')).toHaveText('Access unavailable');
});

test('missing enrollment still offers local setup instructions @help @unattended', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByRole('button', { name: title }).click();
  const library = page.getByRole('dialog', { name: title });
  const query = library.getByRole('searchbox');
  await query.fill('setup incomplete');
  await query.press('Enter');
  await expect(library.getByText(/company installer on this Windows profile/)).toBeVisible();
  expect(await page.evaluate(() => window.__inventoryRequests.map((r) => r.method))).toEqual([
    'runtime.context',
  ]);
});
