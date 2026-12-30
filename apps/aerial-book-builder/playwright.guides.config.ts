import { defineConfig } from '@playwright/test';

const port = Number(process.env.COMPANION_GUIDE_PORT ?? 1463);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Invalid guide preview port');
const baseURL = 'http://127.0.0.1:' + port;

export default defineConfig({
  testDir: './tests/e2e',
  testMatch: 'service-inventory.spec.ts',
  grep:
    process.env.COMPANION_GUIDE_REHEARSE === '1'
      ? /@rehearse-guide/
      : process.env.COMPANION_GUIDE_CAPTURE === '1'
        ? /@record-guide/
        : /@help|workflow dropdowns stay visible|workflow dropdowns expose|Vault uses|Vault clears|MRP groups selected parts by covered supplier|buyer records a supplier/,
  forbidOnly: true,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  use: {
    baseURL,
    viewport: { width: 1440, height: 900 },
    timezoneId: 'America/Chicago',
    locale: 'en-US',
    serviceWorkers: 'block',
    contextOptions: { reducedMotion: 'reduce' },
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: `node node_modules/vite/bin/vite.js preview --host 127.0.0.1 --port ${port} --strictPort --configLoader runner`,
    url: baseURL,
    timeout: 120_000,
    reuseExistingServer: false,
  },
  outputDir: '../../tmp/guide-checks',
});
