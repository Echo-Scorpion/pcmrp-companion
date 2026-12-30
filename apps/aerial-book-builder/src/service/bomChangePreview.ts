import { lineQuantity } from './engineeringBomLines';
import type { BomLine, BomLineInput } from './engineeringBomClient';

export interface ImportRow {
  row: number;
  part: string;
  qty: number;
  item: string;
  reference: string;
  from: string | null;
  to: string | null;
  unit: string;
  category: string;
}

export function parseTable(text: string): string[][] {
  const clean = text.replace(/^\uFEFF/, '');
  const separator = clean.split(/\r?\n/, 1)[0].includes('\t') ? '\t' : ',';
  const rows: string[][] = [];
  let row: string[] = [],
    cell = '',
    quoted = false,
    closed = false;
  function finish() {
    row.push(cell);
    cell = '';
    closed = false;
  }
  function endRow() {
    finish();
    if (row.some((value) => value.trim())) rows.push(row);
    row = [];
  }
  for (let i = 0; i < clean.length; i++) {
    const c = clean[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (clean[i + 1] === '"') {
        cell += '"';
        i++;
      } else {
        quoted = false;
        closed = true;
      }
    } else if (c === separator) finish();
    else if (c === '\r' || c === '\n') {
      endRow();
      if (c === '\r' && clean[i + 1] === '\n') i++;
    } else if (c === '"' && cell === '' && !closed) quoted = true;
    else if (closed || c === '"')
      throw new Error('A spreadsheet cell has an unexpected quotation mark.');
    else cell += c;
  }
  if (quoted) throw new Error('A quoted spreadsheet cell is incomplete.');
  endRow();
  return rows;
}

const aliases = new Map(
  Object.entries({
    part: 'part',
    partnumber: 'part',
    partno: 'part',
    component: 'part',
    qty: 'qty',
    quantity: 'qty',
    qtyper: 'qty',
    item: 'item',
    itemnumber: 'item',
    itemno: 'item',
    ref: 'reference',
    reference: 'reference',
    refdesmemo: 'reference',
    referencedesignator: 'reference',
    effectivefrom: 'from',
    startdate: 'from',
    effectiveto: 'to',
    enddate: 'to',
    unit: 'unit',
    uom: 'unit',
    category: 'category',
    parttype: 'category',
    partcategory: 'category',
  }),
);
function dateCell(value: string, row: number) {
  if (!value) return null;
  const date = new Date(value + 'T00:00:00Z');
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    Number.isNaN(date.valueOf()) ||
    date.toISOString().slice(0, 10) !== value
  ) {
    throw new Error('Use YYYY-MM-DD for dates on row ' + row + '.');
  }
  return value;
}
export function importRows(cells: string[][]): ImportRow[] {
  if (cells.length < 2) throw new Error('Include column headers and at least one component.');
  const columns = cells[0].map((c) =>
    aliases.get(
      c
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]/g, ''),
    ),
  );
  if (!columns.includes('part') || !columns.includes('qty'))
    throw new Error('Include Part Number and Quantity columns.');
  const known = columns.filter(Boolean);
  if (new Set(known).size !== known.length)
    throw new Error('Each recognized column must appear once.');
  return cells.slice(1).map((values, index) => {
    const row = index + 2;
    if (values.slice(columns.length).some((value) => value.trim())) {
      throw new Error(
        'Row ' +
          row +
          ' has more cells than the header. Check the column separators and quote any value containing a comma.',
      );
    }
    const get = (key: string) => values[columns.indexOf(key)] ?? '';
    const part = get('part').trim().toUpperCase();
    const qty = lineQuantity(get('qty'));
    if (!part || qty === null)
      throw new Error('Check the part number and quantity on row ' + row + '.');
    const from = dateCell(get('from').trim(), row),
      to = dateCell(get('to').trim(), row);
    if (from && to && from > to)
      throw new Error('The end date precedes the start date on row ' + row + '.');
    return {
      row,
      part,
      qty,
      item: get('item').trim(),
      reference: get('reference'),
      from,
      to,
      unit: get('unit').trim(),
      category: get('category').trim(),
    };
  });
}

export interface ComponentFacts {
  description: string;
  unit: string;
  category: string;
}
export interface PreviewRow {
  row: ImportRow;
  facts?: ComponentFacts;
  warnings: string[];
  error?: string;
}
export function previewImport(
  rows: ImportRow[],
  parts: Map<string, ComponentFacts>,
  parent: string,
): PreviewRow[] {
  const seen = new Set<string>();
  return rows.map((row) => {
    const facts = parts.get(row.part),
      warnings: string[] = [];
    const error = !facts
      ? 'Unknown part number'
      : row.part === parent
        ? 'Parent cannot contain itself'
        : undefined;
    if (seen.has(row.part)) warnings.push('Repeated component — separate occurrence');
    seen.add(row.part);
    if (row.unit && row.unit.toUpperCase() !== facts?.unit.toUpperCase())
      warnings.push('Unit differs from Inventory (' + (facts?.unit || 'unspecified') + ')');
    if (row.category && row.category.toUpperCase() !== facts?.category.toUpperCase())
      warnings.push('Category differs from Inventory (' + (facts?.category || 'unspecified') + ')');
    return { row, facts, warnings, error };
  });
}

export function importedLines(preview: PreviewRow[]): BomLineInput[] {
  if (preview.some((r) => r.error))
    throw new Error('Resolve all unknown or invalid parts before staging.');
  return preview.map(({ row }) => ({
    line_id: crypto.randomUUID(),
    part_number: row.part,
    quantity: row.qty,
    item_number: row.item,
    reference: row.reference,
    effective_from: row.from,
    effective_to: row.to,
  }));
}

export function plainLine(line: BomLineInput): BomLineInput {
  return {
    line_id: line.line_id,
    part_number: line.part_number,
    item_number: line.item_number,
    quantity: line.quantity,
    reference: line.reference,
    effective_from: line.effective_from,
    effective_to: line.effective_to,
  };
}

export function replaceOccurrences(
  lines: BomLine[],
  quantities: ReadonlyMap<string, number>,
  oldPart: string,
  newPart: string,
): BomLineInput[] {
  const found = new Set<string>();
  const result = lines.map((line) => {
    const value = plainLine(line);
    const quantity = quantities.get(line.line_id);
    if (quantity === undefined) return value;
    if (line.part_number !== oldPart || found.has(line.line_id))
      throw new Error('An occurrence changed. Refresh the replacement preview.');
    found.add(line.line_id);
    return { ...value, part_number: newPart, quantity };
  });
  if (!quantities.size || found.size !== quantities.size)
    throw new Error('An occurrence disappeared. Refresh the replacement preview.');
  return result;
}
