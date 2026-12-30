import { expect, test, type Page } from '@playwright/test';
import { planningRows } from './purchasingMrpCases';
import { openServiceWorkflow } from './serviceNavigation';

async function openPurchasing(page: Page) {
  await page.goto('/');
  await expect(page.getByRole('status')).toHaveText('Connected');
  await page.evaluate((rows) => {
    window.__inventoryScenario.role = 'Administrator';
    window.__purchasingFixture = { rows };
  }, planningRows(80));
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await openServiceWorkflow(page, 'MRP');
  const table = page.getByRole('table', { name: 'Material requirements' });
  await expect(table).toHaveAttribute('aria-rowcount', '81');
  return table;
}

export function purchasingSharedStatusCases() {
  test('Purchasing waits for current edit access and keeps a selection across a failed check @unattended', async ({
    page,
  }) => {
    const table = await openPurchasing(page);
    await page.evaluate(() => {
      const native = window.__TAURI_INTERNALS__ as unknown as {
        invoke: (cmd: string, args: { params: { path?: string } }) => Promise<unknown>;
      };
      const original = native.invoke;
      const gate = new Promise<void>((done) =>
        window.addEventListener('finish-access', () => done(), { once: true }),
      );
      let first = true;
      native.invoke = async (cmd, args) => {
        if (first && args.params.path === '/users/access') {
          first = false;
          await gate;
          return {
            status: 503,
            headers: { 'Content-Type': 'application/json' },
            bodyBase64: btoa(JSON.stringify({ error: 'unavailable' })),
          };
        }
        return original(cmd, args);
      };
    });
    await table.getByRole('button', { name: 'Change type for MRP-0001' }).click();
    const dialog = page.getByRole('dialog');
    const field = dialog.getByLabel('Part classification', { exact: true });
    const apply = dialog.getByRole('button', { name: 'Apply change' });
    await field.selectOption('FAB');
    await expect(apply).toBeDisabled();
    await page.evaluate(() => window.dispatchEvent(new Event('finish-access')));
    await expect(dialog.getByRole('alert')).toContainText('Could not confirm edit access.');
    await expect(apply).toBeDisabled();
    await dialog.getByRole('button', { name: 'Check again' }).click();
    await expect(apply).toBeEnabled();
    await expect(field).toHaveValue('FAB');
    expect(
      await page.evaluate(() =>
        window.__inventoryRequests.some((r) => r.params.path === '/policy/classifications'),
      ),
    ).toBe(false);
  });

  test('Purchasing offers a single stationary recovery action only after a lost save reply @unattended', async ({
    page,
  }) => {
    const table = await openPurchasing(page);
    const row = table.getByRole('row').filter({ hasText: 'MRP-0001' });
    await row.getByRole('button', { name: 'Change type for MRP-0001' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Part classification', { exact: true }).selectOption('FAB');
    await page.evaluate(() => {
      const native = window.__TAURI_INTERNALS__ as unknown as {
        invoke: (operation: string, args: { params: { path?: string } }) => Promise<unknown>;
      };
      const original = native.invoke;
      const confirm = new Promise<void>((r) =>
        window.addEventListener('release-uncertain-change', () => r(), { once: true }),
      );
      window.__inventoryScenario.loseWrite = true;
      native.invoke = async (operation, args) => {
        if (args.params.path === '/policy/classifications') await confirm;
        return original(operation, args);
      };
    });
    const viewport = page.getByRole('region', { name: 'Shortage list' });
    const top = await viewport.evaluate((el) => el.getBoundingClientRect().top);
    await dialog.getByRole('button', { name: 'Apply change' }).click();
    const retry = page.getByRole('button', { name: 'Retry same change', exact: true });
    await expect(retry).toHaveCount(0);
    await page.evaluate(() => window.dispatchEvent(new Event('release-uncertain-change')));
    await expect(retry).toHaveCount(1);
    await expect(retry).toBeEnabled();
    expect(await viewport.evaluate((el) => el.getBoundingClientRect().top)).toBe(top);
    await dialog.getByRole('button', { name: 'Close policy editor' }).click();
    await expect(retry).toBeEnabled();
    await retry.click();
    await expect(retry).toHaveCount(0);
    await expect(row.getByRole('button', { name: 'Change type for MRP-0001' })).toHaveText('FAB');
    await expect(page.getByRole('button', { name: 'Print', exact: true })).toBeEnabled();
    const ids = await page.evaluate(() =>
      window.__inventoryRequests
        .filter((x) => x.params.path === '/policy/classifications')
        .map((x) => x.params.commandId),
    );
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(1);
  });

  test('Purchasing keeps an open part editor on one policy read through an unchanged native stream renewal @unattended', async ({
    page,
  }) => {
    const table = await openPurchasing(page);
    await table
      .getByRole('row')
      .filter({ hasText: 'MRP-0001' })
      .getByRole('button', { name: 'Change type for MRP-0001' })
      .click();
    const choose = page.getByLabel('Part classification', { exact: true });
    await choose.selectOption('FAB');
    const totals = () =>
      page.evaluate(() => ({
        policies: window.__inventoryRequests.filter((call) => call.params.path === '/policy')
          .length,
        renewals: window.__inventoryRequests.filter(
          (call) =>
            call.params.path === '/inventory/query' && JSON.parse(call.params.body).limit === 200,
        ).length,
        streams: window.__inventoryRequests.filter((call) => call.method === 'service.stream.open')
          .length,
      }));
    const before = await totals();
    await page.evaluate(() => window.__inventoryEndStream());
    await expect.poll(async () => (await totals()).renewals).toBeGreaterThan(before.renewals);
    await expect.poll(async () => (await totals()).streams).toBeGreaterThan(before.streams);
    await expect(choose).toHaveValue('FAB');
    expect((await totals()).policies).toBe(before.policies);
  });

  test('Purchasing recovers an unsuccessful policy read on a fresh Inventory read of the same revision @unattended', async ({
    page,
  }) => {
    // Start with the display registry only. Opening the editor must fetch
    // assignments, so the failure below exercises a real policy read.
    await page.addInitScript(() => {
      window.__sessionSummary = true;
    });
    const table = await openPurchasing(page);
    await page.evaluate(() => {
      window.__inventoryScenario.policyUnavailable = true;
    });
    await table
      .getByRole('row')
      .filter({ hasText: 'MRP-0001' })
      .getByRole('button', { name: 'Change type for MRP-0001' })
      .click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('alert')).toContainText('Shared policy could not be loaded');
    await page.evaluate(() => {
      window.__inventoryScenario.policyUnavailable = false;
      window.__inventoryEndStream();
    });
    await expect(dialog.getByLabel('Part classification', { exact: true })).toBeEnabled();
    await expect(dialog.getByRole('alert')).toHaveCount(0);
  });

  for (const refusal of ['capacity', 'unavailable'] as const) {
    test(`Purchasing retains a read-only in-memory plan across a service 503 (${refusal}) and withdraws it on access denial @unattended`, async ({
      page,
    }) => {
      const table = await openPurchasing(page);
      const viewport = page.getByRole('region', { name: 'Shortage list' });
      const top = await viewport.evaluate((el) => el.getBoundingClientRect().top);
      await page.evaluate((refusal) => {
        const native = window.__TAURI_INTERNALS__ as unknown as {
          invoke: (
            cmd: string,
            args: { params: { path?: string; body?: string } },
          ) => Promise<unknown>;
        };
        const original = native.invoke;
        native.invoke = async (cmd, args) => {
          const body = args.params.body && JSON.parse(args.params.body);
          if (
            args.params.path === '/inventory/query' &&
            body.limit === 200 &&
            !window.__inventoryScenario.forbidden
          ) {
            performance.mark('shared-inventory-503');
            return {
              status: 503,
              headers: { 'Content-Type': 'application/json' },
              bodyBase64: btoa(JSON.stringify({ error: refusal })),
            };
          }
          return original(cmd, args);
        };
        window.__inventoryScenario.revision = '2';
        window.__inventoryNotice();
      }, refusal);
      await expect
        .poll(() =>
          page.evaluate(() => performance.getEntriesByName('shared-inventory-503').length),
        )
        .toBeGreaterThan(0);
      await expect(page.getByRole('button', { name: 'Print', exact: true })).toBeDisabled();
      await expect(table).toHaveAttribute('aria-rowcount', '81');
      if (refusal === 'capacity') {
        await expect(
          page.getByText(/showing the previous plan until quantities are verified/i),
        ).toBeVisible();
        await expect(page.getByText(/Service disconnected/i)).toHaveCount(0);
      } else {
        await expect(page.getByText(/local copy/i)).toBeVisible();
      }
      const type = table.getByRole('button', { name: 'Change type for MRP-0001' });
      expect((await type.count()) === 0 || (await type.isDisabled())).toBe(true);
      expect(await viewport.evaluate((el) => el.getBoundingClientRect().top)).toBe(top);
      await page.evaluate(() => {
        window.__inventoryScenario.forbidden = true;
        window.__inventoryRefuse(403);
      });
      await expect(table).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Print', exact: true })).toBeDisabled();
    });
  }
}
