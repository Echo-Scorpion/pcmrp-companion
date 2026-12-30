import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const call = vi.hoisted(() => vi.fn());
vi.mock('../hooks/useSidecar', () => ({ sidecarCall: call }));
import { createSourceRefreshScheduler, observationWarning, refreshData } from './refreshData';

beforeEach(() => vi.resetAllMocks());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('rejects an offline fallback instead of reporting a completed refresh', async () => {
  call.mockResolvedValue({ offline: true, last_full_load: '2026-09-08T10:00:00' });
  await expect(refreshData()).rejects.toThrow('Saved data remains available');
});

it('retains source errors for a visible failure message', async () => {
  call.mockRejectedValue(new Error('No data source configured'));
  await expect(refreshData()).rejects.toThrow('No data source configured');
});

it('returns a successful refresh result for normal invalidation', async () => {
  const result = { offline: false, last_full_load: '2026-09-08T11:00:00' };
  call.mockResolvedValue(result);
  expect(await refreshData()).toEqual(result);
  expect(call).toHaveBeenCalledWith('refresh_data', { background: true });
});

it('keeps a published refresh usable while reporting pending history separately', async () => {
  const result = {
    offline: false,
    publication_state: 'published',
    observation_status: 'pending',
  } as const;
  call.mockResolvedValue(result);
  expect(await refreshData()).toEqual(result);
  expect(observationWarning(result)).toContain('Published data remains available');
});

it('does not report a blocked publication as refreshed or offline', async () => {
  call.mockResolvedValue({
    offline: false,
    publication_state: 'blocked',
    observation_status: 'pending',
  });
  await expect(refreshData()).rejects.toThrow('Refresh paused until inventory history recovers');
});

it('distinguishes retained old history from failed publication and clears resolved warnings', () => {
  expect(
    observationWarning({ observation_maintenance_error: 'synthetic prune failure' }),
  ).toContain('Data refreshed');
  expect(observationWarning({ observation_status: 'applied' })).toBeNull();
});

it('shares a running refresh and waits for its exact completion while yielding the request queue', async () => {
  vi.useFakeTimers();
  const result = { offline: false };
  call
    .mockResolvedValueOnce({ refresh_id: 'synthetic-id' })
    .mockResolvedValueOnce({ refresh: { running: true } })
    .mockResolvedValueOnce({ refresh: { running: false, result } });
  const first = refreshData();
  const second = refreshData();
  expect(first).toBe(second);
  await vi.advanceTimersByTimeAsync(250);
  expect(await first).toEqual(result);
  expect(call.mock.calls.map(([method]) => method)).toEqual([
    'refresh_data',
    'get_snapshot_status',
    'get_snapshot_status',
  ]);
  expect(call).toHaveBeenLastCalledWith('get_snapshot_status', { refresh_id: 'synthetic-id' });
});

it('surfaces the background error and allows a later retry', async () => {
  call
    .mockResolvedValueOnce({ refresh_id: 'failed-id' })
    .mockResolvedValueOnce({ refresh: { running: false, error: 'Synthetic parse failure' } });
  await expect(refreshData()).rejects.toThrow('Synthetic parse failure');
  call.mockResolvedValueOnce({ offline: false });
  await expect(refreshData()).resolves.toEqual({ offline: false });
});

it('coalesces source changes arriving during refresh and cooldown into one follow-up', () => {
  vi.useFakeTimers();
  vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
  let busy = false;
  const refresh = vi.fn(() => {
    busy = true;
  });
  const scheduler = createSourceRefreshScheduler(() => busy, refresh);
  scheduler.request();
  scheduler.request();
  scheduler.request();
  vi.advanceTimersByTime(2000);
  expect(refresh).toHaveBeenCalledTimes(1);
  busy = false;
  vi.advanceTimersByTime(250);
  expect(refresh).toHaveBeenCalledTimes(2);
  scheduler.dispose();
});

it('defers hidden-window changes until visible and removes pending work on disposal', () => {
  vi.useFakeTimers();
  const doc = Object.assign(new EventTarget(), { visibilityState: 'hidden' });
  vi.stubGlobal('document', doc);
  const refresh = vi.fn();
  const scheduler = createSourceRefreshScheduler(() => false, refresh);
  scheduler.request();
  expect(vi.getTimerCount()).toBe(0);
  expect(refresh).not.toHaveBeenCalled();
  doc.visibilityState = 'visible';
  doc.dispatchEvent(new Event('visibilitychange'));
  expect(refresh).toHaveBeenCalledTimes(1);
  scheduler.dispose();
  scheduler.request();
  doc.dispatchEvent(new Event('visibilitychange'));
  vi.runAllTimers();
  expect(refresh).toHaveBeenCalledTimes(1);
});
