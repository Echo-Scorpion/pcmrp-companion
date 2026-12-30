import { defineConfig } from '@playwright/test';

// Build with VITE_SERVICE_ACCEPTANCE=true into the explicit temporary directory.
// The test substitutes only IPC; its browser timings are not native acceptance.
process.env.SERVICE_TIMING_TESTS = '1';
export default defineConfig({
  testDir: './tests/e2e',
  testMatch: 'service-inventory.spec.ts',
  grep: /preview timing/,
  workers: 1,
  retries: 0,
  timeout: 60000,
  expect: { timeout: 10000 },
  use: { baseURL: 'http://127.0.0.1:1421', trace: 'retain-on-failure' },
  webServer: {
    command:
      'npm run preview -- --outDir ../../tmp/companion-timing-web --host 127.0.0.1 --port 1421 --strictPort',
    url: 'http://127.0.0.1:1421',
    timeout: 60000,
    reuseExistingServer: false,
  },
  outputDir: '../../tmp/service-render-timing/browser-artifacts',
});
