import type { ProceduresQuery } from '../generated/types.gen';
import type { UiKey } from '../interfaceLanguage';
import { draftKey, type DraftBook } from '../leanDrafts';
import type { Filters } from '../procedureLibrary/catalog';

export type SopFilters = Pick<
  ProceduresQuery,
  | 'sort'
  | 'kind'
  | 'kinds'
  | 'steps_only'
  | 'station'
  | 'folder'
  | 'folder_scope'
  | 'tag'
  | 'created_by'
  | 'written_by'
  | 'owned_by'
  | 'date_field'
  | 'date_from'
  | 'date_to'
  | 'header_colour'
>;
export type Kind = NonNullable<SopFilters['kinds']>[number];

export function kinds(filters: SopFilters): Kind[] {
  return filters.kinds ?? (filters.kind && filters.kind !== 'all' ? [filters.kind] : []);
}

export function toggleKind(filters: SopFilters, kind: Kind): SopFilters {
  const chosen = kinds(filters);
  return {
    ...filters,
    kind: undefined,
    kinds: chosen.includes(kind) ? chosen.filter((value) => value !== kind) : [...chosen, kind],
  };
}

export function finderProblem(filters: SopFilters): UiKey | undefined {
  if (filters.header_colour && !/^#[0-9a-f]{6}$/i.test(filters.header_colour))
    return 'Use # followed by six hexadecimal digits.';
  if (filters.folder_scope === 'tree' && !filters.folder?.replace(/[ /]/g, ''))
    return 'Enter a folder to include its subfolders.';
  const { date_from: start, date_to: end } = filters;
  if ([start, end].some((day) => day && (day.length !== 10 || day < '1900-01-01')))
    return 'Use dates from 1900 onward.';
  if (start && end && end < start) return 'Choose an end date on or after the start date.';
}

export function finderQuery(filters: SopFilters, supervise: boolean) {
  return {
    ...filters,
    finder: true,
    station: filters.station?.trim() || undefined,
    folder: filters.folder_scope === 'unfiled' ? null : filters.folder?.trim() || null,
    tag: filters.tag?.trim() || null,
    created_by: supervise ? filters.created_by?.trim() || undefined : undefined,
    written_by: supervise ? filters.written_by?.trim() || undefined : undefined,
    owned_by: supervise ? filters.owned_by?.trim() || undefined : undefined,
    date_from: filters.date_from || undefined,
    date_to: filters.date_to || undefined,
    header_colour: filters.header_colour || undefined,
  };
}

export function filterCount(filters: SopFilters) {
  return (
    [
      filters.folder || filters.folder_scope === 'unfiled',
      filters.station,
      filters.tag,
      filters.date_from || filters.date_to,
      filters.header_colour,
      filters.created_by,
      filters.written_by,
      filters.owned_by,
      filters.steps_only,
    ].filter(Boolean).length + kinds(filters).length
  );
}

const order = {
  team: 'id',
  name: 'title',
  number: 'id',
  changed: 'recent',
  review: 'due',
} as const;
// This is navigation only. Leave edits, command receipts and folder selections intact.
export function applyFolder(book: DraftBook, filter: Filters, search: string) {
  const destination: SopFilters = {
    folder: filter.folder || undefined,
    folder_scope: filter.folder === '' ? 'unfiled' : filter.folder ? 'tree' : undefined,
    tag: filter.tag || undefined,
    station: filter.station || undefined,
    sort: order[filter.order],
  };
  const values = {
    'sop-view': 'approved',
    'sop-site-filter': '',
    'sop-filters': destination,
    'sop-pictures': true,
    match: false,
    search,
    offset: 0,
  };
  for (const [key, value] of Object.entries(values))
    book.values.set(draftKey(book.scope, [key]), value);
}
