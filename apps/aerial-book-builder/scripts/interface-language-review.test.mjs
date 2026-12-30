import { strict as assert } from 'node:assert';
import test from 'node:test';
import { digest, mask } from './interface-language-drafts.mjs';
import { reviewRows } from './interface-language-review.mjs';

const sample = [
  'Review {count} tasks for {person}',
  'Scan {code}\nStep {step}',
  'Select 3 items in Companion',
  'Save',
  'Retired label',
  'Scan a code',
  'Next page',
  'First page',
];
const labels = sample.map((key) => ({ key, scopes: ['tasks'], priority: 1 }));
const index = { sha256: digest(sample.map(mask)), labels };
const settings = {
  sourceHash: index.sha256,
  currentLabels: new Set(sample.filter((item) => item !== 'Retired label')),
  primary: new Set(['Save']),
};
const good = [
  'Pour [[2]], vérifier [[1]] tâches',
  'Scanner [[1]][[2]]Étape [[3]]',
  'Sélectionnez 3 éléments dans Companion',
  'Remplacer la traduction',
  'Texte obsolète',
  null,
  'Page suivante',
  'Première page',
];

test('restores paired variables only in a frozen, compatible batch, with no runtime approval', () => {
  const output = reviewRows('fr', index, good, settings);
  assert.equal(output.status, 'needs-review');
  assert.equal(output.candidates.length, 5);
  assert.equal(output.candidates[0].candidate, 'Pour {person}, vérifier {count} tâches');
  assert.equal(output.candidates[1].candidate, 'Scanner {code}\nÉtape {step}');
  assert.deepEqual(output.skipped, { primary: 1, retired: 1, empty: 1 });
  assert.deepEqual(output.rejected, []);
  assert.equal(good[0], 'Pour [[2]], vérifier [[1]] tâches');
});

test('rejects changed sources, unknown languages and misaligned batches before review', () => {
  for (const code of ['en', 'es', '__proto__', '../de', 'xx'])
    assert.throws(() => reviewRows(code, index, good, settings));
  for (const data of [null, {}, good.slice(1), [...good, 'extra']])
    assert.throws(() => reviewRows('fr', index, data, settings));
  assert.throws(() => reviewRows('fr', { ...index, labels: labels.toReversed() }, good, settings));
  assert.throws(() => reviewRows('fr', index, good, { ...settings, sourceHash: 'old' }));
  assert.throws(() => reviewRows('fr', { ...index, sha256: 'different' }, good, settings));
});

test('rejects dropped, doubled or invented tokens, unsafe text and changes to numeric or product references', () => {
  const invalid = [
    [0, '[[2]] [[2]]'],
    [0, '[[1]]'],
    [0, '[[9]] [[1]]'],
    [0, '[[2]] [[1]] {name}'],
    [0, '[[1]] [[2]] [['],
    [1, '[[3]][[1]][[2]]'],
    [2, 'Choisissez 33 éléments dans Companion'],
    [2, 'Choisissez 3 éléments'],
    [6, '<b>Page</b>'],
    [6, 'https://example.test'],
    [6, 'Page\u202e'],
    [6, 'Page\u0007'],
    [6, 'Page\n1'],
    [6, 'Next page'],
    [6, 'mot '.repeat(200)],
    [6, 'คำแปล'],
    [6, 'Page [[1]]'],
    [6, 123],
  ];
  for (const [position, value] of invalid) {
    const rows = [...good];
    rows[position] = value;
    const output = reviewRows('fr', index, rows, settings);
    assert.deepEqual(
      output.rejected.map((r) => r.position),
      [position],
      JSON.stringify(value),
    );
    assert.equal(
      output.candidates.some((row) => row.position === position),
      false,
    );
  }
  assert.equal(reviewRows('ar', index, good, settings).candidates.length, 0);
});
