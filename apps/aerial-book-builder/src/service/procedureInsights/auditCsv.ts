import { UiFailure } from '../interfaceLanguage/issue';
import { ExcelExportProblem, type ExcelWorkbook, type ExcelCell } from '../excelWorkbook';

// Match Excel's import defaults. Quoting cells alone doesn't stop formula
// evaluation. Preserve Unicode, whitespace, embedded quotes and line breaks.
const unsafe = /^(?:[\p{Z}\p{Cf}\p{Cc}]*[=+\-@＝＋－＠]|[\p{Z}\p{Cf}]*[\t\r\n])/u;
export function csvCell(value: ExcelCell) {
  const data = value === null ? '' : String(value);
  const quoted = data.replaceAll('"', '""');
  return '"' + (typeof value === 'string' && unsafe.test(value) ? "'" : '') + quoted + '"';
}

export function auditCsv(book: ExcelWorkbook) {
  const sheets = book.sheets.filter((sheet) =>
    ['Activity', 'Scheduled checks'].includes(sheet.name),
  );
  if (!sheets.length) throw new ExcelExportProblem(new UiFailure('No matching audit entries.'));
  const columns = [...new Set(sheets.flatMap((sheet) => sheet.columns))];
  const lines = [['Source', ...columns].map(csvCell).join(',')];
  let bytes = 0;
  const encoder = new TextEncoder();
  for (const sheet of sheets) {
    const positions = columns.map((name) => sheet.columns.indexOf(name));
    for (const row of sheet.rows) {
      const line = [sheet.name, ...positions.map((index) => (index < 0 ? null : row[index]))]
        .map(csvCell)
        .join(',');
      bytes += encoder.encode(line).byteLength + 2;
      if (bytes > 64 * 1024 * 1024)
        throw new ExcelExportProblem(
          new UiFailure('Choose a shorter date range for the CSV file.'),
        );
      lines.push(line);
    }
  }
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}
