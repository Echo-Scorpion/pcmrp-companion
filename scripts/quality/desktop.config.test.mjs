// Exercise both import resolution and Vite's separate asset-reading path.
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { guardTestSources, isBrowserCase } from './desktop.config.mjs';

const require = createRequire(
  new URL('../../apps/aerial-book-builder/package.json', import.meta.url),
);
const { build } = await import(pathToFileURL(require.resolve('vite')));
const css = `@import 'tailwindcss';
@source not "../tests/e2e/*Cases.ts";
@source not "../tests/e2e/*.spec.ts";
@source inline("isolate");
`;

test('recognizes direct browser case dependencies even as Vite asset IDs', () => {
  for (const id of [
    'C:\\work\\tests\\e2e\\inventoryCases.ts?url',
    '/checkout/tests/e2e/service-inventory.spec.ts?raw#value',
    '/checkout/TESTS/E2E/SomeCases.ts',
    '\0/checkout/tests/e2e/someCases.ts',
    'tests/e2e/reference.spec.ts',
    'src/hooks/usePrintActions.test.ts',
    'C:\\work\\src\\service\\task.forms.test.tsx?raw',
    '/checkout/src/station/station.browser.mjs?url',
  ])
    assert.equal(isBrowserCase(id), true, id);
  for (const id of ['src/copyCases.ts', 'tests/e2e/fixture.ts', 'tests/e2e/data/example.spec.ts']) {
    assert.equal(isBrowserCase(id), false, id);
  }
  for (const id of [
    'src/hooks/print.ts',
    'src/forms/tmp.test.tsx.json',
    'src/foo.browser.ts',
    'public/print.test.ts',
  ]) {
    assert.equal(isBrowserCase(id), false, id);
  }
});

function fixture(t) {
  const parent = realpathSync(tmpdir());
  const root = mkdtempSync(join(parent, 'companion-assertions-'));
  t.after(() => {
    assert.equal(dirname(realpathSync(root)), parent);
    rmSync(root, { recursive: true });
  });
  mkdirSync(join(root, 'tests/e2e'), { recursive: true });
  mkdirSync(join(root, 'src/views'), { recursive: true });
  writeFileSync(join(root, 'src/views/calc.test.ts'), "export default 'w-[11511px]'");
  writeFileSync(join(root, 'src/views/card.test.tsx'), "export default 'h-[11512px]'");
  writeFileSync(join(root, 'src/views/station.browser.mjs'), "export default 'h-[11513px]'");
  writeFileSync(join(root, 'src/views/card.tsx'), "export default 'w-[11514px]'");
  writeFileSync(join(root, 'src/root.test.ts'), "export default 'p-[11515px]'");
  return root;
}

test('the detached desktop must not consume assertions as imports, assets or styles', async (t) => {
  const root = fixture(t);
  writeFileSync(join(root, 'tests/e2e/exampleCases.ts'), 'export default 1;');
  writeFileSync(join(root, 'tests/e2e/example.spec.ts'), 'export default 2;');
  writeFileSync(join(root, 'tests/e2e/fixture.ts'), 'export default 3;');
  async function compile(script, style = css) {
    writeFileSync(join(root, 'src/main.ts'), "import './index.css';\n" + script);
    writeFileSync(join(root, 'src/index.css'), style);
    return build({
      root,
      configFile: false,
      envFile: false,
      logLevel: 'silent',
      plugins: [
        guardTestSources(),
        {
          name: 'synthetic-styles',
          enforce: 'pre',
          transform(code, id) {
            if (id.endsWith('/src/index.css')) return 'body { color: teal; }';
          },
        },
      ],
      build: { write: false, minify: false, rollupOptions: { input: join(root, 'src/main.ts') } },
    });
  }
  await compile("import x from '../tests/e2e/fixture'; console.log(x)");
  await assert.rejects(
    compile("import x from '../tests/e2e/exampleCases'; console.log(x)"),
    /browser case/i,
  );
  await assert.rejects(
    compile("console.log(new URL('../tests/e2e/example.spec.ts', import.meta.url).href)"),
    /browser case/i,
  );
  for (const source of [
    "import v from './views/calc.test.ts'; console.log(v)",
    "import v from './views/card.test.tsx?raw'; console.log(v)",
    "console.log(new URL('./views/station.browser.mjs', import.meta.url).href)",
    "console.log(import.meta.glob('./views/*.test.tsx'))",
    "console.log(import('./views/calc.test.ts'))",
  ])
    await assert.rejects(compile(source), /browser case/i, source);
  await assert.rejects(compile('console.log(1)', "@import 'tailwindcss';"), /browser case/i);
});

