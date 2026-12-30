import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { languages, registeredScopes } from './interface-catalog.mjs';
import { collectLabels } from './interface-language-drafts.mjs';
import { captureVocabulary } from './capture-vocabulary.mjs';
import { fileURLToPath } from 'node:url';
import {
  catalogModule,
  columnSource,
  handheldKeys,
  packedColumnSource,
  decoderSource,
  desktopColumnSource,
  desktopDecoderSource,
} from './compact-catalog.mjs';

const source = (path) => readFileSync(new URL('../src/' + path, import.meta.url), 'utf8');
function expected(code) {
  return Object.assign(
    Object.create(null),
    ...registeredScopes().map((scope) =>
      JSON.parse(source('localization/' + scope + '/' + code + '.json')),
    ),
  );
}

// A data URL has no package resolution base. Resolve the same static import
// as the desktop build here, leaving the generated column code unchanged.
const loadCatalog = (js) => {
  const linked = js.replace(
    "from 'fflate';",
    'from ' + JSON.stringify(import.meta.resolve('fflate')) + ';',
  );
  return import('data:text/javascript;base64,' + Buffer.from(linked).toString('base64'));
};

for (const kind of ['application', 'handheld']) {
  test(
    kind + ' dictionaries match each authored label and have no asynchronous dependencies',
    async (t) => {
      const js = catalogModule(kind);
      t.diagnostic(kind + ' catalog, ' + Buffer.byteLength(js) + ' UTF-8 bytes');
      assert.doesNotMatch(js, /\bimport\s*\(|\bfetch\s*\(|XMLHttpRequest/);
      const { catalogs } = await loadCatalog(js);
      const keys =
        kind === 'handheld'
          ? handheldKeys(source('handheld/labels.ts'))
          : Object.keys(expected(languages[0]));
      assert(keys.length >= (kind === 'handheld' ? 260 : 2500));
      // Only the selected language and shared keys may need decoding.
      if (kind === 'application') {
        const raw =
          Buffer.byteLength(keys.join('\t')) +
          languages.reduce(
            (sum, code) => sum + Buffer.byteLength(Object.values(expected(code)).join('\t')),
            0,
          );
        assert(
          Buffer.byteLength(js) * 2 < raw,
          'Keep all 19 desktop languages below half their raw UTF-8 size',
        );
      }
      assert.deepEqual(Object.keys(catalogs), languages);
      for (const code of languages) {
        const labels = expected(code);
        const chosen = Object.getOwnPropertyDescriptor(catalogs, code);
        assert.equal(typeof chosen.get, 'function');
        const [actual] = catalogs[code];
        assert.equal(Object.getPrototypeOf(actual), null);
        assert.deepEqual(Object.keys(actual).sort(), keys.slice().sort());
        for (const key of keys) {
          assert(labels[key], code + ' missing ' + key);
          assert.equal(actual[key], labels[key], code + ' ' + key);
        }
      }
      assert(
        Buffer.byteLength(js) < (kind === 'handheld' ? 430000 : 2300000),
        'Check the size of the language bundles',
      );
    },
  );
}
async function browserBundle(js) {
  const { build } = await import('esbuild');
  const result = await build({
    stdin: {
      contents: js,
      resolveDir: fileURLToPath(new URL('../src/localization/', import.meta.url)),
      loader: 'js',
    },
    bundle: true,
    format: 'esm',
    write: false,
    minify: true,
    metafile: true,
    platform: 'browser',
  });
  assert.equal(result.outputFiles.length, 1);
  assert.deepEqual(Object.values(result.metafile.outputs)[0].imports, []);
  const code = result.outputFiles[0].text;
  assert.doesNotMatch(code, /\bimport\s*\(|\bfetch\s*\(|XMLHttpRequest/);
  return code;
}

test('the minified browser bundle works offline with the existing compression library', async (t) => {
  const code = await browserBundle(catalogModule('application'));
  t.diagnostic('packed desktop with decoder, ' + Buffer.byteLength(code) + ' UTF-8 bytes');
  assert(Buffer.byteLength(code) < 2300000);
  const { catalogs } = await loadCatalog(code);
  for (const locale of languages) {
    assert.deepEqual(catalogs[locale][0], expected(locale), locale);
  }
});

test('compact labels preserve punctuation, tabs, multiline phrases and text that looks like code', async () => {
  for (const phrases of [
    ['Look for | & %', 'Line one\nLine two', '";globalThis.fixture=1;//', '▸'],
    ['A\tB', 'אישור', '🔧', 'خطوة', '\\t', '\u2028', '\u2029'],
  ]) {
    const source = 'export default ' + columnSource(phrases) + ';';
    const actual = await import(
      'data:text/javascript;base64,' + Buffer.from(source).toString('base64')
    );
    assert.deepEqual(actual.default, phrases);
  }
});

test('capture carries all direct phone labels and shared editor controls, with no desktop invitation data', async (t) => {
  const scopes = new Set(['handheld', 'capture', 'kanbanPhone', 'procedureMobile']);
  const mobile = collectLabels()
    .filter(({ scopes: areas }) => areas.some((name) => scopes.has(name)))
    .map(({ key }) => key);
  assert(mobile.length >= 580);
  const js = catalogModule('capture');
  assert.doesNotMatch(js, /\bimport\s*\(|\bfetch\s*\(|XMLHttpRequest/);
  const { catalogs, reads } = await loadCatalog(
    'export const reads=[];\n' +
      js.replace('const raw = atob(packed);', 'reads.push(width); const raw = atob(packed);'),
  );
  assert.equal(reads.length, 0);
  assert.deepEqual(Object.keys(catalogs), languages);
  const bundled = await browserBundle(js);
  t.diagnostic('packed capture with decoder, ' + Buffer.byteLength(bundled) + ' UTF-8 bytes');
  assert(
    Buffer.byteLength(bundled) < 1000000,
    'Keep the complete offline Capture catalog below 1 MB',
  );
  const packed = await loadCatalog(bundled);
  t.diagnostic(
    'capture catalog, ' +
      Buffer.byteLength(js) +
      ' UTF-8 bytes, ' +
      Object.keys(packed.catalogs.pt[0]).length +
      ' keys',
  );
  for (const code of languages) {
    const [actual] = catalogs[code],
      original = expected(code);
    assert.deepEqual(packed.catalogs[code][0], actual);
    assert.equal(
      reads.length,
      languages.indexOf(code) + 2,
      'Decode shared keys once and only the chosen column',
    );
    for (const key of [
      ...mobile,
      'Where and when does this procedure apply?',
      'Equipment',
      'Header text color',
      'Second email',
      'Print language',
      'Custom field 2',
    ]) {
      assert(original[key], key);
      assert.equal(actual[key], original[key], code + ' missing ' + key);
    }
    for (const key of Object.keys(actual))
      assert.equal(actual[key], original[key], code + ' altered ' + key);
    assert(!Object.hasOwn(actual, 'Send invitation'));
    assert(!Object.hasOwn(actual, 'Assign existing part types'));
  }
  assert(Buffer.byteLength(js) < 1000000);
});

test('Capture checks every new translation lookup and refuses computed local dependencies', () => {
  const file = (name) => fileURLToPath(new URL('../src/' + name, import.meta.url));
  const ui = file('service/interfaceLanguage/index.ts');
  const core = file('localization/core.ts');
  const captured = captureVocabulary((id) => readFileSync(id, 'utf8'));
  const callers = new Map([
    [core, [file('handheld/labels.ts'), ui]],
    [ui, [file('procedureMobile/Step.tsx')]],
  ]);
  const graph = {
    getModuleIds: () => callers.keys(),
    getModuleInfo: (id) => ({ importers: callers.get(id) }),
    error(message) {
      throw new Error(message);
    },
  };
  captured.checkImports(graph);
  for (const guarded of [core, ui]) {
    callers.get(guarded).push(file('unexpected.ts'));
    assert.throws(() => captured.checkImports(graph), /Review the vocabulary/);
    callers.get(guarded).pop();
  }
  assert.throws(() => captureVocabulary(() => 'import(runtimeChoice);'), /Review dynamic import/);
  assert.throws(
    () => captureVocabulary(() => 'import "../src/no-such-capture-component";'),
    /Unresolved Capture/,
  );
  assert.throws(
    () =>
      captureVocabulary((id) =>
        id === file('capture/labels.ts')
          ? 'const labels = { error: variable };'
          : readFileSync(id, 'utf8'),
      ),
    /English and Spanish/,
  );
});

const expandDesktop = async (expression) =>
  (await loadCatalog(desktopDecoderSource + '\nexport default ' + expression + ';')).default;

test('every compressed desktop row stays literal, including multiline placeholders and empty neighbors', async () => {
  const labels = [
    '\ufeffImport',
    '',
    '👩🏽‍🔧 {number}\n{quantity} × 2',
    'إذا لم يكن لديك رمز، اتصل بالمشرف',
    'မြန်မာ',
    'ឡើងវិញ',
    'මුරපදය',
    'A\u0308',
    'Ä',
    '";globalThis.fixture=true;//',
    '\ue000\uf8ff',
    '',
  ];
  for (const list of [
    labels,
    [''],
    [...labels, '\tDetails'],
    Array(30000).fill('Line 1 · {step}'),
  ]) {
    const source = desktopColumnSource(list);
    assert.equal(source, desktopColumnSource(list));
    assert.deepEqual(await expandDesktop(source), list);
  }
  assert.throws(() => desktopColumnSource(['\ud800']), /Invalid label encoding/);
});

test('word-packed desktop columns preserve rare labels and reject damaged lengths', async () => {
  const labels = [
    '\ufeffFirst',
    '👩🏽‍🔧 {team} · A\u0308 · Ä\nرقم {id}',
    '',
    ...Object.values(expected('pt')),
    '',
  ];
  const packed = desktopColumnSource(labels, { words: true });
  assert.ok(packed.length < desktopColumnSource(labels).length);
  assert.equal(packed, desktopColumnSource(labels, { words: true }));
  assert.deepEqual(await expandDesktop(packed), labels);
  const [suffix, table, length] = packed.match(/,(\d+),(\d+)\)$/);
  for (const end of [',1,1)', ',' + table + ',' + (Number(length) - 1) + ')', ',99999999,1)']) {
    await assert.rejects(expandDesktop(packed.replace(suffix, end)), /Invalid label column/);
  }
  for (const odd of ['a\0b', 'a\tb']) {
    const original = [...labels, odd];
    assert.deepEqual(await expandDesktop(desktopColumnSource(original, { words: true })), original);
  }
});

test('desktop loading refuses a damaged column instead of shifting the following labels', async () => {
  const source = desktopColumnSource(['100', '1234', 'Stop', 'Done']);
  const [, data, width, rows, check] = source.match(/^expand\('([^']+)',(\d+),(\d+),(-?\d+)\)$/);
  for (const damaged of [
    source.replace(data, '!' + data.slice(1)),
    source.replace(data, data.slice(0, 8)),
    source.replace(',' + width + ',', ',' + (Number(width) + 1) + ','),
    source.replace(',' + width + ',', ',' + (Number(width) - 1) + ','),
    source.replace(',' + rows + ',', ',5,'),
    source.replace(',' + check + ')', ',' + (Number(check) + 1) + ')'),
    desktopColumnSource(['123', '1000', 'Done', 'Stop']).replace(/,-?\d+\)$/, ',' + check + ')'),
  ])
    await assert.rejects(expandDesktop(damaged), /Invalid label column/);
});

test('desktop starts with no expanded languages and first use reads only the shared keys and chosen column', async () => {
  const js = catalogModule('application');
  const { catalogs, reads } = await loadCatalog(
    'export const reads=[];\n' +
      js.replace('const raw = atob(packed);', 'reads.push(width); const raw = atob(packed);'),
  );
  assert.equal(reads.length, 0);
  assert(Object.keys(catalogs.pt[0]).length);
  assert.equal(reads.length, 2);
  assert(Object.keys(catalogs.ar[0]).length);
  assert.equal(reads.length, 3);
});

const unpack = async (expression) =>
  (
    await import(
      'data:text/javascript;base64,' +
        Buffer.from(decoderSource + '\nexport default ' + expression + ';').toString('base64')
    )
  ).default;

test('lossless repeated-word packing works across scripts and inert placeholders', async () => {
  const words = [
    'Présentation',
    'Складальник',
    'الإعدادات',
    'පරීක්ෂාව',
    'कृपया',
    'ผู้ใช้',
    'ជំហាន',
    'မြန်မာ',
    '歌手',
    'Hướng dẫn',
    '設定',
    'Kartoteka',
  ];
  const rows = words.flatMap((value, i) =>
    Array.from(
      { length: 14 },
      (_, j) => value + ' · ' + i + '/{step} # ' + value + '\n‘' + value + '’ / ' + j + ' \u2028',
    ),
  );
  rows.push('";globalThis.fixture=1;//', 'x\\t', 'A\u0308', 'Ä', '0012', '', '👩🏽‍🔧');
  const packed = packedColumnSource(rows);
  assert(packed.startsWith('restore('));
  assert(Buffer.byteLength(packed) < Buffer.byteLength(columnSource(rows)) * 0.82);
  assert.deepEqual(await unpack(packed), rows);
  assert.equal(packed, packedColumnSource(rows));
});

test('a column without savings, containing tabs or a reserved character retains the original strings', async () => {
  const repeated = new Array(120).fill('Zugriffsberechtigung');
  for (const labels of [
    [''],
    ['✓', '短', 'Ř'],
    [...repeated, 'A\tB'],
    [...repeated, '1\ue0002'],
    [...repeated, '\uf8ff'],
  ]) {
    const packed = packedColumnSource(labels);
    assert.equal(packed, columnSource(labels));
    assert.deepEqual(await unpack(packed), labels);
  }
});

test('unknown marker, missing separator and damaged dictionary cannot produce partial text', async () => {
  const phrases = new Array(40).fill('Bestellanforderung für Artikel');
  const expression = packedColumnSource(phrases);
  assert(expression.includes('\ue000'));
  for (const broken of [
    expression.replace('\ue000', '\uf8ff'),
    expression.replace('\\t', ' '),
    expression.replace('Bestellanforderung', 'T'),
    expression.replace('Bestellanforderung', 'BestellAnforderung'),
    expression.replace('Bestellanforderung', '\ue001'),
  ])
    await assert.rejects(unpack(broken), /Invalid label column/);
});

test('handheld keys are exact literals and an unknown shape cannot drop translations', () => {
  assert.deepEqual(
    handheldKeys("export const spanish = { Done: 'Hecho', 'Part #': 'Pieza' } as const;"),
    ['Done', 'Part #'],
  );
  for (const text of [
    'export const spanish = value;',
    "const spanish = { ...other, Done: 'X' };",
    'export const english = {};',
    'const spanish = { [field]: value };',
  ])
    assert.throws(() => handheldKeys(text));
});
