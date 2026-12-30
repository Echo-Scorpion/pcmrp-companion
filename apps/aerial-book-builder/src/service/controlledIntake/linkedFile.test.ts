import { createHash } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import type { LibraryItem } from '../linkedLibrary';
import { bindCopy, identifyCopy } from './linkedFile';
import { LibraryError } from '../linkedLibrary';

const pdf = '%PDF-1.4\ntraining part\n';
const preview = { kind: 'pdf', data: btoa(pdf) } as const;
const item: LibraryItem = {
  name: 'DW-26-A.pdf',
  folder: false,
  modified: 13,
  bytes: pdf.length,
  version: '130000-23',
  onlineOnly: false,
  folders: ['Fixtures', 'Press 2'],
};

it('identifies the rendered leaf and exact file digest without retaining bytes or a folder path', async () => {
  expect(await identifyCopy(item, preview)).toEqual({
    name: 'DW-26-A.pdf',
    file: {
      media_type: 'application/pdf',
      byte_length: pdf.length,
      sha256: createHash('sha256').update(pdf).digest('hex'),
    },
  });
});

it('refuses anything except an exact safe name, type, byte count and version within the intake limit', async () => {
  for (const change of [
    { name: 'DW-26-A.jpg' },
    { name: 'DW-26-A.docx' },
    { name: 'dir/DW-26-A.pdf' },
    { name: ' DW-26-A.pdf' },
    { name: 'password=something.pdf' },
    { name: 'a'.repeat(117) + '.pdf' },
    { name: 'file\u202e.pdf' },
    { version: '' },
    { folder: true },
    { bytes: pdf.length - 1 },
    { bytes: 8 * 1024 * 1024 + 1 },
  ]) {
    await expect(identifyCopy({ ...item, ...change }, preview)).rejects.toThrow();
  }
  await expect(identifyCopy(item, { kind: 'text', text: pdf, truncated: false })).rejects.toThrow();
  await expect(
    identifyCopy(item, { kind: 'pdf', data: btoa(pdf.replace('PDF', 'TXT')) }),
  ).rejects.toThrow();
});

it.each([
  ['png', 'PNG', '\x89PNG\r\n\x1a\n'],
  ['jpeg', 'JPG', '\xff\xd8\xff'],
  ['jpeg', 'jpeg', '\xff\xd8\xff'],
] as const)('accepts the original %s bytes for .%s', async (kind, extension, bytes) => {
  const identity = await identifyCopy(
    { ...item, name: 'Jig.' + extension, bytes: bytes.length },
    { kind, data: btoa(bytes) },
  );
  expect(identity.file.media_type).toBe('image/' + kind);
  expect(identity.file.sha256).toBe(createHash('sha256').update(bytes, 'latin1').digest('hex'));
});

const scope = { id: '123', folders: ['Fixtures'] };

it('reads the selected subfolder hit again on each use and blocks even a same-size substitution', async () => {
  const identity = await identifyCopy(item, preview);
  const read = vi.fn(async () => ({ ...preview, data: btoa(pdf) }));
  const copy = bindCopy(identity, scope, item, read, async () => true);
  const result = await copy.read(new AbortController().signal);
  expect(read).toHaveBeenCalledWith(scope, item);
  expect(new TextDecoder().decode(result.bytes)).toBe(pdf);
  read.mockResolvedValueOnce({ ...preview, data: btoa(pdf.replace('part', 'bolt')) });
  await expect(copy.read(new AbortController().signal)).rejects.toThrow(/changed/);
  read.mockRejectedValueOnce(new LibraryError('library-changed'));
  await expect(copy.read(new AbortController().signal)).rejects.toThrow(/changed/);
  expect(read).toHaveBeenCalledTimes(3);
});

it('rejects a changed name, revoked permission and a late read after navigation', async () => {
  const identity = await identifyCopy(item, preview);
  const controller = new AbortController();
  const read = vi.fn(async () => preview);
  const allowed = vi.fn(async () => true);
  const other = bindCopy(identity, scope, { ...item, name: 'Other.pdf' }, read, allowed);
  await expect(other.read(controller.signal)).rejects.toThrow(/changed/);
  const copy = bindCopy(identity, scope, item, read, allowed);
  allowed.mockResolvedValueOnce(false);
  await expect(copy.read(controller.signal)).rejects.toThrow(/access/i);
  expect(read).not.toHaveBeenCalled();
  read.mockImplementationOnce(async () => {
    allowed.mockResolvedValueOnce(false);
    return preview;
  });
  await expect(copy.read(controller.signal)).rejects.toThrow(/access/i);
  read.mockImplementationOnce(async () => {
    controller.abort();
    return preview;
  });
  await expect(copy.read(controller.signal)).rejects.toThrow();
});
