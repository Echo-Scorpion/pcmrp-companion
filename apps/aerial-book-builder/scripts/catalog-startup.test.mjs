import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const probe = '--catalog-startup-probe';

if (process.argv[2] === probe) {
  // Resolve from the scripts directory, including when node_modules is a junction.
  const require = createRequire(import.meta.url);
  const compiler = require.resolve('typescript');
  const loaded = () => Object.hasOwn(require.cache, compiler);
  assert.equal(loaded(), false, 'TypeScript was already loaded before the catalog import');

  const { catalogModule, handheldKeys } = await import('./compact-catalog.mjs');
  const afterImport = loaded();

  function generate(kind) {
    const source = catalogModule(kind);
    assert.ok(source.includes('export const catalogs'), `Missing ${kind} catalog`);
    return loaded();
  }

  const afterApplication = generate('application');
  const afterHandheld = generate('handheld');

  // Check validation only after measuring the real handheld path. This call also uses the parser.
  assert.throws(
    () => handheldKeys("const spanish = { [key]: 'Listo' };"),
    /handheld interface labels/,
  );
  process.stdout.write(JSON.stringify({ afterImport, afterApplication, afterHandheld }));
} else {
  test('catalog generation loads TypeScript only when the handheld parser is needed', () => {
    // A fresh process isolates both ESM imports and the CommonJS cache from other tests.
    const result = execFileSync(process.execPath, [fileURLToPath(import.meta.url), probe], {
      encoding: 'utf8',
      env: { ...process.env, NODE_TEST_CONTEXT: undefined },
      stdio: 'pipe',
      windowsHide: true,
    });
    assert.deepEqual(JSON.parse(result), {
      afterImport: false,
      afterApplication: false,
      afterHandheld: true,
    });
  });
}
