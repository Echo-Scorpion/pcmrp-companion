import { expect, it } from 'vitest';
import type { BookDeliveryView, BookOriginalView, BookUnit } from './generated/types.gen';
import { checklistForSample, checklistRows } from './bookChecklistSections';

const first: BookUnit = {
  packet: 1,
  part_number: 'UTLN-TEST',
  sales_order: 'SO1',
  unit_type: 'aerial',
  family: 'UTLN',
  sections: ['checklist'],
  defaults: ['checklist'],
  checklist: { name: 'UTLN', sha256: 'a'.repeat(64), audit_sha256: null },
};
const second = { ...first, sales_order: 'SO2', packet: 4 };
const other = { ...first, part_number: 'UTLN-OTHER', packet: 2 };
const omitted = { ...first, packet: 3, sales_order: 'SO3', sections: ['cover'], checklist: null };
const units = [first, other, omitted, second];
const section = 'checklist_UTLN-TEST';
const names = ['cover', section, 'checklist_UTLN-OTHER', 'wo_FRAME', section];

function original(section_names: string[], pages: number, id: string): BookOriginalView {
  return {
    section_names,
    staple: false,
    artifact: {
      version: 1,
      artifact_id: id.repeat(32),
      sha256: id.repeat(64),
      page_count: pages,
      byte_length: 10,
      page_sizes: Array.from({ length: pages }, () => [612, 792]),
    },
  };
}

const combined: BookDeliveryView = {
  delivery_mode: 'pdf',
  originals: [original(names, 7, '1')],
  preparation_id: 'c'.repeat(32),
  source: { is_stale: false, last_load: null, offline: false },
};

it('opens the selected order’s measured section after unrelated and omitted units', () => {
  const rows = checklistRows(combined, [1, 2, 1, 1, 2]);
  expect(checklistForSample(units, first, rows)).toMatchObject({
    index: 0,
    range: { start: 2, end: 3 },
  });
  expect(checklistForSample(units, second, rows)).toMatchObject({
    index: 2,
    range: { start: 6, end: 7 },
  });
  expect(checklistForSample(units, omitted, rows)).toBeUndefined();
  expect(rows.map((row) => row.label)).toEqual([
    'UTLN-TEST · 1 of 2',
    'UTLN-OTHER',
    'UTLN-TEST · 2 of 2',
  ]);
});

it('keeps each repeated serial with its own print group and retained file', () => {
  const grouped: BookDeliveryView = {
    ...combined,
    delivery_mode: 'print',
    originals: names.map((name, index) => original([name], 1, String(index + 1))),
  };
  const rows = checklistRows(grouped);
  expect(checklistForSample(units, second, rows)).toMatchObject({
    serial: 'UTLN-TEST',
    index: 2,
    group: 5,
    artifact: { artifact_id: '5'.repeat(32) },
  });
});

it('refuses ambiguous repeated pages and keeps manual access for unique legacy serials', () => {
  for (const counts of [undefined, [1, 1, 1, 1, 1], [1, 2]]) {
    const rows = checklistRows(combined, counts);
    expect(checklistForSample(units, second, rows)).toBeUndefined();
    expect(checklistForSample(units, other, rows)).toMatchObject({ index: 1, range: null });
  }
  const rows = checklistRows(combined, [1, 2, 1, 1, 2]);
  expect(checklistForSample([second], second, rows)).toBeUndefined();
  expect(checklistForSample(units, { ...first, sales_order: 'OTHER' }, rows)).toBeUndefined();
});
