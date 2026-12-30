import { beforeEach, expect, it, vi } from 'vitest';
import { sidecarCall } from '../../hooks/useSidecar';
import { chooseModel, type ModelRequest } from './model';
import { translationPack, extraLanguages, languagePackStatus, downloadLanguages } from './pack';
vi.mock('../../hooks/useSidecar', () => ({ sidecarCall: vi.fn() }));
const call = vi.mocked(sidecarCall);
const context = {
  instance_id: '11111111-1111-4111-8111-111111111111',
  actor_sid: 'S-1-5-21-1-2-3-1001',
};
const owner = { context, supervise: true, valid: () => true };
const capability = { kind: 'translate' as const, language: 'en', target: 'es' };
const request: ModelRequest = { ...capability, texts: ['Fit the clip.'] };
const method = 'service.procedure.translate';
beforeEach(() => {
  call.mockReset();
});

it('selects a ready bundled translator only when the built-in pair is unavailable', async () => {
  const native = translationPack(owner);
  const browser = { availability: vi.fn(async () => 'available' as const), generate: vi.fn() };
  expect((await chooseModel([browser, native], capability)).model).toBe(browser);
  expect(call).not.toHaveBeenCalled();
  call.mockResolvedValue({ available: true });
  const missing = { ...browser, availability: async () => 'downloadable' as const };
  expect((await chooseModel([missing, native], capability)).model).toBe(native);
  expect(call).toHaveBeenCalledWith(method, {
    expected_context: context,
    command: { action: 'availability', source: 'en', target: 'es' },
  });
  call
    .mockResolvedValueOnce({ available: true })
    .mockResolvedValueOnce({ translations: ['Colocar el clip.'] });
  await expect(native.generate(request, new AbortController().signal)).resolves.toEqual({
    kind: 'translate',
    translations: ['Colocar el clip.'],
  });
  expect(call.mock.calls.at(-1)?.[1]).toMatchObject({
    command: { action: 'translate', source: 'en', target: 'es', texts: ['Fit the clip.'] },
  });
});

it('declines unsupported, unauthorized, malformed and missing models without sending text', async () => {
  const adapter = translationPack(owner);
  call.mockResolvedValue({ available: 'yes' });
  expect(await adapter.availability(capability)).toBe('unavailable');
  expect(await adapter.availability({ ...capability, target: '..' })).toBe('unavailable');
  expect(await adapter.availability({ kind: 'polish', language: 'en' })).toBe('unavailable');
  expect(await translationPack({ ...owner, valid: () => false }).availability(capability)).toBe(
    'unavailable',
  );
  await expect(adapter.generate(request, new AbortController().signal)).rejects.toThrow();
  expect(JSON.stringify(call.mock.calls)).not.toContain('Fit the clip');
  expect(call).toHaveBeenCalledTimes(2);
});

it('offers only the published pairs absent from the small bundled model', () => {
  expect(extraLanguages('en', 'es')).toBe(false);
  expect(extraLanguages('en-GB', 'en')).toBe(false);
  expect(extraLanguages('en', '../ja')).toBe(false);
  expect(extraLanguages('en', 'zz')).toBe(false);
  expect(extraLanguages('es-MX', 'en-US')).toBe(true);
  expect(extraLanguages('ja', 'fil')).toBe(true);
});

it('checks metadata separately and only fetches the pinned data with consent under a valid author', async () => {
  const status = { supported: true, available: false, completed: 14, bytes: 2960113496 };
  call.mockResolvedValueOnce(status).mockResolvedValueOnce({ available: true });
  expect(await languagePackStatus(owner)).toEqual(status);
  expect(call.mock.calls[0][1]).toEqual({
    expected_context: context,
    command: { action: 'language_status' },
  });
  const controller = new AbortController();
  await expect(
    downloadLanguages({ ...owner, supervise: false }, true, controller.signal),
  ).rejects.toThrow();
  await expect(downloadLanguages(owner, false, controller.signal)).rejects.toThrow();
  expect(call).toHaveBeenCalledTimes(1);
  await downloadLanguages(owner, true, controller.signal);
  expect(call.mock.calls[1][1]).toEqual({
    expected_context: context,
    command: { action: 'get_languages', consent: true, id: expect.any(String) },
  });
  call.mockResolvedValueOnce({ ...status, bytes: -1 });
  expect(await languagePackStatus(owner)).toBeUndefined();
  call.mockResolvedValueOnce({ ...status, completed: status.bytes + 1 });
  expect(await languagePackStatus(owner)).toBeUndefined();
});

it('cancels an optional language download using its own request id and ignores late success', async () => {
  const controller = new AbortController();
  call
    .mockImplementationOnce(async () => {
      controller.abort();
      return { available: true };
    })
    .mockResolvedValueOnce(null);
  await expect(downloadLanguages(owner, true, controller.signal)).rejects.toThrow();
  const id = (call.mock.calls[0][1]?.command as { id: string }).id;
  expect(call.mock.calls[1][1]).toEqual({
    expected_context: context,
    command: { action: 'cancel', id },
  });
});
it('cancels the active worker and refuses a late successful reply', async () => {
  const controller = new AbortController();
  call
    .mockResolvedValueOnce({ available: true })
    .mockImplementationOnce(async () => {
      controller.abort();
      return { translations: ['Late'] };
    })
    .mockResolvedValueOnce(null);
  await expect(translationPack(owner).generate(request, controller.signal)).rejects.toThrow();
  const id = (call.mock.calls[1][1]?.command as { id: string }).id;
  expect(call).toHaveBeenNthCalledWith(3, method, {
    expected_context: context,
    command: { action: 'cancel', id },
  });
});
