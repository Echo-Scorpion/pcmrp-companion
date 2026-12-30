import { beforeEach, expect, it, vi } from 'vitest';
import { sidecarCall } from '../hooks/useSidecar';
import { linkedLibrary, type LibraryItem, type LibraryScope } from './linkedLibrary';
import { browseFiles, fileInfo, fileKey, filePage } from './linkedLibraryFiles';

vi.mock('../hooks/useSidecar', () => ({ sidecarCall: vi.fn() }));
const invoke = vi.mocked(sidecarCall);
const context = {
  actor_sid: 'S-1-5-21-1-2-3-4',
  instance_id: 'cddf6e35-3659-44ec-be64-50fcb231237c',
};
const root: LibraryScope = { id: 'abb45d6f-4441-4207-8657-16a15f3ac32a', folders: ['Fixture'] };
const desk = linkedLibrary(context);
const item: LibraryItem = {
  folder: false,
  name: 'Press 1.xlsx',
  version: '400-5',
  modified: 400,
  bytes: 5,
  onlineOnly: false,
};
const invalid = { code: 'library-invalid-response' };
const formats = {
  docx: 'office',
  xlsx: 'office',
  pptx: 'office',
  pdf: 'pdf',
  jpg: 'jpeg',
  jpeg: 'jpeg',
  png: 'png',
  txt: 'text',
  csv: 'text',
} as const;
const replies = {
  office: {
    kind: 'office',
    sections: [{ title: 'Fixture', rows: [['0012', 'é']] }],
    truncated: false,
  },
  text: { kind: 'text', text: '0012', truncated: false },
  pdf: { kind: 'pdf', data: btoa('%PDF-') },
  jpeg: { kind: 'jpeg', data: btoa('\xff\xd8\xff12') },
  png: { kind: 'png', data: btoa('\x89PNG\r') },
};

beforeEach(() => invoke.mockReset());

it('visits every sorted file once in each direction and never focuses an empty results page', () => {
  expect(filePage(0, 0)).toEqual({ cursor: 0, start: 0, end: 0 });
  for (const count of [1, 2, 99, 100, 101, 199, 200, 201, 4999, 5000]) {
    const expected = Array.from({ length: count }, (_, i) => i);
    const pages = Array.from({ length: Math.ceil(count / 100) }, (_, i) =>
      expected.slice(i * 100, i * 100 + 100),
    );
    for (const key of ['ArrowUp', 'ArrowDown'] as const) {
      const first = key === 'ArrowDown' ? 0 : count - 1;
      let position = first;
      const visited = [];
      for (let i = 0; i < count; i++) {
        const { cursor, start, end } = filePage(position, count);
        if (cursor < start || cursor >= end || end - start > 100 || end > count)
          throw Error('Focus outside the displayed page');
        visited.push(cursor);
        position = fileKey(key, cursor, count)!;
      }
      expect(visited).toEqual(key === 'ArrowDown' ? expected : expected.slice().reverse());
      expect(filePage(position, count).cursor).toBe(visited.at(-1));
    }
    for (const [i, entries] of pages.entries()) {
      const current = entries[0];
      const { start, end } = filePage(current, count);
      expect(expected.slice(start, end)).toEqual(entries);
      const move = (key: string) => filePage(fileKey(key, current, count)!, count).cursor;
      expect(move('Home')).toBe(0);
      expect(move('End')).toBe(count - 1);
      expect(move('PageUp')).toBe(pages[i - 1]?.[0] ?? 0);
      expect(move('PageDown')).toBe(pages[i + 1]?.[0] ?? count - 1);
      expect(fileKey('Enter', current, count)).toBeUndefined();
    }
  }
});

it('keeps every repeated filename bound to its selected branch across sort and open', async () => {
  for (const depth of [1, 2, 63, 64]) {
    const folders = Array.from({ length: depth }, (_, i) => (i ? 'Stage ' + i : 'Fixture'));
    const results = ['2', '12', '1'].map((n, i) => ({
      ...item,
      modified: 90 - i,
      bytes: 20 + i,
      version: n,
      folders: [...folders, 'Tool ' + n].slice(-depth),
    }));
    const scope = { ...root, folders: folders.slice(1) };
    invoke.mockResolvedValueOnce({ items: results, scannedFolders: 4, limited: false, skipped: 0 });
    const { items } = await desk.search(scope, new AbortController().signal);
    for (const [sort, expected] of [
      ['name', ['1', '2', '12']],
      ['recent', ['2', '12', '1']],
      ['size', ['1', '12', '2']],
    ] as const) {
      const visible = browseFiles(items, 'Press & Excel', 'office', sort);
      expect(visible.map(({ version }) => version)).toEqual(expected);
      expect(browseFiles(items, 'Tool 2 & Excel', 'office', sort)).toEqual([results[0]]);
      for (const hit of visible) {
        const { folders: location, ...leaf } = results.find((r) => r.version === hit.version)!;
        invoke.mockResolvedValueOnce({ launched: true });
        await desk.open(scope, hit);
        expect(invoke).toHaveBeenLastCalledWith('service.document-library', {
          expected_context: context,
          command: { action: 'open', id: root.id, folders: location, item: leaf },
        });
      }
    }
    expect(items).toEqual(results);
  }
});

