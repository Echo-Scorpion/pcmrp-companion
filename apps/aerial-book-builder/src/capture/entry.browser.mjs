// A missing optional phone bundle must never send the employee to the wrong desk.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium, expect } from '@playwright/test';

const root = new URL('../../../../tmp/capture-web/', import.meta.url);
const origin = 'https://capture.example/capture/';
const ticket = 'B'.repeat(32);

test('Phone links keep their own next step if a screen cannot load', async () => {
  const html = await readFile(new URL('index.html', root), 'utf8');
  const csp = (await readFile(new URL('web.config', root), 'utf8')).match(
    /Content-Security-Policy" value="([^"]+)"/,
  )[1];
  const browser = await chromium.launch();
  try {
    for (const [fragment, title, message, valid] of [
      ['#witness=' + ticket, 'Skills', 'phone link is unavailable', true],
      ['#witness=broken', 'Skills', 'phone link is unavailable', false],
      ['#kanban', 'Kanban', 'Check your connection', true],
      ['#procedure', 'Procedures', 'Check your connection', true],
    ]) {
      const page = await browser.newPage({
        viewport: { width: 360, height: 640 },
        hasTouch: true,
        isMobile: true,
        locale: 'en-US',
        serviceWorkers: 'block',
      });
      try {
        let interrupted = false;
        const errors = [];
        page.on('pageerror', (e) => errors.push(e.message));
        await page.route('**/*', async (route) => {
          const request = route.request();
          const url = request.url();
          const asset = url.slice(origin.length);
          if (
            !url.startsWith(origin) ||
            request.method() !== 'GET' ||
            url.includes(ticket) ||
            (asset && !/^assets\/[a-zA-Z0-9_.-]+\.(?:js|css)$/.test(asset))
          ) {
            errors.push('Unexpected request');
            return route.abort();
          }
          if (asset.endsWith('.js') && !html.includes('/capture/' + asset)) {
            interrupted = true;
            return route.abort('failed');
          }
          return route.fulfill({
            path: fileURLToPath(new URL(asset || 'index.html', root)),
            headers: { 'content-security-policy': csp, 'cache-control': 'no-store' },
          });
        });
        await page.goto(origin + fragment);
        await expect(page).toHaveURL(origin);
        const result = page.getByRole('main');
        await expect(result.getByRole('heading')).toHaveText(title);
        await expect(result).toContainText(message);
        await expect(result).not.toContainText('Scan a new code from Procedures');
        assert.equal(interrupted, valid);
        assert.deepEqual(errors, []);
        assert.deepEqual(
          await page.evaluate(() => [localStorage.length, sessionStorage.length, history.state]),
          [0, 0, null],
        );
        assert(
          await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
        );
      } finally {
        await page.close();
      }
    }
  } finally {
    await browser.close();
  }
});
