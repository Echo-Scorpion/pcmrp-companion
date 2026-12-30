import { useState, useEffect, useLayoutEffect, useMemo, useRef, useCallback } from 'react';
import { sidecarCall } from './useSidecar.ts';
import { cacheGet, deduplicatedFetch, sidecarRequestKey } from '../lib/sidecarCache';

type ReadState<T> = {
  key: string;
  data: T | null;
  status: 'pending' | 'ready' | 'failed';
  error: string | null;
};

export function useReactiveData<T>(
  method: string,
  selectedAerials: string[],
  buildParams: (aerials: string[]) => Record<string, unknown>,
  options?: { debounceMs?: number },
) {
  const empty = selectedAerials.length === 0;
  const selection = useMemo(() => {
    const params = empty ? {} : buildParams(selectedAerials);
    return { method, params, key: empty ? '' : sidecarRequestKey(method, params) };
  }, [method, empty, selectedAerials, buildParams]);
  const { key } = selection;
  const [read, setRead] = useState<ReadState<T> | null>(null);
  const requestIdRef = useRef(0);
  const isFirstMount = useRef(true);

  // A delayed callback (including a completed edit) must refresh the current selection.
  const request = useRef(selection);
  useLayoutEffect(() => {
    request.current = selection;
  }, [selection]);

  const refetch = useCallback(async () => {
    const { method, params, key } = request.current;
    const requestId = ++requestIdRef.current;
    if (!key) {
      setRead(null);
      return;
    }

    const cached = cacheGet<T>(method, params);
    if (cached?.fresh) {
      setRead({ key, data: cached.data, status: 'ready', error: null });
      return;
    }

    setRead((previous) => ({
      key,
      data: cached ? cached.data : (previous?.data ?? null),
      status: 'pending',
      error: null,
    }));
    try {
      const data = await deduplicatedFetch<T>(method, params, () => sidecarCall<T>(method, params));
      if (requestId === requestIdRef.current && key === request.current.key) {
        setRead({ key, data, status: 'ready', error: null });
      }
    } catch (err) {
      if (requestId === requestIdRef.current && key === request.current.key) {
        const error = err instanceof Error ? err.message : String(err);
        setRead((previous) => ({
          key,
          data: previous?.data ?? null,
          status: 'failed',
          error: error || 'Could not load the selection.',
        }));
      }
    }
  }, []);

  useEffect(() => {
    const immediate = isFirstMount.current || !key;
    isFirstMount.current = false;
    let active = true;
    const run = () => {
      if (active) void refetch();
    };
    const timer = immediate ? undefined : setTimeout(run, options?.debounceMs ?? 150);
    if (immediate) queueMicrotask(run);
    window.addEventListener('data-changed', run);
    return () => {
      active = false;
      clearTimeout(timer);
      window.removeEventListener('data-changed', run);
      requestIdRef.current += 1;
    };
  }, [key, refetch, options?.debounceMs]);

  // Keep previous rows visible. Only a matching completed read may prepare a document,
  // including the render before the debounce timer starts.
  const current = read?.key === key ? read : null;
  const data = empty ? null : (read?.data ?? null);
  const waiting = !empty && (!current || current.status === 'pending');
  return {
    data,
    ready: !empty && current?.status === 'ready' && data !== null,
    loading: waiting && data === null,
    refreshing: waiting && data !== null,
    error: current?.error ?? null,
    refetch,
  };
}
