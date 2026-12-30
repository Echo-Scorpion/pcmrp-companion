import { defineConfig } from 'vite';
import { compactCatalog } from './scripts/compact-catalog.mjs';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    compactCatalog(),
    {
      name: 'offline-drawing-resources',
      apply: 'build',
      generateBundle() {
        const root = dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
        for (const directory of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) {
          for (const file of readdirSync(join(root, directory), { withFileTypes: true })) {
            if (file.isFile())
              this.emitFile({
                type: 'asset',
                fileName: `drawing-assets/${directory}/${file.name}`,
                source: readFileSync(join(root, directory, file.name)),
              });
          }
        }
      },
    },
    tailwindcss(),
    react({
      babel: {
        plugins: ['babel-plugin-react-compiler'],
      },
    }),
  ],
});
