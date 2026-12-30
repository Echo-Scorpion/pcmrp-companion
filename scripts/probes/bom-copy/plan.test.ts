import assert from 'node:assert/strict';
import test from 'node:test';
import { occurrenceKey, planBomCopy, type BomCopyInput } from './plan.ts';

const rows = [
  { path: ['ROOT', 'BOOM'], occurrence_path: ['L1'] },
  { path: ['ROOT', 'BOOM', 'PACKAGE'], occurrence_path: ['L1', 'PACK'] },
  { path: ['ROOT', 'BOOM', 'PACKAGE', 'LABEL'], occurrence_path: ['L1', 'PACK', 'A'] },
  { path: ['ROOT', 'BOOM', 'PACKAGE', 'WASHER'], occurrence_path: ['L1', 'PACK', 'B'] },
  { path: ['ROOT', 'BOOM', 'BOLT'], occurrence_path: ['L1', 'BOLT'] },
  { path: ['ROOT', 'BOOM'], occurrence_path: ['L2'] },
  { path: ['ROOT', 'BOOM', 'PACKAGE'], occurrence_path: ['L2', 'PACK'] },
  { path: ['ROOT', 'BOOM', 'PACKAGE', 'LABEL'], occurrence_path: ['L2', 'PACK', 'A'] },
  { path: ['ROOT', 'BOOM', 'PACKAGE', 'WASHER'], occurrence_path: ['L2', 'PACK', 'B'] },
  { path: ['ROOT', 'BOOM', 'BOLT'], occurrence_path: ['L2', 'BOLT'] },
];
const changed = { occurrencePath: ['L1', 'PACK', 'A'], replacementPart: 'OTHER-LABEL' };
const numbers = {
  '[]': 'SERIAL-DESIGN-NEW',
  [occurrenceKey(['L1', 'PACK'])]: 'PACKAGE-NEW',
  [occurrenceKey(['L1'])]: 'BOOM-NEW',
};
const source = {
  sourcePart: 'ROOT',
  sourceRevision: 'B',
  rows,
  changes: [changed],
  numbers,
};
const serial: BomCopyInput = { ...source, mode: 'serial', serialNumber: 'SERIAL-105' };
test('a serial gets a new root and manually numbered copies only along the edited occurrence', () => {
  const p = planBomCopy(serial);
  assert.equal(p.ready, true);
  assert.equal(p.sourceRevision, 'B');
  assert.equal(p.serialPart, 'SERIAL-105');
  assert.deepEqual(p.serialLink, { serialNumber: 'SERIAL-105', bomPart: 'SERIAL-DESIGN-NEW' });
  assert.deepEqual(
    p.branches.map((b) => [b.sourcePart, b.targetPart, b.action]),
    [
      ['PACKAGE', 'PACKAGE-NEW', 'copy'],
      ['BOOM', 'BOOM-NEW', 'copy'],
      ['ROOT', 'SERIAL-DESIGN-NEW', 'copy'],
    ],
  );
  assert.deepEqual(
    p.branches[0].lines.map((l) => [l.action, l.targetPart]),
    [
      ['replace', 'OTHER-LABEL'],
      ['reuse', 'WASHER'],
    ],
  );
  assert.deepEqual(
    p.branches[1].lines.map((l) => [l.action, l.targetPart]),
    [
      ['copy', 'PACKAGE-NEW'],
      ['reuse', 'BOLT'],
    ],
  );
  assert.deepEqual(
    p.branches[2].lines.map((l) => [l.lineId, l.action, l.targetPart]),
    [
      ['L1', 'copy', 'BOOM-NEW'],
      ['L2', 'reuse', 'BOOM'],
    ],
  );
});
test('an independent design always gets its own new root, with no relink to a serial', () => {
  const p = planBomCopy({ ...source, mode: 'design', numbers: { ...numbers, '[]': 'NEW-ROOT' } });
  assert.equal(p.ready, true);
  assert.equal(p.serialPart, null);
  assert.equal(p.serialLink, null);
  assert.equal(p.rootPart, 'NEW-ROOT');
  assert.equal(p.branches.at(-1)?.action, 'copy');
  const topOnly = planBomCopy({
    ...source,
    mode: 'design',
    changes: [],
    numbers: { '[]': 'NEW-ROOT' },
  });
  assert.equal(topOnly.branches.length, 1);
  assert(topOnly.branches[0].lines.every((line) => line.action === 'reuse'));
});
test('a direct edit makes a separately numbered BOM for exactly one serial', () => {
  const direct = { ...serial, changes: [{ occurrencePath: ['L1'], replacementPart: 'NEW-BOOM' }] };
  const missing = planBomCopy({ ...direct, numbers: {} });
  assert.equal(missing.ready, false);
  assert.equal(missing.serialLink, null);
  const p = planBomCopy({ ...direct, numbers: { '[]': 'AERIAL-105-B' } });
  assert.equal(p.ready, true);
  assert.equal(p.sourcePart, 'ROOT');
  assert.deepEqual(p.serialLink, { serialNumber: 'SERIAL-105', bomPart: 'AERIAL-105-B' });
  assert.equal(p.branches.length, 1);
  assert.deepEqual(
    p.branches[0].lines.map((l) => l.targetPart),
    ['NEW-BOOM', 'BOOM'],
  );
  assert.throws(() => planBomCopy({ ...direct, numbers: { '[]': 'SERIAL-105' } }));
});

test('several component changes share their common copied ancestors', () => {
  const second = { occurrencePath: ['L1', 'PACK', 'B'], replacementPart: 'OTHER-WASHER' };
  const p = planBomCopy({ ...serial, changes: [changed, second] });
  assert.equal(p.branches.length, 3);
  assert(p.branches[0].lines.every((line) => line.action === 'replace'));
});
test('a missing operator number is explicit; an unchanged serial has no write to plan', () => {
  const p = planBomCopy({ ...serial, numbers: {} });
  assert.equal(p.ready, false);
  assert(p.missingNumbers.includes(occurrenceKey(['L1'])));
  assert.equal(p.branches.at(-1)?.lines[0].targetPart, null);
  assert.equal(planBomCopy({ ...serial, changes: [] }).ready, false);
});
test('a design can deliberately copy an otherwise unchanged child with original content', () => {
  const p = planBomCopy({
    ...source,
    mode: 'design',
    changes: [],
    copyBranches: [['L2']],
    numbers: { '[]': 'NEW-ROOT', '["L2"]': 'NEW-BOOM' },
  });
  assert.equal(p.ready, true);
  assert.deepEqual(
    p.branches.map((b) => b.targetPart),
    ['NEW-BOOM', 'NEW-ROOT'],
  );
  assert(p.branches[0].lines.every((l) => l.action === 'reuse'));
});
test('refuses collisions, combined replacement and descendant edit, and stale or incomplete paths', () => {
  for (const input of [
    { ...serial, numbers: { ...numbers, '["L1"]': 'WASHER' } },
    { ...serial, numbers: { ...numbers, '["L1"]': 'PACKAGE-NEW' } },
    { ...serial, changes: [changed, { occurrencePath: ['L1'], replacementPart: 'OTHER' }] },
    { ...serial, changes: [{ occurrencePath: ['missing'], replacementPart: 'OTHER' }] },
    { ...serial, rows: rows.slice(1) },
    { ...serial, rows: [...rows, rows[0]] },
    { ...serial, changes: [{ ...changed, replacementPart: 'BOOM' }] },
    { ...serial, copyBranches: [['L2']] },
  ])
    assert.throws(() => planBomCopy(input));
});
