import { sidecarCall } from '../hooks/useSidecar';
import type { ObservationStatus, RefreshDataResponse } from '../types';
import { cacheMarkStale } from './sidecarCache';

let pendingRefresh: Promise<RefreshDataResponse> | null = null;

/** An offline fallback is usable saved data, not a successful source refresh. */
export function refreshData(): Promise<RefreshDataResponse> {
  pendingRefresh ??= runRefresh().finally(() => {
    pendingRefresh = null;
  });
  return pendingRefresh;
}

async function runRefresh(): Promise<RefreshDataResponse> {
  const started = await sidecarCall<RefreshDataResponse | { refresh_id: string }>('refresh_data', {
    background: true,
  });
  let result: RefreshDataResponse;
  if ('refresh_id' in started) {
    for (;;) {
      const { refresh } = await sidecarCall<{
        refresh: { running: boolean; result?: RefreshDataResponse; error?: string };
      }>('get_snapshot_status', { refresh_id: started.refresh_id });
      if (!refresh.running) {
        if (refresh.error) throw new Error(refresh.error);
        if (!refresh.result) throw new Error('Refresh completed without a result');
        result = refresh.result;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  } else {
    result = started;
  }
  if (result.publication_state === 'blocked') {
    throw new Error(observationWarning(result) ?? 'Refresh paused for inventory history recovery.');
  }
  if (result.offline) {
    throw new Error('Refresh failed: data source unreachable. Saved data remains available.');
  }
  // Reads made while loading used the last complete snapshot. Retire them now.
  cacheMarkStale();
  return result;
}

/** Source freshness and observation-history recovery are separate outcomes. */
export function observationWarning(status: ObservationStatus): string | null {
  if (status.publication_state === 'blocked') {
    return 'Refresh paused until inventory history recovers. Saved data remains available.';
  }
  if (status.observation_status === 'pending') {
    return 'Inventory change history is awaiting recovery. Published data remains available.';
  }
  if (status.observation_maintenance_error) {
    return 'Data refreshed. Older inventory history could not be pruned; it has been retained.';
  }
  return null;
}

/** Keep the latest source change pending through a running refresh or hidden window. */
export function createSourceRefreshScheduler(isBusy: () => boolean, refresh: () => void) {
  let pending = false;
  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const flush = () => {
    clearTimeout(timer);
    timer = undefined;
    if (disposed || !pending || document.visibilityState !== 'visible') return;
    if (isBusy()) {
      timer = setTimeout(flush, 250);
      return;
    }
    pending = false;
    refresh();
  };
  document.addEventListener('visibilitychange', flush);
  return {
    request() {
      if (disposed) return;
      pending = true;
      flush();
    },
    dispose() {
      disposed = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', flush);
    },
  };
}
