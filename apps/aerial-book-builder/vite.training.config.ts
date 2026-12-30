import { defineConfig } from 'vite';
import { compactCatalog } from './scripts/compact-catalog.mjs';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

// This is a separate optional IIS site folder. Never copy it over the desktop bundle.
export default defineConfig({
  plugins: [compactCatalog('handheld'), react()],
  root: fileURLToPath(new URL('./training', import.meta.url)),
  base: '/training/',
  build: {
    outDir: fileURLToPath(new URL('../../tmp/training-web', import.meta.url)),
    emptyOutDir: true,
    sourcemap: false,
    target: 'es2022',
  },
});
