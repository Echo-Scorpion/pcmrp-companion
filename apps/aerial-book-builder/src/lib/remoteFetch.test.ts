import { afterEach, expect, it, vi } from 'vitest';
import { sidecarCall } from '../hooks/useSidecar';
import { createRemoteFetch } from './remoteFetch';
import { observeViewTiming, viewTiming } from './acceptanceTiming';

vi.mock('../hooks/useSidecar', () => ({ sidecarCall: vi.fn() }));
const fetchRemote = createRemoteFetch({
  namespace: 'service',
  origin: 'https://fixture.invalid',
  read: /^\/inventory$/,
  post: /^\/inventory\/query$/,
  bodyLimit: 1024,
  responseLimit: () => 1024,
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

it('preserves every byte at the response bound and refuses invalid or oversized base64', async () => {
  const bytes = Uint8Array.from({ length: 1024 }, (_, index) => index % 256);
  const encoded = btoa(String.fromCharCode(...bytes));
  vi.mocked(sidecarCall).mockResolvedValue({ status: 200, headers: {}, bodyBase64: encoded });
  const response = await fetchRemote('https://fixture.invalid/inventory');
  expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
  for (const bodyBase64 of [btoa('x'.repeat(1025)), btoa('x'.repeat(1027)), '!invalid']) {
    vi.mocked(sidecarCall).mockResolvedValue({ status: 200, headers: {}, bodyBase64 });
    await expect(fetchRemote('https://fixture.invalid/inventory')).rejects.toThrow();
  }
});

it.each([false, true])(
  'keeps normal response data unchanged with preview timing=%s',
  async (preview) => {
    vi.stubEnv('VITE_SERVICE_ACCEPTANCE', preview ? 'true' : 'false');
    vi.mocked(sidecarCall).mockResolvedValue({
      status: 200,
      headers: { 'Content-Type': 'application/json' },
      bodyBase64: btoa('{"value":42}'),
      previewNativeHttpMs: 25,
      previewNativeCallMs: 27,
      previewNativeQueueMs: 1,
      previewNativeEnteredAt: 1004,
      previewNativeFinishedAt: 1031,
    });
    vi.spyOn(performance, 'now')
      .mockReturnValueOnce(10)
      .mockReturnValueOnce(50)
      .mockReturnValueOnce(55);
    vi.spyOn(Date, 'now').mockReturnValueOnce(1000).mockReturnValueOnce(1040);
    const response = await fetchRemote('https://fixture.invalid/inventory');
    expect(await response.json()).toEqual({ value: 42 });
    const view = {};
    observeViewTiming(view, response, 60);
    expect(viewTiming(view)).toEqual(
      preview
        ? {
            ipcMs: 40,
            nativeHttpMs: 25,
            nativeCallMs: 27,
            nativeQueueMs: 1,
            wallClock: {
              browserSentAt: 1000,
              nativeEnteredAt: 1004,
              nativeFinishedAt: 1031,
              browserReceivedAt: 1040,
              consistent: true,
              inboundMs: 4,
              outboundMs: 9,
            },
            decodeMs: 5,
            responseReadyAt: 55,
            parseAndValidateMs: 5,
            viewReadyAt: 60,
          }
        : undefined,
    );
    const other = {};
    observeViewTiming(other, new Response('{}'), 60);
    expect(viewTiming(other)).toBeUndefined();
  },
);

it.each([undefined, -1, NaN, Infinity])(
  'does not invent native timing for absent or invalid observations (%s)',
  async (native) => {
    vi.stubEnv('VITE_SERVICE_ACCEPTANCE', 'true');
    vi.mocked(sidecarCall).mockResolvedValue({
      status: 200,
      headers: {},
      bodyBase64: btoa('{}'),
      previewNativeHttpMs: native,
      previewNativeCallMs: native,
      previewNativeQueueMs: native,
    });
    const response = await fetchRemote('https://fixture.invalid/inventory');
    const view = {};
    observeViewTiming(view, response, performance.now());
    expect(viewTiming(view)?.nativeHttpMs).toBeNull();
    expect(viewTiming(view)?.nativeCallMs).toBeNull();
    expect(viewTiming(view)?.nativeQueueMs).toBeNull();
    expect(viewTiming(view)?.wallClock).toBeNull();
  },
);
