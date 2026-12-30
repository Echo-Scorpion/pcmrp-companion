import { expect, test, type Locator, type Page } from '@playwright/test';
import { pilotFor } from './pilotFixture';
import { registerPlanningGuide } from './planningGuideFixture';
import { installDocumentLessonFixture } from './guideDocumentsFixture';
import { guideJobId, registerDispatchFixture, registerInterruptedReport } from './dispatchFixture';
import { registerLeanFixture } from './leanGuideFixture';
import { registerTimingFixture, timingFixture } from './guideTimingFixture';
import { registerAssignedPick, registerPickFixture } from './guidePickFixture';
import { registerSalesGuide } from './guideSalesFixture';
import { openServiceWorkflow } from './serviceNavigation';

export async function enableSystemsFixture(page: Page) {
  await page.addInitScript(() => {
    window.__pilotSettings = { revision: '0', settings: [] };
  });
}

async function windowsAccount(page: Page) {
  await page.addInitScript(() => {
    window.__employeeAccountFixture = () => ({ status: 'windows' });
  });
}

async function workSummary(page: Page) {
  await openServiceWorkflow(page, 'Settings');
  await page.getByRole('button', { name: 'My account' }).click();
  return page.getByRole('region', { name: 'This session' });
}
const workflowFor = (page: Page, name: string) =>
  page.getByRole('navigation', { name: 'Workflows' }).getByRole('button', { name, exact: true });

