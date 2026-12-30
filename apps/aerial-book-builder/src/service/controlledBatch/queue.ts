import type { ControlledClient, Intake } from '../controlledClient';
import { wordMime } from '../procedureManuals/manual';
import type { LibraryDetail, LibraryItem } from '../controlledLibrary';
import type { ControlledReceipt, ServiceContext } from '../generated/types.gen';
import { draftProblem, numberProblem, publication, type Draft } from './draft';

type Approval = Parameters<ControlledClient['approveFile']>[0];
export type History = { latest?: LibraryItem; matching?: LibraryItem; labels: string[] };
export type Row = {
  id: string;
  name: string;
  selected: boolean;
  draft: Draft;
  intake?: Intake;
  invalid?: string;
  history?: History;
  replacing?: string;
  beforeRevision?: Draft;
  upload?: string;
  seen?: { total: number; pages: number[] };
  approval?: Approval;
  pending?: boolean;
  owner?: ServiceContext;
  receipt?: ControlledReceipt;
  verified?: LibraryDetail;
  error?: string;
};

export const selected = (row: Row) => row.selected && !row.receipt && !row.pending;
export const unresolved = (row: Row) => row.pending || (row.receipt && !row.verified);

export function editRow(row: Row, changes: Partial<Draft>): Row {
  if (row.pending || row.receipt) return row;
  const changedNumber =
    changes.code !== undefined && changes.code.trim().toUpperCase() !== publication(row.draft).code;
  // Details carried from another publication cannot follow a renumbered file.
  const draft = {
    ...(changedNumber && row.beforeRevision ? row.beforeRevision : row.draft),
    ...changes,
  };
  return {
    ...row,
    draft,
    approval: undefined,
    error: undefined,
    ...(changedNumber && { history: undefined, replacing: undefined, beforeRevision: undefined }),
  };
}

export function fileConflict(row: Row, rows: Row[]) {
  if (!row.intake) return row.invalid ?? 'Choose a readable original.';
  if (row.intake.file.media_type === wordMime && row.draft.kind !== 'sop')
    return 'Choose SOP as the document type for a DOCX manual.';
  const { code } = publication(row.draft);
  const issue = numberProblem(code);
  if (issue) return issue;
  const others = rows.filter((other) => other.id !== row.id && (other.selected || other.receipt));
  if (others.some((other) => publication(other.draft).code === code))
    return 'This number appears twice. Select one file per document number.';
  if (others.some((other) => other.intake?.file.sha256 === row.intake?.file.sha256))
    return 'The same file appears twice. Select only one copy.';
}

export function historyProblem(row: Row) {
  const previous = row.history?.latest?.publication;
  if (!previous) return;
  if (row.history?.matching) return 'This original is already in the revision history.';
  if (previous.status !== 'current')
    return 'This number is withdrawn. Open the library to review or restore it.';
  if (previous.revision !== row.replacing || previous.kind !== row.draft.kind)
    return 'This number is in use. Review the current revision or choose another number.';
  if (row.history?.labels.includes(publication(row.draft).label))
    return 'That revision label is already in use. Enter a new one.';
}

export function seenPage(row: Row, upload: string, page: number, total: number): Row {
  if (
    row.upload !== upload ||
    row.pending ||
    row.receipt ||
    !Number.isInteger(page) ||
    !Number.isInteger(total) ||
    total < 1 ||
    total > 64 ||
    page < 1 ||
    page > total
  )
    return row;
  if (row.seen && total !== row.seen.total)
    return {
      ...row,
      approval: undefined,
      seen: undefined,
      upload: undefined,
      error: 'The page count changed. Check the file again.',
    };
  const pages = row.seen?.pages ?? [];
  if (pages.includes(page)) return row;
  return { ...row, seen: { total, pages: [...pages, page] } };
}

export function reviewProblem(row: Row, editBom: boolean) {
  return (
    (row.intake?.file.media_type === wordMime &&
      row.draft.kind !== 'sop' &&
      'Choose SOP as the document type for a DOCX manual.') ||
    historyProblem(row) ||
    draftProblem(row.draft, editBom) ||
    (!row.history || !row.upload
      ? 'Check the file to preview the original.'
      : row.seen?.pages.length !== row.seen?.total || !row.seen
        ? 'Review every page before confirming this file.'
        : undefined)
  );
}

export function confirmRow(row: Row, editBom: boolean): Row {
  if (!selected(row) || !row.intake || !row.upload || reviewProblem(row, editBom)) return row;
  return {
    ...row,
    error: undefined,
    approval: {
      ...publication(row.draft),
      expected_revision: row.replacing ?? '0',
      upload_id: row.upload,
      reuse_revision: null,
      sha256: row.intake.file.sha256,
      confirmed: true,
    },
  };
}
