import { expect, it, vi } from 'vitest';
import { readManual } from './reader';
import type { ProcedureResponse, ControlledDetail } from '../generated/types.gen';
import type { Original } from '../controlledClient';

const manual = {
  code: 'SOP-4',
  revision: '3',
  page: 1,
  manual: true as const,
  sha256: 'b'.repeat(64),
};
const selected = { procedure_id: 'WORK', revision: '7', status: 'approved' };
const page = {
  publication: { ...manual, status: 'current', kind: 'sop', latest_revision: '3' },
  definition: { pages: 3, file: { sha256: manual.sha256, media_type: 'application/pdf' } },
} as unknown as ControlledDetail;
const current = {
  manual,
  selected,
  current: selected,
  content: { procedure_id: 'WORK', steps: [{}] },
} as unknown as ProcedureResponse;
const signal = new AbortController().signal;
const practice = () => ({
  valid: vi.fn(() => true),
  procedure: vi.fn(async () => current),
  document: vi.fn(async () => page),
  original: vi.fn(
    async () =>
      ({ encoded: 'checked', file: page.definition.file, bytes: new Uint8Array() }) as Original,
  ),
});

it('checks the signed procedure and original before and after loading an approved manual', async () => {
  const api = practice();
  expect(await readManual(manual, api, signal)).toMatchObject({ encoded: 'checked' });
  expect(api.procedure).toHaveBeenCalledTimes(2);
  expect(api.document).toHaveBeenCalledTimes(2);
  expect(api.original).toHaveBeenCalledOnce();
});
it('never substitutes a private source page, superseded revision or a late original after loss of access', async () => {
  for (const mode of ['access', 'private', 'superseded', 'lost', 'changed', 'wrong']) {
    const api = practice();
    if (mode === 'access') api.valid.mockReturnValue(false);
    if (mode === 'private') api.procedure.mockResolvedValue({ ...current, manual: null });
    if (mode === 'superseded')
      api.document.mockResolvedValue({
        ...page,
        publication: { ...page.publication, status: 'superseded' },
      });
    if (mode === 'lost')
      api.procedure.mockResolvedValueOnce(current).mockResolvedValue({ ...current, manual: null });
    if (mode === 'changed')
      api.document
        .mockResolvedValueOnce(page)
        .mockResolvedValue({ ...page, publication: { ...page.publication, latest_revision: '5' } });
    if (mode === 'wrong')
      api.original.mockResolvedValue({
        encoded: 'test',
        bytes: new Uint8Array(),
        file: { ...page.definition.file!, sha256: 'c'.repeat(64) },
      });
    await expect(readManual(manual, api, signal)).rejects.toThrow();
    if (['access', 'private', 'superseded'].includes(mode))
      expect(api.original).not.toHaveBeenCalled();
  }
});
