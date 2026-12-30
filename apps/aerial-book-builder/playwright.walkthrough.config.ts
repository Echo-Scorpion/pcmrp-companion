import { defineConfig } from '@playwright/test';
import guides from './playwright.guides.config';

// Serve the built app on a fresh loopback port with the guide's deterministic
// locale and motion settings. Never reuse a contributor's running dev server.
export default defineConfig(guides, {
  grep: /@source-walkthrough/,
  outputDir: '../../tmp/source-walkthrough',
  use: {
    viewport: { width: 1520, height: 905 },
    launchOptions: { executablePath: process.env.COMPANION_RECORDING_BROWSER || undefined },
  },
});
