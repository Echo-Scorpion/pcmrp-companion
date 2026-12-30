import { expect, test } from 'vitest';
import { designHits, designReport } from './bomDesignHits';
import type { DesignComparison, StructuralLine } from './generated/types.gen';
import { reportCsv } from './engineeringBomReport';

const washer: StructuralLine = {
  path: ['OLD', 'WASHER'],
  occurrence_path: ['id'],
  position_path: [1],
  position: 1,
  part_number: 'WASHER',
  unit: 'EA',
  description: 'Steel',
  category: 'Purchased',
  item_number: '010',
  reference: 'Check fit',
  quantity: -1,
  extended: -3,
  effective_from: null,
  effective_to: null,
  revision: 'B',
};
const sample: DesignComparison = {
  action: 'compare_designs',
  as_of: '2027-01-04',
  build_quantity: 3,
  match: 'part',
  before_label: 'OLD · B',
  after_label: 'NEW · C',
  warnings: ['Missing branch'],
  rows: [
    {
      before: washer,
      after: { ...washer, path: ['NEW', 'WASHER'], reference: 'Verify clearance' },
      parent_index: null,
      fields: ['reference'],
      change: 'changed',
      reason: 'Same occurrence',
    },
    {
      before: null,
      after: { ...washer, path: ['NEW', 'WASHER', 'SEAL'], part_number: 'SEAL' },
      parent_index: 0,
      fields: [],
      change: 'added',
      reason: 'Right only',
    },
  ],
};

test('a hit can leave the search without deleting the surviving occurrence', () => {
  const hit = designHits(sample, 'wash* & check', 'direct', false, new Set()).hits;
  expect(hit.map((row) => row.change)).toEqual(['removed']);
  expect(hit[0].pair.after?.part_number).toBe('WASHER');
  expect(designHits(sample, 'wash* & check', 'nested', false, new Set()).hits[0].change).toBe(
    'added',
  );
  expect(
    designHits(sample, 'verify', 'all', false, new Set()).hits.map((row) => row.change),
  ).toEqual(['added']);
  expect(designHits(sample, '', 'all', false, new Set()).hits).toHaveLength(1);
  expect(designHits(sample, '', 'all', false, new Set([0])).hits).toHaveLength(2);
  expect(designHits(sample, 'seal', 'nested', false, new Set()).hits[0].index).toBe(1);
});

test('full comparison exports retain both roots, warnings, signed units and collapsed branches', () => {
  const csv = reportCsv(designReport(sample));
  for (const value of [
    'OLD · B',
    'NEW · C',
    'Missing branch',
    'Extended -3 EA',
    'Verify clearance',
    'SEAL',
    '2027-01-04',
  ])
    expect(csv).toContain(value);
});
