import { useCallback, useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { sameContext } from '../lib/remoteProtocol';
import { queryInventory } from './client';
import type { InventorySession } from './inventorySession';
import { validSourceCheck } from './sourceMetadata';
import {
  RefreshSourceContext,
  SourceCheckContext,
  sourceCheckText,
  type LiveSourceCheck,
} from './sourceCheck';

const checkInterval = 5 * 60_000;

export default function LiveSourceStatus({
  session,
  children,
  keepBookFooter = false,
}: {
  session: InventorySession;
  children: ReactNode;
  keepBookFooter?: boolean;
}) {
  const source = useSyncExternalStore(session.subscribe, session.getSource);
  const key = source
    ? JSON.stringify([source.context.instance_id, source.context.actor_sid, source.generation_id])
    : '';
  // A failed or unchanged check can arrive on a refresh with no new generation.
  const summary = source?.source_check;
  const [retry, setRetry] = useState(0);
  const refresh = useCallback(async () => {
    // Older hosts require a separate read. A changed source or summary already triggers one.
    const before = session.getSource();
    if (!(await session.refresh())) return;
    const after = session.getSource();
    if (
      before &&
      after &&
      after.generation_id === before.generation_id &&
      after.source_check === before.source_check &&
      (!after.source_check || !validSourceCheck(after.source_check))
    )
      setRetry((n) => n + 1);
  }, [session]);
  const offlineKey = useSyncExternalStore(session.subscribe, () => {
    const { view, online, blocked } = session.getSnapshot();
    return keepBookFooter && !online && !blocked && view
      ? JSON.stringify([view.context.instance_id, view.context.actor_sid, view.generation_id])
      : '';
  });
  const [saved, setSaved] = useState<{
    key: string;
    summary: typeof summary;
    retry: number;
    status: LiveSourceCheck | null;
    historical?: boolean;
  } | null>(null);
  // Invalidate the previous receipt before rendering a pending fallback, even
  // if the source generation is unchanged and the fallback never returns.
  if (source && (saved?.key !== key || saved.summary !== summary || saved.retry !== retry)) {
    setSaved({
      key,
      summary,
      retry,
      status:
        summary && validSourceCheck(summary)
          ? {
              context: source.context,
              generation: source.generation_id,
              captured: source.freshness.last_load,
              check: summary,
              unavailable: false,
            }
          : null,
    });
  } else if (saved && saved.key !== (key || offlineKey)) setSaved(null);
  else if (saved && offlineKey && !saved.historical) setSaved({ ...saved, historical: true });
  useEffect(() => {
    const view = session.getSource();
    if (!key || !view) return;
    const controller = new AbortController();
    const signal = controller.signal;
    let timer: number;
    const status = {
      context: view.context,
      generation: view.generation_id,
      captured: view.freshness.last_load,
    };
    const save = (status: LiveSourceCheck | null) => setSaved({ key, summary, retry, status });
    const stillCurrent = () => {
      const current = session.getSource();
      return (
        !signal.aborted &&
        current?.generation_id === view.generation_id &&
        current.source_check === summary &&
        sameContext(current.context, view.context)
      );
    };
    async function check() {
      try {
        const { data, response } = await queryInventory({
          headers: { 'X-PCMRP-Contract': 'companion-v1' },
          body: { limit: 1, include_source_check: true },
          signal,
        });
        if (!stillCurrent()) return;
        if (
          [401, 403].includes(response?.status ?? 0) ||
          (data && !sameContext(data.context, status.context))
        ) {
          session.denyAccess();
          return;
        }
        if (
          [400, 404, 422, 426].includes(response?.status ?? 0) ||
          (data && data.source_check == null)
        ) {
          save(null);
          return;
        }
        if (
          data?.contract !== 'companion-v1' ||
          !data.source_check ||
          !validSourceCheck(data.source_check)
        )
          throw new Error('Source check unavailable');
        if (data.generation_id === status.generation)
          save({
            ...status,
            captured: data.freshness.last_load,
            check: data.source_check,
            unavailable: false,
          });
        else save(null);
      } catch {
        if (stillCurrent()) save({ ...status, check: null, unavailable: true });
      } finally {
        if (!signal.aborted) timer = window.setTimeout(() => void check(), checkInterval);
      }
    }
    if (summary && validSourceCheck(summary))
      timer = window.setTimeout(() => void check(), checkInterval);
    else void check();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [key, session, summary, retry]);
  // Preserve the Book viewport height at the bottom of a long BOM. A previous
  // check is display-only, even after reconnect, until a new check succeeds.
  const current = key && saved?.key === key && !saved.historical ? saved.status : null;
  const historical =
    keepBookFooter && saved?.historical && saved.key === (key || offlineKey) ? saved.status : null;
  const displayed = current || historical;
  const warn =
    current &&
    (current.unavailable ||
      current.check?.overdue ||
      ['unverified', 'failed'].includes(current.check?.outcome ?? ''));
  return (
    <SourceCheckContext.Provider value={current}>
      <RefreshSourceContext.Provider value={refresh}>{children}</RefreshSourceContext.Provider>
      {displayed && (
        <aside
          aria-label={
            historical ? 'Last received PCMRP source check' : 'Current PCMRP source check'
          }
          className={`workspace-source-status shrink-0 border-t border-surface-3 px-6 py-1 text-xs print:hidden ${warn || historical ? 'text-warning' : 'text-steel'}`}
        >
          {keepBookFooter ? (
            <strong className="inline-grid">
              <span className="invisible [grid-area:1/1]" aria-hidden="true">
                Current PCMRP data
              </span>
              <span className="[grid-area:1/1]">
                {historical ? 'Saved PCMRP data' : 'Current PCMRP data'}
              </span>
            </strong>
          ) : (
            <strong>Current PCMRP data</strong>
          )}
          {' · '}
          {displayed.captured
            ? `Captured ${new Date(displayed.captured).toLocaleString()}. `
            : 'Capture time unknown. '}
          {sourceCheckText(displayed)}
        </aside>
      )}
    </SourceCheckContext.Provider>
  );
}
