import { defineConfig } from '@playwright/test';
import detached from './playwright.detached.config';

// These standalone examples build reviewed sources in memory and block external
// requests. They never need the app's prebuilt UI or loopback preview.
export default defineConfig({
  ...detached,
  testMatch: [
    'historical-dashboard.spec.ts',
    'historical-mrp.spec.ts',
    'historical-breakdown.spec.ts',
    'historical-scope.spec.ts',
    'historical-print.spec.ts',
  ],
  webServer: undefined,
  use: { ...detached.use, baseURL: undefined },
});
