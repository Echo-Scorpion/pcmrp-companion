import { expect, test, type Locator, type Page } from '@playwright/test';
import { pilotFor } from './pilotFixture';

const library = (page: Page) => page.getByRole('dialog', { name: 'Documentation & Tutorials' });
const button = (scope: Locator, name: string | RegExp) =>
  scope.getByRole('button', { name, exact: typeof name === 'string' });

async function ready(page: Page) {
  await page.goto('/');
  await expect(page.getByRole('status')).toHaveText('Connected');
  await page.keyboard.press('F1');
  const help = library(page);
  await expect(help.getByRole('searchbox', { name: 'Search guides' })).toBeFocused();
  return help;
}

async function fits(help: Locator) {
  await expect
    .poll(() =>
      help.evaluate((node) =>
        [
          node,
          ...node.querySelectorAll('nav, summary, .guide-scroll, button, .guide-story, h2, h3'),
        ]
          .filter((el) => el.clientWidth && el.scrollWidth > el.clientWidth + 1)
          .map((el) => el.textContent?.trim().slice(0, 48)),
      ),
    )
    .toEqual([]);
}

test('Broaden a Help search and open the exact warning by keyboard @help @learn @unattended', async ({
  page,
}) => {
  const help = await ready(page);
  const search = help.getByRole('searchbox', { name: 'Search guides' });
  await search.fill('?');
  await search.press('Enter');
  await expect(help.getByText('No matching guides')).toBeVisible();
  await button(help, 'Glossary').click();
  const warning = 'I cannot open purchase orders or supplier quotes';
  await search.fill(warning);
  await button(help, 'Search all guides with these words').click();
  await expect(search).toBeFocused();
  await expect(search).toHaveValue(warning);
  const fix = button(help, /I cannot open purchase orders or supplier quotes/);
  await search.press('ArrowDown');
  await expect(fix).toBeFocused();
  await fix.press('ArrowUp');
  await expect(search).toBeFocused();
  await search.press('Enter');
  await expect(help.getByRole('heading', { name: 'Check your own access' })).toBeFocused();
  await page.keyboard.press('Control+k');
  await expect(search).toBeFocused();
  await expect(search).toHaveValue(warning);
  await page.keyboard.type('B O M');
  await expect(search).toHaveValue('B O M');
  await expect(help.getByText('Bill of materials', { exact: true })).toBeVisible();
  await search.fill('Find a part');
  const rows = help.getByRole('listitem').getByRole('button');
  await search.press('ArrowDown');
  await expect(rows.first()).toBeFocused();
  await page.keyboard.press('End');
  await expect(rows.last()).toBeFocused();
  await page.keyboard.press('Home');
  await expect(rows.first()).toBeFocused();
  await page.keyboard.press('Enter');
  await help.getByText('Read video steps', { exact: true }).click();
  const captions = help.getByRole('searchbox', { name: 'Find a video step' });
  await captions.pressSequentially('P/O');
  await expect(captions).toHaveValue('P/O');
  await button(help, 'Back to guides').click();
  await expect(rows.first()).toBeFocused();
  await page.keyboard.press('/');
  await expect(search).toBeFocused();
  await expect(search).toHaveValue('Find a part');
});

test('Use the handbook by job, jump to a written step and return to the same search @help @learn @unattended', async ({
  page,
}, info) => {
  const help = await ready(page);
  await expect(button(help, 'Read example')).toBeInViewport();
  await page.screenshot({ path: info.outputPath('handbook-home.png') });
  await button(help, /Find parts and check stock/).click();
  const job = help.getByRole('combobox', { name: 'Filter handbook by job' });
  await expect(job).toHaveValue('stock');
  const question = help.getByRole('searchbox');
  await question.fill('narrow a long list');
  await question.press('Enter');
  await expect(
    help.getByRole('heading', { name: 'Narrow a long list to the right part' }),
  ).toBeFocused();
  await expect(help.getByText(/boom bracket.*Many parts/)).toBeVisible();
  await help.getByText('Words in this example').click();
  await expect(help.getByText('Part No.', { exact: true })).toBeVisible();
  await help
    .getByRole('combobox', { name: 'Jump to a written step' })
    .selectOption('Require both words');
  await expect(help.getByRole('heading', { name: 'Require both words' })).toBeFocused();
  await expect(help.getByText(/Each star allows extra letters/)).toBeVisible();
  await button(help, 'Mark complete').click();
  const startingPoint = button(help, 'Find a part by number or description');
  for (const [width, height] of [
    [1366, 768],
    [961, 577],
    [860, 540],
  ]) {
    await page.setViewportSize({ width, height });
    await startingPoint.scrollIntoViewIfNeeded();
    await startingPoint.press('Enter');
    await expect(help.getByRole('heading', { name: 'Narrow the list' })).toBeVisible();
    await button(help, 'Previous article').press('Enter');
    await expect(startingPoint).toBeFocused();
    await expect(startingPoint).toBeInViewport();
    await expect(startingPoint).toHaveCSS('outline-style', 'solid');
    const gap = await startingPoint.evaluate((el) => {
      const title = el.closest('section')?.querySelector('h3');
      return title ? el.getBoundingClientRect().top - title.getBoundingClientRect().bottom : 0;
    });
    expect(gap).toBeGreaterThanOrEqual(6);
    await page.keyboard.press('Shift+Tab');
    await expect(startingPoint).not.toBeFocused();
    await page.keyboard.press('Tab');
    await expect(startingPoint).toBeFocused();
    await fits(help);
    if (width === 1366) await expect(button(help, 'Completed')).toBeInViewport();
    await page.screenshot({ path: info.outputPath('previous-' + width + '.png') });
  }
  await button(help, 'Back to guides').click();
  await expect(question).toHaveValue('narrow a long list');
  await expect(job).toHaveValue('stock');
  await expect(question).toBeFocused();
  await page.keyboard.press('Escape');
  await page.reload();
  await expect(page.getByRole('status')).toHaveText('Connected');
  await page.keyboard.press('F1');
  await button(help, 'Completed').click();
  await expect(help.getByRole('listitem')).toHaveCount(1);
  await expect(button(help, /Narrow a long list/)).toBeVisible();
});

