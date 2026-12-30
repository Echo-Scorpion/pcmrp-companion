import { createRequire } from 'node:module';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyRetainedClient } from './retained-client.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../../..');
const retained = join(root, 'contracts/service/previous-client');
await verifyRetainedClient(retained, 'fa728cf235ed17d9300e91c6146b2f014fa8e474');
const outfile = process.argv[2];
if (!outfile || !isAbsolute(outfile) || !outfile.endsWith('.mjs')) {
  throw new Error('Supply an absolute test-only .mjs output path');
}
const require = createRequire(join(root, 'apps/aerial-book-builder/package.json'));
await require('esbuild').build({
  entryPoints: [join(here, 'inventory-client.ts')], outfile, bundle: true,
  platform: 'node', format: 'esm', target: 'node24', logLevel: 'error',
  // This Node fixture has no Vite transform. Match the ordinary desktop build
  // without enabling preview-only acceptance observations.
  define: { 'import.meta.env.VITE_SERVICE_ACCEPTANCE': 'undefined' },
  plugins: [{ name: 'owned-native-edge', setup(build) {
    build.onResolve({ filter: /^@tauri-apps\/api\/core$/ }, () => ({ path: join(here, 'inventory-fixture-ipc.ts') }));
    // The retained generated SDK is unchanged. Both clients use today's shared
    // IPC transport; this checks contract compatibility, not an older executable.
    build.onResolve({ filter: /^\.\.\/transport\.ts$/ }, (args) => {
      if (args.importer === join(retained, 'generated/client.gen.ts')) {
        return { path: join(root, 'apps/aerial-book-builder/src/service/transport.ts') };
      }
    });
  } }],
});
