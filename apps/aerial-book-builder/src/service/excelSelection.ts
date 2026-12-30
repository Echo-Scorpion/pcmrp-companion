import type { UiText } from './interfaceLanguage';
import { formatUi } from './interfaceLanguage/issue';
import Big from 'big.js';
import { excelDecimal } from './excelDecimal';
import { knownUnit, summarizeWorkbook } from './excelSummary';
import {
  workbookProblem,
  type ExcelCell,
  type ExcelSheet,
  type ExcelWorkbook,
} from './excelWorkbook';

export type SheetChoice = {
  include?: boolean;
  columns?: readonly number[];
  // Preserve unchecked columns' positions while rearranging the selected ones.
  columnOrder?: readonly number[];
  field?: number;
  search?: string;
  filter?: 'negative' | 'review' | 'branch' | 'all';
  branch?: string;
  // Indices address occurrences, not part numbers. A refresh invalidates the entire selection.
  picked?: ReadonlySet<number>;
};
export type ExcelChoices = Record<string, SheetChoice>;

export function contextSheet(sheet: ExcelSheet) {
  return (
    ['Selection', 'Assembly', 'Review details', 'Scope'].includes(sheet.name) &&
    (sheet.columns[0] === 'Field' || sheet.columns[0] === 'Report') &&
    sheet.columns[1] === 'Value'
  );
}

export function matchingRows(sheet: ExcelSheet, choice: SheetChoice) {
  const term = choice.search?.trim().toLowerCase();
  const field = choice.field ?? -1;
  const match = (value: ExcelCell) =>
    String(value ?? '')
      .toLowerCase()
      .includes(term ?? '');
  const review = sheet.columns.indexOf('Review');
  const amount = sheet.columns.indexOf('Extended');
  const path = sheet.columns.indexOf('Path');
  const branch = choice.branch?.trim();
  const rows: number[] = [];
  sheet.rows.forEach((row, index) => {
    if (choice.filter === 'negative' && !Big(String(row[amount])).lt(0)) return;
    if (choice.filter === 'review' && !row[review]) return;
    if (choice.filter === 'branch') {
      const position = String(row[path]).split(' · ', 1)[0];
      if (!branch || (position !== branch && !position.startsWith(branch + '.'))) return;
    }
    if (term && !(field < 0 ? row.some(match) : match(row[field]))) return;
    rows.push(index);
  });
  return rows;
}

function rowScope(sheet: ExcelSheet, choice: SheetChoice) {
  if (choice.picked) return 'Picked rows only';
  const filters: string[] = [];
  if (choice.filter === 'branch')
    filters.push('Branch ' + choice.branch?.trim() + ' and its children');
  if (choice.filter === 'negative') filters.push('Negative totals');
  if (choice.filter === 'review') filters.push('Needs review');
  const field = sheet.columns[choice.field ?? -1] ?? 'Any column';
  if (choice.search?.trim()) filters.push(field + ' contains “' + choice.search.trim() + '”');
  return filters.join(' · ');
}

function subset(sheet: ExcelSheet, choice: SheetChoice) {
  // The search narrows the picker, not the basket of rows already checked.
  const rows = choice.picked
    ? sheet.rows.filter((_, i) => choice.picked!.has(i))
    : choice.search?.trim() || (choice.filter && choice.filter !== 'all')
      ? matchingRows(sheet, choice).map((i) => sheet.rows[i])
      : sheet.rows;
  const included = choice.columns;
  const result: ExcelSheet = !included
    ? { ...sheet, rows }
    : {
        name: sheet.name,
        columns: included.map((i) => sheet.columns[i]),
        rows: rows.map((row) => included.map((i) => row[i])),
      };
  return { fullRows: rows, result };
}

function usageTotals(tree: ExcelSheet) {
  const groups = new Map<string, { part: string; unit: string; count: number; sum: Big }>();
  const reasons = new Map<string, number>();
  const [partIndex, unitIndex, extended, review] = [
    'Part number',
    'Unit',
    'Extended',
    'Review',
  ].map((name) => tree.columns.indexOf(name));
  let skipped = 0;
  for (const row of tree.rows) {
    const part = String(row[partIndex] ?? '').trim();
    const unit = String(row[unitIndex] ?? '').trim();
    const value = row[extended];
    if (!part || !knownUnit(unit) || row[review] || value == null || value === '') {
      skipped++;
      const reason = String(row[review] || 'Missing part, quantity or stock unit');
      reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
      continue;
    }
    const key = JSON.stringify([part, unit]);
    const group = groups.get(key) ?? { part, unit, count: 0, sum: Big(0) };
    group.sum = group.sum.plus(value);
    group.count++;
    groups.set(key, group);
  }
  const sheet: ExcelSheet = {
    name: 'Part totals',
    columns: ['Part number', 'Unit', 'Occurrences', 'Extended total'],
    rows: Array.from(groups.values(), ({ part, unit, count, sum }) => [
      part,
      unit,
      count,
      excelDecimal(sum.toString()),
    ]),
  };
  return { sheet, skipped, reasons };
}

