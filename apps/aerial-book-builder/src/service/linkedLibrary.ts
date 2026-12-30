import { sidecarCall } from '../hooks/useSidecar';
import { canonicalUuid, record } from '../lib/remoteProtocol';
import type { ServiceContext } from './generated/types.gen';
import { fileInfo } from './linkedLibraryFiles';

export type LibraryLink = { id: string; name: string; parent: string };
export type LibraryScope = { id: string; folders: string[] };
export type LibraryItem = {
  /** Only subfolder hits carry their containing path, always relative to this link. */
  folders?: string[];
  name: string;
  folder: boolean;
  modified: number;
  bytes: number;
  version: string;
  onlineOnly: boolean;
};
export type LibraryContents = { items: LibraryItem[]; limited: boolean; skipped: number };
export type LibrarySearch = LibraryContents & { scannedFolders: number };
export type OfficeSection = { title: string; rows: string[][] };
export type LibraryPreview =
  | { kind: 'office'; sections: OfficeSection[]; truncated: boolean }
  | { kind: 'text'; text: string; truncated: boolean }
  | { kind: 'pdf' | 'png' | 'jpeg'; data: string };

const message = {
  'library-denied': 'Access changed. Reconnect to Documents before using this library.',
  'library-changed': 'This file or folder changed. Refresh the list and choose it again.',
  'library-unavailable':
    'Check that OneDrive is running and that you can still open this folder in File Explorer.',
  'library-online':
    'OneDrive needs to load this folder. Open it in File Explorer and try the search again.',
  'library-limit': 'You can link up to 32 folders. Remove an old link before adding another.',
  'library-invalid':
    'Choose a folder on this computer. A synced SharePoint folder works. A shortcut file or network drive cannot be linked.',
  'library-format': 'This type of file cannot be previewed or opened here.',
  'library-editor':
    'Windows could not open this file. Check the installed desktop app and your OneDrive access.',
  'library-large':
    'This file is larger than the 16 MB preview limit. Use the desktop app to open it.',
  'library-preview':
    'A preview is unavailable. This file may be protected or too complex to display. Try the desktop app.',
  'library-invalid-response':
    'The file details did not match the request. Refresh the folder and choose the file again.',
  'Native service capacity occupied': 'A file is still opening. Try again in a moment.',
} as const;

export class LibraryError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(
      Object.hasOwn(message, code)
        ? message[code as keyof typeof message]
        : 'Could not reach the document library. Refresh and try again.',
    );
    this.code = code;
  }
}

function invalid(): never {
  throw new LibraryError('library-invalid-response');
}
const count = (x: unknown): x is number =>
  typeof x === 'number' && Number.isSafeInteger(x) && x >= 0;
const text = (s: unknown): s is string => typeof s === 'string' && s.length <= 4096;
const validLink = (o: unknown): o is LibraryLink =>
  record(o) && canonicalUuid(o.id) && text(o.name) && text(o.parent);
const validItem = (o: unknown): o is LibraryItem =>
  record(o) &&
  text(o.name) &&
  typeof o.folder === 'boolean' &&
  count(o.modified) &&
  count(o.bytes) &&
  text(o.version) &&
  o.version.length > 0 &&
  typeof o.onlineOnly === 'boolean';

function validOffice(sections: unknown): sections is OfficeSection[] {
  if (!Array.isArray(sections) || sections.length > 24) return false;
  // Rust counts UTF-8 cell bytes and visible rows across the entire package.
  const encoder = new TextEncoder();
  let rows = 0;
  let bytes = 0;
  for (const section of sections) {
    if (!record(section) || !text(section.title) || !Array.isArray(section.rows)) return false;
    rows += section.rows.length;
    if (rows > 300) return false;
    for (const row of section.rows) {
      if (!Array.isArray(row) || row.length > 32) return false;
      for (const cell of row) {
        if (!text(cell)) return false;
        const size = encoder.encode(cell).length;
        bytes += size;
        if (size > 4096 || bytes > 256 * 1024) return false;
      }
    }
  }
  return true;
}

function matchesSize(data: unknown, bytes: number): data is string {
  if (typeof data !== 'string' || !bytes || bytes > 16 * 1024 * 1024) return false;
  const padding = (3 - (bytes % 3)) % 3;
  return (
    data.length === Math.ceil(bytes / 3) * 4 &&
    data.endsWith('='.repeat(padding)) &&
    !/[^A-Za-z0-9+/]/u.test(data.slice(0, data.length - padding))
  );
}

