import { createClient } from '@hey-api/openapi-ts';
import { mkdtemp, readdir, readFile, mkdir } from 'node:fs/promises';
import { resolve, relative, join } from 'node:path';
import configuration from './openapi-ts.config.ts';
import { observeStreamCancellation } from './stream-cancellation.mjs';

// Regenerate into a retained, isolated comparison directory. Never edit the
// checked-in output to decide whether it was stale.
const root = resolve('../../../..');
const config = await configuration;
await mkdir(join(root, 'tmp'), { recursive: true });
const scratch = await mkdtemp(join(root, 'tmp', 'pilot-client-contract-'));
await createClient({
  ...config,
  input: join(root, 'contracts/pilot/openapi.json'),
  output: join(scratch, 'generated'),
  plugins: config.plugins.map((plugin) =>
    typeof plugin === 'object' && plugin.name === '@hey-api/client-fetch'
      ? { ...plugin, runtimeConfigPath: join(scratch, 'transport.ts') }
      : plugin,
  ),
});
await observeStreamCancellation(join(scratch, 'generated'));

async function snapshot(directory) {
  const entries = await readdir(directory, { recursive: true, withFileTypes: true });
  return new Map(
    await Promise.all(
      entries
        .filter((entry) => entry.isFile())
        .map(async (entry) => {
          const path = join(entry.parentPath, entry.name);
          return [
            relative(directory, path),
            (await readFile(path, 'utf8')).replaceAll('\r\n', '\n'),
          ];
        }),
    ),
  );
}
const expected = await snapshot(join(scratch, 'generated'));
const checked = await snapshot(join(root, 'apps/aerial-book-builder/src/pilot/generated'));
if (
  expected.size !== checked.size ||
  [...expected].some(([path, content]) => checked.get(path) !== content)
) {
  throw new Error(
    'Generated pilot client differs from the published contract; run npm run generate',
  );
}
console.log(`Generated pilot client matches the contract (${expected.size} files).`);
