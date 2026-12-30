import { createClient } from '@hey-api/openapi-ts';
import { mkdir, mkdtemp, readFile, readdir } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { observeStreamCancellation } from './stream-cancellation.mjs';

// Reuse the pinned generator for the service SDK and native IPC adapter.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const target = join(root, 'apps/aerial-book-builder/src/service/generated');
const check = process.argv.includes('--check');
await mkdir(join(root, 'tmp'), { recursive: true });
const output = check
  ? join(await mkdtemp(join(root, 'tmp/service-types-')), 'generated')
  : target;
await createClient({
  configFile: false,
  input: join(root, 'contracts/service/openapi.json'),
  output,
  plugins: [
    '@hey-api/typescript',
    '@hey-api/sdk',
    { name: '@hey-api/client-fetch', runtimeConfigPath: join(dirname(output), 'transport.ts') },
  ],
});
await observeStreamCancellation(output);
if (check) {
  const files = async (directory) => (await readdir(directory, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) => relative(directory, join(entry.parentPath, entry.name)))
    .sort();
  const expected = await files(output);
  const actual = await files(target);
  if (JSON.stringify(expected) !== JSON.stringify(actual)) {
    throw new Error('Service contract type file list differs; regenerate it');
  }
  for (const name of expected) {
    const expectedText = (await readFile(join(output, name), 'utf8')).replaceAll('\r\n', '\n');
    const actualText = (await readFile(join(target, name), 'utf8')).replaceAll('\r\n', '\n');
    if (expectedText !== actualText) throw new Error(`Service contract types differ: ${name}`);
  }
  console.log('Service contract types match the runtime schema.');
}