test('the actual Tailwind plugin ignores assertions and keeps application utilities', async (t) => {
  const root = fixture(t);
  const { default: tailwind } = await import(pathToFileURL(require.resolve('@tailwindcss/vite')));
  writeFileSync(join(root, 'tests/e2e/firstCases.ts'), "export default 'w-[11183px]'");
  writeFileSync(join(root, 'tests/e2e/app.spec.ts'), "export default 'h-[11184px]'");
  writeFileSync(join(root, 'tests/e2e/helper.ts'), "export default 'p-[11185px]'");
  writeFileSync(join(root, 'src/main.ts'), "import './index.css'; console.log('m-[11186px]')");
  writeFileSync(join(root, 'src/index.css'), css);
  const result = await build({
    root,
    configFile: false,
    envFile: false,
    logLevel: 'silent',
    resolve: { alias: { tailwindcss: require.resolve('tailwindcss/index.css') } },
    plugins: [guardTestSources(), tailwind()],
    build: { write: false, minify: false, rollupOptions: { input: join(root, 'src/main.ts') } },
  });
  const styles = result.output.filter((file) => file.fileName.endsWith('.css'));
  assert.equal(styles.length, 1);
  const compiled = styles[0].source.toString();
  assert.doesNotMatch(compiled, /11183px|11184px|11511px|11512px|11513px|11515px/);
  assert.match(compiled, /11514px/);
  assert.match(compiled, /11185px/);
  assert.match(compiled, /11186px/);
  assert.match(compiled, /\.isolate\b/);
  assert.match(compiled, /\.w-2\b/);
  assert.match(compiled, /\.p-12\b/);
});

test('an independent Tailwind entry must not start scanning assertions again', async (t) => {
  const root = fixture(t);
  const { default: tailwind } = await import(pathToFileURL(require.resolve('@tailwindcss/vite')));
  const write = (file, code) => writeFileSync(join(root, 'src', file), code);
  write('main.ts', "import './index.css'; import './report.css';");
  write('index.css', css);
  async function compile() {
    return build({
      root,
      configFile: false,
      envFile: false,
      logLevel: 'silent',
      resolve: { alias: { tailwindcss: require.resolve('tailwindcss/index.css') } },
      plugins: [guardTestSources(), tailwind()],
      build: { write: false, minify: false, rollupOptions: { input: join(root, 'src/main.ts') } },
    });
  }
  // Ordinary nested workspace styles remain valid.
  write('report.css', "@import './item.css';");
  write('item.css', '.description { font-size: 17px; }');
  const good = await compile();
  const styles = good.output
    .filter((file) => file.fileName.endsWith('.css'))
    .map((file) => file.source.toString())
    .join('');
  assert.match(styles, /17px/);
  assert.doesNotMatch(styles, /11511px/);
  // Neither a direct entry, an explicit scan nor a nested entry is safe to skip.
  for (const [report, item] of [
    ['@import "tailwindcss";', ''],
    ["@tailwind utilities; @source './views';", ''],
    ["@import './item.css';", "@import 'tailwindcss';"],
  ]) {
    write('report.css', report);
    write('item.css', item);
    await assert.rejects(compile(), /browser case is a desktop dependency/i, report + item);
  }
  // Adding a broad source to the protected entry can succeed only while
  // the explicit exclusions keep every assertion-only class out of the CSS.
  write('report.css', '.description { display: block; }');
  write('index.css', css + "@source './views';");
  const main = await compile();
  const guarded = main.output
    .filter((file) => file.fileName.endsWith('.css'))
    .map((file) => file.source.toString())
    .join('');
  assert.match(guarded, /11514px/);
  assert.doesNotMatch(guarded, /11511px|11512px|11513px|11515px/);
});
