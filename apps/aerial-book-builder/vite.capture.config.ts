import { defineConfig } from 'vite';
import { compactCatalog } from './scripts/compact-catalog.mjs';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

// A separate, optional Windows-authenticated site. The desktop bundle is never copied here.
export default defineConfig({
  plugins: [compactCatalog('capture'), react()],
  root: fileURLToPath(new URL('./capture', import.meta.url)),
  base: '/capture/',
  build: {
    outDir: fileURLToPath(new URL('../../tmp/capture-web', import.meta.url)),
    emptyOutDir: true,
    sourcemap: false,
    target: 'es2022',
  },
});
