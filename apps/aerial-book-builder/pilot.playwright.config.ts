import { defineConfig } from '@playwright/test';
import base from './playwright.config';

export default defineConfig({
  ...base,
  testMatch: 'pilot-policy.spec.ts',
  workers: 1,
  use: { ...base.use, baseURL: 'http://127.0.0.1:1437', viewport: { width: 1200, height: 900 } },
  webServer: {
    command: 'npm run preview -- --host 127.0.0.1 --port 1437 --strictPort',
    url: 'http://127.0.0.1:1437',
    timeout: 60000,
    reuseExistingServer: false,
  },
});