export function optionalSystemsCases() {
  test(
    'Lead Times explains an unverified last receipt next to the excluded line @systems @unattended',
    { annotation: { type: 'purchasing-enabled' } },
    async ({ page }) => {
      await pilotFor(page, ['lead-times']);
      await registerTimingFixture(page);
      await page.goto('/');
      await openServiceWorkflow(page, 'Lead Times');
      const area = page.getByRole('region', { name: 'Lead Times', exact: true });
      await area.getByRole('button', { name: 'pc/MRP history' }).click();
      const source = area.getByRole('region', { name: 'pc/MRP source lines' });
      await expect(source.getByText('Why are received orders excluded?')).toBeVisible();
      await expect(source.getByText('Usability unverified')).toBeVisible();
      await expect(source.getByRole('row').filter({ hasText: '000730' })).toContainText('9 days');
      await page.screenshot({ path: test.info().outputPath('lead-history.png') });
    },
  );

  test('My Work recovers one operation 10 quantity report after a lost reply, an operation 20 switch attempt and reload @systems @unattended', async ({
    page,
  }) => {
    await recoverReport(page, false);
  });

  test('My Work skips locked operations by keyboard and verifies one report after reload at 961 × 577 @systems @unattended', async ({
    page,
  }) => {
    await recoverReport(page, true);
  });

  async function recoverReport(page: Page, keyboard: boolean) {
    if (keyboard) await page.setViewportSize({ width: 961, height: 577 });
    await pilotFor(page, ['dispatch']);
    const fixture = await registerInterruptedReport(page);
    await page.goto('/');
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const cut = page.getByRole('button', { name: /^10\. Cut blanks/ });
    const inspect = page.getByRole('button', { name: /^20\. Inspect blanks/ });
    const good = page.getByLabel('Good', { exact: true });
    const history = page.getByText('Labor sessions and history', { exact: true });
    async function tabTo(target: Locator) {
      await expect(target).toBeVisible();
      // The fixture has 20 routing steps. Leave room for the job and queue controls.
      for (let i = 0; i < 48; i++) {
        if (await target.evaluate((node) => node === document.activeElement)) break;
        await page.keyboard.press('Tab');
      }
      await expect(target).toBeFocused();
      await expect(target).toBeInViewport();
    }
    async function activate(target: Locator) {
      if (!keyboard) return target.click();
      await tabTo(target);
      await page.keyboard.press('Enter');
    }
    async function openWork() {
      if (keyboard) {
        const menu = page.getByRole('navigation', { name: 'Workflows' });
        await expect(menu).toHaveAttribute('data-navigation', 'drawer');
        await workflowFor(page, 'Open side menu').press('Enter');
      }
      await activate(workflowFor(page, 'My Work'));
    }
    await openWork();
    await activate(button(guideJobId));
    await expect(cut).toHaveAttribute('aria-pressed', 'true');
    await expect(inspect).toBeEnabled();
    if (keyboard) {
      await tabTo(inspect);
      await page.keyboard.press('Tab');
      await expect(good).toBeFocused();
      await expect(good).toBeInViewport();
      await page.keyboard.press('5');
      await expect(good).toHaveValue('5');
    } else await good.fill('5');
    try {
      await activate(button('Record quantities'));
      await expect.poll(() => fixture.submissions.length).toBe(1);
      await expect(inspect).toBeDisabled();
      // Attempt the switch during the gap between the commit and the lost reply.
      if (keyboard) {
        const content = page.getByRole('region', { name: 'My Work content' });
        const operations = content.getByRole('region', { name: 'Operations', exact: true });
        await expect(content).toHaveAttribute('aria-busy', 'true');
        await expect(good).toHaveValue('5');
        await expect(cut).toBeDisabled();
        await expect(operations).toBeVisible();
        // Tab back from history toward step 20. The locked routing must be skipped.
        await tabTo(history);
        const focus = content.locator(':focus');
        for (let n = 0; n < 8 && (await focus.count()) > 0; n++) {
          await page.keyboard.press('Shift+Tab');
          await expect(operations.locator(':focus')).toHaveCount(0);
        }
        await expect(focus).toHaveCount(0);
      } else await inspect.click({ force: true });
      await expect(cut).toHaveAttribute('aria-pressed', 'true');
      await expect(inspect).toHaveAttribute('aria-pressed', 'false');
    } finally {
      fixture.dropReply();
    }
    await expect(button('Check receipt')).toBeVisible();
    await expect(inspect).toBeHidden();
    await expect(button('Record quantities')).toBeHidden();
    await expect(button('Retry same save')).toHaveCount(0);
    await page.reload();
    await openWork();
    if (keyboard) {
      await expect(page.getByRole('region', { name: 'Unconfirmed save' })).toContainText(
        'A previous save needs a receipt check.',
      );
      await expect(inspect).toBeHidden();
      await expect(button('Record quantities')).toBeHidden();
    }
    await expect(button('Retry same save')).toHaveCount(0);
    await activate(button('Check receipt'));
    await expect(button('Check receipt')).toBeHidden();
    await expect(cut).toHaveAttribute('aria-pressed', 'true');
    await expect(cut).toContainText('5 good · 3 left');
    await expect(inspect).toContainText('0 good · 8 left');
    await activate(history);
    const jobHistory = page.getByRole('region', { name: 'Job history' });
    if (keyboard) await tabTo(jobHistory);
    const reports = jobHistory.getByRole('row').filter({ hasText: /Report · Step/ });
    await expect(reports).toHaveCount(1);
    await expect(reports).toContainText('Report · Step 10');
    await expect(reports).toContainText('5 good · 0 scrap · 0 rework');
    expect(fixture.submissions).toHaveLength(1);
    const [{ key, action }] = fixture.submissions;
    expect(action).toMatchObject({ kind: 'report', operation_id: 10, good: '5' });
    expect(key).toBeTruthy();
    expect(fixture.lookups).toEqual([key]);
  }

  test('My account separates unfinished My Work quantities and a Kanban card from a confirmed start @systems @unattended', async ({
    page,
  }) => {
    await pilotFor(page, ['dispatch', 'kanban']);
    await registerDispatchFixture(page);
    await registerLeanFixture(page);
    await windowsAccount(page);
    await page.goto('/');
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    await workflowFor(page, 'My Work').click();
    await button(guideJobId).click();
    await button('Start operation').click();
    const good = page.getByLabel('Good', { exact: true });
    await good.fill('5');
    await workflowFor(page, 'Kanban').click();
    await button('New card').click();
    const card = page.getByLabel('Card ID', { exact: true });
    await card.fill('BIN-PRIVATE');
    await page.getByLabel('Part number', { exact: true }).fill('FAB-001');
    const summary = await workSummary(page);
    await expect(summary).toContainText('Unsaved here · 2');
    await expect(summary).toContainText('Shared submissions · 1');
    await expect(summary).not.toContainText('BIN-PRIVATE');
    await summary.getByRole('button', { name: 'Return to kanban' }).click();
    await expect(card).toHaveValue('BIN-PRIVATE');
    await page.locator('.lean-area').getByRole('button', { name: 'Cancel', exact: true }).click();
    await workSummary(page);
    await expect(summary).toContainText('Unsaved here · 1');
    await summary.getByRole('button', { name: 'Return to my work' }).click();
    await expect(good).toHaveValue('5');
    await button('Record quantities').click();
    await expect(page.locator('dl > div').filter({ hasText: /Still needed\s*3$/ })).toBeVisible();
    await workSummary(page);
    await expect(summary).toContainText('Shared submissions · 2');
    await expect(summary).toContainText('No tracked drafts or requests');
  });
  test('My account returns to an unposted lot and removes the draft after a confirmed gather @systems @unattended', async ({
    page,
  }) => {
    await pilotFor(page, ['picking', 'dispatch']);
    await registerPickFixture(page);
    await windowsAccount(page);
    await page.goto('/');
    await workflowFor(page, 'Pick Lists').click();
    await page.getByRole('checkbox', { name: 'WO-0000000000001042', exact: true }).click();
    await page.getByRole('button', { name: 'Build pick sheet' }).click();
    const entry = page.getByRole('region', { name: 'Record a movement' });
    const quantity = entry.getByLabel('Quantity (EA)', { exact: true });
    await expect(quantity).toBeVisible();
    const summary = await workSummary(page);
    await expect(summary).toContainText('No tracked drafts or requests');
    await page.keyboard.press('Escape');
    await workflowFor(page, 'Pick Lists').click();
    await quantity.fill('3');
    await entry.getByLabel('Lot', { exact: true }).fill('L-7');
    await entry.getByLabel('Unique ticket', { exact: true }).fill('T-1042');
    await workSummary(page);
    await expect(summary).toContainText('Unsaved here · 1');
    await expect(summary).not.toContainText('T-1042');
    await summary.getByRole('button', { name: 'Return to pick lists' }).click();
    await expect(quantity).toHaveValue('3');
    await entry.getByRole('button', { name: 'Record gather' }).click();
    await expect(
      page.getByText('Recorded #1 for WO-0000000000001042.', { exact: true }),
    ).toBeVisible();
    await workSummary(page);
    await expect(summary).toContainText('Shared submissions · 1');
    await expect(summary).toContainText('No tracked drafts or requests');
  });
  test('My account reopens hidden Documents and Dynamic Forms editors without exposing titles @systems @unattended', async ({
    page,
  }) => {
    await pilotFor(page, ['documents', 'forms']);
    await installDocumentLessonFixture(page);
    await windowsAccount(page);
    await page.goto('/');
    const editor = page.getByRole('textbox', { name: 'Title *', exact: true });
    await workflowFor(page, 'Documents').click();
    await page.getByRole('button', { name: 'New document', exact: true }).click();
    await editor.fill('Private document');
    await workflowFor(page, 'Dynamic Forms').click();
    await page.getByRole('button', { name: 'Design form', exact: true }).click();
    await editor.fill('Private form');
    const summary = await workSummary(page);
    await expect(summary).toContainText('Unsaved here · 2');
    await expect(summary).not.toContainText('Private');
    await summary.getByRole('button', { name: 'Return to documents' }).click();
    await expect(editor).toHaveValue('Private document');
    await workSummary(page);
    await expect(summary).toContainText('Unsaved here · 2');
    await summary.getByRole('button', { name: 'Return to dynamic forms' }).click();
    await expect(editor).toHaveValue('Private form');
  });
  test('My account returns to Planning with the selected demand and proposed name @systems @unattended', async ({
    page,
  }) => {
    await pilotFor(page, ['planning']);
    await registerPlanningGuide(page);
    await windowsAccount(page);
    await page.goto('/');
    await workflowFor(page, 'Planning').click();
    await page
      .getByRole('group', { name: 'Matching demand' })
      .getByRole('button')
      .filter({ hasText: 'FRAME' })
      .click();
    await page.getByRole('button', { name: 'Run comparison', exact: true }).click();
    await page.getByRole('button', { name: 'Review & history', exact: true }).click();
    const name = page.getByLabel('Scenario name', { exact: true });
    await name.fill('Private scenario');
    const summary = await workSummary(page);
    await expect(summary).toContainText('Unsaved here · 1');
    await expect(summary).not.toContainText('Private scenario');
    await summary.getByRole('button', { name: 'Return to planning' }).click();
    await expect(name).toHaveValue('Private scenario');
    await page
      .getByLabel('Reason for this action', { exact: true })
      .fill('Compare available dates');
    await page.getByRole('button', { name: 'Save draft', exact: true }).click();
    await expect(page.locator('.pp-receipt').filter({ hasText: 'Revision 1' })).toContainText(
      'Devon Bell',
    );
    await workSummary(page);
    await expect(summary).toContainText('Shared submissions · 1');
    await expect(summary).toContainText('No tracked drafts or requests');
  });
  test(
    'My account returns to the linked Lead Times review and counts its receipt only once @systems @unattended',
    { annotation: { type: 'purchasing-enabled' } },
    async ({ page }) => {
      await pilotFor(page, ['lead-times']);
      const fixture = timingFixture();
      const attempts: string[] = [];
      await page.exposeFunction(
        '__timingService',
        (path: string, body: string, commandId?: string) => {
          const result = fixture(path, body, commandId);
          if (path === '/lead-times/review' && commandId) {
            attempts.push(commandId);
            if (attempts.length === 1) return { status: 503, data: { error: 'capacity' } };
          }
          return result;
        },
      );
      await windowsAccount(page);
      await page.goto('/');
      await page
        .getByRole('button', { name: 'Find FAB-001 in Inventory', exact: true })
        .first()
        .click();
      await page
        .getByRole('group', { name: 'Related work for FAB-001' })
        .getByRole('button', { name: 'Lead times' })
        .click();
      await page.getByRole('button', { name: /^Review FAB-001 / }).click();
      const review = page.getByRole('region', { name: 'Scenario review' });
      const reason = review.getByLabel('Review reason');
      await reason.fill('Private review');
      const summary = await workSummary(page);
      await expect(summary).toContainText('Unsaved here · 1');
      await expect(summary).not.toContainText('Private review');
      await summary.getByRole('button', { name: 'Return to lead times' }).click();
      await expect(reason).toHaveValue('Private review');
      await review.getByRole('button', { name: 'Publish 9 days for scenarios' }).click();
      await expect(review.getByText(/The review is unconfirmed/)).toBeVisible();
      await workSummary(page);
      await expect(summary).toContainText('Awaiting confirmation · 1');
      await expect(summary).not.toContainText('Shared submissions');
      await summary.getByRole('button', { name: 'Return to lead times' }).click();
      expect(attempts).toHaveLength(1);
      await review.getByRole('button', { name: 'Retry publication' }).click();
      await expect(
        page.getByText('Scenario value published. Inventory and MRP are unchanged.'),
      ).toBeVisible();
      expect(attempts).toEqual([attempts[0], attempts[0]]);
      await workSummary(page);
      await expect(summary).toContainText('Shared submissions · 1');
      await expect(summary).toContainText('No tracked drafts or requests');
    },
  );
  test('My account returns to a Sales draft and retires it on access loss @systems @unattended', async ({
    page,
  }) => {
    await page.clock.install();
    await pilotFor(page, ['sales']);
    await registerSalesGuide(page);
    await windowsAccount(page);
    await page.goto('/');
    const menu = page.getByRole('navigation', { name: 'Workflows' });
    const sales = menu.getByRole('button', { name: 'Sales Orders', exact: true });
    const customer = page
      .getByRole('group', { name: 'Customer and delivery' })
      .getByLabel('Customer', { exact: true });
    const account = page.getByRole('button', { name: 'My account' });
    const summary = page.getByRole('region', { name: 'This session' });

    await sales.click();
    await page.getByRole('button', { name: 'New draft' }).click();
    await expect(customer).toBeVisible();
    await openServiceWorkflow(page, 'Settings');
    await account.click();
    await expect(summary).toContainText('No tracked drafts or requests');
    await page.keyboard.press('Escape');

    await sales.click();
    await customer.fill('Private customer');
    await openServiceWorkflow(page, 'Settings');
    await account.click();
    await expect(summary).toContainText('Unsaved here · 1');
    await expect(summary).not.toContainText('Private customer');
    await summary.getByRole('button', { name: 'Return to sales orders' }).click();
    await expect(customer).toHaveValue('Private customer');

    await openServiceWorkflow(page, 'Settings');
    await account.click();
    await expect(summary).toContainText('Unsaved here · 1');
    await page.evaluate(() => {
      window.__pilotSettings!.settings = [];
      window.__pilotSettings!.revision = '2';
    });
    await page.clock.fastForward(31_000);
    await expect(summary).toContainText('No tracked drafts or requests');
    await expect(summary.getByRole('button', { name: 'Return to sales orders' })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(sales).toHaveCount(0);
  });

  test(
    'My account keeps a Systems edit until saved without granting it @systems @unattended',
    { annotation: [{ type: 'signed-in-administrator' }] },
    async ({ page }) => {
      await enableSystemsFixture(page);
      await windowsAccount(page);
      await page.goto('/');
      await openServiceWorkflow(page, 'Settings');
      await page.getByRole('button', { name: 'Systems', exact: true }).click();
      const panel = page.getByRole('region', { name: 'Company systems' });
      const user = panel.getByRole('checkbox', { name: /Access for .*Employee/ });
      const account = page.getByRole('button', { name: 'My account' });
      const summary = page.getByRole('region', { name: 'This session' });
      await panel.getByLabel('Selected employees', { exact: true }).check();
      await user.check();
      await page.getByRole('button', { name: 'Navigation', exact: true }).click();
      await account.click();
      await expect(summary).toContainText('Unsaved here · 1');
      expect(await page.evaluate(() => window.__pilotSettings!.settings)).toEqual([]);
      await summary.getByRole('button', { name: 'Return to systems' }).click();
      await expect(user).toBeChecked();
      await panel.getByRole('button', { name: 'Save access' }).click();
      await expect(panel.getByText(/My Work saved/)).toBeVisible();
      await account.click();
      await expect(summary).toContainText('Shared submissions · 1');
      await expect(summary).toContainText('No tracked drafts or requests');
    },
  );

  test('Exact Sales Orders search wins, and Help retires on pilot revocation @systems @guide-access', async ({
    page,
  }) => {
    await page.clock.install();
    await pilotFor(page, ['sales']);
    await registerSalesGuide(page);
    await page.goto('/');
    const menu = page.getByRole('navigation', { name: 'Workflows' });
    const search = menu.getByLabel('Find a page', { exact: true });
    await search.fill('Sales Orders');
    await search.press('Enter');
    await expect(page.getByRole('region', { name: 'Open pc/MRP lines' })).toBeVisible();
    await page.keyboard.press('F1');
    const help = page.getByRole('dialog', { name: 'Documentation & Tutorials' });
    const pages = help.getByRole('combobox', { name: 'Filter guides by page' });
    await pages.selectOption('sales');
    await help.getByRole('button', { name: 'Overviews', exact: true }).click();
    const lesson = help.getByRole('listitem').filter({ hasText: 'Sales Orders overview' });
    await lesson.getByRole('button').first().click();
    await expect(
      help.getByRole('heading', { name: 'Sales Orders overview', exact: true }),
    ).toBeVisible();
    await page.evaluate(() => {
      window.__pilotSettings!.settings = [];
      window.__pilotSettings!.revision = '2';
    });
    await page.clock.fastForward(31000);
    await expect(
      help.getByRole('heading', { name: 'Sales Orders overview', exact: true }),
    ).toHaveCount(0);
    await expect(menu.getByRole('button', { name: 'Sales Orders', exact: true })).toHaveCount(0);
    if (await help.isVisible()) await page.keyboard.press('Escape');
    await page.keyboard.press('F1');
    await expect(pages).toBeVisible();
    await expect(pages.locator('option[value="sales"]')).toHaveCount(0);
    await help.getByRole('searchbox', { name: 'Search guides' }).fill('Sales Orders overview');
    await expect(lesson).toHaveCount(0);
  });
  test('A pick sheet without job access never offers the My Work shortcut @systems @unattended', async ({
    page,
  }) => {
    await pilotFor(page, ['dispatch', 'picking']);
    await registerDispatchFixture(page);
    // Access to this one assignment has changed since the job opened.
    await registerAssignedPick(page, guideJobId, false);
    await page.goto('/');
    const menu = page.getByRole('navigation', { name: 'Workflows' });
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    await menu.getByRole('button', { name: 'My Work', exact: true }).click();
    await button(guideJobId).click();
    await button('Pick materials').click();
    await expect(page.getByRole('region', { name: 'Pick sheet lines' })).toContainText('FAB-001');
    await expect(button('Open ' + guideJobId + ' in My Work')).toHaveCount(0);
    await expect(menu.getByRole('button', { name: 'My Work', exact: true })).toBeVisible();
  });
  test('My Work opens only the selected job in picking and Back restores its operation @systems @unattended', async ({
    page,
  }) => {
    await pilotFor(page, ['dispatch', 'picking', 'procedures', 'forms', 'documents']);
    await registerDispatchFixture(page);
    await registerAssignedPick(page, guideJobId);
    await registerLeanFixture(page);
    await page.goto('/');
    const menu = page.getByRole('navigation', { name: 'Workflows' });
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    await menu.getByRole('button', { name: 'My Work', exact: true }).click();
    await button(guideJobId).click();
    const related = page.getByRole('group', { name: 'Related work for 1 · Assemble' });
    await expect(related).toContainText('Forms need a serial');
    await expect(related.getByRole('button', { name: 'Issued forms' })).toHaveCount(0);
    await button('Pick materials').click();
    await expect(page.getByRole('region', { name: 'Pick sheet lines' })).toContainText('FAB-001');
    const openJob = button('Open ' + guideJobId + ' in My Work');
    await expect(openJob).toBeEnabled();
    await menu.getByRole('button', { name: 'Back', exact: true }).click();
    await expect(related).toBeVisible();
    await button('Find procedures').click();
    await expect(page.getByText('Match KIT-08 · Assemble', { exact: true })).toBeVisible();
    await expect(
      page.getByText('Job ' + guideJobId + ' · Operation 1', { exact: false }),
    ).toBeVisible();
    await menu.getByRole('button', { name: 'Back', exact: true }).click();
    await button('Pick materials').click();
    await openJob.click();
    await expect(related).toBeVisible();
    const actions = await page.evaluate(() =>
      window.__inventoryRequests.filter(({ params }) =>
        /\/(dispatch\/action|picking\/command|forms\/issue)$/.test(params.path),
      ),
    );
    expect(actions).toHaveLength(0);
  });
  test(
    'Inventory links carry the selected part and never offer disabled work @systems @unattended',
    { annotation: { type: 'purchasing-enabled' } },
    async ({ page }) => {
      await pilotFor(page, ['lead-times', 'procedures']);
      await registerTimingFixture(page);
      await registerLeanFixture(page);
      await page.goto('/');
      const menu = page.getByRole('navigation', { name: 'Workflows' });
      const back = menu.getByRole('button', { name: 'Back', exact: true });
      await page
        .getByRole('button', { name: 'Find FAB-001 in Inventory', exact: true })
        .first()
        .click();
      const links = page.getByRole('group', { name: 'Related work for FAB-001' });
      await expect(links.getByRole('button')).toHaveCount(2);
      await links.getByRole('button', { name: 'Lead times' }).click();
      await expect(page.getByRole('searchbox', { name: 'Search lead times' })).toHaveValue(
        'FAB-001',
      );
      await back.click();
      await links.getByRole('button', { name: 'Procedures' }).click();
      await expect(page.getByText('Match FAB-001', { exact: true })).toBeVisible();
      await back.click();
      await expect(links).toBeVisible();
    },
  );
  test('an open pilot and its Back entry retire when Settings removes access @systems @unattended', async ({
    page,
  }) => {
    await page.clock.install();
    await pilotFor(page, ['dispatch', 'sales']);
    await registerDispatchFixture(page);
    await registerSalesGuide(page);
    await page.goto('/');
    const menu = page.getByRole('navigation', { name: 'Workflows' });
    const work = menu.getByRole('button', { name: 'My Work', exact: true });
    const sales = menu.getByRole('button', { name: 'Sales Orders', exact: true });
    await expect(menu.getByRole('button', { name: 'Pick Lists', exact: true })).toHaveCount(0);
    await work.click();
    await expect(page.getByLabel('Traveler ID', { exact: true })).toBeVisible();
    await sales.click();
    await expect(page.getByRole('region', { name: 'Open pc/MRP lines' })).toBeVisible();
    await page.evaluate(() => {
      window.__pilotSettings!.settings = [];
      window.__pilotSettings!.revision = '2';
    });
    await page.clock.fastForward(31_000);
    await expect(work).toHaveCount(0);
    await expect(sales).toHaveCount(0);
    await expect(page.getByRole('textbox', { name: 'Search inventory' })).toBeVisible();
    const count = () =>
      page.evaluate(
        () =>
          window.__inventoryRequests.filter((r) => /^\/(dispatch|sales)\//.test(r.params.path))
            .length,
      );
    const before = await count();
    expect(before).toBeGreaterThan(0);
    await page.clock.fastForward(31_000);
    expect(await count()).toBe(before);
    const back = menu.getByRole('button', { name: 'Back', exact: true });
    if ((await back.isVisible()) && (await back.isEnabled())) await back.click();
    await expect(page.getByRole('textbox', { name: 'Search inventory' })).toBeVisible();
    await expect(page.getByLabel('Traveler ID', { exact: true })).toHaveCount(0);
  });

  test(
    'all pilot departments stay reachable with top menus on a small display @systems @unattended',
    { annotation: { type: 'purchasing-enabled' } },
    async ({ page }) => {
      await pilotFor(page);
      await registerPickFixture(page);
      await page.addInitScript(() => {
        window.__personalSettings = { default_menu: 'top', menu_revision: '1' };
      });
      await page.goto('/');
      const menu = page.getByRole('navigation', { name: 'Workflows' });
      await expect(menu).toHaveAttribute('data-navigation', 'top');
      const item = (name: string) => menu.getByRole('button', { name, exact: true });
      for (const [width, height] of [
        [1440, 900],
        [1150, 768],
        [800, 600],
        [540, 480],
      ]) {
        await page.setViewportSize({ width, height });
        for (const [section, last] of [
          ['Connections', 'Agent connections'],
          ['Sales', 'Sales Orders'],
          ['Purchasing', 'Lead Times'],
          ['Engineering', 'Dynamic Forms'],
          ['Production', 'Planning'],
        ]) {
          await expect(item(section)).toBeInViewport({ ratio: 0.97 });
          await item(section).click();
          await item(last).scrollIntoViewIfNeeded();
          await expect(item(last)).toBeInViewport({ ratio: 0.97 });
          await page.keyboard.press('Escape');
          await expect(item(last)).toBeHidden();
        }
        await item('Engineering').click();
        await item('BOMs').click();
        await item('Bulk Changes').scrollIntoViewIfNeeded();
        await expect(item('Bulk Changes')).toBeInViewport({ ratio: 0.97 });
        await page.keyboard.press('Escape');
        if ((await item('Engineering').getAttribute('aria-expanded')) === 'true')
          await item('Engineering').click();
        expect(
          await menu.evaluate((node) => node.scrollWidth - node.clientWidth),
        ).toBeLessThanOrEqual(1);
      }
      await item('Production').click();
      await item('Pick Lists').click();
      await expect(
        page.getByRole('checkbox', { name: 'WO-0000000000001042', exact: true }),
      ).toBeVisible();
    },
  );
  test('quick access follows an exact reference, preserves Back and reopens personal pins @unattended', async ({
    page,
  }) => {
    await enableSystemsFixture(page);
    await page.goto('/');
    const launcher = page.getByRole('button', { name: 'Quick access', exact: true });
    await launcher.click();
    const quick = page.getByRole('dialog', { name: 'Quick access' });
    await expect(quick.getByRole('heading', { name: 'Needs attention' })).toHaveCount(0);
    await quick.getByRole('button', { name: 'Pin Inventory', exact: true }).click();
    await expect(quick.getByText('Shortcut saved on this computer.')).toBeVisible();
    const input = quick.getByRole('searchbox');
    await input.fill('SO1');
    await quick.getByRole('button', { name: /Open sales order.*SO1/ }).click();
    await expect(page.getByRole('searchbox', { name: /Find by order/ })).toHaveValue('SO1');
    await expect(page.getByLabel('Order or part numbers', { exact: true })).toHaveValue('');
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await expect(page.getByRole('textbox', { name: 'Search inventory' })).toBeVisible();
    await page.reload();
    await launcher.click();
    await expect(quick.getByRole('button', { name: 'Unpin Inventory', exact: true })).toBeVisible();
    await input.fill('FAB-205');
    await quick.getByRole('button', { name: /Inventory.*FAB-205/ }).click();
    await expect(page.getByLabel('Part details', { exact: true })).toContainText(
      'Test bracket 205',
    );
    await launcher.click();
    await quick.getByRole('button', { name: 'Remove Inventory' }).click();
    await expect(quick.getByText('Shortcut removed.')).toBeVisible();
  });
  test(
    'quick access sends a reviewer to the right queue and shows its check time @unattended',
    { annotation: [{ type: 'signed-in-administrator' }] },
    async ({ page }) => {
      await enableSystemsFixture(page);
      await page.goto('/');
      await page.getByRole('button', { name: 'Quick access', exact: true }).click();
      const quick = page.getByRole('dialog', { name: 'Quick access' });
      await expect(quick.getByRole('button', { name: 'Refresh attention counts' })).toHaveText(
        /Checked/,
      );
      const pending = quick.getByRole('button', { name: /Review ECNs/ });
      await expect(pending).toContainText('3');
      await pending.click();
      await expect(page.getByRole('heading', { name: /Engineering change notices/ })).toBeVisible();
      await expect(
        page.getByRole('group', { name: 'Review status' }).locator('[aria-pressed=true]'),
      ).toContainText(/Awaiting approval/i);
    },
  );
  test('page directory offers exact records without replacing page matches @unattended', async ({
    page,
  }) => {
    await page.goto('/');
    await expect(page.getByRole('button', { name: 'Quick access', exact: true })).toBeVisible();
    await page.keyboard.press('Control+k');
    const entry = page.getByLabel('Find a page', { exact: true });
    await entry.fill('FAB-001');
    await entry.press('Enter');
    const quick = page.getByRole('dialog', { name: 'Quick access' });
    await expect(quick.getByRole('button', { name: /Inventory.*FAB-001/ })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(quick).toHaveCount(0);
  });
  test(
    'company rollout settings preserve printing, named pilots and stale edit recovery @unattended',
    { annotation: [{ type: 'signed-in-administrator' }] },
    async ({ page }) => {
      await enableSystemsFixture(page);
      await page.goto('/');
      await openServiceWorkflow(page, 'Settings');
      await page.getByRole('button', { name: 'Systems', exact: true }).click();
      const panel = page.getByRole('region', { name: 'Company systems' });
      await expect(panel.getByRole('heading', { name: 'My Work', exact: true })).toBeVisible();
      await expect(panel.getByLabel('Off', { exact: true })).toBeChecked();
      await panel.getByLabel('Selected employees', { exact: true }).check();
      const user = panel.getByRole('checkbox', { name: /Access for .*Employee/ });
      const supervisor = panel.getByRole('checkbox', { name: /Supervisor for .*Employee/ });
      await expect(supervisor).toBeDisabled();
      await user.check();
      await supervisor.check();
      await user.uncheck();
      await expect(supervisor).not.toBeChecked();
      await user.check();
      const save = panel.getByRole('button', { name: 'Save access' });
      await save.click();
      await expect(panel.getByText(/My Work saved/)).toBeVisible();
      await expect(user).toBeChecked();
      await expect(supervisor).not.toBeChecked();
      await panel.getByRole('button', { name: /Agent connections/ }).click();
      await expect(panel.getByLabel('Everyone', { exact: true })).toHaveCount(0);
      await panel.getByRole('button', { name: /My Work/ }).click();
      await panel.getByLabel('Off', { exact: true }).check();
      await page.evaluate(() => {
        window.__pilotSettings!.stale = true;
      });
      await save.click();
      await expect(panel.getByRole('alert')).toContainText('has changed');
      await expect(save).toBeDisabled();
      await page.evaluate(() => {
        window.__pilotSettings!.stale = false;
      });
      await panel.getByRole('button', { name: 'Reload' }).click();
      await expect(user).toBeChecked();
      await panel.getByLabel('Off', { exact: true }).check();
      await save.click();
      await expect(panel.getByText(/My Work saved/)).toBeVisible();
      await openServiceWorkflow(page, 'Work Orders');
      await expect(
        page.getByRole('heading', { name: 'Work Orders', exact: true }).first(),
      ).toBeVisible();
    },
  );
  test(
    'a delegated user manager cannot switch company systems @unattended',
    { annotation: [{ type: 'manage-users' }] },
    async ({ page }) => {
      await enableSystemsFixture(page);
      await page.goto('/');
      await openServiceWorkflow(page, 'Settings');
      await expect(page.getByRole('button', { name: 'Users', exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Systems', exact: true })).toHaveCount(0);
    },
  );
  test('review filtered Excel counts and cancel without saving @unattended', async ({ page }) => {
    await page.goto('/');
    const preview = page.getByRole('button', { name: 'Preview Excel totals' });
    await preview.click();
    const panel = page.getByRole('dialog', { name: 'Preview Inventory' });
    await expect(panel.getByText('205 rows', { exact: true })).toBeVisible();
    await panel.getByRole('button', { name: 'Cancel' }).click();
    const saves = () =>
      page.evaluate(
        () =>
          window.__inventoryRequests.filter((row) => row.method === 'service.export-excel').length,
      );
    expect(await saves()).toBe(0);
    await page.getByRole('textbox', { name: 'Search inventory' }).fill('FAB-205');
    await expect(page.getByText('Test bracket 205', { exact: true }).first()).toBeVisible();
    await preview.click();
    await expect(panel.getByText('1 row', { exact: true })).toBeVisible();
    await panel.getByRole('button', { name: 'Save workbook' }).click();
    await expect.poll(saves).toBe(1);
  });
}
