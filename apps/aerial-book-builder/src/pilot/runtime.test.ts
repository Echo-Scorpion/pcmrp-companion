import { beforeEach, expect, it, vi } from 'vitest';
import { isTauri } from '@tauri-apps/api/core';
import { sidecarCall } from '../hooks/useSidecar';
import { runtimeContext } from './runtime';

vi.mock('@tauri-apps/api/core', () => ({ isTauri: vi.fn() }));
vi.mock('../hooks/useSidecar', () => ({ sidecarCall: vi.fn() }));
beforeEach(() => {
  vi.mocked(sidecarCall).mockReset();
  vi.mocked(isTauri).mockReturnValue(true);
});

it.each([
  { mode: 'production', enrolled: false, instanceId: null },
  { mode: 'pilot', enrolled: false, instanceId: null },
  { mode: 'pilot', enrolled: true, instanceId: '11111111-1111-4111-8111-111111111111' },
  { mode: 'practice', enrolled: true, instanceId: '11111111-1111-4111-8111-111111111111' },
  { mode: 'service', enrolled: false, instanceId: null },
  { mode: 'service', enrolled: false, instanceId: null, desktopVersion: '6.3.11' },
  {
    mode: 'practice',
    enrolled: true,
    instanceId: '11111111-1111-4111-8111-111111111111',
    desktopVersion: '0.2.0',
    detachedPreview: true,
  },
  {
    mode: 'practice',
    enrolled: true,
    instanceId: '11111111-1111-4111-8111-111111111111',
    desktopVersion: '0.2.0',
  },
  { mode: 'service', enrolled: true, instanceId: '11111111-1111-4111-8111-111111111111' },
])('uses the native-selected context: %j', async (value) => {
  vi.mocked(sidecarCall).mockResolvedValue(value);
  expect(await runtimeContext()).toEqual(value);
  expect(sidecarCall).toHaveBeenCalledExactlyOnceWith('runtime.context');
});

it.each([
  { desktopVersion: '' },
  { desktopVersion: '1.0.0 / something else' },
  { desktopVersion: 35 },
  { desktopVersion: '1.2.3', extra: 'unexpected' },
  { desktopVersion: '1.2.3', mode: 'pilot' },
  { desktopVersion: '1.2.3', mode: 'service', detachedPreview: true },
  { desktopVersion: '1.2.3', mode: 'practice', detachedPreview: 'true' },
  { mode: 'practice', detachedPreview: true },
])('rejects invalid desktop metadata %j', async (metadata) => {
  vi.mocked(sidecarCall).mockResolvedValue({
    mode: 'service',
    enrolled: false,
    instanceId: null,
    ...metadata,
  });
  await expect(runtimeContext()).rejects.toThrow('Unrecognized');
});

it('does not change authority when context lookup fails', async () => {
  vi.mocked(sidecarCall).mockRejectedValue(new Error('Unavailable'));
  await expect(runtimeContext()).rejects.toThrow('Unavailable');
  expect(sidecarCall).toHaveBeenCalledTimes(1);
});

it('keeps the ordinary browser development route without native IPC', async () => {
  vi.mocked(isTauri).mockReturnValue(false);
  expect((await runtimeContext()).mode).toBe('production');
  expect(sidecarCall).not.toHaveBeenCalled();
});

it.each([null, {}, { mode: 'pilot', enrolled: true, instanceId: null }, { mode: 'other' }])(
  'rejects an unrecognized native context: %j',
  async (value) => {
    vi.mocked(sidecarCall).mockResolvedValue(value);
    await expect(runtimeContext()).rejects.toThrow('Unrecognized');
  },
);
