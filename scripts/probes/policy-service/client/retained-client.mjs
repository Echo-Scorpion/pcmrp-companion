// Read-only provenance check shared by the pilot and Inventory fixtures.
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';

export async function verifyRetainedClient(directory, sourceCommit) {
  const manifest = JSON.parse(await readFile(join(directory, 'manifest.json'), 'utf8'));
  if (manifest.sourceCommit !== sourceCommit) throw new Error('Previous-client provenance changed');
  const entries = await readdir(join(directory, 'generated'), { recursive: true, withFileTypes: true });
  if (entries.some((entry) => !entry.isDirectory() && !entry.isFile())) {
    throw new Error('Previous-client snapshot contains a nonordinary entry');
  }
  const actual = entries.filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));
  const expected = Object.keys(manifest.files);
  // README and transport adapters are fixture scaffolding, not retained SDK.
  if (expected.length !== 17 || !expected.includes('openapi.json') || actual.length !== 16 ||
      actual.some((path) => !expected.some((name) => join(directory, name) === path))) {
    throw new Error('Previous-client snapshot is incomplete');
  }
  for (const [name, digest] of Object.entries(manifest.files)) {
    if (!/^(openapi\.json|generated\/(?:[a-zA-Z./]+\.ts))$/.test(name) || name.includes('..')) {
      throw new Error('Invalid previous-client snapshot path');
    }
    const content = (await readFile(join(directory, name), 'utf8')).replaceAll('\r\n', '\n');
    if (createHash('sha256').update(content).digest('hex') !== digest) {
      throw new Error(`Retained previous-client content changed: ${name}`);
    }
  }
}
