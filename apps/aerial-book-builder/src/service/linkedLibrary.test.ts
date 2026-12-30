import { beforeEach, expect, it, vi } from 'vitest';
import { sidecarCall } from '../hooks/useSidecar';
import { linkedLibrary } from './linkedLibrary';
import { browseFiles, fileInfo } from './linkedLibraryFiles';

vi.mock('../hooks/useSidecar', () => ({ sidecarCall: vi.fn() }));
const invoke = vi.mocked(sidecarCall);
const context = {
  actor_sid: 'S-1-5-21-1-2-3-8',
  instance_id: '48bcde33-59d9-4829-8d7a-34d95d3801c6',
};
const folder = {
  id: '7b7fcefc-3456-41d9-8775-3d66be42163e',
  name: 'Engineering',
  parent: 'Company',
};
const item = {
  folder: false,
  name: 'Project 123.xlsx',
  bytes: 2048,
  version: '1234-2048',
  onlineOnly: true,
  modified: 1234,
};
beforeEach(() => invoke.mockReset());

it('searches below the chosen folder and opens the correct original when names repeat', async () => {
  const desk = linkedLibrary(context);
  const scope = { id: folder.id, folders: ['Shop orders'] };
  const items = ['Weld', 'Assembly'].map((name) => ({
    ...item,
    folders: ['Shop orders', name, 'Fixtures'],
  }));
  invoke
    .mockResolvedValueOnce({ items, scannedFolders: 5, limited: false, skipped: 0 })
    .mockResolvedValueOnce({
      kind: 'office',
      sections: [{ title: 'Sheet 1', rows: [['Selected copy']] }],
      truncated: false,
    })
    .mockResolvedValueOnce({ launched: true });
  const results = await desk.search(scope, new AbortController().signal);
  expect(results.items).toEqual(items);
  expect(invoke).toHaveBeenCalledTimes(1);
  await desk.preview(scope, results.items[1]);
  await desk.open(scope, results.items[0]);
  expect(invoke.mock.calls.map(([, input]) => input)).toEqual([
    { expected_context: context, command: { action: 'search', ...scope } },
    {
      expected_context: context,
      command: {
        action: 'preview',
        id: folder.id,
        folders: ['Shop orders', 'Assembly', 'Fixtures'],
        item,
      },
    },
    {
      expected_context: context,
      command: {
        action: 'open',
        id: folder.id,
        folders: ['Shop orders', 'Weld', 'Fixtures'],
        item,
      },
    },
  ]);
});

it('rejects search results outside the requested branch and unsafe path components', async () => {
  const desk = linkedLibrary(context);
  const scope = { id: folder.id, folders: ['Shop orders'] };
  for (const folders of [
    [],
    ['Another team'],
    ['Shop orders', '..'],
    ['Shop orders', 'Weld/Shop'],
    ['Shop orders', 'C:\\'],
    ['Shop orders', 'CON'],
    ['Shop orders', ...Array<string>(64).fill('Part')],
  ]) {
    const hit = { ...item, folders };
    invoke.mockResolvedValueOnce({ items: [hit], limited: false, skipped: 0, scannedFolders: 2 });
    await expect(desk.search(scope, new AbortController().signal)).rejects.toMatchObject({
      code: 'library-invalid-response',
    });
    await expect(desk.open(scope, hit)).rejects.toMatchObject({ code: 'library-invalid-response' });
  }
  expect(invoke).toHaveBeenCalledTimes(7);
});

it('does not accept blocked or ambiguous hits in a subfolder response', async () => {
  const desk = linkedLibrary(context);
  const scope = { id: folder.id, folders: [] };
  const found = { ...item, folders: ['Fixtures'] };
  for (const items of [
    [found, found],
    [{ ...found, name: 'Macro.xlsm' }],
    [{ ...found, name: '~$Lock.xlsx' }],
    [{ ...found, name: 'Shortcut.lnk' }],
    [{ ...found, name: 'Data.txt:stream' }],
  ]) {
    invoke.mockResolvedValueOnce({ items, limited: false, skipped: 0, scannedFolders: 2 });
    await expect(desk.search(scope, new AbortController().signal)).rejects.toMatchObject({
      code: 'library-invalid-response',
    });
  }
});

