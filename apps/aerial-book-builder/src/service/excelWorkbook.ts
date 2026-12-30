import type { UiText } from './interfaceLanguage';
import { UiFailure, issueText } from './interfaceLanguage/issue';
import { sidecarCall } from '../hooks/useSidecar';

// Identifiers are always strings, even if they contain only digits. null is an intentional blank.
export type ExcelCell = string | number | null;
export type ExcelSheet = {
  name: string;
  columns: readonly string[];
  rows: readonly (readonly ExcelCell[])[];
};
export type ExcelWorkbook = { name: string; sheets: readonly ExcelSheet[] };
export type ExcelLoader = (
  signal: AbortSignal,
  progress: (done: number, total: number) => void,
) => ExcelWorkbook | Promise<ExcelWorkbook>;
export type ExcelScope = { label: string; load: ExcelLoader; hint?: string };

export class ExcelExportProblem extends Error {
  readonly localized?: UiFailure;
  constructor(problem?: string | UiFailure, options?: ErrorOptions) {
    super(problem instanceof UiFailure ? problem.message : problem, options);
    if (problem instanceof UiFailure) this.localized = problem;
  }
}

const utf8 = new TextEncoder();
const bytes = (text: string) =>
  /[^\p{ASCII}]/u.test(text) ? utf8.encode(text).length : text.length;

// Keep the preview in step with ExcelBook::parse in src-tauri/src/excel.rs.
// Check the final selection, headers and extra sheets included. Never slice a table to fit.
export function workbookProblem(workbook: ExcelWorkbook, t?: UiText): string | null {
  const issue = workbookIssue(workbook);
  return issue ? (t ? issueText(issue, t) : issue.message) : null;
}

function workbookIssue({ name, sheets }: ExcelWorkbook): UiFailure | null {
  if (!name.trim() || bytes(name) > 320)
    return new UiFailure('Check the workbook name before saving.');
  if (!sheets.length || sheets.length > 8)
    return new UiFailure(
      'Choose between 1 and 8 sheets. Save the other sheets in another workbook.',
    );
  const names = new Set<string>();
  let count = 0;
  let textBytes = 0;
  for (const sheet of sheets) {
    if (!sheet || typeof sheet.name !== 'string')
      return new UiFailure('Each sheet needs a different, valid Excel name.');
    const key = sheet.name.toLowerCase();
    // Case folding can expand a Unicode letter. The writer limits the original
    // UTF-16 name and reserves the folded form only for duplicate detection.
    if (!key.trim() || sheet.name.length > 31 || /^'|'$|[:\\/?*[\]]/.test(key) || names.has(key))
      return new UiFailure('Each sheet needs a different, valid Excel name.');
    names.add(key);
    if (!sheet.columns.length || sheet.columns.length > 64)
      return new UiFailure('Choose between 1 and 64 columns for {sheet}.', { sheet: sheet.name });
    // Array.some skips holes. A missing header would serialize as null.
    for (const label of sheet.columns) {
      if (typeof label !== 'string' || !label.trim() || bytes(label) > 256)
        return new UiFailure('Check the column labels on {sheet}.', { sheet: sheet.name });
    }
    if (sheet.rows.length > 100_000)
      return new UiFailure('{sheet} exceeds 100,000 rows. Choose fewer rows.', {
        sheet: sheet.name,
      });
    count += sheet.columns.length * (1 + sheet.rows.length);
    if (count > 1_000_000)
      return new UiFailure('Over 1,000,000 cells. Choose fewer rows, columns or sheets.');
    const incomplete = () =>
      new UiFailure('Some values in {sheet} are incomplete. Refresh the table and try again.', {
        sheet: sheet.name,
      });
    for (const [index, row] of sheet.rows.entries()) {
      if (!Array.isArray(row) || row.length !== sheet.columns.length) return incomplete();
      // Iteration also checks sparse arrays, which JSON would turn into blanks.
      for (const cell of row) {
        if (typeof cell === 'string') {
          if (cell.length > 32_767)
            return new UiFailure(
              '{sheet}, row {row} has a cell over 32,767 characters. Omit that row or column.',
              { sheet: sheet.name, row: index + 2 },
            );
          textBytes += bytes(cell);
          if (textBytes > 24 * 1024 * 1024)
            return new UiFailure(
              'Over 24 MiB of text. Choose fewer rows or leave out long text columns.',
            );
        } else if (cell !== null && !Number.isFinite(cell)) return incomplete();
      }
    }
  }
  return null;
}

export async function saveExcel({ name, sheets }: ExcelWorkbook): Promise<boolean> {
  const problem = workbookIssue({ name, sheets });
  if (problem) throw new ExcelExportProblem(problem);
  const result = await sidecarCall<{ saved: boolean }>('service.export-excel', { name, sheets });
  if (typeof result?.saved !== 'boolean') throw new UiFailure('Unconfirmed Excel export');
  return result.saved;
}
