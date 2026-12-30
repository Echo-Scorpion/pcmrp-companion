import { publicationType } from './documentFiling/filing';
import { sameControlledRecord, verifyOutput, type ControlledClient } from './controlledClient';
import { ExcelExportProblem, type ExcelWorkbook, type ExcelCell } from './excelWorkbook';
import {
  choices,
  fieldKinds,
  reference,
  scopeKeys,
  scopeLabels,
  workflow,
} from './controlledModel';
import {
  statusNames,
  type LibraryDetail,
  type LibraryItem,
  type LibraryQuery,
  type LibrarySummary,
} from './controlledLibrary';
import type { ControlledActor, ControlledScope } from './generated/types.gen';

type Progress = (done: number, total: number) => void;
const workColumns = scopeKeys.map((key) => scopeLabels[key]);
const workValues = (scope: ControlledScope) => scopeKeys.map((key) => scope[key] ?? null);
const by = (actor?: ControlledActor | null) => actor?.name || actor?.sid || null;
const changed = 'The results changed. Refresh and review the records before saving.';

// The native Excel writer caps UTF-8 cell text independently of row count.
// Stop on the first over-budget page, before asking for the next one.
function textBudget() {
  const encoder = new TextEncoder();
  let bytes = 0;
  return (row: ExcelCell[]) => {
    bytes += encoder.encode(row.filter((value) => typeof value === 'string').join('')).byteLength;
    if (bytes > 24 * 1024 * 1024)
      throw new ExcelExportProblem(
        'This workbook has more than 24 MiB of text. Narrow your filters or print an individual response.',
      );
    return row;
  };
}

function catalogRow({ publication: p, link, card }: LibraryItem): ExcelCell[] {
  const group = card?.organization;
  return [
    p.code,
    p.label,
    p.revision,
    p.title,
    publicationType(p),
    statusNames[p.status],
    p.latest_label,
    by(p.approved),
    p.approved.at,
    p.reason,
    by(p.withdrawn),
    p.withdrawn?.at ?? null,
    p.withdrawal_reason,
    group?.folder ?? null,
    group?.tags?.join(', ') || null,
    group?.review_on ?? null,
    card?.review_due ? 'Due' : null,
    card?.source ?? null,
    card?.reference ?? null,
    card?.source_version ?? null,
    card?.file?.sha256 ?? null,
    card?.pages ?? null,
    p.kind === 'form' ? (card?.field_count ?? null) : null,
    card?.work_count ?? null,
    ...workValues(link?.scope ?? p.scope),
    ...(link
      ? [
          link.link_id,
          by(link.issued),
          link.issued.at,
          link.note,
          p.kind === 'form' ? workflow({ publication: p, link }) : 'Pinned',
          link.version === '0' ? null : link.version,
          by(link.updated),
          link.updated?.at ?? null,
          link.exceptions.length,
          p.status !== 'current' ? 'Needs review' : null,
        ]
      : []),
  ];
}

export async function libraryWorkbook(
  client: Pick<ControlledClient, 'list' | 'system'>,
  query: LibraryQuery,
  summary: LibrarySummary,
  signal: AbortSignal,
  progress: Progress,
): Promise<ExcelWorkbook> {
  const links = query.view === 'links';
  const forms = client.system === 'forms';
  const label = links
    ? forms
      ? 'Issued forms'
      : 'Pinned documents'
    : forms
      ? 'Form templates'
      : 'Documents';
  const rows: ExcelCell[][] = [];
  const limit = textBudget();
  const keys = new Set<string>();
  if (summary.total > 10000)
    throw new ExcelExportProblem('Narrow the search to 10,000 records or fewer.');
  for (let offset: number | null = 0; offset !== null; ) {
    signal.throwIfAborted();
    const page = await client.list(
      { ...query, offset, include_summary: true, for_export: true },
      signal,
    );
    signal.throwIfAborted();
    if (page.summary?.snapshot !== summary.snapshot || page.summary.total !== summary.total)
      throw new ExcelExportProblem(changed);
    for (const item of page.items) {
      const key = item.link?.link_id ?? item.publication.code + '/' + item.publication.revision;
      if (keys.has(key)) throw new ExcelExportProblem(changed);
      keys.add(key);
      rows.push(limit(catalogRow(item)));
    }
    progress(rows.length, summary.total);
    signal.throwIfAborted();
    if (
      page.next_offset !== null &&
      (page.next_offset !== rows.length || page.next_offset <= offset)
    )
      throw new ExcelExportProblem(changed);
    offset = page.next_offset;
  }
  if (rows.length !== summary.total) throw new ExcelExportProblem(changed);
  return {
    name: label,
    sheets: [
      {
        name: label,
        columns: [
          'Number',
          'Revision label',
          'Revision sequence',
          'Title',
          'Type',
          'Revision status',
          'Latest label',
          'Approved by',
          'Approved at',
          'Reason',
          'Withdrawn by',
          'Withdrawn at',
          'Withdrawal reason',
          'Folder',
          'Tags',
          'Review on',
          'Review due',
          'Source',
          'Source reference',
          'Source version',
          'Original SHA-256',
          'Pages',
          'Fields',
          'Work records',
          ...workColumns,
          ...(links
            ? [
                'Work record',
                'Linked by',
                'Linked at',
                'Work instructions',
                'Stage',
                'Latest response',
                'Recorded by',
                'Recorded at',
                'Exceptions',
                'Review',
              ]
            : []),
        ],
        rows,
      },
    ],
  };
}

