import { beforeEach, expect, it, vi } from 'vitest';
import { sidecarCall } from '../../hooks/useSidecar';
import { chooseModel, type ModelRequest } from './model';
import { writingPack } from './writingPack';

vi.mock('../../hooks/useSidecar', () => ({ sidecarCall: vi.fn() }));
const call = vi.mocked(sidecarCall);
const context = {
  instance_id: '11111111-1111-4111-8111-111111111111',
  actor_sid: 'S-1-5-21-1-2-3-1001',
};
const owner = { context, supervise: true, procedures: true, valid: () => true };
const method = 'service.procedure.translate';
const ask: ModelRequest = { kind: 'polish', language: 'en', text: 'Check the label.' };
const options = ['Verify the label.', 'Confirm the label.', 'Please check the label.'];
beforeEach(() => call.mockReset());

it('checks the local capability without sending the text and accepts no installer or fallback service', async () => {
  const native = writingPack(owner);
  const browser = { availability: vi.fn(async () => 'unavailable' as const), generate: vi.fn() };
  call.mockResolvedValueOnce({ available: true });
  expect((await chooseModel([browser, native], ask)).model).toBe(native);
  expect(call).toHaveBeenCalledWith(method, {
    expected_context: context,
    command: { action: 'writer_status', kind: 'polish', language: 'en' },
  });
  call.mockResolvedValueOnce({ available: true }).mockResolvedValueOnce({ options });
  expect(await native.generate(ask, new AbortController().signal)).toEqual({
    kind: 'polish',
    options,
  });
  expect(call).toHaveBeenLastCalledWith(method, {
    expected_context: context,
    command: { action: 'draft', request: ask, id: expect.any(String) },
  });
  expect(call).toHaveBeenCalledTimes(3);
});

it('separates course and procedure permissions and limits the pack to English', async () => {
  for (const change of [{ valid: () => false }, { supervise: false }]) {
    const pack = writingPack({ ...owner, ...change });
    expect(await pack.availability(ask)).toBe('unavailable');
    await expect(pack.generate(ask, new AbortController().signal)).rejects.toThrow();
  }
  const pack = writingPack({ ...owner, procedures: false });
  expect(await pack.availability({ kind: 'quiz', language: 'en' })).toBe('unavailable');
  expect(await pack.availability({ ...ask, language: 'es' })).toBe('unavailable');
  expect(await pack.availability({ kind: 'translate', language: 'en', target: 'es' })).toBe(
    'unavailable',
  );
  expect(call).not.toHaveBeenCalled();
});

it('prevents a late result from surviving revoked access, hiding the page or cancellation', async () => {
  for (const revoke of [true, false]) {
    const stop = new AbortController();
    let valid = true;
    const pack = writingPack({ ...owner, valid: () => valid });
    call
      .mockResolvedValueOnce({ available: true })
      .mockImplementationOnce(async () => {
        if (revoke) valid = false;
        else stop.abort();
        return { options };
      })
      .mockResolvedValueOnce(null);
    await expect(pack.generate(ask, stop.signal)).rejects.toThrow();
    if (!revoke) {
      const sent = call.mock.calls[1][1] as { command: { id: string } };
      expect(call).toHaveBeenLastCalledWith(method, {
        expected_context: context,
        command: { action: 'cancel', id: sent.command.id },
      });
    }
    call.mockReset();
  }
});

it('accepts no arbitrary photos and transmits no encoded source files or file names', async () => {
  const pack = writingPack(owner);
  call.mockResolvedValue({ available: true });
  for (const image of [
    new Blob([], { type: 'image/png' }),
    new Blob(['bad'], { type: 'image/svg+xml' }),
    new Blob([new Uint8Array(2_097_153)], { type: 'image/jpeg' }),
  ]) {
    await expect(
      pack.generate(
        { kind: 'reason', language: 'en', keyPoints: 'Check the tray.', image },
        new AbortController().signal,
      ),
    ).rejects.toThrow();
  }
  expect(JSON.stringify(call.mock.calls)).not.toMatch(/draft|Check the tray/);
});
