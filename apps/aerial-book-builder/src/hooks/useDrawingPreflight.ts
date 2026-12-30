import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { sidecarCall } from './useSidecar';
import { useToast } from './useToast';
import type { PreflightResult } from '../types';

export type DocumentAction = 'print' | 'preview' | 'save';

/** Keep one drawing warning attached to the exact selection that was checked. */
export function useDrawingPreflight(
  params: Record<string, unknown>,
  execute: (action: DocumentAction, reviewed: PreflightResult) => void,
  ready = true,
) {
  const key = ready ? JSON.stringify(params) : '';
  const currentKey = useRef(key);
  useLayoutEffect(() => {
    currentKey.current = key;
    sequence.current += 1;
  }, [key]);
  const sequence = useRef(0);
  const { addToast } = useToast();
  const [active, setActive] = useState<{ key: string; id: number } | null>(null);
  const [warning, setWarning] = useState<{
    key: string;
    id: number;
    action: DocumentAction;
    result: PreflightResult;
  } | null>(null);
  const [selection, setSelection] = useState(key);
  if (selection !== key) {
    setSelection(key);
    setWarning(null);
    setActive(null);
  }
  const pending = warning?.key === key ? warning : null;

  useEffect(
    () => () => {
      sequence.current += 1;
    },
    [],
  );

  const cancel = useCallback(() => {
    sequence.current += 1;
    setWarning(null);
    setActive(null);
  }, []);

  const run = useCallback(
    async (action: DocumentAction) => {
      if (!key || key !== currentKey.current) return;
      const id = ++sequence.current;
      setWarning(null);
      setActive({ key, id });
      try {
        const result = await sidecarCall<PreflightResult>('preflight_check', params);
        if (id !== sequence.current || key !== currentKey.current) return;
        if (result.missing_drawings.length || result.warning_ids?.length)
          setWarning({ key, id, action, result });
        else execute(action, result);
      } catch (error) {
        if (id === sequence.current && key === currentKey.current) {
          addToast({
            type: 'error',
            message: `Pre-flight check failed: ${error instanceof Error ? error.message : String(error)}`,
          });
        }
      } finally {
        setActive((current) => (current?.id === id ? null : current));
      }
    },
    [params, key, execute, addToast],
  );

  const proceed = useCallback(() => {
    if (!pending || pending.key !== currentKey.current || pending.id !== sequence.current) return;
    const action = pending.action;
    const reviewed = pending.result;
    cancel();
    execute(action, reviewed);
  }, [pending, cancel, execute]);

  return { run, cancel, proceed, pending, checking: active?.key === key };
}
