import { expect, it, vi } from 'vitest';
import type { ControlledClient } from '../controlledClient';
import type { LibraryDetail, LibraryItem } from '../controlledLibrary';
import { copySelections, portraitCopies } from './pick';
const file = { sha256: '1'.repeat(64), byte_length: 4, media_type: 'application/pdf' as const };
const publication = {
  code: 'DOC-000008',
  label: 'B',
  revision: '2',
  latest_revision: '2',
  status: 'current',
  withdrawn: null,
};
const row = { publication, card: { file } } as LibraryItem;
const current = { publication, definition: { file } } as LibraryDetail;

it('checks the current revision again after fetching the bytes and discards withdrawn choices', async () => {
  const read = vi
    .fn()
    .mockResolvedValueOnce(current)
    .mockResolvedValueOnce({ ...current, publication: { ...publication, status: 'withdrawn' } });
  const original = vi.fn().mockResolvedValue({ file, bytes: new Uint8Array(4) });
  const client = { read, original } as unknown as ControlledClient;
  await expect(
    copySelections(client, [row], ['application/pdf'], new AbortController().signal),
  ).rejects.toThrow(/changed/);
  expect(read).toHaveBeenCalledTimes(2);
  expect(original).toHaveBeenCalledOnce();
});

it('filters wrong types and swapped content before downloading, then returns the named approved revision', async () => {
  const read = vi.fn().mockResolvedValue(current);
  const original = vi.fn().mockResolvedValue({ file, bytes: new Uint8Array(4) });
  const client = { read, original } as unknown as ControlledClient;
  const signal = new AbortController().signal;
  await expect(copySelections(client, [row], ['image/png'], signal)).rejects.toThrow();
  const other = { ...row, card: { file: { ...file, sha256: '2'.repeat(64) } } } as LibraryItem;
  await expect(copySelections(client, [other], ['application/pdf'], signal)).rejects.toThrow();
  expect(original).not.toHaveBeenCalled();
  const [selected] = await copySelections(client, [row], ['application/pdf'], signal);
  expect([selected.name, selected.size, selected.type]).toEqual([
    'DOC-000008_Rev-B.pdf',
    4,
    'application/pdf',
  ]);
});

it('uses only explicitly matched IDs for employee photo copies and preserves leading zeros', () => {
  const photo = new File([new Uint8Array([1, 2, 3])], 'DW-15_Rev-B.jpg', { type: 'image/jpeg' });
  expect(() => portraitCopies([photo], [''])).toThrow();
  expect(() => portraitCopies([photo, photo], ['007', '007'])).toThrow();
  expect(() => portraitCopies([photo], ['../person'])).toThrow();
  const [copy] = portraitCopies([photo], ['007']);
  expect(copy.name).toBe('007.jpg');
  expect(copy.size).toBe(3);
  expect(photo.name).toBe('DW-15_Rev-B.jpg');
});
