import { expect, test } from 'vitest';
import type { EngineeringBom, BomBranchChoice, NativeBomRelease } from './generated/types.gen';
import type { VisibleLine } from './engineeringBomLines';
import {
  analysisBasis,
  occurrenceScope,
  operationSheetQuery,
  pathLabel,
  usesCapturedLines,
} from './bomOccurrenceScope';

const bom: EngineeringBom = {
  parent_part_number: 'FRAME',
  description: 'Assembly',
  unit: 'EA',
  draft: null,
  source_lines: [],
  source_revision: 'C',
  source_comment: 'Original',
  source_fingerprint: 'a'.repeat(64),
};
const left: VisibleLine = {
  key: '/left/washer',
  depth: 1,
  path: ['FRAME', 'SIDE', 'WASHER'],
  ordinal: 1,
  cyclic: false,
  parentPart: 'SIDE',
  line: {
    line_id: 'washer',
    description: 'Washer',
    item_number: '20',
    unit: 'EA',
    quantity: '2',
    reference: 'Retain',
    part_number: 'WASHER',
    effective_from: null,
    effective_to: null,
    has_children: false,
  },
};
const choices: BomBranchChoice[] = [
  { occurrence_path: ['right'], part_number: 'SIDE', revision: 2 },
  { occurrence_path: ['left'], part_number: 'SIDE', revision: 0 },
];

test('scope follows each chosen child revision even when parent and child parts repeat', () => {
  expect(occurrenceScope(bom, left, choices)).toEqual({
    parent_part_number: 'FRAME',
    source_revision: 'C',
    source_fingerprint: 'a'.repeat(64),
    revision: 0,
    component: 'WASHER',
    occurrence_path: ['left', 'washer'],
    branch_revisions: [0],
  });
  expect(
    occurrenceScope(bom, { ...left, key: '/right/washer' }, choices)?.branch_revisions,
  ).toEqual([2]);
  expect(pathLabel(left.path, [2, 4], ['pc/MRP C', 'Preliminary 0.2'])).toBe(
    'FRAME (pc/MRP C) · line 2 › SIDE (Preliminary 0.2) · line 4 › WASHER',
  );
});

test('a collapsed, replaced or cyclic branch cannot inherit another placement’s decision', () => {
  expect(occurrenceScope(bom, left, [choices[0]])).toBeNull();
  expect(occurrenceScope(bom, { ...left, key: '/left/new' }, choices)).toBeNull();
  expect(occurrenceScope(bom, { ...left, cyclic: true }, choices)).toBeNull();
  expect(occurrenceScope(bom, { ...left, path: ['FRAME', 'OLD', 'WASHER'] }, choices)).toBeNull();
});

test('a merge still uses the saved units while restarting from the capture drops the draft', () => {
  const existing: EngineeringBom = {
    ...bom,
    draft: {
      actor_sid: 'fixture',
      saved_at: '2026-12-01',
      lines: [],
      revision: 7,
      source_fingerprint: 'b'.repeat(64),
    },
  };
  expect(analysisBasis(existing, 'captured').draft).toBeNull();
  expect(analysisBasis(existing, 'merged').draft?.revision).toBe(7);
  expect(analysisBasis(existing, null).draft?.revision).toBe(7);
});

test.each([
  ['captured', 4, 0],
  ['changed_after_release', 4, 0],
  ['captured', 5, 5],
  ['awaiting_capture', 4, 4],
] as const)(
  'the line panel and traveler use the displayed version after %s, draft %d',
  (state: NativeBomRelease['state'], draft: number, expected: number) => {
    const opened: EngineeringBom = {
      ...bom,
      native_release: { state, revision: 4, operation_id: 'released' },
      draft: {
        actor_sid: 'fixture',
        saved_at: '2026-12-01',
        lines: [],
        revision: draft,
        source_fingerprint: bom.source_fingerprint,
      },
    };
    expect(usesCapturedLines(opened)).toBe(expected === 0);
    const line = occurrenceScope(opened, left, choices);
    const sheet = operationSheetQuery(opened, choices, '2026-12-24');
    expect(line?.revision).toBe(expected);
    expect(sheet.revision).toBe(expected);
    expect(sheet.branch_choices).toEqual(choices);
    expect(line?.branch_revisions).toEqual([0]);
  },
);
