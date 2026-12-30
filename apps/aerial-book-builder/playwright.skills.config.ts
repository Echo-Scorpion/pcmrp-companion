import { defineConfig } from '@playwright/test';

// Run against the current checkout's isolated Vite output and synthetic service only.
export default defineConfig({
  testDir: './tests/e2e',
  testMatch: 'service-inventory.spec.ts',
  grep: /@skills-walkthrough/,
  workers: 1,
  retries: 0,
  timeout: 600_000,
  expect: { timeout: 15_000 },
  use: {
    actionTimeout: 15_000,
    baseURL: 'http://127.0.0.1:8280',
    headless: true,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: {
    command:
      'npm run preview -- --configLoader runner --outDir ../../tmp/skills-web --host 127.0.0.1 --port 8280 --strictPort',
    url: 'http://127.0.0.1:8280',
    timeout: 120_000,
    reuseExistingServer: false,
  },
  outputDir: '../../tmp/skills-results',
});
