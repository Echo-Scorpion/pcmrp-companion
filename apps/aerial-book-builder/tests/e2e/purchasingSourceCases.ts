import { expect, test, type Page } from '@playwright/test';
import { openPlan, planningRows } from './purchasingMrpCases';
import { openServiceWorkflow } from './serviceNavigation';

type TestWindow = Window & { __heldInventoryReads?: string[] };

async function holdInventoryRead(
  page: Page,
  field: 'include_session_info' | 'include_source_check' | 'include_purchase_sizing',
) {
  await page.evaluate((field) => {
    const native = window.__TAURI_INTERNALS__ as unknown as {
      invoke: (cmd: string, args: { params: { path?: string; body?: string } }) => Promise<unknown>;
    };
    const original = native.invoke;
    const gate = new Promise<void>((done) =>
      window.addEventListener('release-inventory-read', () => done(), { once: true }),
    );
    native.invoke = async (cmd, args) => {
      const { path, body } = args.params;
      if (path === '/inventory/query' && body && JSON.parse(body)[field]) {
        // Playwright's controlled clock returns no performance entries.
        ((window as TestWindow).__heldInventoryReads ??= []).push(field);
        await gate;
      }
      return original(cmd, args);
    };
  }, field);
  return () =>
    expect
      .poll(() => page.evaluate(() => (window as TestWindow).__heldInventoryReads))
      .toContain(field);
}

test('Purchasing waits for matching Inventory and type visibility when a policy advances during loading @unattended', async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.__sessionSummary = true;
  });
  await page.goto('/');
  await expect(page.getByRole('status')).toHaveText('Connected');
  const held = await holdInventoryRead(page, 'include_session_info');
  const rows = planningRows(2);
  rows[0].parttype = 'FAB';
  await page.evaluate((rows) => {
    // The plan read sees revision 2 before the next Inventory notice.
    window.__purchasingFixture = { rows };
    window.__sessionSummary = false;
    window.__inventoryScenario.revision = '2';
    window.__inventoryScenario.boardPartTypes = { FAB: { show_in_mrp: false } };
  }, rows);
  await openServiceWorkflow(page, 'MRP');
  await held();
  const print = page.getByRole('button', { name: 'Print', exact: true });
  const excel = page.getByRole('button', { name: 'Export Excel' });
  const table = page.getByRole('table', { name: 'Material requirements' });
  await expect(print).toBeDisabled();
  await expect(excel).toBeDisabled();
  await expect(table).toHaveCount(0);
  await page.evaluate(() => window.dispatchEvent(new Event('release-inventory-read')));
  await expect(print).toBeEnabled();
  await expect(excel).toBeEnabled();
  await expect(table).toContainText('MRP-0002');
  await expect(table).not.toContainText('MRP-0001');
  await expect(page.getByRole('group', { name: 'Planning source' })).toContainText(
    'Policy revision 2',
  );
});

