import type { UiText } from '../interfaceLanguage';
import { formatUi, UiFailure } from '../interfaceLanguage/issue';
import type {
  ProcedureContent,
  ProcedureSummary,
  ProceduresResponse,
  SopOwnerChange,
} from '../generated/types.gen';
import { leanId, leanLabel } from '../leanValues';
import { checkSelection, type BatchDetails } from './batchDetails';
import { canonicalPath, shownPath, type TeamOrder } from './order';

type Row = ProcedureSummary;
type Page = Pick<ProceduresResponse, 'items' | 'next_offset'>;
export type Filters = {
  folder: string | null;
  tag: string;
  station: string;
  order: 'team' | 'number' | 'name' | 'review' | 'changed';
};
export const allFolders: Filters = { folder: null, tag: '', station: '', order: 'team' };
export type Change = {
  ownership?: SopOwnerChange | null;
  details?: BatchDetails;
  folderAction: 'keep' | 'set' | 'remove';
  folder: string;
  dateAction: 'keep' | 'set' | 'remove';
  date: string;
  addTags: string;
  removeTags: string;
};
export const emptyChange: Change = {
  folderAction: 'keep',
  folder: '',
  dateAction: 'keep',
  date: '',
  addTags: '',
  removeTags: '',
};
export type Patch = {
  ownership?: SopOwnerChange;
  row: Row;
  details?: BatchDetails;
  problem?: string;
  fields: Partial<Pick<ProcedureContent, 'folder' | 'review_on' | 'tags'>>;
  changes: { label: 'Folder' | 'Review date' | 'Tags'; before: string; after: string }[];
};
const byName = new Intl.Collator('en', { sensitivity: 'base', numeric: true });
const normalize = (text: string) => text.trim().toLowerCase();
const levels = (path?: string | null) =>
  (path ?? '')
    .split('/')
    .map((name) => name.trim())
    .filter(Boolean);
const pathOf = (row: Row) => canonicalPath(row.folder);
const moved = 'The library changed while it was loading. Refresh and check the selection.';

export function scanDirectory(text: string) {
  const code = text.trim().toUpperCase();
  return /^(?:FOLDER\/[A-F0-9]{20}|REQUEST\/SOP)$/.test(code) ? code : undefined;
}

export function printedReference(text: string) {
  const match = /^REV\/([A-Za-z0-9._-]{1,31})\/([1-9]\d{0,18})$/i.exec(text.trim());
  if (!match || BigInt(match[2]) > 9223372036854775807n) return undefined;
  const id = match[1].toUpperCase();
  return leanId.test(id) ? { id, revision: match[2] } : undefined;
}

export function printedHistory(text: string) {
  const match = /^HISTORY\/([A-Za-z0-9._-]{1,31})$/i.exec(text.trim());
  const id = match?.[1].toUpperCase();
  return id && leanId.test(id) ? id : undefined;
}

export function selectionKey(item: Row) {
  return item.procedure_id + '/' + item.revision;
}

export function selectedRows(rows: Row[], keys: readonly string[]) {
  const selected = new Set(keys);
  return rows.filter((item) => selected.has(selectionKey(item)));
}

export function selectRange(
  rows: Row[],
  keys: readonly string[],
  item: Row,
  checked: boolean,
  anchor?: string,
) {
  const index = rows.findIndex((row) => selectionKey(row) === selectionKey(item));
  const start = rows.findIndex((row) => row.procedure_id === anchor);
  const selected = new Set(selectedRows(rows, keys).map(selectionKey));
  if (index !== -1) {
    const a = start === -1 ? index : start;
    for (const row of rows.slice(Math.min(a, index), Math.max(a, index) + 1)) {
      if (checked) selected.add(selectionKey(row));
      else selected.delete(selectionKey(row));
    }
  }
  return Array.from(selected);
}

export function foldersFor(rows: readonly Row[], layout?: TeamOrder) {
  const tree = new Map<string, { name: string; path: string; depth: number; count: number }>();
  for (const row of rows) {
    const parts = levels(shownPath(layout, pathOf(row)));
    for (const [depth, name] of parts.entries()) {
      const shown = parts.slice(0, depth + 1).join(' / ');
      const path = layout?.originals.get(shown) ?? shown;
      const node = tree.get(path) ?? { path, name, depth, count: 0 };
      node.count++;
      tree.set(path, node);
    }
  }
  const rank = (source: string) => layout?.rank.get(layout?.codes.get(source) ?? '') ?? 0;
  return Array.from(tree.values()).sort(
    (a, b) => rank(a.path) - rank(b.path) || byName.compare(a.path, b.path),
  );
}

export function catalogRows(
  rows: readonly Row[],
  { folder, tag, station, order }: Filters,
  layout?: TeamOrder,
) {
  const selected = folder ? shownPath(layout, folder) : folder;
  // A label printed for a parent before its last child moved still works.
  const legacy = folder && layout && !layout.rank.has(layout.codes.get(folder) ?? '');
  return rows
    .filter((row) => {
      if (station && row.station !== station) return false;
      if (tag && !row.tags?.some((value) => normalize(value) === normalize(tag))) return false;
      if (folder === null) return true;
      const path = legacy ? pathOf(row) : shownPath(layout, pathOf(row));
      const match = legacy ? folder : selected;
      return path === match || (!!match && path.startsWith(match + ' / '));
    })
    .sort((a, b) => {
      if (order === 'team' && layout)
        return layout.rank.get(a.procedure_id)! - layout.rank.get(b.procedure_id)!;
      if (order === 'changed') {
        const diff = Date.parse(b.changed_at) - Date.parse(a.changed_at);
        if (diff) return diff;
      }
      if (order === 'name') {
        const diff = byName.compare(a.title, b.title);
        if (diff) return diff;
      }
      if (order === 'review') {
        const diff = (a.review_on || '~').localeCompare(b.review_on || '~', 'en', {
          numeric: true,
        });
        if (Boolean(a.review_on) !== Boolean(b.review_on)) return a.review_on ? -1 : 1;
        if (diff) return diff;
      }
      return byName.compare(a.procedure_id, b.procedure_id);
    });
}

