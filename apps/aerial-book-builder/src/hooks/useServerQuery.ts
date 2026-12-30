import { useState, useEffect, useLayoutEffect, useRef, useCallback, startTransition } from 'react';
import { sidecarCall } from './useSidecar';
import { cacheGet, deduplicatedFetch } from '../lib/sidecarCache';

interface UseServerQueryOptions {
  enabled?: boolean;
  debounceMs?: number;
  pageSize?: number;
}

interface ServerQueryResponse<T> {
  items: T[];
  total: number;
  aggregates: Record<string, number>;
}

interface UseServerQueryResult<T> {
  items: T[];
  total: number;
  aggregates: Record<string, number>;
  loading: boolean;
  loadingMore: boolean;
  error: string | null;
  moreFailed: boolean;
  /** True once the first page matches the current filters and can accept bulk changes. */
  confirmed: boolean;
  loadMore: () => void;
  refetch: () => void;
}

/** Stable serialization of params for dependency comparison. */
function stableKey(params: Record<string, unknown>): string {
  const keys = Object.keys(params).sort();
  const obj: Record<string, unknown> = {};
  for (const k of keys) obj[k] = params[k];
  return JSON.stringify(obj);
}

export function useServerQuery<T>(
  method: string,
  params: Record<string, unknown>,
  options: UseServerQueryOptions = {},
): UseServerQueryResult<T> {
  // Inventory already debounces typing before supplying query criteria.
  const { enabled = true, debounceMs = 0, pageSize = 200 } = options;

  const [items, setItems] = useState<T[]>([]);
  const [total, setTotal] = useState(0);
  const [aggregates, setAggregates] = useState<Record<string, number>>({});
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [confirmedScope, setConfirmedScope] = useState<string | null>(null);
  const [failure, setFailure] = useState<{ message: string; more: boolean } | null>(null);

  // A null cursor also locks out duplicate scroll events during a read.
  const nextPage = useRef<number | null>(null);
  const displayedScope = useRef<string | null>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  const generationRef = useRef(0);
  const currentParamsKey = stableKey(params);
  const scope = JSON.stringify([method, pageSize, currentParamsKey]);

  const fetchPage = useCallback(
    async (offset: number) => {
      const generation = generationRef.current;
      const isCurrent = () => generation === generationRef.current;
      const fetchParams = { ...params, limit: pageSize, offset };
      const append = offset > 0;
      if (!append) setConfirmedScope(null);
      nextPage.current = null;
      setFailure(null);

      function display(result: ServerQueryResponse<T>, ready: boolean) {
        displayedScope.current = scope;
        const next = offset + result.items.length;
        if (ready && next > offset && next < result.total) nextPage.current = next;
        startTransition(() => {
          if (!append) setConfirmedScope(ready ? scope : null);
          setItems((prev) => (append ? [...prev, ...result.items] : result.items));
          setTotal(result.total);
          setAggregates(result.aggregates ?? {});
        });
      }
      try {
        if (!append) {
          const cached = cacheGet<ServerQueryResponse<T>>(method, fetchParams);
          if (cached) {
            // Refreshing this table must not replace its loaded pages with the stale first page.
            if (cached.fresh || displayedScope.current !== scope)
              display(cached.data, cached.fresh);
            setLoading(false);
            if (cached.fresh) return;
            // Show the cached rows, but wait for revalidation before appending.
          }
        }

        const result = await deduplicatedFetch<ServerQueryResponse<T>>(method, fetchParams, () =>
          sidecarCall<ServerQueryResponse<T>>(method, fetchParams),
        );
        if (isCurrent()) display(result, true);
      } catch (err) {
        if (isCurrent()) {
          if (append) nextPage.current = offset;
          else if (displayedScope.current !== scope) {
            // Never relabel rows from another search after a first-page error.
            setItems([]);
            setTotal(0);
            setAggregates({});
          }
          setFailure({ message: String(err), more: append });
        }
      } finally {
        if (isCurrent()) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [method, scope, pageSize],
  );

  // Retire the old page before an old scroll callback or reply can affect a new table.
  const activePage = useRef<{ scope: string; fetch: typeof fetchPage } | null>(null);
  useLayoutEffect(() => {
    activePage.current = enabled ? { scope, fetch: fetchPage } : null;
    return () => {
      activePage.current = null;
      nextPage.current = null;
      generationRef.current += 1;
      clearTimeout(debounceRef.current);
    };
  }, [enabled, scope, fetchPage]);

  useEffect(() => {
    generationRef.current += 1;
    nextPage.current = null;
    setFailure(null);
    setConfirmedScope(null);
    setLoadingMore(false);
    if (!enabled) {
      displayedScope.current = null;
      setItems([]);
      setTotal(0);
      setAggregates({});
      setLoading(false);
      return;
    }
    setLoading(true);
    debounceRef.current = setTimeout(() => void fetchPage(0), debounceMs);
    return () => {
      clearTimeout(debounceRef.current);
    };
  }, [enabled, debounceMs, fetchPage]);

  // A save can finish after switching filters, disabling a pane or leaving it.
  // Even a callback held by the old editor must refresh only the active query.
  const refresh = useCallback((showLoading: boolean) => {
    const current = activePage.current;
    if (!current) return;
    clearTimeout(debounceRef.current);
    generationRef.current += 1;
    setLoadingMore(false);
    if (showLoading) setLoading(true);
    void current.fetch(0);
  }, []);
  const refetch = useCallback(() => refresh(true), [refresh]);

  useEffect(() => {
    if (!enabled) return;
    const handler = () => refresh(false);
    window.addEventListener('data-changed', handler);
    return () => window.removeEventListener('data-changed', handler);
  }, [enabled, refresh]);

  const loadMore = useCallback(() => {
    const current = activePage.current;
    const offset = nextPage.current;
    // A newer response may already hold a cursor while React still displays the prior rows.
    if (!current || current.scope !== scope || offset !== items.length) return;
    setLoadingMore(true);
    void current.fetch(offset);
  }, [scope, items.length]);

  return {
    items,
    total,
    aggregates,
    loading,
    loadingMore,
    error: failure?.message ?? null,
    moreFailed: failure?.more ?? false,
    confirmed: enabled && !loading && confirmedScope === scope,
    loadMore,
    refetch,
  };
}
