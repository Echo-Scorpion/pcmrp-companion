import { beforeEach, expect, it, vi } from 'vitest';
import { sidecarCall } from '../hooks/useSidecar';
import { readBookPreview } from './bookChecklist';
import { context } from './reportTestFixtures';

vi.mock('../hooks/useSidecar', () => ({ sidecarCall: vi.fn() }));
const call = vi.mocked(sidecarCall);
const onAccessLost = vi.fn();
const selection = {
  context,
  job_id: 'a'.repeat(32),
  artifact: {
    version: 1 as const,
    artifact_id: 'b'.repeat(32),
    byte_length: 3,
    page_count: 1,
    page_sizes: [[612, 792] as [number, number]],
    sha256: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
  },
};
const { job_id, artifact } = selection;
const request = { job_id, artifact_id: artifact.artifact_id, sha256: artifact.sha256, offset: 0 };
const chunk = {
  ...request,
  context,
  contract: 'companion-v1',
  byte_length: 3,
  next_offset: null,
  data_base64: 'YWJj',
};
const reply = (data: unknown, status = 200) => ({
  status,
  headers: { 'Content-Type': 'application/json' },
  bodyBase64: btoa(JSON.stringify(data)),
});

beforeEach(() => {
  call.mockReset();
  onAccessLost.mockReset();
});

it('reads the selected original for preview through the authenticated Book read only', async () => {
  call.mockResolvedValueOnce(reply(chunk));
  const bytes = await readBookPreview(selection, new AbortController().signal, onAccessLost);
  expect(new TextDecoder().decode(bytes)).toBe('abc');
  expect(call).toHaveBeenCalledTimes(1);
  expect(call).toHaveBeenCalledWith(
    'service.http',
    expect.objectContaining({ path: '/books/pdf-content', commandId: '' }),
  );
  expect(JSON.parse(call.mock.calls[0][1]?.body as string)).toEqual(request);
});

it.each([
  { job_id: 'c'.repeat(32) },
  { artifact_id: 'd'.repeat(32) },
  { sha256: 'e'.repeat(64) },
  { byte_length: 10 },
  { offset: 1 },
  { next_offset: 0 },
  { data_base64: 'YWI=' },
  { data_base64: 'YWJk' },
  { contract: 'wrong' },
])('rejects a different or incomplete original %o', async (change) => {
  call.mockResolvedValueOnce(reply({ ...chunk, ...change }));
  await expect(
    readBookPreview(selection, new AbortController().signal, onAccessLost),
  ).rejects.toThrow();
  expect(call).toHaveBeenCalledTimes(1);
  expect(onAccessLost).not.toHaveBeenCalled();
});

it.each([401, 403, 426, 200])(
  'withdraws the preview on denial or changed operator (%i)',
  async (status) => {
    call.mockResolvedValueOnce(
      reply({ ...chunk, context: { ...context, actor_sid: 'S-1-5-21-1-2-3-1002' } }, status),
    );
    await expect(
      readBookPreview(selection, new AbortController().signal, onAccessLost),
    ).rejects.toThrow();
    expect(onAccessLost).toHaveBeenCalledTimes(1);
  },
);

it('verifies the assembled bytes across the two-MiB boundary', async () => {
  const offset = 2 * 1024 * 1024;
  const fields = {
    sha256: '05e2cd266f51e241ce44af973299bedf0e786c9498ae49f0068e1194b3f55f2e',
    byte_length: offset + 3,
  };
  call
    .mockResolvedValueOnce(
      reply({ ...chunk, ...fields, next_offset: offset, data_base64: btoa('\0'.repeat(offset)) }),
    )
    .mockResolvedValueOnce(reply({ ...chunk, ...fields, offset }));
  const bytes = await readBookPreview(
    { ...selection, artifact: { ...artifact, ...fields } },
    new AbortController().signal,
    onAccessLost,
  );
  expect(bytes.byteLength).toBe(offset + 3);
  expect(new TextDecoder().decode(bytes.subarray(offset))).toBe('abc');
  expect(JSON.parse(call.mock.calls[1][1]?.body as string)).toEqual({
    ...request,
    offset,
    sha256: fields.sha256,
  });
});

it('rejects invalid metadata and a closed preview before the first read', async () => {
  const controller = new AbortController();
  await expect(
    readBookPreview(
      { ...selection, artifact: { ...artifact, page_count: 2 } },
      controller.signal,
      onAccessLost,
    ),
  ).rejects.toThrow();
  controller.abort();
  await expect(readBookPreview(selection, controller.signal, onAccessLost)).rejects.toThrow();
  expect(call).not.toHaveBeenCalled();
});