test('Follow the Inventory example, then run the saved filters on a new visit @help @learn @unattended', async ({
  page,
}) => {
  const help = await ready(page);
  await button(help, 'Find a part').click();
  await button(help, /worked examples$/).click();
  await expect(help.getByRole('listitem').first()).toContainText(
    'Narrow a long list to the right part',
  );
  await help.getByRole('searchbox').press('Enter');
  await expect(help.getByText(/Each star allows extra letters/)).toBeVisible();
  await expect(help.getByText(/Boom brackets.*Search name/)).toBeVisible();
  await button(help, 'Return to task').click();
  const box = page.getByRole('textbox', { name: 'Search inventory' });
  await box.fill('bracket');
  const advanced = page.getByRole('button', { name: 'Advanced search', exact: true });
  const dialog = page.getByRole('dialog', { name: 'Advanced inventory search' });
  await advanced.click();
  const query = '*boom* & *bracket*';
  await dialog.getByLabel('Part number or description').fill(query);
  await dialog.getByText('My saved searches', { exact: true }).click();
  await dialog.getByLabel('Search name').fill('Boom brackets');
  await button(dialog, 'Save search').click();
  const saved = dialog.getByRole('combobox', { name: 'Saved search', exact: true });
  await expect(saved).toHaveValue('Boom brackets');
  await button(dialog, 'Show matching parts').click();
  await expect(box).toHaveValue(query);
  const result = page.getByRole('button', { name: 'Find FAB-001 in Inventory', exact: true });
  await expect(page.getByRole('button', { name: 'Find FAB-002 in Inventory' })).toHaveCount(0);
  await result.click();
  const part = page.getByRole('complementary', { name: 'Part details' });
  await button(part, 'Where this part is used').click();
  await expect(part.getByText('ASSEMBLY-1')).toBeVisible();
  await page.reload();
  await expect(page.getByRole('status')).toHaveText('Connected');
  await advanced.click();
  await dialog.getByText('My saved searches', { exact: true }).click();
  await saved.selectOption('Boom brackets');
  await button(dialog, 'Run search').click();
  await expect(box).toHaveValue(query);
  await expect(result).toBeVisible();
  await expect(page.getByRole('button', { name: 'Find FAB-002 in Inventory' })).toHaveCount(0);
});

test('Look up a shop abbreviation, read the example and open the actual page from both layouts @help @learn @unattended', async ({
  page,
}, info) => {
  const help = await ready(page);
  const menu = page.getByRole('navigation', { name: 'Workflows' });
  for (const layout of ['side', 'top'] as const) {
    if (layout === 'top') {
      await button(menu, 'Settings').click();
      await page.getByRole('button', { name: 'Navigation', exact: true }).click();
      await page.getByRole('checkbox', { name: 'Use Top Menus' }).check();
      await page.keyboard.press('F1');
    }
    await expect(menu).toHaveAttribute('data-navigation', layout);
    const search = help.getByRole('searchbox');
    await search.fill('What does B.O.M. mean?');
    await expect(help.getByText('Bill of materials', { exact: true })).toBeVisible();
    await expect(help.getByText(/Three frames need six brackets/)).toBeVisible();
    await search.press('Enter');
    await expect(
      help.getByRole('heading', { name: 'Change one component on an assembly' }),
    ).toBeFocused();
    await expect(help.getByText(/would call for eighteen/)).toBeVisible();
    await page.screenshot({ path: info.outputPath('handbook-bom-' + layout + '.png') });
    await button(help, 'Open BOM Editor').click();
    await expect(help).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Help for BOM Editor' })).toBeVisible();
    await page.keyboard.press('F1');
    await button(help, 'Continue reading').click();
    await expect(
      help.getByRole('heading', { name: 'Change one component on an assembly' }),
    ).toBeFocused();
    await expect(button(help, 'Open BOM Editor')).toHaveCount(0);
    await button(help, 'Return to task').click();
    await button(menu, 'Back').click();
  }
});

