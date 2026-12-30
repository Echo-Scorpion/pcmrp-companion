import { validIndividualPart } from './individualIdentity';

export function drawingPartCandidates(filename: string) {
  if (!/\.pdf$/i.test(filename)) return [];
  const stem = filename.slice(0, -4).trim().toUpperCase();
  // The library indexes the exact stem first, then known AutoCAD batch-plot suffixes
  // (book_builder.drawing_manager.extract_part_number). Never infer a number from a prefix.
  const base = stem
    .replace(/(?:\s*-\s*(?:LAYOUT\d*|PAGE\s+\d+|DRAWING|INSTRUCTIONS[-\s]*LAYOUT\d*))+$/, '')
    .trim();
  return [...new Set([stem, base])].filter(validIndividualPart);
}

// A candidate supports preview only. Approval still requires the separately verified original.
// "123 Drawing.pdf" is a shop convention for a known BOM part, not an inventory lookup rule.
export function soleBomDrawing<T extends { filename: string }>(
  part: string,
  items: readonly T[],
  total: number,
): T | null {
  const number = part.toUpperCase();
  if (!validIndividualPart(number) || total !== items.length) return null;
  const matches = items.filter(
    ({ filename }) =>
      drawingPartCandidates(filename).includes(number) ||
      filename.toUpperCase() === number + ' DRAWING.PDF',
  );
  return matches.length === 1 ? matches[0] : null;
}
