/**
 * Module-level singleton cache for sidecar IPC data.
 * Lives outside React — survives component unmount/remount.
 * Pages check cache first; if hit, render immediately with no skeleton.
 */

interface CacheEntry<T = unknown> {
  data: T;
  timestamp: number;
}

const cache = new Map<string, CacheEntry>();

const TTL_MS = 5 * 60 * 1000; // 5 minutes
const MAX_ENTRIES = 50;

/** Match JSON on the wire, including null array slots and omitted object fields.
 * Sort only object keys. The order of selected sales orders and aerials matters.
 */
export function sidecarRequestKey(method: string, params: Record<string, unknown>): string {
  return (
    method +
    ':' +
    JSON.stringify(params, (_key, value: unknown) => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
      const record = value as Record<string, unknown>;
      return Object.fromEntries(
        Object.keys(record)
          .sort()
          .map((k) => [k, record[k]]),
      );
    })
  );
}

/**
 * Get cached data for a method+params combo.
 * Returns `{ data, fresh }` if found, or `null` if no cache entry exists.
 * `fresh` = true if within TTL, false if stale (timestamp=0 or expired).
 */
export function cacheGet<T>(
  method: string,
  params: Record<string, unknown> = {},
): { data: T; fresh: boolean } | null {
  const key = sidecarRequestKey(method, params);
  const entry = cache.get(key);
  if (!entry) return null;
  const fresh = entry.timestamp > 0 && Date.now() - entry.timestamp < TTL_MS;
  return { data: entry.data as T, fresh };
}

/** Store data in the cache. Evicts oldest entry if over MAX_ENTRIES. */
export function cacheSet(
  method: string,
  params: Record<string, unknown> = {},
  data: unknown,
): void {
  const key = sidecarRequestKey(method, params);
  // Evict oldest if at capacity (and this is a new key)
  if (!cache.has(key) && cache.size >= MAX_ENTRIES) {
    let oldestKey: string | null = null;
    let oldestTs = Infinity;
    for (const [k, v] of cache) {
      if (v.timestamp < oldestTs) {
        oldestTs = v.timestamp;
        oldestKey = k;
      }
    }
    if (oldestKey) cache.delete(oldestKey);
  }
  cache.set(key, { data, timestamp: Date.now() });
}

/**
 * Mark cache entries as stale (timestamp=0) — NOT deleted.
 * Pages still get the old data instantly, then revalidate in background.
 *
 * @param method - If provided, only mark entries for that method as stale.
 *                 If omitted, mark ALL entries as stale.
 */
export function cacheMarkStale(method?: string): void {
  if (method) {
    const prefix = method + ':';
    for (const key of inflight.keys()) {
      if (key.startsWith(prefix)) inflight.delete(key);
    }
    for (const [key, entry] of cache) {
      if (key.startsWith(prefix)) {
        entry.timestamp = 0;
      }
    }
  } else {
    inflight.clear();
    for (const entry of cache.values()) {
      entry.timestamp = 0;
    }
  }
}

/** Full wipe — only for "Start Fresh" / app restart. */
export function cacheClear(): void {
  cache.clear();
  inflight.clear();
}

/**
 * In-flight request deduplication.
 * If a fetch for the same method+params is already in progress,
 * return the existing promise instead of starting a duplicate request.
 */
const inflight = new Map<string, Promise<unknown>>();

/**
 * Deduplicated fetch: if a request for this method+params is already in-flight,
 * returns the existing promise. Otherwise starts the fetch, caches the result,
 * and cleans up the in-flight tracker.
 */
export function deduplicatedFetch<T>(
  method: string,
  params: Record<string, unknown>,
  fetcher: () => Promise<T>,
): Promise<T> {
  const key = sidecarRequestKey(method, params);
  const existing = inflight.get(key);
  if (existing) return existing as Promise<T>;

  const promise = fetcher()
    .then((result) => {
      // A write, refresh, or profile reset can retire this request while it runs.
      if (inflight.get(key) === promise) cacheSet(method, params, result);
      return result;
    })
    .finally(() => {
      if (inflight.get(key) === promise) inflight.delete(key);
    });

  inflight.set(key, promise);
  return promise;
}

/**
 * Write-to-read dependency map.
 * When a write method succeeds, these read methods get marked stale.
 */
const PLANNING_READS = [
  'get_production_orders_data',
  'explode_bom',
  'query_inventory',
  'get_inventory_part_planning',
  'get_filter_values',
  'get_so_selector_data',
];

const PRINT_READS = [
  'list_print_jobs',
  'get_production_document_job',
  'get_production_document_delivery',
];

const WRITE_INVALIDATES: Record<string, string[]> = {
  cancel_production_book_remaining: PRINT_READS,
  cancel_production_document_job: PRINT_READS,
  retry_production_document_job: PRINT_READS,
  reprint_production_document_job: PRINT_READS,
  set_override: PLANNING_READS,
  set_overrides_batch: PLANNING_READS,
  add_part_type: [...PLANNING_READS, 'list_part_types'],
  reorder_part_types: [...PLANNING_READS, 'list_part_types'],
  update_part_type: [...PLANNING_READS, 'list_part_types'],
  delete_part_type: [...PLANNING_READS, 'list_part_types'],
  set_part_lead_override: PLANNING_READS,
  delete_part_lead_override: PLANNING_READS,
  refresh_data: [], // A source refresh invalidates every cached read.
};

/** Known read methods — these never trigger invalidation. */
const READ_METHODS = new Set([
  'detect_pcmrp_path',
  'explode_bom',
  'file_exists',
  'get_aerials_using_part',
  'get_app_status',
  'get_config',
  'get_default_printer',
  'get_filter_values',
  'get_inventory_history',
  'get_inventory_part_planning',
  'get_override_history',
  'get_production_document_delivery',
  'get_production_document_job',
  'get_production_orders_data',
  'get_snapshot_status',
  'get_so_selector_data',
  'get_user_preferences',
  'get_user_print_settings',
  'get_where_used',
  'list_drawings',
  'list_part_types',
  'list_print_jobs',
  'list_printers',
  'list_users',
  'log_error',
  'log_event',
  'open_file',
  'open_folder',
  'ping',
  'preflight_check',
  'query_inventory',
  'search_assemblies',
  'service.purchasing.suppliers',
  'service.ui.purchasing-find',
  'validate_aerial',
  'validate_pg_connection',
]);

/**
 * Called after a successful sidecar IPC write.
 * Marks affected read methods as stale.
 * No-op for read methods.
 */
export function afterWrite(method: string): void {
  if (READ_METHODS.has(method)) return;

  if (method in WRITE_INVALIDATES) {
    const targets = WRITE_INVALIDATES[method];
    if (targets.length === 0) {
      // Special case: mark ALL stale (e.g. refresh_data)
      cacheMarkStale();
    } else {
      for (const target of targets) {
        cacheMarkStale(target);
      }
    }
  } else {
    // Unknown write method: safe fallback — mark all stale
    cacheMarkStale();
  }
}