function previewResult(result: Record<string, unknown>, item: LibraryItem): LibraryPreview {
  const { kind, sections, data, truncated } = result;
  const { family } = fileInfo(item);
  if (
    family === 'office' &&
    kind === 'office' &&
    validOffice(sections) &&
    typeof truncated === 'boolean'
  ) {
    return { kind, sections, truncated };
  }
  if (
    family === 'text' &&
    kind === 'text' &&
    typeof result.text === 'string' &&
    result.text.length <= 262144 &&
    typeof truncated === 'boolean'
  ) {
    return { kind, text: result.text, truncated };
  }
  const ext = item.name.split('.').at(-1)?.toLowerCase();
  if (
    (kind === 'pdf' || kind === 'png' || kind === 'jpeg') &&
    kind === (ext === 'jpg' ? 'jpeg' : ext) &&
    matchesSize(data, item.bytes)
  ) {
    return { kind, data };
  }
  return invalid();
}

function component(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 255 &&
    !value.startsWith('~$') &&
    !/[. ]$/u.test(value) &&
    !/[\p{Cc}\\/:?*"<>|\u202a-\u202e\u2066-\u2069]/u.test(value) &&
    !/^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[1-9¹²³])$/iu.test(
      value.split('.')[0].trimEnd(),
    )
  );
}

function underRoot(parts: unknown, root: readonly string[]): parts is string[] {
  return (
    Array.isArray(parts) &&
    parts.length <= 64 &&
    parts.every(component) &&
    root.every((part, i) => part === parts[i])
  );
}

function fileCommand(action: 'preview' | 'open', scope: LibraryScope, selected: LibraryItem) {
  const { folders = scope.folders, ...item } = selected;
  if (
    !canonicalUuid(scope.id) ||
    !underRoot(folders, scope.folders) ||
    !validItem(item) ||
    !component(item.name) ||
    !fileInfo(item).supported
  )
    return invalid();
  return { action, id: scope.id, folders: [...folders], item };
}

function validItems(items: unknown, searchRoot?: string[]): items is LibraryItem[] {
  if (!Array.isArray(items) || items.length > 5000) return false;
  const paths = new Set<string>();
  for (const item of items) {
    if (!validItem(item) || !component(item.name)) return false;
    if (searchRoot) {
      if (
        !underRoot(item.folders, searchRoot) ||
        (item.folder ? item.folders.length >= 64 : !fileInfo(item).supported)
      )
        return false;
    } else if (item.folders !== undefined) return false;
    const path = item.folders ? [...item.folders, item.name].join('/') : item.name;
    if (paths.has(path)) return false;
    paths.add(path);
  }
  return true;
}

export function linkedLibrary(context: ServiceContext) {
  async function run(command: Record<string, unknown>) {
    let result: unknown;
    try {
      result = await sidecarCall('service.document-library', {
        expected_context: context,
        command,
      });
    } catch (error) {
      throw new LibraryError(error instanceof Error ? error.message : String(error));
    }
    if (!record(result)) return invalid();
    return result;
  }
  return {
    async list(): Promise<{ links: LibraryLink[]; practice: boolean }> {
      const { links, practice } = await run({ action: 'list' });
      if (
        !Array.isArray(links) ||
        links.length > 32 ||
        !links.every(validLink) ||
        typeof practice !== 'boolean'
      )
        return invalid();
      return { links, practice };
    },
    async link(): Promise<LibraryLink | null> {
      const { linked } = await run({ action: 'link' });
      if (linked === null || validLink(linked)) return linked;
      return invalid();
    },
    async unlink(id: string) {
      const result = await run({ action: 'unlink', id });
      if (result.removed !== true) return invalid();
    },
    async browse({ id, folders }: LibraryScope): Promise<LibraryContents> {
      const { items, limited, skipped } = await run({ action: 'browse', id, folders });
      if (!validItems(items) || typeof limited !== 'boolean' || !count(skipped)) return invalid();
      return { items, limited, skipped };
    },
    async search({ id, folders }: LibraryScope, signal: AbortSignal): Promise<LibrarySearch> {
      signal.throwIfAborted();
      // A Windows enumeration may finish after navigation. Ignore both late data and errors.
      const { items, limited, skipped, scannedFolders } = await run({
        action: 'search',
        id,
        folders,
      }).finally(() => signal.throwIfAborted());
      if (
        !validItems(items, folders) ||
        typeof limited !== 'boolean' ||
        !count(skipped) ||
        skipped > 12000 ||
        !count(scannedFolders) ||
        scannedFolders < 1 ||
        scannedFolders > 512
      )
        return invalid();
      return { items, limited, skipped, scannedFolders };
    },
    async preview(scope: LibraryScope, item: LibraryItem) {
      const request = fileCommand('preview', scope, item);
      return previewResult(await run(request), request.item);
    },
    async open(scope: LibraryScope, item: LibraryItem) {
      const result = await run(fileCommand('open', scope, item));
      if (result.launched !== true) return invalid();
    },
  };
}
export type LibraryClient = ReturnType<typeof linkedLibrary>;