test('Purchasing offers Retry if Inventory still has a different planning date at the same revision @unattended', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.getByRole('status')).toHaveText('Connected');
  const held = await holdInventoryRead(page, 'include_session_info');
  await page.evaluate((rows) => {
    window.__purchasingFixture = { rows };
    window.__inventoryScenario.planningDate = '2026-10-09';
  }, planningRows(1));
  await openServiceWorkflow(page, 'MRP');
  await held();
  await page.evaluate(() => {
    window.__inventoryScenario.planningDate = '2026-10-08';
    window.dispatchEvent(new Event('release-inventory-read'));
  });
  await expect(page.getByRole('alert')).toContainText('Inventory and the purchasing plan differ');
  await expect(page.getByRole('button', { name: 'Print', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Export Excel' })).toBeDisabled();
  const attempts = await page.evaluate(() => (window as TestWindow).__heldInventoryReads?.length);
  expect(attempts).toBe(1);
  await page.evaluate(() => {
    window.__inventoryScenario.planningDate = '2026-10-09';
  });
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(page.getByRole('group', { name: 'Planning source' })).toContainText(
    'Planning date 2026-10-09',
  );
  await expect(page.getByRole('button', { name: 'Print', exact: true })).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Export Excel' })).toBeEnabled();
});

test('Purchasing MRP and Shortages distinguish snapshot age from a new check on the same source @unattended', async ({
  page,
}) => {
  const checked = '2026-11-16T09:30:00Z';
  await page.clock.install({ time: new Date('2026-11-16T10:00:00Z') });
  await page.addInitScript((checked) => {
    window.__sessionSummary = true;
    window.__sourceCheckFixture = {
      captured: '2026-11-13T10:00:00Z',
      stale: true,
      check: {
        outcome: 'unchanged',
        checked_at: checked,
        last_success_at: checked,
        overdue: false,
      },
    };
  }, checked);
  await openPlan(page, planningRows(2));
  const source = page.getByRole('group', { name: 'Planning source' });
  for (const board of ['MRP', 'Shortages'] as const) {
    if (board === 'Shortages') await openServiceWorkflow(page, board);
    await expect(source).toContainText('Source aaaaaaaaaa');
    await expect(source).toContainText('3 days old');
    await expect(source).toContainText('Policy revision 1');
    await expect(source).toContainText('Checked, unchanged');
    await expect(source).not.toContainText('paused');
    const description = page.getByRole('columnheader', { name: 'Description', exact: true });
    const freeSpace = await description.evaluate((heading) => {
      const label = document.createRange();
      label.selectNodeContents(heading);
      return heading.getBoundingClientRect().right - label.getBoundingClientRect().right;
    });
    expect(freeSpace).toBeGreaterThanOrEqual(5);
  }

  // A new session summary can arrive before the five-minute check poll.
  await page.evaluate((checked) => {
    window.__sourceCheckFixture!.check = {
      outcome: 'failed',
      checked_at: '2026-11-16T09:55:00Z',
      last_success_at: checked,
      overdue: false,
    };
  }, checked);
  await openServiceWorkflow(page, 'Inventory');
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await expect(page.getByLabel('Current PCMRP source check')).toContainText('check failed');
  await openServiceWorkflow(page, 'Shortages');
  await expect(source).toContainText('Check failed');
  await expect(source).toContainText('PO issue and amendments paused');
  const refresh = source.getByRole('button', { name: 'Refresh Inventory' });
  await expect(refresh).toBeEnabled();
  await expect(page.getByRole('table', { name: 'Production shortages' })).toBeVisible();
  const list = page.getByRole('region', { name: 'Shortage list' });
  const listTop = await list.evaluate((el) => el.getBoundingClientRect().top);

  await page.evaluate((checked) => {
    window.__sourceCheckFixture!.check = {
      outcome: 'unchanged',
      checked_at: checked,
      last_success_at: checked,
      overdue: false,
    };
  }, '2026-11-16T10:00:00Z');
  await refresh.click();
  await expect(page.getByLabel('Current PCMRP source check')).toContainText('data unchanged');
  await expect(source).toContainText('Checked, unchanged');
  await expect(refresh).toHaveCount(0);
  expect(await list.evaluate((el) => el.getBoundingClientRect().top)).toBe(listTop);
  await openServiceWorkflow(page, 'MRP');
  await expect(source).toContainText('Checked, unchanged');
  await expect(source).not.toContainText('paused');
  const paths = await page.evaluate(() => window.__inventoryRequests.map((r) => r.params.path));
  expect(paths).not.toContain('/purchase-orders/command');
});

test('an incomplete replacement cannot lend a new source check or revision to the retained shortages @unattended', async ({
  page,
}) => {
  await page.clock.install({ time: new Date('2026-11-16T10:00:00Z') });
  await page.addInitScript(() => {
    const captured = '2026-11-13T10:00:00Z';
    window.__sessionSummary = true;
    window.__sourceCheckFixture = {
      captured,
      stale: true,
      check: {
        outcome: 'published',
        checked_at: captured,
        last_success_at: captured,
        overdue: true,
      },
    };
  });
  const rows = planningRows(2);
  rows[0].parttype = 'FAB';
  const table = await openPlan(page, rows, undefined, true);
  const source = page.getByRole('group', { name: 'Planning source' });
  await expect(source).toContainText('Check overdue');
  await expect(source).toContainText('PO issue and amendments paused');
  const filter = page
    .getByRole('group', { name: 'Part types' })
    .getByRole('button', { name: 'FAB', exact: true });
  await filter.click();
  await expect(table).toContainText('MRP-0001');
  await expect(table).not.toContainText('MRP-0002');
  const held = await holdInventoryRead(page, 'include_purchase_sizing');
  await page.evaluate(() => {
    window.__sessionSummary = false;
    window.__inventoryScenario.boardPartTypes = { FAB: { show_in_mrp: false } };
    window.__inventoryScenario.generation = 'b'.repeat(64);
    window.__inventoryScenario.revision = '2';
    const captured = '2026-11-16T10:00:00Z';
    window.__sourceCheckFixture = {
      captured,
      stale: false,
      check: {
        outcome: 'published',
        checked_at: captured,
        last_success_at: captured,
        overdue: false,
      },
    };
    delete window.__purchasingFixture!.rows[0].purchase_sizing;
    window.__inventoryNotice();
  });
  await held();
  await expect
    .poll(() =>
      page.evaluate(() => window.__inventoryRequests.some((r) => r.params.path === '/policy')),
    )
    .toBe(true);
  await expect(filter).toHaveAttribute('aria-pressed', 'true');
  await expect(table).toContainText('MRP-0001');
  await page.evaluate(() => window.dispatchEvent(new Event('release-inventory-read')));
  await expect(page.getByRole('alert')).toContainText('incomplete purchasing row');
  await expect(filter).toHaveAttribute('aria-pressed', 'true');
  await expect(table).toContainText('MRP-0001');
  await expect(table).not.toContainText('MRP-0002');
  await expect(table.getByRole('button', { name: 'Change type for MRP-0001' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Print', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Export Excel' })).toBeDisabled();
  await expect(source).toContainText('Source aaaaaaaaaa');
  await expect(source).toContainText('Policy revision 1');
  await expect(source).not.toContainText('Published');
  await page.evaluate((rows) => {
    window.__purchasingFixture!.rows = rows;
  }, rows);
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(source).toContainText('Source bbbbbbbbbb');
  await expect(source).toContainText('Policy revision 2');
  await expect(source).toContainText('Published');
  await expect(filter).toHaveCount(0);
  await expect(table).not.toContainText('MRP-0001');
  await expect(table).toContainText('MRP-0002');
  await expect(page.getByRole('button', { name: 'Export Excel' })).toBeEnabled();
  await expect(source).toContainText('Under 1 min old');
  await page.clock.fastForward(60_001);
  await expect(source).toContainText('1 min old');
});

for (const change of ['omitted', 'invalid'] as const) {
  test(`Purchasing withdraws an earlier success while an ${change} same-generation check is re-read @unattended`, async ({
    page,
  }) => {
    await page.addInitScript(() => {
      const checked = '2026-11-16T09:30:00Z';
      window.__sessionSummary = true;
      window.__sourceCheckFixture = {
        captured: '2026-11-13T10:00:00Z',
        stale: true,
        check: {
          outcome: 'unchanged',
          checked_at: checked,
          last_success_at: checked,
          overdue: false,
        },
      };
    });
    await openPlan(page, planningRows(1));
    const source = page.getByRole('group', { name: 'Planning source' });
    await expect(source).toContainText('Checked, unchanged');
    const held = await holdInventoryRead(page, 'include_source_check');
    await page.evaluate((change) => {
      const fixture = window.__sourceCheckFixture!;
      if (change === 'omitted') Reflect.deleteProperty(fixture, 'check');
      else
        fixture.check = {
          outcome: 'published',
          checked_at: '2026-11-16',
          last_success_at: '2026-11-16',
          overdue: false,
        };
      window.__inventoryEndStream();
    }, change);
    await held();
    await expect(source).toContainText('Check unavailable');
    await expect(source).not.toContainText('Checked, unchanged');
    await expect(source.getByRole('button', { name: 'Refresh Inventory' })).toBeEnabled();
    await expect(
      page.getByLabel('Current PCMRP source check').filter({ hasText: 'data unchanged' }),
    ).toHaveCount(0);
    await page.evaluate(() => {
      const checked = '2026-11-16T09:45:00Z';
      window.__sourceCheckFixture!.check = {
        outcome: 'published',
        checked_at: checked,
        last_success_at: checked,
        overdue: false,
      };
      window.dispatchEvent(new Event('release-inventory-read'));
    });
    await expect(source).toContainText('Published');
  });
}

test('an incomplete success cannot verify a purchasing source @unattended', async ({ page }) => {
  await page.addInitScript(() => {
    window.__sessionSummary = true;
    window.__sourceCheckFixture = {
      captured: '2026-11-13T10:00:00Z',
      stale: true,
      check: { outcome: 'published', checked_at: null, last_success_at: null, overdue: false },
    };
  });
  await openPlan(page, planningRows(1));
  const source = page.getByRole('group', { name: 'Planning source' });
  await expect(source).toContainText('Check unavailable');
  await expect(source).not.toContainText('Published');
  await expect(source.getByRole('button', { name: 'Refresh Inventory' })).toBeEnabled();
});

test('a source check can recover without session summary support @unattended', async ({ page }) => {
  await page.addInitScript(() => {
    window.__sourceCheckFixture = {
      captured: '2026-11-13T10:00:00Z',
      stale: true,
      check: { outcome: 'unverified', checked_at: null, last_success_at: null, overdue: false },
    };
  });
  await openPlan(page, planningRows(1));
  const source = page.getByRole('group', { name: 'Planning source' });
  await expect(source).toContainText('Check unverified');
  await expect(source).toContainText('PO issue and amendments paused');
  await page.evaluate(() => {
    const checked = new Date().toISOString();
    window.__sourceCheckFixture!.check = {
      outcome: 'unchanged',
      checked_at: checked,
      last_success_at: checked,
      overdue: false,
    };
  });
  await source.getByRole('button', { name: 'Refresh Inventory' }).click();
  await expect(source).toContainText('Checked, unchanged');
  await expect(source).not.toContainText('paused');
});
