import type {
  ControlledDefinition,
  ControlledDetail,
  ControlledField,
  ControlledFile,
  ControlledItem,
  ControlledPage,
  ControlledPublication,
  ControlledQuery,
  DocumentType,
} from './generated/types.gen';
import {
  actorText,
  choices,
  documentKinds,
  fieldKinds,
  limits,
  numberPattern,
  numeric,
  outside,
  scopeKeys,
  scopeLabels,
  sourceProblem,
  sourceText,
  unsafeDocumentText,
  type Responses,
} from './controlledModel';

// Optional extensions on the existing list/detail and approval routes.
// Older approvals have no folder, tags or review date.
export type Organization = {
  document_type?: ControlledPublication['document_type'];
  folder?: string | null;
  tags?: string[];
  review_on?: string | null;
};
export type LibraryFilters = {
  include_summary?: boolean;
  for_export?: boolean;
  all_revisions?: boolean;
  state?: ControlledPublication['status'] | 'due' | null;
  stage?: 'issued' | 'draft' | 'complete' | 'correct' | null;
  order?: 'recent' | 'oldest' | 'number' | 'title' | 'review';
  after?: string | null;
  before?: string | null;
  revision?: string | null;
  folder?: string | null;
  tag?: string | null;
  source?: ControlledDefinition['source'];
};
export type LibraryQuery = Omit<ControlledQuery, 'expected_context'> & LibraryFilters;
export type LibraryCard = {
  organization: Organization | null;
  review_due: boolean;
  work_count: number;
  file: ControlledFile | null;
  pages: number | null;
  source: ControlledDefinition['source'];
  reference?: string | null;
  source_version?: string | null;
  field_count: number;
  field_labels: string[];
};
export type LibrarySummary = {
  next_code?: string | null;
  folder_browse?: boolean;
  allow_blank_reason?: boolean;
  media_uploads?: boolean;
  total: number;
  counts: Record<string, number>;
  folders: string[];
  tags: string[];
  more_folders: boolean;
  more_tags: boolean;
  snapshot: string;
};
export type LibraryItem = ControlledItem & { card?: LibraryCard | null };
export type LibraryPage = Omit<ControlledPage, 'items'> & {
  items: LibraryItem[];
  summary?: LibrarySummary | null;
};
export type LibraryDetail = ControlledDetail &
  LibraryItem & {
    definition: ControlledDefinition & { organization?: Organization | null };
  };

export function organizationFor(
  folder: string,
  tags: string,
  review: string,
  documentType?: ControlledPublication['document_type'],
): Organization | undefined {
  const labels = tags
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  if (!folder.trim() && !labels.length && !review && !documentType) return;
  return {
    folder: folder.trim() || null,
    tags: labels,
    review_on: review || null,
    ...(documentType && { document_type: documentType }),
  };
}

function calendarDate(value: string) {
  const date = new Date(value + 'T00:00:00Z');
  return (
    /^[0-9]{4}-\d{2}-\d{2}$/.test(value) &&
    !value.startsWith('0000') &&
    !Number.isNaN(date.valueOf()) &&
    date.toISOString().slice(0, 10) === value
  );
}

export function categoryProblem(organization?: Organization | null) {
  if (!organization) return;
  const { folder, tags = [], review_on } = organization;
  const invalid = (value: string) =>
    /[,/]/.test(value) || sourceProblem({ source: 'Engineering', reference: value });
  if (folder && (Array.from(folder).length > 60 || invalid(folder)))
    return 'Use one folder name of up to 60 characters. Leave out commas, paths, links and credentials.';
  if (tags.length > 12 || tags.some((tag) => Array.from(tag).length > 36 || invalid(tag)))
    return 'Use up to 12 tags of 36 characters each. Leave out paths, links and credentials.';
  if (new Set(tags.map((tag) => tag.trim().toLowerCase())).size !== tags.length)
    return 'List each tag only once.';
  if (review_on && !calendarDate(review_on)) return 'Enter a valid review date.';
}

export function nextLabel(prior?: string) {
  if (!prior) return 'A';
  if (/^[A-Y]$/.test(prior)) return String.fromCharCode(prior.charCodeAt(0) + 1);
  const parts = /^(.*?)(\d+)$/.exec(prior);
  if (!parts) return '';
  const next = (parts[1] ?? '') + String(BigInt(parts[2]) + 1n).padStart(parts[2].length, '0');
  return next.length <= 20 ? next : '';
}

export const statusNames = {
  all: 'All',
  current: 'Approved',
  superseded: 'Superseded',
  withdrawn: 'Withdrawn',
  due: 'Review due',
  open: 'Open',
  finished: 'Completed',
  exception: 'Exceptions',
  review: 'Needs review',
};
export type LibraryGroup = keyof typeof statusNames;
export function statusGroups(query: LibraryQuery, forms: boolean) {
  const keys: LibraryGroup[] =
    query.view === 'links'
      ? forms
        ? ['all', 'open', 'finished', 'exception', 'review']
        : ['all', 'current', 'review', 'withdrawn']
      : query.all_revisions || query.view === 'history'
        ? ['all', 'current', 'superseded', 'withdrawn', 'due']
        : ['all', 'current', 'due', 'withdrawn'];
  return keys.map((key) => ({ key, label: statusNames[key] }));
}
export function groupedQuery(query: LibraryQuery, group: LibraryGroup): LibraryQuery {
  const next = { ...query, offset: 0, state: undefined, status: undefined };
  return group === 'current' || group === 'due' || group === 'superseded' || group === 'withdrawn'
    ? { ...next, state: group }
    : { ...next, status: group };
}

