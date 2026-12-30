import { expect, test } from 'vitest';
import { drawingPartCandidates, soleBomDrawing } from './drawingCandidates';

const exact = { filename: 'FAB-002 Drawing.pdf' };
const longer = { filename: 'FAB-0021 Drawing.pdf' };

test('A known part can preview its exact drawing next to a longer part number', () => {
  expect(soleBomDrawing('fab-002', [longer, exact], 2)).toBe(exact);
  expect(soleBomDrawing('FAB-002', [longer], 1)).toBeNull();
  expect(soleBomDrawing('FAB-002', [exact], 2)).toBeNull();
  // An arbitrary filename stem must never redirect a drawing to a different inventory part.
  expect(drawingPartCandidates(exact.filename)).toEqual(['FAB-002 DRAWING']);
});

test('Competing exact stems and plot suffixes need manual review, even on the first page', () => {
  const plot = { filename: 'FAB-002-Page 1-Layout2.pdf' };
  const stem = { filename: 'fab-002.pdf' };
  expect(soleBomDrawing('FAB-002', [plot, longer], 2)).toBe(plot);
  for (const other of [plot, stem, { ...exact }])
    expect(soleBomDrawing('FAB-002', [exact, other], 2)).toBeNull();
  expect(soleBomDrawing('FAB-002', [{ filename: 'FAB-002 Drawing.dwg' }], 1)).toBeNull();
});
