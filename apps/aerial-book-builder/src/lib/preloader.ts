/**
 * Background preloading — fetches data into sidecarCache before the user navigates.
 * Uses requestIdleCallback (with 2s timeout fallback) to avoid blocking UI.
 */
import { sidecarCall } from '../hooks/useSidecar';
import { cacheGet, deduplicatedFetch } from './sidecarCache';

const SESSION_KEY = 'pcmrp-session-v1';

interface PreloadTask {
  method: string;
  params: Record<string, unknown>;
}

/** Global data that doesn't depend on aerial selection.
 * NOTE: get_all_parts is intentionally excluded — its 3.5MB response
 * can freeze the webview when deserialized concurrently with other work.
 * The InventoryBrowser page handles its own caching directly. */
const GLOBAL_TASKS: PreloadTask[] = [
  { method: 'list_drawings', params: { limit: 500, offset: 0 } },
  { method: 'query_inventory', params: { page: 1, page_size: 200 } },
];

let scheduledId: number | null = null;
let pendingTimeout: ReturnType<typeof setTimeout> | null = null;

/** Read selected aerials from localStorage (same format as useSessionPersistence). */
function getStoredAerials(): string[] {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed?.selectedAerials) ? parsed.selectedAerials : [];
  } catch {
    return [];
  }
}

/** Build aerial-dependent preload tasks. */
function buildAerialTasks(aerials: string[]): PreloadTask[] {
  if (aerials.length === 0) return [];
  return [
    { method: 'explode_bom', params: { aerials } },
    { method: 'get_production_orders_data', params: { aerials } },
  ];
}

/** Execute a single preload — skip if cache already has fresh data. */
async function preloadOne(task: PreloadTask): Promise<void> {
  const cached = cacheGet(task.method, task.params);
  if (cached?.fresh) return; // Already fresh, skip

  try {
    await deduplicatedFetch(task.method, task.params, () => sidecarCall(task.method, task.params));
  } catch {
    // Silently ignore preload failures — the real fetch will show errors
  }
}

/** Drain tasks one-per-idle-callback to avoid blocking UI. */
function drainTasks(tasks: PreloadTask[], index: number): void {
  if (index >= tasks.length) return;

  const run = () => {
    preloadOne(tasks[index]).finally(() => {
      drainTasks(tasks, index + 1);
    });
  };

  if (typeof requestIdleCallback !== 'undefined') {
    scheduledId = requestIdleCallback(run, { timeout: 2000 }) as unknown as number;
  } else {
    // Fallback for environments without requestIdleCallback
    pendingTimeout = setTimeout(run, 50);
  }
}

/**
 * Schedule background preloading with an optional delay.
 * Cancels any in-progress preload before starting.
 */
export function schedulePreload(delayMs = 0): void {
  cancelPreload();

  pendingTimeout = setTimeout(() => {
    const aerials = getStoredAerials();
    const tasks = [...GLOBAL_TASKS, ...buildAerialTasks(aerials)];
    drainTasks(tasks, 0);
  }, delayMs);
}

/** Cancel any pending or in-progress preload. */
export function cancelPreload(): void {
  if (pendingTimeout !== null) {
    clearTimeout(pendingTimeout);
    pendingTimeout = null;
  }
  if (scheduledId !== null && typeof cancelIdleCallback !== 'undefined') {
    cancelIdleCallback(scheduledId);
    scheduledId = null;
  }
}
