import { expect, it } from 'vitest';
import { stationCode, type ScanTarget } from './codes';

const codes: [string, ScanTarget[]][] = [
  ['SOP/INS-10', ['procedures', 'work']],
  ['REV/INS-10/3', ['procedures']],
  ['HISTORY/INS-10', ['procedures']],
  ['history/press_2.A', ['procedures']],
  ['REV/SETUP.2/9223372036854775807', ['procedures']],
  ['SOP/press_2.A', ['procedures', 'work']],
  ['FOLDER/CAFEBABE0123456789AB', ['procedures']],
  ['REQUEST/SOP', ['procedures']],
  ['TASK/T0123456789ABCDEF', ['procedures', 'work', 'tasks']],
  ['TASK/T0123456789ABCDEF/2027-03-12', ['procedures', 'work', 'tasks']],
  ['KB/BIN-24/2', ['kanban']],
  ['kb/Bin-24/2/sop', ['kanban']],
  ['KB/BIN-24/2/SUPPLIER', ['kanban']],
  ['TR/12345678ABCD', ['training']],
  ['MATRIX/WELD.ALL-2', ['matrix']],
  ['matrix/line_31', ['matrix']],
  ['MATRIX/' + 'X'.repeat(31), ['matrix']],
];

it.each(codes)(
  'previews %s unchanged only in fields that accept this printed label',
  (raw, allowed) => {
    for (const field of ['procedures', 'work', 'tasks', 'kanban', 'training', 'matrix'] as const) {
      expect(stationCode(field, raw)).toBe(allowed.includes(field) ? raw : null);
    }
  },
);

it.each([
  'https://example.invalid/SOP/INS-10',
  'file:///C:/SOP/INS-10',
  'javascript:alert(1)',
  'SOP/INS-10#1',
  'HISTORY/INS-10/3',
  'HISTORY/-NO',
  'HISTORY/' + 'A'.repeat(32),
  'SOP/INS-10\n',
  'SOP/İD',
  'SOP/ß',
  'SOP/INS-10/1',
  'REV/INS-10/0',
  'REV/INS-10/01',
  'REV/INS-10/9223372036854775808',
  'REV/INS-10/3/NEXT',
  ' SOP/INS-10',
  'KB/BIN-24/0',
  'KB/BIN-24/2/https://example.invalid',
  'TASK/T0123456789ABCDEF/2027-02-29',
  'TR/12345678ABCD\u0000',
  '12345678ABCD',
  'MATRIX/LINE/A',
  'MATRIX/-LINE',
  'MATRIX/' + 'X'.repeat(32),
  'MATRIX/Á',
  'MATRIX/LINE\n',
  'MATRIX/',
  'INS-10',
  'T0123456789ABCDEF/2027-03-12',
])('refuses external, invalid or keyboard-only data %j without offering a destination', (raw) => {
  for (const field of ['procedures', 'work', 'tasks', 'kanban', 'training', 'matrix'] as const) {
    expect(stationCode(field, raw)).toBeNull();
  }
});
