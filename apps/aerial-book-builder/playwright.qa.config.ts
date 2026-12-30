import { defineConfig } from '@playwright/test';

// This suite runs the service desktop's real React UI with synthetic native IPC.
// Always build this checkout and start its own loopback server.
export default defineConfig({
  testDir: './tests/e2e',
  testMatch: 'service-inventory.spec.ts',
  grep: /@unattended/,
  forbidOnly: true,
  workers: 2,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  use: {
    baseURL: 'http://127.0.0.1:1439',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: {
    command:
      'npm run preview -- --outDir ../../tmp/unattended-qa/web --host 127.0.0.1 --port 1439 --strictPort',
    url: 'http://127.0.0.1:1439',
    timeout: 120_000,
    reuseExistingServer: false,
  },
  outputDir: '../../tmp/unattended-qa/results',
});