export async function collectCatalog(
  read: (offset: number) => Promise<Page>,
  signal: AbortSignal,
  complete = false,
) {
  const rows: Row[] = [];
  const seen = new Set<string>();
  let offset = 0;
  for (;;) {
    signal.throwIfAborted();
    const { items, next_offset: next } = await read(offset);
    signal.throwIfAborted();
    // A continuation promises at least one more authorized approval.
    if (complete && offset > 0 && !items.length) throw new UiFailure(moved);
    if (complete && (items.length > 200 || (next !== null && next !== offset + items.length)))
      throw new UiFailure(moved);
    for (const row of items) {
      if (seen.has(row.procedure_id) || row.status !== 'approved') throw new UiFailure(moved);
      seen.add(row.procedure_id);
      rows.push(row);
    }
    if (next === null) return rows;
    if (!Number.isSafeInteger(next) || next <= offset || !items.length) throw new UiFailure(moved);
    offset = next;
  }
}

export function sameRows(previous: readonly Row[], current: readonly Row[]) {
  if (previous.length !== current.length) return false;
  const byId = new Map(previous.map((row) => [row.procedure_id, row]));
  for (const item of current) {
    const row = byId.get(item.procedure_id);
    if (!row || row.revision !== item.revision || row.status !== item.status) return false;
    byId.delete(item.procedure_id);
  }
  return !byId.size;
}

function tags(text: string) {
  const result = new Map<string, string>();
  for (const part of text.split(',')) {
    const tag = part.trim();
    if (!tag) continue;
    if (!leanLabel(tag)) throw new UiFailure('Each tag can have up to 96 characters.');
    if (!result.has(normalize(tag))) result.set(normalize(tag), tag);
  }
  return result;
}

function confirmChange(input: Change) {
  const added = tags(input.addTags),
    removed = tags(input.removeTags);
  for (const tag of added.keys()) {
    if (removed.has(tag))
      throw new UiFailure('A tag cannot be on both lists. Choose whether to add or remove it.');
  }
  const parts = input.folder.split('/').map((segment) => segment.trim());
  const folder = parts.join(' / ');
  if (
    input.folderAction === 'set' &&
    (!leanLabel(folder) || parts.some((part) => !part || part === '.' || part === '..'))
  )
    throw new UiFailure('Enter a folder path up to 96 characters, such as Production / Weld.');
  if (input.dateAction === 'set') {
    const value = new Date(input.date + 'T00:00:00Z');
    if (
      input.date < '1900-01-01' ||
      !Number.isFinite(value.getTime()) ||
      value.toISOString().slice(0, 10) !== input.date
    )
      throw new UiFailure('Choose a valid review date.');
  }
  return { folder, added, removed };
}

export function proposedChanges(
  rows: readonly Row[],
  input: Change,
  t: UiText = (key) => key,
): Patch[] {
  checkSelection(rows);
  const { folder, added, removed } = confirmChange(input);
  return rows.map((row) => {
    const fields: Patch['fields'] = {};
    const changes: Patch['changes'] = [];
    if (row.status !== 'approved')
      return {
        row,
        fields,
        changes,
        problem: t('Only an approved procedure can be revised here.'),
      };
    if (input.folderAction !== 'keep') {
      const after = input.folderAction === 'remove' ? null : folder;
      if ((row.folder ?? null) !== after) {
        fields.folder = after;
        changes.push({
          label: 'Folder',
          before: row.folder || t('Unfiled'),
          after: after || t('Unfiled'),
        });
      }
    }
    if (input.dateAction !== 'keep') {
      const after = input.dateAction === 'remove' ? null : input.date;
      if ((row.review_on ?? null) !== after) {
        fields.review_on = after;
        changes.push({
          label: 'Review date',
          before: row.review_on || t('None'),
          after: after || t('None'),
        });
      }
    }
    const before = row.tags ?? [];
    const after = before.filter((tag) => !removed.has(normalize(tag)));
    for (const [key, tag] of added)
      if (!after.some((item) => normalize(item) === key)) after.push(tag);
    if (JSON.stringify(before) !== JSON.stringify(after)) {
      fields.tags = after;
      changes.push({
        label: 'Tags',
        before: before.join(', ') || t('None'),
        after: after.join(', ') || t('None'),
      });
    }
    if (after.length > 8)
      return {
        row,
        changes,
        fields: {},
        problem: formatUi(t('{id} would have {count} tags. Keep eight or fewer.'), {
          id: row.procedure_id,
          count: after.length,
        }),
      };
    return {
      row,
      changes,
      fields,
      ...(input.ownership && { ownership: input.ownership }),
      ...(input.details && { details: input.details }),
    };
  });
}