export const responseStages = {
  issued: 'Not started',
  draft: 'Draft',
  complete: 'Signed',
  correct: 'Corrected',
};
export function filterDescription(query: LibraryQuery, types: DocumentType[] = []) {
  return [
    query.all_revisions && 'All revisions',
    query.type_id && (types.find((t) => t.id === query.type_id)?.name ?? 'Selected type'),
    query.kind && (types.find((t) => t.id === query.kind)?.name ?? documentKinds[query.kind]),
    query.source,
    query.folder === '' ? 'Unfiled' : query.folder && 'Folder ' + query.folder,
    query.tag && 'Tag ' + query.tag,
    query.stage && responseStages[query.stage],
    query.after && 'From ' + query.after,
    query.before && 'Through ' + query.before,
  ]
    .filter(Boolean)
    .join(' · ');
}

// Read one verified original at a time per open grid. A failed preview
// must not stop later thumbnails.
export function thumbnailQueue() {
  let tail = Promise.resolve();
  return (read: () => Promise<void>) => {
    const next = tail.then(read);
    tail = next.catch(() => {});
    return next;
  };
}

export function responseProgress(fields: ControlledField[], values: Responses) {
  const missing: ControlledField[] = [],
    exceptions: ControlledField[] = [],
    invalid: ControlledField[] = [];
  let required = 0;
  for (const field of fields) {
    if (field.required) required++;
    const answer = Object.hasOwn(values, field.key) ? values[field.key] : undefined;
    const value = typeof answer === 'string' ? answer.trim() : answer;
    if (!value) {
      if (field.required) missing.push(field);
      continue;
    }
    if (
      field.kind === 'signoff'
        ? value !== true
        : typeof value !== 'string' ||
          (numeric(field) && !new RegExp('^' + numberPattern(field.kind) + '$').test(value)) ||
          (field.kind === 'date' && !calendarDate(value)) ||
          (field.kind === 'text' &&
            (Array.from(value).length > 1000 || unsafeDocumentText(value, true))) ||
          (choices(field).length && !choices(field).includes(value))
    )
      invalid.push(field);
    else if (outside(field, value)) exceptions.push(field);
  }
  return { missing, exceptions, invalid, required };
}

export function fieldDescription(field: ControlledField, index: number) {
  // Approved labels, units, choices and hints are single-line text. Keep them
  // on separate lines so embedded punctuation cannot hide a changed check.
  return [
    String(index + 1) + '. ' + field.label,
    fieldKinds[field.kind] + (field.required ? ' · Required' : ' · Optional'),
    field.unit && 'Unit · ' + field.unit,
    limits(field) && 'Limits · ' + limits(field),
    ...choices(field).map((choice, position) => 'Choice ' + (position + 1) + ' · ' + choice),
    field.hint && 'Hint · ' + field.hint,
  ]
    .filter(Boolean)
    .join('\n');
}

export type ChangeRow = { name: string; before: string; after: string; changed: boolean };

export function approvalChanges(earlier: LibraryDetail, later: LibraryDetail): ChangeRow[] {
  const result: ChangeRow[] = [];
  function property(name: string, read: (detail: LibraryDetail) => string | undefined | null) {
    const before = read(earlier) ?? '';
    const after = read(later) ?? '';
    if (before || after) result.push({ name, before, after, changed: before !== after });
  }
  property('Title', (d) => d.publication.title);
  property('Instructions', (d) => d.definition.instructions);
  for (const key of scopeKeys) property(scopeLabels[key], (d) => d.publication.scope[key]);
  property('Folder', (d) => d.definition.organization?.folder);
  property('Tags', (d) => d.definition.organization?.tags?.join(', '));
  property('Review date', (d) => d.definition.organization?.review_on);
  property('Source', (d) => sourceText(d.definition));
  property('Original', (d) => {
    const { file, pages } = d.definition;
    return (
      file &&
      [
        file.media_type,
        file.byte_length.toLocaleString() + ' bytes',
        pages && pages + (pages === 1 ? ' page' : ' pages'),
      ]
        .filter(Boolean)
        .join(' · ')
    );
  });
  property('SHA-256', (d) => d.definition.file?.sha256);
  const left = earlier.definition.fields;
  const right = later.definition.fields;
  // Labels can change. A deleted check and a new check with the same label
  // are still different fields, and movement changes the operator's order.
  for (const key of new Set([...left, ...right].map((field) => field.key))) {
    const a = left.findIndex((field) => field.key === key);
    const b = right.findIndex((field) => field.key === key);
    const before = a < 0 ? '' : fieldDescription(left[a], a);
    const after = b < 0 ? '' : fieldDescription(right[b], b);
    const changed =
      a !== b ||
      before !== after ||
      JSON.stringify(choices(left[a])) !== JSON.stringify(choices(right[b]));
    result.push({ name: left[a]?.label ?? right[b].label, before, after, changed });
  }
  property('Reason for approval', (d) => d.publication.reason);
  property('Approved by', (d) => actorText(d.publication.approved));
  property(
    'Withdrawal',
    (d) =>
      d.publication.withdrawn &&
      actorText(d.publication.withdrawn) + ' · ' + d.publication.withdrawal_reason,
  );
  return result;
}
