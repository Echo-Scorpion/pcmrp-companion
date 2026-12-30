import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { test } from 'node:test';

import { partition, typeSlice, sourceProjects } from '../../scripts/check-type-slice.mjs';

test('the type slices always cover each file exactly once without changing order', () => {
  for (const length of [0, 1, 7, 33, 1629]) {
    const files = Array.from({ length }, (_, i) => 'src/file-' + i);
    for (const count of [1, 3, 8, 32]) {
      const actual = Array.from({ length: count }, (_, i) =>
        partition(files, i + 1 + '/' + count),
      ).flat();
      assert.deepEqual(actual, files);
    }
  }
  for (const bad of ['0/3', '2/1', 'a/b', '1/0', '1/1.5', '1/999'])
    assert.throws(() => partition([], bad));
});

test('cross-file inference, global declarations, bad assignments and unused variables still count', () => {
  const project = mkdtempSync(join(tmpdir(), 'companion-ts-fixture-'));
  try {
    const write = (file, source) => writeFileSync(join(project, file), source);
    write(
      'tsconfig.json',
      JSON.stringify({
        compilerOptions: {
          noEmit: true,
          types: [],
          strict: true,
          module: 'ESNext',
          moduleResolution: 'Bundler',
          resolveJsonModule: true,
          noUnusedLocals: true,
          skipLibCheck: true,
        },
        include: ['*.ts'],
      }),
    );
    write('a.ts', 'export const x = 42;');
    write('b.ts', "import { x } from './a'; export const title: string = x; const unused = 1;");
    write('c.ts', 'export const fromOtherModule: number = myGlobal;');
    write('global.d.ts', 'declare const myGlobal: boolean;');
    write('labels.json', '{"label": 42}');
    write('e.ts', "import labels from './labels.json'; export const name: string = labels.label;");
    const projectFile = join(project, 'tsconfig.json');
    const options = readProject(project, 'tsconfig.json');
    const reference = ts.getPreEmitDiagnostics(
      ts.createProgram(options.fileNames, options.options),
    );
    const identity = (d) => [
      d.code,
      d.file?.fileName,
      d.start,
      d.length,
      ts.flattenDiagnosticMessageText(d.messageText, '\n'),
    ];
    assert.deepEqual(
      reference.map((d) => d.code),
      [2322, 6133, 2322, 2322],
    );
    const first = typeSlice(projectFile, '1/2');
    const second = typeSlice(projectFile, '2/2');
    assert.equal(first.hash, second.hash);
    assert.equal(first.checked + second.checked, first.total);
    assert.deepEqual(
      ts.sortAndDeduplicateDiagnostics([...first.diagnostics, ...second.diagnostics]).map(identity),
      reference.map(identity),
    );
    write('labels.json', '{"label": 47}');
    assert.notEqual(typeSlice(projectFile, '2/2').hash, first.hash);
  } finally {
    for (const f of ['tsconfig.json', 'a.ts', 'b.ts', 'c.ts', 'global.d.ts', 'labels.json', 'e.ts'])
      rmSync(join(project, f), { force: true });
    rmdirSync(project);
  }
});

const desktop = fileURLToPath(new URL('../../', import.meta.url));

function readProject(folder, name) {
  const result = ts.getParsedCommandLineOfConfigFile(
    join(folder, name),
    {},
    {
      ...ts.sys,
      onUnRecoverableConfigFileDiagnostic(diagnostic) {
        throw Error(String(diagnostic.messageText));
      },
    },
  );
  assert.deepEqual(result.errors, []);
  return result;
}

test('Vite applies automatic JSX in desktop, phone and test files without a React global', async () => {
  const { transformWithEsbuild } = await import('vite');
  for (const path of [
    'src/service/BookSelectionPanel.tsx',
    'src/service/procedureAccess/TrackingPreview.test.tsx',
    'capture/main.tsx',
    'training/main.tsx',
    'posted/main.tsx',
  ]) {
    const file = realpathSync(join(desktop, path));
    const { code } = await transformWithEsbuild('export const heading = <h2>Order</h2>;', file);
    assert.match(code, /react\/jsx(?:-dev)?-runtime/, path);
    assert.doesNotMatch(code, /React\.createElement/, path);
  }
});