test(
  'Help leaves an unfinished form alone and does not offer an unauthorized shortcut @help @learn @unattended',
  { annotation: { type: 'purchasing-denied' } },
  async ({ page }) => {
    const help = await ready(page);
    await help.getByRole('searchbox').fill('Create a draft PO from a quote');
    await help.getByRole('searchbox').press('Enter');
    await expect(
      help.getByRole('heading', { name: 'Create a draft PO from a quote' }),
    ).toBeVisible();
    await expect(button(help, 'Open Purchase orders')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Advanced search' }).click();
    const field = page.getByLabel('Part number or description');
    await field.fill('unfinished *boom*');
    await page.keyboard.press('F1');
    await button(help, 'Handbook').click();
    await help.getByRole('searchbox').fill('Build and check a production binder');
    await help.getByRole('searchbox').press('Enter');
    await expect(
      help.getByRole('heading', { name: 'Build and check a production binder' }),
    ).toBeVisible();
    await expect(button(help, 'Open Book Builder')).toHaveCount(0);
    await button(help, 'Return to task').click();
    await expect(field).toBeFocused();
    await expect(field).toHaveValue('unfinished *boom*');
  },
);

test('Glossary, reading modes and long handbook pages fit a narrow desk @learn @help @unattended', async ({
  page,
}, info) => {
  await pilotFor(page, ['dispatch', 'picking']);
  const help = await ready(page);
  const search = help.getByRole('searchbox');
  await button(help, 'Glossary').click();
  await button(help, 'W').click();
  await expect(help.getByRole('heading', { name: 'W', exact: true })).toBeFocused();
  await page.keyboard.press('Control+k');
  await expect(search).toBeFocused();
  await search.fill('WIP');
  await expect(help.getByText('Work in progress', { exact: true })).toBeVisible();
  await button(help, 'Light reading mode').click();
  await expect(button(help, 'Light reading mode')).toHaveAttribute('aria-pressed', 'true');
  await expect(help).toHaveCSS('color-scheme', 'light');
  await page.screenshot({ path: info.outputPath('glossary-light.png') });
  await search.press('Enter');
  await expect(
    help.getByRole('heading', { name: 'Pick three of five clips and return one' }),
  ).toBeVisible();
  for (const [width, height] of [
    [961, 577],
    [760, 640],
    [480, 360],
  ]) {
    await page.setViewportSize({ width, height });
    await fits(help);
    await page.screenshot({ path: info.outputPath('read-' + width + '.png') });
  }
  await button(help, 'Back to guides').click();
  await expect(search).toHaveValue('WIP');
  await fits(help);
  await button(help, 'Light reading mode').click();
  await expect(help).toHaveCSS('color-scheme', 'dark');
  await button(help, 'Home').click();
  await fits(help);
  await page.screenshot({ path: info.outputPath('home-480.png') });
});

test('Revoked system access removes examples, words and the resume link while retaining private progress @help @learn @guide-access', async ({
  page,
}) => {
  await page.clock.install();
  await pilotFor(page, ['kanban']);
  const help = await ready(page);
  const search = help.getByRole('searchbox');
  await button(help, 'Handbook').click();
  await search.fill('ask for one bin refill');
  await search.press('Enter');
  await expect(
    help.getByRole('heading', { name: 'Ask for one bin refill and confirm it' }),
  ).toBeVisible();
  await expect(button(help, 'Open Kanban')).toBeVisible();
  const saved = await page.evaluate(() => {
    const settings = window.__pilotSettings!.settings;
    window.__pilotSettings!.settings = [];
    window.__pilotSettings!.revision = '2';
    return settings;
  });
  await page.clock.fastForward(31000);
  await expect(help).toHaveCount(0);
  await page.keyboard.press('F1');
  await expect(button(help, 'Continue reading')).toHaveCount(0);
  await button(help, 'Handbook').click();
  await search.fill('ask for one bin refill');
  await expect(help.getByText('No matching guides')).toBeVisible();
  await button(help, 'Glossary').click();
  await search.fill('Kanban');
  await expect(help.getByText('No matching terms')).toBeVisible();
  await expect(
    help.getByRole('combobox', { name: 'Filter guides by page' }).locator('option[value="kanban"]'),
  ).toHaveCount(0);
  await page.evaluate((settings) => {
    window.__pilotSettings!.settings = settings;
    window.__pilotSettings!.revision = '3';
  }, saved);
  await page.clock.fastForward(31000);
  await expect(help).toHaveCount(0);
  await page.keyboard.press('F1');
  await button(help, 'Continue reading').click();
  await expect(
    help.getByRole('heading', { name: 'Ask for one bin refill and confirm it' }),
  ).toBeFocused();
});
