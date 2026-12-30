import { expect, it } from 'vitest';
import { systemCatalog } from '../companySystems';
import type { ProcedureSuggestion, ProcedureSummary } from '../generated/types.gen';
import {
  nextId,
  pickOperation,
  uniqueOperation,
  matchingInstructions,
  stationChoices,
} from './choices';

const pick: ProcedureSuggestion = {
  value: 'Drill',
  source: 'routing',
  part_number: 'FLAG-3',
  station: 'Mill 22',
};
it('moves Procedures to Engineering and waits for a real suggestion before filling a blank ID', () => {
  expect(systemCatalog.procedures[1]).toBe('Engineering');
  expect(nextId('SOP-000002', false, '')).toBe('SOP-000002');
  expect(nextId('SOP-000003', true, '')).toBe('');
  expect(nextId('SOP-000003', false, 'INS-8')).toBe('INS-8');
  expect(nextId('DOC-000003', false, '')).toBe('');
  expect(nextId(undefined, false, '')).toBe('');
});
it('auto-fills only a single unambiguous match and keeps values the author supplied', () => {
  expect(uniqueOperation([pick, { ...pick, source: 'procedure' }], null)).toEqual(pick);
  expect(uniqueOperation([pick], 30)).toBeUndefined();
  expect(uniqueOperation([pick, { ...pick, station: 'Mill 11' }], null)).toBeUndefined();
  expect(uniqueOperation([pick, { ...pick, value: 'Punch' }], null)).toBeUndefined();
  expect(pickOperation(pick, { station: '' })).toEqual({
    operation: 'Drill',
    part_number: 'FLAG-3',
    station: 'Mill 22',
  });
  expect(pickOperation(pick, { station: 'Night bench', part_number: 'FLAG-3' })).toEqual({
    operation: 'Drill',
  });
  expect(pickOperation(pick, { station: 'Night bench', part_number: 'OTHER' })).toBeUndefined();
});
it('prioritizes Settings in filtered suggestions without losing an approved station name', () => {
  expect(
    stationChoices(
      ['Mill 22', 'Press'],
      [
        { ...pick, value: 'MILL 22', source: 'procedure' },
        { ...pick, value: 'Mill 29', source: 'procedure' },
      ],
      'mill',
    ).map((item) => item.value),
  ).toEqual(['Mill 22', 'Mill 29']);
});
it('keeps only compatible, approved SOPs for this BOM path and operation', () => {
  const approved = {
    procedure_id: 'INS-1',
    status: 'approved',
    part_number: 'BRACKET',
    operation: 'Inspect',
  } as ProcedureSummary;
  const generic = { ...approved, procedure_id: 'INS-2', part_number: null, operation: null };
  expect(
    matchingInstructions(
      [
        approved,
        generic,
        { ...approved, status: 'draft' },
        { ...approved, part_number: 'OTHER' },
        { ...approved, operation: 'Form' },
      ],
      ['FRAME', 'BRACKET'],
      'inspect',
    ),
  ).toEqual([approved, generic]);
});
