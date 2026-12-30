import { createRequire } from 'node:module';
import { resolve, dirname, join, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyRetainedClient } from './retained-client.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../../..');
const fixture = join(root, 'contracts/pilot/previous-client');
await verifyRetainedClient(fixture, '23cecd606262cadd6186c0ff5f1ab8cebd77d41c');
const outfile = process.argv[2];
if (!outfile || !isAbsolute(outfile) || !outfile.endsWith('.mjs')) {
  throw new Error('Supply an absolute test-only .mjs output path');
}
// Use the application's locked esbuild installation; no download or install.
const require = createRequire(join(root, 'apps/aerial-book-builder/package.json'));
await require('esbuild').build({
  entryPoints: [join(here, 'compatibility.ts')],
  outfile,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  logLevel: 'error',
});
console.log('Retained snapshot verified; both generated clients bundled for the owned fixture.');
