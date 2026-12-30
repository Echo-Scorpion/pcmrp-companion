import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { checkDictionaries, compareLabels } from './interface-dictionary-check.mjs';
import { currentCatalog, languages, registeredScopes } from './interface-catalog.mjs';
import { controlInventory, controlSummary, dictionaryKeys } from './interface-control-audit.mjs';
import { collectLabels } from './interface-language-drafts.mjs';

test('preserves variables, literal confirmation, worksheet names, units and public package names', () => {
  assert.equal(compareLabels('Save {total} of {name}', 'Pour {name}, enregistrer {total}'), null);
  assert.equal(compareLabels('Enter REMOVE', 'Escriba REMOVE'), null);
  assert.equal(compareLabels('Open in Review.', 'Ouvrir dans Review.'), null);
  for (const [english, rejected] of [
    ['Name', ' '],
    ['Name', 'No' + String.fromCharCode(0x202e) + 'me'],
    ['Name', 'No\nme'],
    ['Name', 'Nombre {person}'],
    ['Hello {name}', 'Hola {name} {name}'],
    ['Hello {name}', 'Hola {name]'],
    ['Enter REMOVE', 'Escriba REMOVE_ALL'],
    ['Training pass TR/', 'Pase de capacitación'],
    ['Training pass TR/', 'Pase TR/ para'],
    ['Training pass TR/', 'Pase TR/ TR/'],
    ['A name like E-18__GAUGE.pdf', 'Een naam als E-18__GAUGE.PDF'],
    ['Part number, description, or *UPR* & *CIS*', 'Numéro, description ou UPR / CIS'],
    ['Open in Review.', 'Ouvrir dans Vue'],
    ['Inspect.\nExpected: 2 mm.', 'Vérifiez.\nRésultat : 2 mm.'],
    ['Read a Cards sheet (.xlsx, .csv or .tsv)', 'Abrir la hoja Fichas (.xlsx, .csv o .tsv)'],
    ['Get the ZIP', 'Télécharger le fichier'],
    ['Download {size} GB from Hugging Face', 'Télécharger {size} MB de Hugging Face'],
    ['Credit card · 85.6 × 53.98 mm', 'Tarjeta · 85.6 × 53.98 in'],
  ])
    assert.ok(compareLabels(english, rejected), english);
});

test('keeps the Vault name and the workbook Source header and padded example intact', () => {
  assert.equal(compareLabels('Vault', 'Vault'), null);
  assert.ok(compareLabels('Vault', 'Cofre'));
  const message = 'Use all columns through Source. Use text for IDs such as 007.';
  const correct = 'Escriba 007 como texto. Use todas las columnas hasta Source.';
  assert.equal(compareLabels(message, correct), null);
  assert.equal(compareLabels(message, '「Source」列まで。007 は文字列。'), null);
  for (const wrong of ['Origen', 'Source1', 'Source_alt', 'source'])
    assert.ok(compareLabels(message, correct.replace('Source', wrong)), wrong);
  for (const wrong of ['7', '0007', '0078', ''])
    assert.ok(compareLabels(message, correct.replace('007', wrong)), wrong);
});

test('keeps the actual worksheet and column names in translated workbook instructions', () => {
  const examples = [
    ['Name the sheet Cards or use a single-sheet workbook.', ['Cards']],
    ['Keep the original headings and all rows on the Translate sheet.', ['Translate']],
    ['Only edit the Translation column. Check row {row}.', ['Translation']],
    [
      'Fill in the Translation column on the Translate sheet. Keep the Reference sheet.',
      ['Translation', 'Translate', 'Reference'],
    ],
  ];
  for (const [text, names] of examples) {
    for (const name of names) {
      for (const wrong of ['', name + '1', name + '_old', name.toLowerCase()])
        assert.ok(compareLabels(text, text.replace(name, wrong)), name);
      assert.equal(compareLabels(text, text.replace(name, '「' + name + '」')), null);
    }
  }
  assert.equal(
    compareLabels(examples[3][0], 'Conservez Reference. Dans Translate, remplissez Translation.'),
    null,
  );
  assert.equal(compareLabels('Translate in Excel', 'Traduire dans Excel'), null);
});

test('preserves every file size and its unit even when the two limits trade places', () => {
  const limits = 'Photo up to 10 MB. Video up to 8 MiB.';
  assert.equal(compareLabels(limits, 'Vídeo hasta 8 MiB. Foto hasta 10\u00a0MB.'), null);
  assert.equal(compareLabels('Max {size} GB', '最大{size}GB'), null);
  for (const change of [
    'Photo up to 100 MB. Video up to 8 MiB.',
    'Photo up to 10 MB. Video up to 8 MB.',
    'Photo up to 8 MB. Video up to 10 MiB.',
    'Photo up to 10 MB. Video up to 10 MB.',
    'Photo up to 10 MB. Video up to 8.',
    'Photo up to 10 MB. Video up to 8 MiB. Extra 1 KB.',
  ])
    assert.ok(compareLabels(limits, change), change);
  assert.ok(compareLabels('Max {limit} KB', 'Max {limit} KiB'));
  assert.ok(compareLabels('Max 8 MB', 'Max 8 MBps'));
  assert.ok(compareLabels('Two uploads of 8 MB and 8 MB', 'Max 8 MB'));
});

test('reports missing messages even when the same section is missing everywhere', () => {
  const all = new Set(collectLabels().map((row) => row.key));
  const partial = checkDictionaries(['primary']);
  assert.ok(partial.missing.includes('The source changed. Check the translation.'));
  assert.equal(partial.keys + partial.missing.length, all.size);
  assert.equal(new Set(partial.missing).size, partial.missing.length);
  assert.ok(partial.missing.every((key) => all.has(key)));
});

test('static browser bundle imports every reviewed file, with no Vite-only runtime calls', async () => {
  assert.equal(currentCatalog(), true);
  assert.equal(new Set(registeredScopes()).size, registeredScopes().length);
  const result = await build({
    absWorkingDir: fileURLToPath(new URL('../', import.meta.url)),
    entryPoints: ['src/localization/core.ts'],
    format: 'esm',
    platform: 'browser',
    write: false,
    bundle: true,
    metafile: true,
    logLevel: 'silent',
  });
  const files = Object.keys(result.metafile.inputs).filter((key) => key.endsWith('.json'));
  assert.equal(files.length, registeredScopes().length * languages.length);
  assert.equal(result.outputFiles[0].text.includes('import.meta.glob'), false);
});

test('every registered language has identical complete groups, with no duplicate labels', () => {
  const result = checkDictionaries();
  assert.deepEqual(result.issues, []);
  assert.equal(result.languages, 19);
  assert.deepEqual(result.missing, []);
  assert.ok(result.keys >= 6444);
});

test('standalone guides, training, capture, procedures and Kanban translate every message', () => {
  const scopes = new Set(['handheld', 'capture', 'procedureMobile', 'kanbanPhone']);
  const messages = collectLabels()
    .filter((row) => row.scopes.some((scope) => scopes.has(scope)))
    .map((row) => row.key);
  assert.ok(messages.length > 500);
  for (const [locale, keys] of Object.entries(dictionaryKeys()))
    assert.deepEqual(
      messages.filter((key) => !keys.has(key)),
      [],
      locale,
    );
});

test('every known control and menu choice has a translation in all registered languages', () => {
  const report = controlSummary(controlInventory(), dictionaryKeys());
  assert.equal(report.exceptions.unknown, 0);
  assert.deepEqual(
    report.missing.map((row) => row.key),
    [],
  );
});
