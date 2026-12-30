import { beforeEach, expect, it, vi } from 'vitest';
import { sidecarCall } from '../hooks/useSidecar';
import { cachedPdf, downloadPdf, openPdf, savePdf } from './artifacts';

vi.mock('../hooks/useSidecar', () => ({ sidecarCall: vi.fn() }));
const call = vi.mocked(sidecarCall);
const id = '22222222-2222-4222-8222-222222222222';
const local = { reportId: id, pages: 2, length: 100, sha256: 'ab'.repeat(32) };
beforeEach(() => call.mockReset());

it('requires native retention after the generated-client PDF download', async () => {
  call
    .mockResolvedValueOnce({
      status: 200,
      bodyBase64: btoa('%PDF-fixture'),
      headers: {
        'Content-Type': 'application/pdf',
        'X-PCMRP-Local-Artifact': id,
      },
    })
    .mockResolvedValueOnce(local);
  expect(await downloadPdf(id)).toEqual(local);
  expect(call.mock.calls[0]).toEqual([
    'pilot.http',
    {
      method: 'GET',
      path: `/reports/${id}/artifact`,
      contract: 'pilot-v2',
      commandId: '',
      cursor: '',
      contentType: '',
      body: '',
    },
  ]);
  expect(call.mock.calls[1]).toEqual(['pilot.artifact.status', { reportId: id }]);
});

it('does not claim download success when native retention was not confirmed', async () => {
  call.mockResolvedValueOnce({
    status: 200,
    bodyBase64: btoa('%PDF-fixture'),
    headers: {
      'Content-Type': 'application/pdf',
    },
  });
  await expect(downloadPdf(id)).rejects.toThrow('not retained');
  expect(call).toHaveBeenCalledTimes(1);
});

it('opens and saves locally by Report identity without sending bytes or a path', async () => {
  call
    .mockResolvedValueOnce(local)
    .mockResolvedValueOnce({ launched: true })
    .mockResolvedValueOnce({ saved: false });
  expect(await cachedPdf(id)).toEqual(local);
  await openPdf(id);
  expect(await savePdf(id)).toBe(false);
  expect(call.mock.calls).toEqual([
    ['pilot.artifact.status', { reportId: id }],
    ['pilot.artifact.open', { reportId: id }],
    ['pilot.artifact.save', { reportId: id }],
  ]);
});

it.each([
  { ...local, reportId: 'other' },
  { ...local, length: 1048577 },
  { ...local, pages: 0 },
  { ...local, path: 'elsewhere' },
])('rejects invalid native metadata', async (value) => {
  call.mockResolvedValueOnce(value);
  await expect(cachedPdf(id)).rejects.toThrow('Invalid retained');
});

it('serializes a list of cache checks and still starts a fresh read after an older one fails', async () => {
  let release!: () => void;
  call
    .mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          release = () => reject(new Error('Changed file'));
        }),
    )
    .mockResolvedValueOnce(local);
  const first = cachedPdf(id).catch(() => null);
  const second = cachedPdf(id);
  await vi.waitFor(() => expect(call).toHaveBeenCalledTimes(1));
  release();
  expect(await first).toBe(null);
  expect(await second).toEqual(local);
  expect(call).toHaveBeenCalledTimes(2);
});
