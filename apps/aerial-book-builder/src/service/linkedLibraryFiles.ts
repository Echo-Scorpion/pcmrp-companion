import { compileSearch } from '../lib/search';
import type { LibraryItem } from './linkedLibrary';

export const fileFilters = {
  any: 'All items',
  office: 'Office files',
  pdf: 'PDFs',
  image: 'Images',
  text: 'Text and CSV',
  folder: 'Folders',
};
export type FileFilter = keyof typeof fileFilters;
export type FileSort = 'name' | 'recent' | 'size';

// Results are filtered and sorted before paging. Keep one row in the tab
// order, even when arrow keys cross a page boundary.
export const pageSize = 100;
export function filePage(target: number, count: number) {
  const cursor = Math.max(0, Math.min(target, count - 1));
  const start = cursor - (cursor % pageSize);
  return { cursor, start, end: Math.min(start + pageSize, count) };
}

export function fileKey(key: string, cursor: number, count: number) {
  switch (key) {
    case 'Home':
      return 0;
    case 'End':
      return count - 1;
    case 'ArrowUp':
      return cursor - 1;
    case 'ArrowDown':
      return cursor + 1;
    case 'PageUp':
      return cursor - pageSize;
    case 'PageDown':
      return cursor + pageSize;
  }
}
type Details = { editor: string; description: string; family: FileFilter; supported: boolean };
const known: Record<string, Details> = {
  docx: { editor: 'Word', description: 'Word document', family: 'office', supported: true },
  xlsx: { editor: 'Excel', description: 'Excel workbook', family: 'office', supported: true },
  pptx: {
    editor: 'PowerPoint',
    description: 'PowerPoint presentation',
    family: 'office',
    supported: true,
  },
  pdf: { editor: 'desktop app', description: 'PDF document', family: 'pdf', supported: true },
  png: { editor: 'desktop app', description: 'Image', family: 'image', supported: true },
  jpg: { editor: 'desktop app', description: 'Image', family: 'image', supported: true },
  jpeg: { editor: 'desktop app', description: 'Image', family: 'image', supported: true },
  txt: { editor: 'desktop app', description: 'Plain text', family: 'text', supported: true },
  csv: { editor: 'desktop app', description: 'CSV table', family: 'text', supported: true },
};

export function fileInfo(item: LibraryItem): Details {
  if (item.folder) return { editor: '', description: 'Folder', family: 'folder', supported: false };
  const ext = item.name.includes('.') ? (item.name.split('.').pop()?.toLowerCase() ?? '') : '';
  if (Object.hasOwn(known, ext)) return known[ext];
  return {
    editor: '',
    description: ext.length > 0 && ext.length <= 10 ? ext.toUpperCase() + ' file' : 'File',
    family: 'any',
    supported: false,
  };
}
const byName = new Intl.Collator('en-US', { numeric: true, sensitivity: 'base' });

export function browseFiles(
  items: readonly LibraryItem[],
  search: string,
  type: FileFilter,
  sort: FileSort,
) {
  const matches = compileSearch(search);
  return items
    .filter((item) => {
      const details = fileInfo(item);
      return (
        (type === 'any' || details.family === type) &&
        matches(item.name, details.description, item.folders?.join(' / '))
      );
    })
    .sort((a, b) => {
      if (a.folder !== b.folder) return a.folder ? -1 : 1;
      const result =
        sort === 'recent' ? b.modified - a.modified : sort === 'size' ? b.bytes - a.bytes : 0;
      return (
        result ||
        byName.compare(a.name, b.name) ||
        byName.compare(a.folders?.join('/') ?? '', b.folders?.join('/') ?? '')
      );
    });
}

export function fileSize(amount: number) {
  if (amount < 1024) return amount === 1 ? '1 byte' : amount + ' bytes';
  const power = Math.min(Math.floor(Math.log(amount) / Math.log(1024)), 4);
  return (
    (amount / Math.pow(1024, power)).toLocaleString('en-US', { maximumFractionDigits: 1 }) +
    ' ' +
    ['bytes', 'KB', 'MB', 'GB', 'TB'][power]
  );
}

const dateFormat = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
});
export const fileDate = (value: number) =>
  value > 0 && value <= 8640000000000000 ? dateFormat.format(value) : 'Date unavailable';
