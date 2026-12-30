import { beforeEach, expect, it, vi } from 'vitest';
import { sidecarCall } from '../hooks/useSidecar';
import { procedureWord } from './procedureWord';

vi.mock('../hooks/useSidecar', () => ({ sidecarCall: vi.fn() }));
const call = vi.mocked(sidecarCall);
const context = {
  actor_sid: 'S-1-5-21-1-2-3-9',
  instance_id: '48bcde33-59d9-4829-8d7a-34d95d3801c6',
};
const read = procedureWord(context);
const file = (name = 'Fixture.docx') => new File([new Uint8Array([80, 75, 3, 4])], name);
const signal = () => new AbortController().signal;
beforeEach(() => call.mockReset());

it('extracts the selected file in memory and never sends a path or a service write', async () => {
  call.mockResolvedValueOnce({ paragraphs: ['Place the clip', 'Teeth\tFace up'] });
  expect(await read(file(), signal())).toEqual(['Place the clip', 'Teeth\tFace up']);
  expect(call).toHaveBeenCalledExactlyOnceWith('service.procedure.read-word', {
    expected_context: context,
    data: 'UEsDBA==',
  });
});
it('requires a Word file, bounded length and a live editor', async () => {
  const abort = new AbortController();
  abort.abort();
  await expect(read(file(), abort.signal)).rejects.toMatchObject({ name: 'AbortError' });
  await expect(read(file('Guide.docm'), signal())).rejects.toThrow(/DOCX/);
  await expect(read({ name: 'Sample.docx', size: 16777217 } as File, signal())).rejects.toThrow(
    /16 MB/,
  );
  expect(call).not.toHaveBeenCalled();
});
it('cancellation ignores late extraction, and permission and size errors explain the next action', async () => {
  const abort = new AbortController();
  call.mockImplementationOnce(async () => {
    abort.abort();
    return { paragraphs: ['No longer current'] };
  });
  await expect(read(file(), abort.signal)).rejects.toMatchObject({ name: 'AbortError' });
  call.mockRejectedValueOnce('library-denied');
  await expect(read(file(), signal())).rejects.toThrow(/access/i);
  call.mockRejectedValueOnce('procedure-length');
  await expect(read(file(), signal())).rejects.toThrow(/smaller/);
  call.mockResolvedValueOnce({ paragraphs: [null] });
  await expect(read(file(), signal())).rejects.toThrow(/read/);
});
