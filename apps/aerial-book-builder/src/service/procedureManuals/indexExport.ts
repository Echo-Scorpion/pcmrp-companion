import type { ProcedureSummary, PostStatus } from '../generated/types.gen';
import { UiFailure } from '../interfaceLanguage/issue';
import { validateGuide } from '../postedGuides/share';
import { leanId } from '../leanValues';
import { sameRows } from '../procedureLibrary/catalog';
import { counter } from '../../lib/remoteProtocol';

const changed = 'The approved library changed. Review the full list again.';

export function verifyLibrary(expected: ProcedureSummary[], current: ProcedureSummary[]) {
  if (
    !current.length ||
    !sameRows(expected, current) ||
    current.some(
      (item) =>
        item.status !== 'approved' || !leanId.test(item.procedure_id) || !counter(item.revision),
    )
  )
    throw new UiFailure(changed);
}

function cell(value: string | number | null | undefined) {
  const text = String(value ?? '');
  // Quote every cell and prevent spreadsheet software from evaluating authored text.
  const prefix = /^[\s\p{C}]*[=+\-@＝＋－＠]|^[\t\r\n]/u.test(text) ? "'" : '';
  return '"' + prefix + text.replaceAll('"', '""') + '"';
}

export function approvedCsv(rows: ProcedureSummary[]) {
  return render(rows);
}

type Link = { url: string; expires: string; version: string; protected: boolean };
type ReadPdf = (row: ProcedureSummary) => Promise<PostStatus>;
const changedLink =
  'A visitor link or print permission changed. Refresh the library and check sharing before exporting again.';

async function existingPdf(
  row: ProcedureSummary,
  read: ReadPdf,
  signal: AbortSignal,
): Promise<Link | undefined> {
  signal.throwIfAborted();
  const status = await read(row);
  signal.throwIfAborted();
  if (typeof status.active !== 'boolean' || typeof status.protected !== 'boolean')
    throw new UiFailure(changedLink);
  const kinds = await validateGuide(status, {
    procedure_id: row.procedure_id,
    revision: row.revision,
  });
  if (!kinds.includes('pdf')) return;
  const pdf = status.links?.pdf;
  if (!pdf || !status.expires_at || status.available !== true) throw new UiFailure(changedLink);
  return {
    url: pdf.url,
    expires: status.expires_at,
    version: status.version,
    protected: status.protected,
  };
}

// Only an explicit admin export enters here. Keep the links local to the
// download action, never alongside ordinary CSV rows or in recovery state.
export async function approvedPdfCsv(
  rows: ProcedureSummary[],
  read: ReadPdf,
  reread: () => Promise<ProcedureSummary[]>,
  signal: AbortSignal,
  valid: () => boolean,
  progress: (completed: number) => void,
) {
  verifyLibrary(rows, rows);
  const links = new Map<string, Link>();
  try {
    for (const [i, row] of rows.entries()) {
      if (!valid()) throw new UiFailure(changedLink);
      const link = await existingPdf(row, read, signal);
      if (link) links.set(row.procedure_id, link);
      progress(i + 1);
    }
    if (!links.size)
      throw new UiFailure('No eligible visitor PDF links. Use the standard CSV index.');
    for (const row of rows) {
      const expected = links.get(row.procedure_id);
      if (!expected) continue;
      if (!valid()) throw new UiFailure(changedLink);
      const current = await existingPdf(row, read, signal);
      if (
        !current ||
        current.url !== expected.url ||
        current.expires !== expected.expires ||
        current.version !== expected.version ||
        current.protected !== expected.protected
      )
        throw new UiFailure(changedLink);
    }
    verifyLibrary(rows, await reread());
    signal.throwIfAborted();
    if (!valid() || [...links.values()].some((link) => !(Date.parse(link.expires) > Date.now())))
      throw new UiFailure(changedLink);
    return render(rows, links);
  } catch (error) {
    signal.throwIfAborted();
    if (
      error instanceof UiFailure &&
      error.label === 'No eligible visitor PDF links. Use the standard CSV index.'
    )
      throw error;
    throw new UiFailure(changedLink);
  }
}

function render(rows: ProcedureSummary[], links?: ReadonlyMap<string, Link>) {
  verifyLibrary(rows, rows);
  const columns = [
    'Procedure ID',
    'Revision',
    'Title',
    'Station',
    'Part',
    'Operation',
    'Folder',
    'Tags',
    'Languages',
    'Review date',
    'Changed',
    'Revision note',
    'Signatures',
    'Training review',
    'Steps',
    'Planned seconds',
    'Seconds per part',
    'Current code',
    'Revision code',
    ...(links ? ['Live PDF', 'Link expires', 'Password required'] : []),
  ];
  const lines = rows.map((item) => {
    const link = links?.get(item.procedure_id);
    return [
      item.procedure_id,
      item.revision,
      item.title,
      item.station,
      item.part_number,
      item.operation,
      item.folder,
      item.tags?.join(', '),
      item.languages.join(', '),
      item.review_on,
      item.changed_at,
      item.revision_note,
      item.approvals,
      item.requires_reverification ? 'Yes' : 'No',
      item.step_count,
      item.planned_seconds,
      item.seconds_per_part,
      'SOP/' + item.procedure_id,
      'REV/' + item.procedure_id + '/' + item.revision,
      ...(links ? [link?.url, link?.expires, link ? (link.protected ? 'Yes' : 'No') : ''] : []),
    ];
  });
  return (
    '\ufeff' + [columns, ...lines].map((line) => line.map(cell).join(',')).join('\r\n') + '\r\n'
  );
}
