import { expect, test, type Locator, type Page } from '@playwright/test';
import { openServiceWorkflow } from './serviceNavigation';

declare global {
  interface Window {
    __panelRenderFault: { enabled: boolean; attempts: number };
  }
}

// Break only the named detached control as React builds it. Stay armed across
// React's own retries and leave all previously mounted screens intact.
async function failMount(page: Page, target: 'Search inventory' | 'Individual Work Orders') {
  await page.addInitScript((label) => {
    const fault = (window.__panelRenderFault = { enabled: true, attempts: 0 });
    const set = HTMLElement.prototype.setAttribute;
    HTMLElement.prototype.setAttribute = function (name, value) {
      if (fault.enabled && !this.isConnected && name === 'aria-label' && value === label) {
        fault.attempts++;
        throw new Error('Synthetic panel control could not render');
      }
      set.call(this, name, value);
    };
  }, target);
}

async function retryByKeyboard(page: Page, retry: Locator) {
  await expect(retry).toBeEnabled();
  // Traverse the actual tab order. Programmatic focus could also reach tabindex=-1.
  for (let i = 0; i < 48; i++) {
    if (await retry.evaluate((node) => document.activeElement === node)) break;
    await page.keyboard.press('Tab');
  }
  await expect(retry).toBeFocused();
  await expect(retry).toBeInViewport();
  await page.keyboard.press('Enter');
}

export async function checkPanelRecovery(
  page: Page,
  mode: 'classic' | 'service',
  fault: 'temporary' | 'persistent',
) {
  await page.setViewportSize(
    fault === 'persistent' ? { width: 980, height: 620 } : { width: 1376, height: 768 },
  );
  await failMount(page, 'Search inventory');
  const classic = mode === 'classic';
  const route = classic ? '/inventory?search=FAB-020' : '/';
  const attempts = () => page.evaluate(() => window.__panelRenderFault.attempts);
  const failed = page.getByRole('heading', {
    name: classic ? 'Something went wrong' : 'This screen couldn’t load',
    exact: true,
  });
  const retry = page.getByRole('button', { name: /^try again$/i });
  const search = page.getByRole('textbox', { name: 'Search inventory', exact: true });
  const navigation = classic
    ? page.getByRole('tablist', { name: 'Application modules' })
    : page.getByRole('navigation', { name: 'Workflows' });

  await page.goto(route);
  await expect.poll(attempts).toBeGreaterThan(0);
  await expect(failed).toBeVisible();
  await expect(search).toHaveCount(0);
  if (!classic) {
    await expect(page.getByText('Synthetic panel control could not render')).toHaveCount(0);
    await expect(page.getByText(/check its status before sending it again/i)).toBeVisible();
    expect(
      await page.evaluate(() =>
        window.__inventoryRequests.filter(
          (call) => call.method === 'log_error' || call.method === 'log_event',
        ),
      ),
    ).toEqual([]);
    if (fault === 'persistent') {
      await page.screenshot({ path: test.info().outputPath('recovery-panel.png') });
    }
  }
  await expect(navigation).toBeVisible();

  if (fault === 'persistent') {
    const first = await attempts();
    await retryByKeyboard(page, retry);
    await expect.poll(attempts).toBeGreaterThan(first);
    await expect(failed).toBeVisible();
    await expect(retry).toBeEnabled();
    if (classic) {
      await navigation.getByRole('tab', { name: 'Work Orders', exact: true }).click();
    } else {
      await openServiceWorkflow(page, 'Work Orders');
    }
    if (classic) {
      await expect(page).toHaveURL(/\/production\/one-off-work-orders$/);
    } else {
      await expect(page.getByRole('heading', { name: 'Work Orders', exact: true })).toBeVisible();
    }
    await expect(failed).not.toBeVisible();
    return;
  }

  await page.evaluate(() => {
    window.__panelRenderFault.enabled = false;
  });
  await retryByKeyboard(page, retry);
  await expect(search).toBeEditable();
  await expect(failed).toHaveCount(0);
  await expect(retry).toHaveCount(0);
  await expect(navigation).toBeVisible();
  if (classic) {
    await expect(page).toHaveURL(/\/inventory\?search=FAB-020$/);
    await expect(search).toHaveValue('FAB-020');
    await expect
      .poll(() =>
        page.evaluate(() =>
          window.__coreRequests.some(
            ({ method, params }) => method === 'query_inventory' && params.search === 'FAB-020',
          ),
        ),
      )
      .toBe(true);
  } else {
    await expect(page.getByRole('status')).toHaveText('Connected');
    await search.fill('FAB-020');
    await expect(page.getByRole('row').filter({ hasText: 'FAB-020' })).toBeVisible();
    await expect(page.getByRole('row').filter({ hasText: 'FAB-001' })).toHaveCount(0);
  }
}

export async function checkOtherPanel(page: Page) {
  await failMount(page, 'Individual Work Orders');
  await page.goto('/');
  const search = page.getByRole('textbox', { name: 'Search inventory', exact: true });
  await expect(page.getByRole('status')).toHaveText('Connected');
  await search.fill('FAB-020');
  const selected = page.getByRole('row').filter({ hasText: 'FAB-020' });
  await expect(selected).toBeVisible();
  await expect(page.getByRole('row').filter({ hasText: 'FAB-001' })).toHaveCount(0);
  const mounted = await search.elementHandle();
  if (!mounted) throw new Error('Inventory search was missing before switching panels.');
  await openServiceWorkflow(page, 'Work Orders');
  const retry = page.getByRole('button', { name: 'Try again', exact: true });
  await expect(retry).toBeVisible();
  expect(await page.evaluate(() => window.__panelRenderFault.attempts)).toBeGreaterThan(0);
  await openServiceWorkflow(page, 'Inventory');
  await expect(retry).toHaveCount(0);
  await expect(search).toHaveValue('FAB-020');
  await expect(selected).toBeVisible();
  expect(await mounted.evaluate((node) => node.isConnected)).toBe(true);

  await openServiceWorkflow(page, 'Work Orders');
  await page.evaluate(() => {
    window.__panelRenderFault.enabled = false;
  });
  await retryByKeyboard(page, retry);
  await expect(page.getByRole('region', { name: 'Individual Work Orders' })).toBeVisible();
  await openServiceWorkflow(page, 'Inventory');
  await expect(search).toHaveValue('FAB-020');
  expect(await mounted.evaluate((node) => node.isConnected)).toBe(true);
}
