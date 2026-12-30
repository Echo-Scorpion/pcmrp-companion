import assert from 'node:assert/strict';
import { mkdtempSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const app = fileURLToPath(new URL('../../', import.meta.url));

function options(name) {
  const file = join(app, `tsconfig.${name}.json`);
  const host = {
    ...ts.sys,
    // Resolve the real extends chain without enumerating the application.
    readDirectory: () => [join(app, 'fixture.ts')],
    onUnRecoverableConfigFileDiagnostic: (d) => assert.fail(d.messageText),
  };
  const parsed = ts.getParsedCommandLineOfConfigFile(file, {}, host);
  const errors = parsed.errors.map((d) => d.code);
  assert.deepEqual(errors, []);
  return parsed.options;
}

test('app, Node and browser build metadata stay separate in the checkout', () => {
  const projects = ['app', 'node', 'e2e'].map(options);
  const paths = projects.map((p) => relative(app, p.tsBuildInfoFile).toLowerCase());
  assert.equal(new Set(paths).size, 3);
  for (const path of paths) assert.equal(dirname(path), 'tmp', path);
  for (const project of projects.slice(0, 2)) assert.equal(project.incremental, true);
});

test('cached checks agree with full builds across checkouts, errors and edits', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'companion-ts-build-'));
  t.after(() => rmdirSync(root));
  const { incremental, tsBuildInfoFile } = options('app');
  const metadata = relative(app, tsBuildInfoFile);
  assert.ok(!isAbsolute(metadata) && !metadata.startsWith('..'));

  // Model a shared node_modules junction in memory. Only the empty temp root is real.
  const files = new Map();
  let clock = Date.now();
  const key = (file) =>
    relative(root, resolve(root, file)).replace(/^[ab][\\/]node_modules[\\/]/, 'node_modules/');
  const read = (file) => files.get(key(file));
  const write = (file, text) => files.set(key(file), { text, time: new Date(++clock) });
  const config = JSON.stringify({
    compilerOptions: {
      incremental,
      tsBuildInfoFile: metadata,
      noEmit: true,
      strict: true,
      types: [],
      lib: ['es5'],
      skipLibCheck: true,
    },
    files: ['producer.ts', 'consumer.ts'],
  });
  const good = 'export const value = 1;';
  const bad = "export const value = 'wrong';";
  const consumer = "import { value } from './producer'; export const n: number = value;";
  for (const folder of ['a', 'b']) {
    write(join(folder, 'tsconfig.json'), config);
    write(join(folder, 'producer.ts'), folder === 'a' ? good : bad);
    write(join(folder, 'consumer.ts'), consumer);
  }

  function build(folder, force) {
    const diagnostics = [];
    let compiled = 0;
    const system = {
      ...ts.sys,
      getCurrentDirectory: () => root,
      directoryExists: (f) => ['a', 'b'].includes(key(f)) || ts.sys.directoryExists(f),
      fileExists: (f) => !!read(f) || ts.sys.fileExists(f),
      readFile: (f) => read(f)?.text ?? ts.sys.readFile(f),
      getModifiedTime: (f) => read(f)?.time ?? ts.sys.getModifiedTime(f),
      readDirectory: () => [],
      createDirectory: () => {},
      setModifiedTime: () => assert.fail('Unexpected timestamp update'),
      deleteFile: () => assert.fail('Unexpected deletion'),
      writeFile: force ? () => {} : write,
    };
    const host = ts.createSolutionBuilderHost(system, undefined, (d) =>
      diagnostics.push([d.file && basename(d.file.fileName), d.code]),
    );
    host.afterProgramEmitAndDiagnostics = () => compiled++;
    const project = join(root, folder, 'tsconfig.json');
    const status = ts.createSolutionBuilder(host, [project], { force }).build();
    return { compiled, status, diagnostics };
  }

  function check(folder, expected, builds = 1) {
    const actual = build(folder, false);
    const full = build(folder, true); // Fresh builder, no cached program or metadata writes.
    assert.equal(full.compiled, 1);
    assert.deepEqual(full.diagnostics, expected);
    assert.equal(full.status === ts.ExitStatus.Success, !expected.length);
    assert.deepEqual(actual, { ...full, compiled: builds });
  }

  const error = [['consumer.ts', 2322]];
  check('a', []);
  check('b', error); // The older, broken checkout must not inherit A's success.
  check('a', [], 0);
  write('a/producer.ts', good);
  check('a', [], 0); // New timestamp, unchanged contents.
  write('a/producer.ts', bad);
  check('a', error);
  check('a', error); // A previous error must survive a no-change check.
  write('a/producer.ts', good);
  check('a', []);
  check('a', [], 0);
});
