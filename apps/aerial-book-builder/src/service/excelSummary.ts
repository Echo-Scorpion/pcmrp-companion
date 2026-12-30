import Big from 'big.js';
import type { ExcelCell, ExcelWorkbook } from './excelWorkbook';

type Group = { type: string; unit: string; count: number };
type Quantity = Group & { field: string; quantity: string };
type SummarySheet = { name: string; rows: number; groups: Group[]; totals: Quantity[] };
export type WorkbookSummary = {
  selection: readonly (readonly ExcelCell[])[];
  sheets: SummarySheet[];
};

// Only quantities with a known, matching unit can be added. A pack is not a stock unit.
const stockFields = new Set([
  'usage',
  'usage per parent',
  'qty',
  'quantity',
  'required qty',
  'quantity required',
  'on hand',
  'stores',
  'paint',
  'on order',
  'to make',
  'plan avail',
  'system demand',
  'open po supply',
  'supply applied',
  'order demand',
  'shelf demand',
  'eligible on hand',
  'short to minimum',
  'replenish',
  'make qty',
  'rounded stock qty',
]);
const buyingFields = new Set(['buy qty']);

// Purchasing uses similar labels for different physical quantities. Match the
// sheet and its actual unit column, even if the other unit is still visible.
const balances = ['usable', 'returned', 'open', 'cancelled'];
const stockQuantities: Record<string, readonly string[]> = {
  Lines: ['stock qty', 'inspection', ...balances],
  Receivers: ['received qty', 'still in inspection', 'slip qty', 'count minus slip'],
  'PO balances': ['ordered', 'in inspection', ...balances],
  'Purchase activity': ['open in stock units'],
  'Delivery evidence': ['stock quantity'],
};
const orderQuantities: Record<string, readonly string[]> = {
  Lines: ['order units'],
  'Purchase activity': ['ordered', 'received', 'rejected in order units'],
  'PO lines': ['ordered', 'received'],
};
const clean = (value: ExcelCell | undefined) => (typeof value === 'string' ? value.trim() : '');
export const knownUnit = (unit: string) =>
  !!unit.trim() && !/^(unknown|n\/a|—|-)$/i.test(unit.trim());
const numeric = (value: ExcelCell | undefined) => {
  if (typeof value === 'number' && Number.isFinite(value)) return Big(value);
  // Long or very small quantities deliberately travel as literal decimal text.
  // Keep the exponent exact without expanding an unbounded number of zeros.
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(text)) return null;
  const amount = Big(text.replace(/^\+/, ''));
  return Math.abs(amount.e) <= 32767 ? amount : null;
};

export function summarizeWorkbook(book: ExcelWorkbook): WorkbookSummary {
  const summary: WorkbookSummary = { selection: [], sheets: [] };
  for (const { name, columns, rows } of book.sheets) {
    if (name === 'Selection' && columns[0] === 'Field' && columns[1] === 'Value') {
      summary.selection = rows;
      continue;
    }
    const fields = columns.map((field) => field.trim().toLowerCase());
    const index = (...names: string[]) =>
      names.map((label) => fields.indexOf(label)).find((i) => i >= 0) ?? -1;
    const typeIndex =
      name === 'Movements' ? index('event') : index('part type', 'part category', 'type');
    const stock =
      name === 'Lines'
        ? index('stock unit')
        : index('stock unit', 'unit', 'uom', 'unit of measure');
    const purchase = index('purchase unit');
    const order = index(name === 'Lines' ? 'unit' : 'order unit');
    const quantities = fields.flatMap((field, i) => {
      if (name === 'Movements' && typeIndex < 0) return [];
      const unit =
        Object.hasOwn(stockQuantities, name) && stockQuantities[name].includes(field)
          ? index('stock unit')
          : Object.hasOwn(orderQuantities, name) && orderQuantities[name].includes(field)
            ? order
            : stockFields.has(field)
              ? stock
              : buyingFields.has(field)
                ? purchase
                : -1;
      return unit < 0 ? [] : [{ i, unit }];
    });
    const displayUnit = stock >= 0 ? stock : order >= 0 ? order : purchase;
    const groups = new Map<string, Group>();
    const totals = new Map<
      string,
      { type: string; unit: string; field: string; count: number; amount: Big }
    >();
    if (typeIndex >= 0 || stock >= 0 || quantities.length) {
      for (const row of rows) {
        const type = typeIndex < 0 ? 'All parts' : clean(row[typeIndex]) || 'Unclassified';
        const unit = displayUnit < 0 ? '' : clean(row[displayUnit]) || 'Unknown';
        const groupKey = JSON.stringify([type, unit]);
        const group = groups.get(groupKey) ?? { type, unit, count: 0 };
        group.count += 1;
        groups.set(groupKey, group);
        for (const quantity of quantities) {
          const uom = clean(row[quantity.unit]);
          if (!knownUnit(uom)) continue;
          const amount = numeric(row[quantity.i]);
          if (!amount) continue;
          const field = columns[quantity.i];
          const key = JSON.stringify([type, uom, field]);
          const entry = totals.get(key) ?? { type, unit: uom, field, count: 0, amount: Big(0) };
          entry.amount = entry.amount.plus(amount);
          entry.count += 1;
          totals.set(key, entry);
        }
      }
    }
    const byTypeThenUnit = (a: Group, b: Group) =>
      a.type.localeCompare(b.type) || a.unit.localeCompare(b.unit);
    summary.sheets.push({
      name,
      rows: rows.length,
      groups: [...groups.values()].sort(byTypeThenUnit),
      totals: [...totals.values()]
        .map(({ amount, ...info }) => ({
          ...info,
          quantity: Math.abs(amount.e) > 308 ? amount.toString() : amount.toFixed(),
        }))
        .sort(byTypeThenUnit),
    });
  }
  return summary;
}

const equal = (a: readonly ExcelCell[], b: readonly ExcelCell[]) =>
  a.length === b.length && a.every((cell, i) => cell === b[i]);
export function unchangedWorkbook(before: ExcelWorkbook, after: ExcelWorkbook) {
  return (
    before.name === after.name &&
    before.sheets.length === after.sheets.length &&
    before.sheets.every((sheet, i) => {
      const next = after.sheets[i];
      return (
        sheet.name === next.name &&
        equal(sheet.columns, next.columns) &&
        sheet.rows.length === next.rows.length &&
        sheet.rows.every((row, j) => equal(row, next.rows[j]))
      );
    })
  );
}