function countContext(
  sheet: ExcelSheet,
  source: ExcelWorkbook,
  included: ExcelSheet[],
  notes: ExcelCell[][],
): ExcelSheet {
  const first = source.sheets[0];
  const rows = sheet.rows.map((row) => {
    if (['Parts', 'Results'].includes(String(row[0])) && row[1] === first.rows.length)
      return [row[0], included.find((s) => s.name === first.name)?.rows.length ?? 0];
    if (row[0] === 'Included lines') return ['Source lines', row[1]];
    return row;
  });
  return {
    ...sheet,
    rows: [
      ...rows,
      ...notes.map(([key, value]) =>
        sheet.columns.length === 3 ? [key, value, null] : [key, value],
      ),
    ],
  };
}

export function selectWorkbook(
  source: ExcelWorkbook,
  choices: ExcelChoices,
  addTotals = false,
  t: UiText = (key) => key,
) {
  const tables = source.sheets.filter((sheet) => !contextSheet(sheet));
  const sheets: ExcelSheet[] = [];
  const notes: ExcelCell[][] = [];
  let problem: string | null = null;
  let tree: ExcelSheet | undefined;
  let partial = false;
  for (const sheet of tables) {
    const choice: SheetChoice = Object.hasOwn(choices, sheet.name) ? choices[sheet.name] : {};
    if (choice.include === false) {
      partial = true;
      continue;
    }
    // A narrower scope can have a different header or fewer occurrences. Fail
    // closed before stale offsets turn into undefined cells or disappear.
    const inRange = (n: number, length: number) => Number.isSafeInteger(n) && n >= 0 && n < length;
    if (
      (choice.picked && [...choice.picked].some((i) => !inRange(i, sheet.rows.length))) ||
      (choice.field !== undefined &&
        choice.field !== -1 &&
        !inRange(choice.field, sheet.columns.length)) ||
      (choice.columns &&
        (new Set(choice.columns).size !== choice.columns.length ||
          choice.columns.some((i) => !inRange(i, sheet.columns.length))))
    ) {
      problem ??= t(
        'The results or your access changed. Close this preview and check the latest rows.',
      );
      sheets.push({ ...sheet, rows: [] });
      continue;
    }
    const { fullRows, result } = subset(sheet, choice);
    if (!result.rows.length && (sheet.rows.length || tables.length === 1)) {
      if (choice.picked)
        problem ??= formatUi(
          t('Pick at least one row on {sheet}. Changing the source or levels clears picks.'),
          { sheet: sheet.name },
        );
      else if (!sheet.rows.length && sheet.name === 'BOM tree')
        problem ??= t('No component lines to export. Check the date or add a component.');
      else
        problem ??= formatUi(t('Choose at least one row on {sheet} or clear its filters.'), {
          sheet: sheet.name,
        });
    }
    if (!result.columns.length)
      problem ??= formatUi(t('Choose at least one column on {sheet}.'), { sheet: sheet.name });
    if (result.rows.length !== sheet.rows.length) partial = true;
    const scope = rowScope(sheet, choice);
    if (scope) notes.push([sheet.name + ' filter', scope]);
    if (sheet.name === 'BOM tree') tree = { ...sheet, rows: fullRows };
    sheets.push(result);
  }
  if (!sheets.length || !sheets.some((s) => s.rows.length))
    problem ??= t('Choose a sheet with rows to export.');
  const summary = summarizeWorkbook({ name: source.name, sheets: tree ? [] : sheets });
  const totals = tree
    ? usageTotals(tree)
    : {
        skipped: 0,
        reasons: new Map<string, number>(),
        sheet: {
          name: 'Quantity totals',
          columns: ['Sheet', 'Type', 'Quantity', 'Unit', 'Values', 'Total'],
          rows: summary.sheets.flatMap((s) =>
            s.totals.map((total) => [
              s.name,
              total.type,
              total.field,
              total.unit,
              total.count,
              excelDecimal(total.quantity),
            ]),
          ),
        },
      };
  if (partial && tables.length > 1)
    notes.push([
      'Scope',
      'Each sheet is selected separately. Saved balances and report totals keep their original scope.',
    ]);
  if (partial || tree) {
    for (const sheet of sheets) notes.push([sheet.name + ' rows exported', sheet.rows.length]);
  }
  if (tree && totals.skipped)
    notes.push([
      'Check before use',
      totals.skipped +
        ' rows need review. Part totals omit these rows. See Review on the BOM tree.',
    ]);
  if (tree && totals.skipped && !sheets[0].columns.includes('Review'))
    problem ??= t('Keep the Review column to show which rows need attention.');
  if (
    addTotals &&
    tree &&
    ['Part number', 'Unit', 'Extended'].some((name) => !sheets[0].columns.includes(name))
  )
    problem ??= t('Keep Part number, Unit and Extended for part totals, or turn totals off.');
  if (addTotals && !totals.sheet.rows.length)
    problem ??= tree
      ? t('The selected lines have no verified quantities. Check Review or turn totals off.')
      : t(
          'No quantities have a known unit. Include the quantity and unit columns or turn totals off.',
        );
  const context = source.sheets
    .filter(contextSheet)
    .map((sheet) => (notes.length ? countContext(sheet, source, sheets, notes) : sheet));
  if (!context.length && notes.length)
    context.push({ name: 'Selection', columns: ['Field', 'Value'], rows: notes });
  const data: ExcelWorkbook = {
    name: source.name,
    sheets: [...sheets, ...context, ...(addTotals ? [totals.sheet] : [])],
  };
  problem ??= workbookProblem(data, t);
  return { data, problem, summary, tables, sheets, context, partial, ...totals };
}
