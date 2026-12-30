import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { LeanOwner } from './leanClient';
import type { InventorySession } from './inventorySession';
import { useUiText } from './interfaceLanguage';
import { issueText, UiFailure } from './interfaceLanguage/issue';
import { LeanRejection } from './leanCommands';

export type LeanPageProps = {
  active: boolean;
  session: InventorySession;
  onHelp?: () => void;
};
export type ProcedureLink = {
  copyId?: string;
  task?: { task_id: string; due_on: string };
  procedureId?: string;
  revision?: string;
  partNumber?: string;
  job?: string;
  operation?: string;
  operationId?: number;
  occurrence?: string;
  serial?: string;
};
export type KanbanLink = { partNumber?: string; cardId?: string; cardVersion?: string };
export type RefillLink = {
  cardId: string;
  version: string;
  partNumber: string;
  source: string;
  kind: 'buy' | 'make' | 'move';
  quantity: string;
  unit: string;
  request?: string;
};

function message(error: unknown) {
  if (error instanceof UiFailure) return error;
  if (error instanceof LeanRejection && error.localized) return error.localized;
  return error instanceof Error
    ? error.message
    : new UiFailure('The shared service did not confirm this action.');
}

type Load<R> = { request: object; data?: R; error?: string | UiFailure };
export function useLeanData<B extends object, R>(
  owner: LeanOwner,
  read: (owner: LeanOwner, body: B, signal: AbortSignal) => Promise<R>,
  body: B,
  enabled = true,
) {
  const [refresh, setRefresh] = useState(0);
  const t = useUiText();
  const query = JSON.stringify(body);
  // A return to the same filter is a new read. Do not show an earlier
  // answer (or an earlier error) while its replacement is pending.
  const request = useMemo(
    () => ({
      enabled,
      owner,
      read,
      query,
      refresh,
    }),
    [enabled, owner, read, query, refresh],
  );
  const [state, setState] = useState<Load<R>>();
  useEffect(() => {
    if (!request.enabled) return;
    const controller = new AbortController();
    // Use the whole dependency-bound object. The compiler can reuse a symbol
    // that was created without a dependency across unrelated reads.
    void request.read(request.owner, JSON.parse(request.query), controller.signal).then(
      (data) => {
        if (!controller.signal.aborted) setState({ request, data });
      },
      (reason) => {
        if (!controller.signal.aborted) setState({ request, error: message(reason) });
      },
    );
    return () => controller.abort();
  }, [request]);
  return {
    data: enabled && state?.request === request ? state.data : undefined,
    error:
      enabled && state?.request === request && state.error !== undefined
        ? issueText(state.error, t)
        : undefined,
    reload: () => setRefresh((n) => n + 1),
  };
}

export function useLeanTask() {
  const t = useUiText();
  const task = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | UiFailure>('');
  useLayoutEffect(() => () => task.current?.abort(), []);
  async function run<T>(work: (signal: AbortSignal) => Promise<T>, success?: (data: T) => void) {
    if (task.current) return;
    const current = new AbortController();
    task.current = current;
    setError('');
    setBusy(true);
    try {
      const result = await work(current.signal);
      current.signal.throwIfAborted();
      success?.(result);
    } catch (reason) {
      if (!current.signal.aborted) setError(message(reason));
    } finally {
      if (!current.signal.aborted) setBusy(false);
      task.current = null;
    }
  }
  return { run, busy, error: issueText(error, t), clearError: () => setError('') };
}