it('ignores a canceled scan even when its reply fails after a different search completes', async () => {
  const desk = linkedLibrary(context);
  const scope = { id: folder.id, folders: [] };
  const old = new AbortController();
  let rejectOld!: (reason: string) => void;
  invoke.mockReturnValueOnce(
    new Promise((_, reject) => {
      rejectOld = reject;
    }),
  );
  const pending = desk.search(scope, old.signal);
  old.abort();
  const current = { items: [], limited: true, skipped: 3, scannedFolders: 4 };
  invoke.mockResolvedValueOnce(current);
  await expect(desk.search(scope, new AbortController().signal)).resolves.toEqual(current);
  rejectOld('library-denied');
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  await expect(desk.search(scope, old.signal)).rejects.toMatchObject({ name: 'AbortError' });
  expect(invoke).toHaveBeenCalledTimes(2);
});

it('links a chosen library, browses folders and reads a workbook without launching Office', async () => {
  const desk = linkedLibrary(context);
  invoke
    .mockResolvedValueOnce({ linked: folder })
    .mockResolvedValueOnce({ items: [item], limited: false, skipped: 0 })
    .mockResolvedValueOnce({
      kind: 'office',
      sections: [
        {
          title: 'Cut list',
          rows: [
            ['Part', 'Qty'],
            ['00123', '3'],
          ],
        },
      ],
      truncated: false,
    });
  expect(await desk.link()).toEqual(folder);
  const scope = { id: folder.id, folders: ['Shop orders'] };
  expect((await desk.browse(scope)).items).toEqual([item]);
  const preview = await desk.preview(scope, item);
  expect(preview).toMatchObject({
    kind: 'office',
    sections: [
      {
        title: 'Cut list',
        rows: [
          ['Part', 'Qty'],
          ['00123', '3'],
        ],
      },
    ],
  });
  expect(invoke.mock.calls.map(([, input]) => input)).toEqual([
    { expected_context: context, command: { action: 'link' } },
    { expected_context: context, command: { action: 'browse', ...scope } },
    { expected_context: context, command: { action: 'preview', ...scope, item } },
  ]);
});

it('narrows repeated results by their containing folder, name and type together', () => {
  const press = { ...item, folders: ['Fixtures', 'Press 12'] };
  const weld = { ...item, folders: ['Fixtures', 'Press 2'] };
  const rows = [press, weld, { ...press, name: 'Project 123.docx' }];
  expect(browseFiles(rows, 'Press 2 & 123 & Excel', 'office', 'name')).toEqual([weld]);
  expect(browseFiles(rows, 'Project & Excel', 'any', 'name')).toEqual([weld, press]);
});

it('searches file names and types with the same & search as Inventory', () => {
  const files = [
    item,
    { ...item, name: 'Project 4.docx' },
    { ...item, name: 'Extra jigs.xlsx' },
    { ...item, name: 'Project 1', folder: true },
  ];
  expect(browseFiles(files, 'PROJECT & Excel', 'any', 'name').map((f) => f.name)).toEqual([
    'Project 123.xlsx',
  ]);
  expect(browseFiles(files, '', 'office', 'name').map((f) => f.name)).toEqual([
    'Extra jigs.xlsx',
    'Project 4.docx',
    'Project 123.xlsx',
  ]);
  expect(browseFiles(files, '', 'any', 'name')[0].folder).toBe(true);
  expect(fileInfo({ ...item, name: 'CAD export.xlsm' }).supported).toBe(false);
  expect(fileInfo({ ...item, name: 'folded arms.pptx' }).editor).toBe('PowerPoint');
});

it('distinguishes a canceled picker from a removed link and rejects stale or unauthorized results', async () => {
  const desk = linkedLibrary(context);
  const scope = { id: folder.id, folders: [] };
  invoke
    .mockResolvedValueOnce({ linked: null })
    .mockResolvedValueOnce({ removed: true })
    .mockRejectedValueOnce('library-changed')
    .mockRejectedValueOnce('library-denied');
  expect(await desk.link()).toBeNull();
  await desk.unlink(folder.id);
  await expect(desk.open(scope, item)).rejects.toThrow(/changed/);
  await expect(desk.preview(scope, item)).rejects.toMatchObject({ code: 'library-denied' });
});

it('never turns an unexpected file type into browser content or an automatic retry', async () => {
  const desk = linkedLibrary(context);
  const scope = { id: folder.id, folders: [] };
  invoke
    .mockResolvedValueOnce({ kind: 'html', data: '<p>Not a preview</p>' })
    .mockResolvedValueOnce({
      kind: 'office',
      sections: [{ title: 'Orders', rows: [[{}]] }],
      truncated: false,
    })
    .mockResolvedValueOnce({ launched: false });
  await expect(desk.preview(scope, item)).rejects.toThrow();
  await expect(desk.preview(scope, item)).rejects.toThrow();
  await expect(desk.open(scope, item)).rejects.toThrow();
  expect(invoke).toHaveBeenCalledTimes(3);
});
