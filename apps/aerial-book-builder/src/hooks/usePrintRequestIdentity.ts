import { useCallback, useRef } from 'react';
import type { PreflightResult } from '../types';

/** Keep each unresolved request bound to its key while this screen is mounted. */
export function usePrintRequestIdentity() {
  const requests = useRef(
    new Map<string, { idempotencyKey: string; reviewed?: PreflightResult }>(),
  );
  const find = useCallback((request: Record<string, unknown>) => {
    const fingerprint = JSON.stringify(request);
    const existing = requests.current.get(fingerprint);
    if (!existing) return undefined;
    return { ...existing, forget: () => requests.current.delete(fingerprint) };
  }, []);
  const get = useCallback(
    (request: Record<string, unknown>, reviewed?: PreflightResult) => {
      const existing = find(request);
      if (existing) return existing;
      requests.current.set(JSON.stringify(request), {
        idempotencyKey: crypto.randomUUID(),
        reviewed,
      });
      return find(request)!;
    },
    [find],
  );
  return { get, find };
}
