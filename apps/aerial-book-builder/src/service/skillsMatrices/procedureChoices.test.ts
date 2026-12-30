import { expect, it } from 'vitest';
import {
  approvedChoices,
  filterChoices,
  selectedRequirements,
  commonProcedure,
} from './procedureChoices';

const linked = { skill_id: 'GAUGE', skill: 'Check gap', procedure_id: 'INS-1' };
const manual = { skill_id: 'INS-2', skill: 'External proof' };
const rows = ['INS-1', 'INS-2', 'INS-3', 'INS-4'].map((procedure_id, index) => ({
  procedure_id,
  status: 'approved' as const,
  title: 'Check ' + procedure_id,
  revision: '8',
  tags: index < 3 ? ['Bench', 'Gauge'] : ['Tooling'],
  station: 'Bay',
}));

it('uses only approved subjects, keeps an exact alias, and blocks ambiguous or occupied codes', () => {
  const choices = approvedChoices(rows, [linked, manual], []);
  expect(choices[0].requirement).toEqual({ ...linked, level: 3 });
  expect(choices[1].requirement).toBeUndefined();
  expect(choices[2].requirement).toEqual({
    skill: 'Check INS-3',
    skill_id: 'INS-3',
    procedure_id: 'INS-3',
    level: 3,
  });
  const ambiguous = approvedChoices(rows, [linked, { ...linked, skill_id: 'NEW' }], []);
  expect(ambiguous[0].requirement).toBeUndefined();
  expect(approvedChoices([{ ...rows[0], status: 'draft' }], [], [])).toHaveLength(0);
  expect(approvedChoices(rows, [linked], [{ ...linked, level: 4 }])[0].selected).toBe(true);
});
it('selects a whole visible tag once without adding unreviewed rows or replacing required levels', () => {
  const choices = approvedChoices(rows, [linked, manual], []);
  const matches = filterChoices(choices, 'bench', '');
  expect(matches.map((c) => c.row.procedure_id)).toEqual(['INS-1', 'INS-2', 'INS-3']);
  expect(filterChoices(choices, 'bench', 'ins-3')).toHaveLength(1);
  expect(filterChoices(choices, 'ben', '')).toHaveLength(0);
  expect(selectedRequirements(matches, ['INS-1', 'INS-1', 'INS-2', 'INS-3', 'INS-4'])).toEqual([
    choices[0].requirement,
    choices[2].requirement,
  ]);
});
it('links a column only when its visible active subjects agree on one current procedure', () => {
  const active = { target: linked, current_revision: '2' };
  expect(commonProcedure([active, active])).toBe('INS-1');
  expect(commonProcedure([active, { ...active, current_revision: null }])).toBeUndefined();
  expect(
    commonProcedure([active, { ...active, target: { ...linked, procedure_id: 'INS-3' } }]),
  ).toBeUndefined();
  expect(
    commonProcedure([active, { ...active, target: { ...linked, archived: true } }]),
  ).toBeUndefined();
  expect(commonProcedure([])).toBeUndefined();
});
