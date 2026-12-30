import { UiFailure } from './interfaceLanguage/issue';
import type { ProcedureContent, ProcedureTranslation, SopTextMark } from './generated/types.gen';
import type { ExcelWorkbook } from './excelWorkbook';
import { alignTranslation, stepCaptions, translatedDetailsError } from './sopAuthor';

const columns = ['Step', 'Field', 'Original', 'Translation'];
const reference = ['Procedure', 'Source language', 'Target language', 'Source check'];
type Sheet = { name: string; rows: string[][] };
type Formatting = { source?: SopTextMark[]; marks?: SopTextMark[] };
type ApplyText = (value: string, marks?: SopTextMark[]) => void;

// Only the displayed text can be replaced. The check type, limits, stored options,
// proof policy and approved links stay with the source step.
export function cells(
  content: ProcedureContent,
  local: ProcedureTranslation,
  includeOptionalWarning = false,
) {
  const translated = {
    ...local,
    steps: content.steps.map((step, index) => alignTranslation(local.steps[index] ?? {}, step)),
  };
  const rows: {
    step: string;
    field: string;
    original: string;
    value: string;
    limit: number;
    apply: ApplyText;
    formatting?: Formatting;
  }[] = [];
  function add(
    step: string,
    field: string,
    original: string,
    value: string,
    apply: ApplyText,
    limit = 96,
    formatting?: Formatting,
  ) {
    rows.push({
      step,
      field,
      original,
      value,
      limit,
      formatting,
      apply(next, marks = next === value ? formatting?.marks : undefined) {
        // A workbook or an accepted suggestion only supplies words.
        apply(next, marks?.length ? marks : undefined);
      },
    });
  }
  add('Procedure', 'Title', content.title, local.title, (value) => {
    translated.title = value;
  });
  content.steps.forEach((source, n) => {
    const step = 'Step ' + (n + 1);
    const text = translated.steps[n];
    add(step, 'Title', source.title, text.title, (v) => {
      text.title = v;
    });
    if (source.warning || includeOptionalWarning)
      add(
        step,
        'Warning',
        source.warning ?? '',
        text.warning ?? '',
        (v) => {
          text.warning = v || null;
        },
        1200,
      );
    add(
      step,
      'Instruction',
      source.instruction,
      text.instruction,
      (v, marks) => {
        text.instruction = v;
        text.instruction_marks = marks;
      },
      1200,
      { source: source.instruction_marks, marks: text.instruction_marks },
    );
    add(
      step,
      'Expected result',
      source.expected,
      text.expected,
      (v, marks) => {
        text.expected = v;
        text.expected_marks = marks;
      },
      1200,
      { source: source.expected_marks, marks: text.expected_marks },
    );
    source.fields?.forEach((entry, i) => {
      const field = { ...text.fields![i] };
      text.fields![i] = field;
      add(step, 'Heading ' + (i + 1), entry.label, field.label, (v) => {
        field.label = v;
      });
      add(
        step,
        'Detail ' + (i + 1),
        entry.text,
        field.text,
        (v, marks) => {
          field.text = v;
          field.marks = marks;
        },
        1200,
        { source: entry.marks, marks: field.marks },
      );
    });
    stepCaptions(source).forEach((caption, i) =>
      add(step, 'Media ' + (i + 1), caption, text.captions![i], (v) => {
        text.captions![i] = v;
      }),
    );
    source.check?.options?.forEach((choice, i) =>
      add(step, 'Choice ' + (i + 1), choice, text.choices![i], (v) => {
        text.choices![i] = v;
      }),
    );
  });
  return { rows, translated };
}

async function identity(content: ProcedureContent, language: string) {
  const source = JSON.stringify([
    content.procedure_id,
    content.title,
    content.language,
    content.steps,
  ]);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(source));
  return [
    content.procedure_id,
    content.language,
    language,
    Array.from(new Uint8Array(digest), (n) => n.toString(16).padStart(2, '0')).join(''),
  ];
}

export async function translationBook(
  content: ProcedureContent,
  local: ProcedureTranslation,
): Promise<ExcelWorkbook> {
  const { rows } = cells(content, local);
  return {
    name: 'Translate - ' + content.procedure_id + ' - ' + local.language,
    sheets: [
      {
        name: 'Translate',
        columns,
        rows: rows.map((row) => [row.step, row.field, row.original, row.value || null]),
      },
      { name: 'Reference', columns: reference, rows: [await identity(content, local.language)] },
    ],
  };
}

function same(a: string[] | undefined, b: string[]) {
  return !!a && a.length === b.length && b.every((value, i) => value === a[i]);
}

export async function readTranslation(
  content: ProcedureContent,
  local: ProcedureTranslation,
  sheets: Sheet[],
) {
  const info = sheets.find((sheet) => sheet.name === 'Reference')?.rows;
  if (!info || !same(info[0], reference) || !same(info[1], await identity(content, local.language)))
    throw new UiFailure(
      'This file is for another source or language. Export a new workbook and copy the translations into it.',
    );
  const { rows, translated } = cells(content, local);
  const words = sheets.find((sheet) => sheet.name === 'Translate')?.rows;
  if (!words || !same(words[0], columns) || words.length !== rows.length + 1)
    throw new UiFailure('Keep the original headings and all rows on the Translate sheet.');
  for (const [index, cell] of rows.entries()) {
    const row = words[index + 1];
    if (!same(row.slice(0, 3), [cell.step, cell.field, cell.original]) || row.length > 4)
      throw new UiFailure('Only edit the Translation column. Check row {row}.', { row: index + 2 });
    const value = row[3]?.trim();
    if (
      !value ||
      Array.from(value).length > cell.limit ||
      /\p{Cc}/u.test(value.replace(/[\r\n\t]/g, ''))
    )
      throw new UiFailure('{step} · {field} · enter 1 to {limit} characters on row {row}.', {
        step: cell.step,
        field: cell.field,
        limit: cell.limit,
        row: index + 2,
      });
    cell.apply(value);
  }
  for (const [n, step] of content.steps.entries()) {
    const problem = translatedDetailsError(step, translated.steps[n]);
    if (problem) throw new UiFailure(`Step {step} · ${problem}` as const, { step: n + 1 });
  }
  return translated;
}

export async function openTranslation(
  file: File,
  content: ProcedureContent,
  local: ProcedureTranslation,
) {
  if (file.size > 2_000_000 || !file.name.toLowerCase().endsWith('.xlsx'))
    throw new UiFailure('Choose the translated Excel workbook (.xlsx) up to 2 MB.');
  const { default: readWorkbook } = await import('read-excel-file/universal-single-thread');
  const sheets = await readWorkbook(file, { trim: false }).catch(() => {
    throw new UiFailure('Could not read the workbook. Save a new .xlsx copy and try again.');
  });
  return readTranslation(
    content,
    local,
    sheets.map((sheet) => ({
      name: sheet.sheet,
      rows: sheet.data.map((row) => row.map((value) => String(value ?? ''))),
    })),
  );
}