it('blocks ambiguous browse entries and never asks Windows to open an unsupported selection', async () => {
  const invalidNames = [
    '',
    '..',
    'x.',
    'x ',
    '~$temp.docx',
    'A\\file.pdf',
    '/A.pdf',
    'D:plan.pdf',
    'part\u202E.pdf',
    'x'.repeat(252) + '.pdf',
    ...['NUL', 'prn', 'lpt1', 'cOm¹', 'aux ', 'CONOUT$'].map((s) => s + '.txt'),
  ];
  for (const items of [[item, item], ...invalidNames.map((name) => [{ ...item, name }])]) {
    invoke.mockResolvedValueOnce({ items, skipped: 0, limited: false });
    await expect(desk.browse(root)).rejects.toMatchObject(invalid);
  }
  const blocked = [
    'Start.xlsm',
    'Power.pps',
    'Mark.exe',
    'x.lnk',
    'a.pdf.bat',
    'x.doc',
    'a.hta',
    'instructions',
  ];
  const list = blocked.map((name) => ({ ...item, name }));
  invoke.mockResolvedValueOnce({ items: list, skipped: 0, limited: false });
  expect((await desk.browse(root)).items.every((row) => !fileInfo(row).supported)).toBe(true);
  invoke.mockClear();
  for (const bad of [
    ...list,
    { ...item, folder: true },
    { ...item, version: '' },
    { ...item, folders: ['Another'] },
    { ...item, bytes: -1 },
    ...invalidNames.map((name) => ({ ...item, name })),
    ...invalidNames.map((name) => ({ ...item, folders: [...root.folders, name] })),
  ]) {
    for (const action of ['open', 'preview'] as const)
      await expect(desk[action](root, bad)).rejects.toMatchObject(invalid);
  }
  expect(invoke).not.toHaveBeenCalled();
});

it('binds each preview to the selected file type and binary size before display', async () => {
  for (const [extension, expected] of Object.entries(formats)) {
    for (const suffix of [extension, extension.toUpperCase()]) {
      const selected = { ...item, name: 'Shift report.' + suffix };
      for (const [kind, reply] of Object.entries(replies)) {
        invoke.mockResolvedValueOnce(reply);
        const response = desk.preview(root, selected);
        if (kind === expected) await expect(response).resolves.toEqual(reply);
        else await expect(response).rejects.toMatchObject(invalid);
      }
      if (expected !== 'text' && expected !== 'office') {
        for (const delta of [-1, 1]) {
          invoke.mockResolvedValueOnce(replies[expected]);
          await expect(
            desk.preview(root, { ...selected, bytes: item.bytes + delta }),
          ).rejects.toMatchObject(invalid);
        }
      }
    }
  }
});

it('enforces the native Office budget over all tabs using UTF-8 bytes and total row count', async () => {
  const section = (rows: number, value: string) => ({
    title: 'Tab',
    rows: Array.from({ length: rows }, () => [value]),
  });
  for (const symbol of ['a', 'é', '🚧']) {
    const bytes = new TextEncoder().encode(symbol).length;
    const cell = symbol.repeat(4096 / bytes);
    for (const delta of [-1, 0, 1]) {
      for (const sections of [
        [section(150, 'a'), section(150 + delta, 'b')],
        [section(1, symbol.repeat(4096 / bytes + delta))],
        [
          section(32, cell),
          section(31, cell),
          section(1, cell.slice(symbol.length)),
          section(1, 'x'.repeat(bytes + delta)),
        ],
      ]) {
        const reply = { ...replies.office, sections };
        invoke.mockResolvedValueOnce(reply);
        const response = desk.preview(root, item);
        if (delta > 0) await expect(response).rejects.toMatchObject(invalid);
        else await expect(response).resolves.toEqual(reply);
      }
    }
  }
});

it('discards late folder scans at every cancellation boundary including a late denial', async () => {
  for (const stop of ['before', 'during', 'never']) {
    for (const outcome of ['ok', 'library-denied', 'library-changed']) {
      invoke.mockReset();
      let complete!: () => void;
      const page = { items: [], scannedFolders: 1, limited: false, skipped: 0 };
      invoke.mockImplementationOnce(async () => {
        await new Promise<void>((resolve) => {
          complete = resolve;
        });
        if (outcome !== 'ok') throw new Error(outcome);
        return page;
      });
      const scan = new AbortController();
      if (stop === 'before') scan.abort();
      const pending = desk.search(root, scan.signal);
      if (stop === 'during') scan.abort();
      if (stop !== 'before') complete();
      if (stop !== 'never') await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
      else if (outcome === 'ok') await expect(pending).resolves.toEqual(page);
      else await expect(pending).rejects.toMatchObject({ code: outcome });
      expect(invoke).toHaveBeenCalledTimes(stop === 'before' ? 0 : 1);
    }
  }
});
