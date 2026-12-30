import { afterEach, expect, it, vi } from 'vitest';
import { browserModel } from './browser';
import { chooseModel, type ModelRequest } from './model';

afterEach(() => vi.unstubAllGlobals());

const polish: ModelRequest = { kind: 'polish', language: 'en', text: 'Align the rail.' };
const signal = new AbortController().signal;

it.each(['downloadable', 'downloading', 'unavailable', 'unknown', undefined])(
  'does not open a language model or translator on %s',
  async (availability) => {
    const api = { availability: vi.fn(async () => availability), create: vi.fn() };
    vi.stubGlobal('LanguageModel', api);
    vi.stubGlobal('Translator', api);
    for (const request of [
      polish,
      { kind: 'translate', language: 'en', target: 'es', texts: ['Test'] } as const,
    ]) {
      await expect(browserModel.generate(request, signal)).rejects.toThrow();
      expect(api.create).not.toHaveBeenCalled();
    }
  },
);

it('selects the first available local adapter by capability without source text', async () => {
  const availability = vi.fn(async () => 'available' as const);
  const next = { availability, generate: vi.fn() };
  const selected = await chooseModel([browserModel, next], { kind: 'polish', language: 'en' });
  expect(selected.model).toBe(next);
  expect(availability).toHaveBeenCalledWith({ kind: 'polish', language: 'en' });
  expect(next.generate).not.toHaveBeenCalled();
});

it('passes a photo as image content together with the key point and ends the session', async () => {
  const image = new Blob(['fixture'], { type: 'image/png' });
  const prompt = vi.fn(async () => JSON.stringify({ reason: 'The clip stays aligned.' }));
  const destroy = vi.fn();
  const api = {
    availability: vi.fn(async () => 'available'),
    create: vi.fn(async () => ({ prompt, destroy })),
  };
  vi.stubGlobal('LanguageModel', api);
  await expect(
    browserModel.generate(
      { kind: 'reason', language: 'en', keyPoints: 'Fit the clip', image },
      signal,
    ),
  ).resolves.toEqual({ kind: 'reason', reason: 'The clip stays aligned.' });
  expect(api.availability).toHaveBeenCalledWith(
    expect.objectContaining({
      expectedInputs: [{ type: 'text', languages: ['en'] }, { type: 'image' }],
    }),
  );
  expect(api.create).toHaveBeenCalledWith(
    expect.objectContaining({
      signal,
      expectedInputs: expect.arrayContaining([{ type: 'image' }]),
    }),
  );
  expect(prompt).toHaveBeenCalledWith(
    [
      {
        role: 'user',
        content: [
          { type: 'text', value: expect.stringContaining('Fit the clip') },
          { type: 'image', value: image },
        ],
      },
    ],
    expect.objectContaining({ signal, responseConstraint: expect.any(Object) }),
  );
  expect(destroy).toHaveBeenCalledOnce();
});

it('keeps model failures private and closes the session after malformed JSON', async () => {
  const destroy = vi.fn();
  vi.stubGlobal('LanguageModel', {
    availability: async () => 'available',
    create: async () => ({
      prompt: async () => 'Private text from the model',
      destroy,
    }),
  });
  await expect(browserModel.generate(polish, signal)).rejects.toThrow(/review/i);
  expect(destroy).toHaveBeenCalledOnce();
});

it('uses the exact language pair, stops between cells and destroys the translator on abort', async () => {
  const controller = new AbortController();
  const destroy = vi.fn();
  const translate = vi.fn(async () => {
    controller.abort();
    return 'Prueba';
  });
  const api = {
    availability: vi.fn(async () => 'available'),
    create: vi.fn(async () => ({ translate, destroy })),
  };
  vi.stubGlobal('Translator', api);
  const request: ModelRequest = {
    kind: 'translate',
    language: 'en-US',
    target: 'es',
    texts: ['Test', 'Second'],
  };
  await expect(browserModel.generate(request, controller.signal)).rejects.toThrow();
  expect(api.availability).toHaveBeenCalledWith({ sourceLanguage: 'en-US', targetLanguage: 'es' });
  expect(api.create).toHaveBeenCalledWith({
    sourceLanguage: 'en-US',
    targetLanguage: 'es',
    signal: controller.signal,
  });
  expect(translate).toHaveBeenCalledTimes(1);
  expect(destroy).toHaveBeenCalledOnce();
});