// Each answer uses the pinned field key, label, unit and limits. Never include
// live editor values or coerce measurements, serials or labels into numbers.
export async function evidenceWorkbook(
  client: Pick<ControlledClient, 'read'>,
  detail: LibraryDetail,
  signal: AbortSignal,
  progress: Progress,
): Promise<ExcelWorkbook> {
  const { publication: p, link, definition } = detail;
  if (!link || !detail.entry || link.version === '0')
    throw new ExcelExportProblem('Save a response first.');
  const total = Number(link.version);
  if (total > 500)
    throw new ExcelExportProblem(
      'This record has more than 500 responses. Print individual versions from history.',
    );
  const history: ExcelCell[][] = [],
    answers: ExcelCell[][] = [];
  const limit = textBudget();
  const read: ControlledClient['read'] = (selection, signal) =>
    client.read({ ...selection, for_export: true }, signal);
  const check = () =>
    verifyOutput({ read }, detail, signal, () => {
      throw new ExcelExportProblem(changed);
    });
  const evidence = await check();
  for (let index = 1; index <= total; index++) {
    signal.throwIfAborted();
    const version = String(index);
    const saved =
      evidence.entry?.version === version
        ? evidence
        : await read({ link_id: link.link_id, version }, signal);
    signal.throwIfAborted();
    const entry = saved.entry;
    if (!entry || entry.version !== version || !sameControlledRecord(saved, detail))
      throw new ExcelExportProblem(changed);
    history.push(
      limit([
        p.code,
        p.label,
        statusNames[p.status],
        p.latest_label,
        link.link_id,
        ...workValues(link.scope),
        entry.version,
        index === total ? 'Latest' : 'Historical',
        entry.stage === 'draft'
          ? 'Unsigned draft'
          : entry.stage === 'correct'
            ? 'Signed correction'
            : 'Signed',
        by(entry.recorded),
        entry.recorded.at,
        entry.note,
        entry.reason,
        entry.exceptions.length,
        definition.instructions,
        link.note,
        by(link.issued),
        link.issued.at,
      ]),
    );
    for (const field of definition.fields) {
      const answer = entry.answers.find((a) => a.key === field.key);
      answers.push(
        limit([
          link.link_id,
          version,
          field.key,
          field.label,
          fieldKinds[field.kind],
          field.required ? 'Required' : 'Optional',
          field.hint ?? null,
          answer?.value === true
            ? 'Signed'
            : typeof answer?.value === 'string'
              ? answer.value
              : null,
          field.unit ?? null,
          field.minimum ?? null,
          field.maximum ?? null,
          choices(field).join(' / ') || null,
          entry.exceptions.includes(field.key) ? 'Exception' : null,
        ]),
      );
    }
    progress(index, total);
  }
  await check();
  return {
    name: reference(p) + ' responses',
    sheets: [
      {
        name: 'Response history',
        columns: [
          'Number',
          'Revision',
          'Revision status',
          'Latest label',
          'Issue',
          ...workColumns,
          'Response',
          'History',
          'Stage',
          'Recorded by',
          'Recorded at',
          'Notes',
          'Correction reason',
          'Exceptions',
          'Instructions',
          'Issue note',
          'Issued by',
          'Issued at',
        ],
        rows: history,
      },
      {
        name: 'Answers',
        columns: [
          'Issue',
          'Response',
          'Field key',
          'Check',
          'Type',
          'Requirement',
          'Hint',
          'Answer',
          'Unit',
          'Minimum',
          'Maximum',
          'Choices',
          'Result',
        ],
        rows: answers,
      },
    ],
  };
}