test('the ordinary build checks every existing desktop, browser and test root once', () => {
  const project = readProject(desktop, 'tsconfig.json');
  assert.deepEqual(
    project.projectReferences.map((ref) => basename(ref.path)),
    ['tsconfig.catalog.json', 'tsconfig.runtime.json', 'tsconfig.tests.json', 'tsconfig.node.json'],
  );
  const app = readProject(desktop, 'tsconfig.app.json');
  const stages = ['catalog', 'runtime', 'tests'].map((area) =>
    readProject(desktop, 'tsconfig.' + area + '.json'),
  );
  const typed = (paths) => paths.filter((file) => !file.endsWith('.json')).sort();
  const roots = stages.flatMap((stage) => stage.fileNames);
  assert.ok(stages.every((stage) => stage.fileNames.length > 1));
  assert.equal(roots.length, new Set(roots).size);
  assert.deepEqual(typed(roots), typed(app.fileNames));
  for (const stage of stages) {
    for (const [name, value] of Object.entries(app.options)) {
      if (['configFilePath', 'noEmit', 'tsBuildInfoFile'].includes(name)) continue;
      assert.deepEqual(stage.options[name], value, name);
    }
  }
  assert.ok(stages[0].options.emitDeclarationOnly && stages[1].options.emitDeclarationOnly);
  assert.equal(stages[2].options.noEmit, true);
  assert.deepEqual(
    sourceProjects(join(desktop, 'tsconfig.json')).map((path) => basename(path)),
    ['tsconfig.app.json', 'tsconfig.node.json'],
  );
});

test('a cold staged check rejects a bad label, missing import, app error and test error', () => {
  const scratch = join(desktop, 'tmp');
  mkdirSync(scratch, { recursive: true });
  assert.equal(dirname(realpathSync(scratch)), realpathSync(desktop));
  const workspace = mkdtempSync(join(scratch, 'type-fixture-'));
  const write = (file, text) => {
    mkdirSync(dirname(join(workspace, file)), { recursive: true });
    writeFileSync(join(workspace, file), text);
  };
  const check = () => {
    const problems = [];
    const host = ts.createSolutionBuilderHost(
      ts.sys,
      undefined,
      (item) => problems.push([basename(item.file?.fileName || ''), item.code]),
      () => {},
    );
    const build = ts.createSolutionBuilder(host, [join(workspace, 'tsconfig.json')], {});
    return [build.build(), problems];
  };
  try {
    for (const name of ['app', 'runtime', 'catalog', 'tests', 'node', '']) {
      const file = name ? 'tsconfig.' + name + '.json' : 'tsconfig.json';
      write(file, readFileSync(join(desktop, file)));
    }
    write('src/localization/locales.ts', "export type Language = 'fr';");
    write('src/localization/fr.json', '{"Open":"Ouvrir"}');
    const catalog =
      "import fr from './fr.json'; import type {Language} from './locales'; export const words: Record<Language, Record<string, string>> = {fr};";
    write('src/localization/catalog.ts', catalog);
    write(
      'src/demo.ts',
      "import {words} from './localization/catalog'; export const label:string=words.fr.Open;",
    );
    write('src/demo.test.ts', "import {label} from './demo'; export const expected:string=label;");
    write('vite.config.ts', 'export const key = 42;');
    assert.deepEqual(check(), [0, []]);
    assert.deepEqual(check(), [0, []]);
    for (const [file, content, diagnostic] of [
      [
        'src/demo.test.ts',
        "import {label} from './demo'; export const expected:number=label;",
        2322,
      ],
      ['src/demo.ts', 'export const label:string=23;', 2322],
      ['src/localization/fr.json', '{"Open":4}', 2322],
      ['src/localization/catalog.ts', catalog.replace('fr.json', 'missing.json'), 2307],
    ]) {
      const original = readFileSync(join(workspace, file));
      write(file, content);
      const [exit, problems] = check();
      assert.notEqual(exit, 0, file);
      const reported = file.endsWith('.json') ? 'catalog.ts' : basename(file);
      assert.ok(
        problems.some(([path, code]) => path === reported && code === diagnostic),
        JSON.stringify(problems),
      );
      write(file, original);
    }
    assert.deepEqual(check(), [0, []]);
  } finally {
    assert.equal(dirname(realpathSync(workspace)), realpathSync(scratch));
    assert.match(basename(workspace), /^type-fixture-[A-Za-z0-9]+$/);
    rmSync(workspace, { recursive: true, force: true });
  }
});

test('lint checks authored TypeScript once and leaves generated declarations to the compiler', async () => {
  const { ESLint } = await import('eslint');
  const checker = new ESLint({ cwd: desktop });
  for (const name of ['runtime', 'catalog']) {
    const project = readProject(desktop, 'tsconfig.' + name + '.json');
    assert.equal(
      await checker.isPathIgnored(join(project.options.outDir, 'example.d.ts')),
      true,
      name,
    );
  }
  for (const path of [
    'src/main.tsx',
    'src/localization/catalog.ts',
    'src/localization/locales.test.ts',
    'src/example.d.ts',
  ]) {
    assert.equal(await checker.isPathIgnored(join(desktop, path)), false, path);
  }
});
