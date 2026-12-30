import { UiFailure, issueText } from '../interfaceLanguage/issue';
import type { UiKey, UiText } from '../interfaceLanguage';
import { parseTable } from '../bomChangePreview';
import { draftFor, draftProblem, type Draft } from '../controlledBatch/draft';
import type { Row } from '../controlledBatch/queue';
import { prepareIntake } from '../controlledClient';
import { unsafeDocumentText } from '../controlledModel';
import type { ProcedureContent } from '../generated/types.gen';
import { contentIssue, newProcedure, newStep } from '../procedureWork';
import { wordMime, type ManualReference } from './manual';

export const groupSize = 8;
export const columns = [
  'File',
  'Procedure ID',
  'Revision',
  'Title',
  'Station',
  'Language',
  'Folder',
  'Tags',
  'Review date',
  'Revision note',
  'Instruction',
  'Expected result',
] as const;
export const manualTemplate = columns.join(',') + '\r\n';
export type Plan = { file: File; draft: Draft; content: ProcedureContent };
export type ApprovedEntry = {
  source: ManualReference;
  content: ProcedureContent;
  existing: boolean;
};

function filename(name: string) {
  if (
    !/^[^\\/:*?"<>|\p{C}]{1,240}\.(?:pdf|docx)$/iu.test(name) ||
    name.trim() !== name ||
    unsafeDocumentText(name) ||
    /^[=+@-]/.test(name)
  )
    throw new UiFailure('Use a plain PDF or DOCX file name without a folder, link or formula.');
  return name.normalize('NFC').toLowerCase();
}

// Only these fixed messages from the Documents validator apply to an imported manual.
// Any other diagnostic, file name or original text must stay literal.
const manualDraftLabels = [
  'Enter a document number of up to 40 letters, numbers, dashes, underscores or periods.',
  'Enter a revision label of up to 20 letters, numbers, dashes, underscores or periods.',
  'Enter a title of up to 120 characters.',
  'Use one folder name of up to 60 characters. Leave out commas, paths, links and credentials.',
  'Use up to 12 tags of 36 characters each. Leave out paths, links and credentials.',
  'List each tag only once.',
  'Enter a valid review date.',
  'Use plain text without paths, links or credentials.',
  'Give a reason for approval in up to 1,000 characters.',
] as const satisfies readonly UiKey[];

export function singlePlan(file: File, cells: string[], t: UiText = (key) => key): Plan {
  if (cells.length !== columns.length || filename(cells[0]) !== filename(file.name))
    throw new UiFailure('Check the file name and number of columns.');
  if (!file.size || file.size > 8 * 1024 * 1024)
    throw new UiFailure('Choose a nonempty original up to 8 MiB.');
  const values = cells.map((cell) => cell.replace(/\r\n?/g, '\n').trim());
  if (
    values.some(
      (value) =>
        /^[=+@＝＋＠]|^-(?!\d)/.test(value) || /[\p{C}\p{Z}]/u.test(value.replace(/[ \n]/g, '')),
    )
  )
    throw new UiFailure('Use visible text and plain values without spreadsheet formulas.');
  const [
    ,
    id,
    label,
    title,
    station,
    language,
    folder,
    tags,
    reviewOn,
    reason,
    instruction,
    expected,
  ] = values;
  if (reviewOn && reviewOn < '1900-01-01')
    throw new UiFailure('Enter a review date from 1900 onward.');
  const code = id.toUpperCase();
  const draft: Draft = {
    ...draftFor(file.name),
    kind: 'sop',
    source: 'Other',
    code,
    label: label.toUpperCase(),
    title,
    folder,
    tags,
    reviewOn,
    reason,
  };
  const content: ProcedureContent = {
    ...newProcedure({}),
    procedure_id: code,
    title,
    language,
    station,
    folder: folder || null,
    tags: tags
      .split(',')
      .map((tag) => tag.trim())
      .filter(Boolean),
    review_on: reviewOn || null,
    revision_note: reason,
    steps: [{ ...newStep(), title, instruction, expected }],
  };
  const documentIssue = draftProblem(draft, false);
  if (documentIssue) {
    const label = manualDraftLabels.find((key) => key === documentIssue);
    if (label) throw new UiFailure(label);
    throw Error(documentIssue);
  }
  const issue = contentIssue(content, t);
  if (issue) throw Error(issue.message);
  return { file, draft, content };
}

export function manualRows(text: string, files: File[], t: UiText = (key) => key) {
  const [head, ...rows] = parseTable(text);
  if (
    !head ||
    head.length !== columns.length ||
    !columns.every((heading, i) => head[i].trim().toLowerCase() === heading.toLowerCase())
  )
    throw new UiFailure('Use the headings and order in the manual template.');
  if (!rows.length || rows.length > 500 || rows.length !== files.length)
    throw new UiFailure('Match one selected file to each row. Choose up to 500 manuals.');
  const remaining = new Map(files.map((file) => [filename(file.name), file]));
  if (remaining.size !== files.length) throw new UiFailure('Choose each file name only once.');
  const ids = new Set<string>();
  return rows.map((cells, i) => {
    try {
      const key = filename(cells[0]);
      const file = remaining.get(key);
      if (!file) throw new UiFailure('This file is missing or already matched to another row.');
      const entry = singlePlan(file, cells, t);
      if (ids.has(entry.draft.code))
        throw new UiFailure('Use a distinct procedure ID for each manual.');
      remaining.delete(key);
      ids.add(entry.draft.code);
      return entry;
    } catch (error) {
      throw Error(
        t('Row') +
          ' ' +
          (i + 2) +
          ' · ' +
          (error instanceof Error ? issueText(error, t) : t('Check the values.')),
      );
    }
  });
}

export async function manifest(sheet: File, files: File[], signal: AbortSignal, t?: UiText) {
  signal.throwIfAborted();
  if (!/\.(csv|tsv)$/i.test(sheet.name) || !sheet.size || sheet.size > 2 * 1024 * 1024)
    throw new UiFailure('Choose a UTF-8 CSV or TSV up to 2 MiB.');
  const bytes = await sheet.arrayBuffer();
  signal.throwIfAborted();
  let text: string;
  try {
    text = new TextDecoder('utf8', { fatal: true }).decode(bytes);
  } catch {
    throw new UiFailure('Save the sheet as UTF-8 CSV and try again.');
  }
  return manualRows(text, files, t);
}

export async function prepareGroup(
  plans: Plan[],
  offset: number,
  signal: AbortSignal,
  t: UiText = (key) => key,
) {
  const rows: Row[] = [];
  for (const { file, draft } of plans.slice(offset, offset + groupSize)) {
    signal.throwIfAborted();
    const row: Row = { id: draft.code, name: file.name, selected: false, draft };
    try {
      const intake = await prepareIntake(file);
      if (intake.file.media_type === (/\.pdf$/i.test(file.name) ? 'application/pdf' : wordMime)) {
        row.intake = intake;
        row.selected = true;
      }
    } catch {
      // Never stage partial bytes or include a local path from a platform file error.
    }
    signal.throwIfAborted();
    if (!row.intake)
      row.invalid = issueText(
        new UiFailure('Choose the original PDF or DOCX matching {code}.', { code: draft.code }),
        t,
      );
    rows.push(row);
  }
  if (rows[0]?.invalid && rows.every((row) => row.invalid)) throw Error(rows[0].invalid);
  return rows;
}

// A retry may find the exact original already approved in Documents. Never
// replace an earlier publication, resolve a later revision, or assume a match from the name.
export function approvedGroup(plans: Plan[], rows: Row[]): ApprovedEntry[] {
  const result: ApprovedEntry[] = [];
  for (const { draft, content } of plans) {
    const row = rows.find((row) => row.id === draft.code);
    if (
      !row ||
      row.invalid ||
      row.pending ||
      row.selected ||
      !row.intake ||
      (row.receipt && !row.verified)
    )
      continue;
    const saved = row.verified;
    const found = row.history?.matching;
    const p = saved?.publication ?? found?.publication;
    const file = saved?.definition.file ?? found?.card?.file;
    if (
      !p ||
      !file ||
      p.code !== draft.code ||
      p.kind !== 'sop' ||
      p.status !== 'current' ||
      p.withdrawn ||
      p.revision !== p.latest_revision ||
      p.label !== draft.label ||
      p.title !== draft.title ||
      file.sha256 !== row.intake.file.sha256 ||
      file.byte_length !== row.intake.file.byte_length ||
      file.media_type !== row.intake.file.media_type
    )
      continue;
    result.push({
      content,
      existing: !saved,
      source: { code: p.code, revision: p.revision, page: 1, sha256: file.sha256, manual: true },
    });
  }
  return result;
}
