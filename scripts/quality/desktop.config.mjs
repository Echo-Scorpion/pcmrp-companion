import desktop from '../../apps/aerial-book-builder/vite.config.ts';

// Detached builds only. Full browser and recording inputs remain separately checked.
export function isBrowserCase(id) {
  const path = id.replaceAll('\\', '/').split(/[?#]/, 1)[0];
  return (
    /(?:^|\/)tests\/e2e\/[-a-z0-9_]+(?:Cases|\.spec)\.ts$/i.test(path) ||
    /(?:^|\/)src\/(?:[-a-z0-9_]+\/)*[-a-z0-9_.]+(?:\.test\.tsx?|\.browser\.mjs)$/i.test(path)
  );
}

export function guardTestSources() {
  let checked = false;
  return {
    name: 'companion-desktop-inputs',
    enforce: 'pre',
    transform(text, id) {
      if (!id.replaceAll('\\', '/').endsWith('/src/index.css')) return;
      checked = text.replaceAll('\r', '').startsWith(`@import 'tailwindcss';
@source not "../tests/e2e/*Cases.ts";
@source not "../tests/e2e/*.spec.ts";
@source inline("isolate");\n`);
      if (checked) {
        // Vite loads the real application CSS. Suppress utility candidates from
        // assertions in this desktop profile only, before Tailwind scans them.
        // The existing preview obtained two spacing classes only from fixture text.
        // Keep those styles explicit so a test edit cannot change the desktop layout.
        const marker = '@source inline("isolate");';
        return text.replace(
          marker,
          `@source not "./**/*.test.ts";
@source not "./**/*.test.tsx";
@source not "./**/*.browser.mjs";
@source inline("w-2 p-12");
${marker}`,
        );
      }
    },
    generateBundle: {
      order: 'post',
      handler() {
        if (!checked) this.error('Desktop stylesheet must exclude browser cases.');
        // Vite reads new URL assets without necessarily importing them as modules.
        for (const group of [this.getModuleIds(), this.getWatchFiles()]) {
          for (const file of group) {
            if (isBrowserCase(file)) this.error('A browser case is a desktop dependency.');
          }
        }
      },
    },
  };
}

export default { ...desktop, plugins: [guardTestSources(), ...desktop.plugins] };
