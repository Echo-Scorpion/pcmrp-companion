import { useCallback, useEffect, useRef, useState } from 'react';
import type { InventorySessionState } from './inventorySession';
import { ServiceReportSession } from './reportSession';
import { runReportTimingWork } from './reportTimingWork';
import { ServiceIndividualSession } from './individualSession';
import { runIndividualTimingWork } from './individualTimingWork';
import {
  InventoryTimingRun,
  timingCount,
  timingPercentile,
  timingQueryIsUnfiltered,
} from './inventoryTiming';

/** Included only in explicitly instrumented preview builds. No extra IPC API. */
export default function InventoryTimingPanel({
  state,
  search,
  setSearch,
  unobstructed,
  instanceId,
}: {
  state: InventorySessionState;
  search: string;
  setSearch: (value: string) => void;
  unobstructed: boolean;
  instanceId: string;
}) {
  const active = useRef<InventoryTimingRun | null>(null);
  const viewport = useRef<{ width: number; height: number; devicePixelRatio: number } | null>(null);
  const deadline = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [running, setRunning] = useState(false);
  const [evidence, setEvidence] = useState<string[]>([]);
  const workload = useRef<{ controller: AbortController; stopSession: () => void } | null>(null);
  const workloadId = useRef<string | null>(null);
  const workloadKind = useRef<'report' | 'individual' | null>(null);
  const [working, setWorking] = useState(false);
  const [root, setRoot] = useState('');
  const [workEvidence, setWorkEvidence] = useState<string[]>([]);
  const stop = useCallback((error: string | null) => {
    workload.current?.controller.abort();
    const run = active.current;
    active.current = null;
    clearTimeout(deadline.current);
    if (!run) return;
    const measuredViewport = viewport.current;
    const measuredWorkloadId = workloadId.current;
    const measuredWorkloadKind = workloadKind.current;
    setRunning(false);
    setEvidence((retained) => [
      ...retained,
      JSON.stringify(
        {
          schema: 'companion-render-timing-8',
          searchDispatch: 'immediate-latest-queued',
          observedAtUtc: run.observedAtUtc,
          viewport: measuredViewport,
          completed: !error,
          error,
          samples: run.samples,
          reportWorkloadId: measuredWorkloadKind === 'report' ? measuredWorkloadId : null,
          individualWorkloadId: measuredWorkloadKind === 'individual' ? measuredWorkloadId : null,
          warmP95Ms: error ? null : timingPercentile(run.samples),
          scope:
            'Search state change through actual immediate/latest-queued dispatch, IPC/Windows transport/backend and two animation frames after React commit. The application no longer adds a fixed debounce; all actual queue waiting remains inside elapsedMs. queryCommitMs/resultCommitMs are optional React effect observations, not wire timings. renderScheduling records the first zero-delay task after a ready-result effect and the two existing animation-frame callbacks, relative to search start. These are JavaScript callback observations, not physical paint, GPU completion or proof of a cause. One additional zero-delay task per ready-result effect may itself affect scheduling. Missing, late or obsolete observations remain null; no phase is subtracted from elapsedMs. A viewport change interrupts the batch. transport.ipcMs includes nativeCallMs; nativeCallMs covers the native HTTP handler through worker completion, including nativeQueueMs before the worker starts and nativeHttpMs for client.http authentication/server work/response encoding. These nested timings are not additive; IPC outside nativeCallMs combines inbound dispatch and outbound browser delivery. Optional wallClock anchors use browser Date.now and native SystemTime on the same machine only for diagnosis: inboundMs precedes native handler entry; outboundMs follows native handler completion through browser callback. Raw anchors are retained; inconsistent clock intervals have null derived phases. Millisecond rounding and undetected clock offsets limit precision. Acceptance elapsedMs and nativeCallMs retain monotonic clocks. decodeMs covers status validation, base64 decoding and Response construction; parseAndValidateMs runs from Response construction through client JSON parsing and Inventory validation; viewReadyMs is relative to search start. Missing observations remain null. No source or policy writes. First two searches excluded from warm percentile. No OS input-injection timing.',
        },
        null,
        2,
      ),
    ]);
  }, []);
  const armDeadline = useCallback(() => {
    clearTimeout(deadline.current);
    deadline.current = setTimeout(() => stop('Search did not finish within ten seconds.'), 10000);
  }, [stop]);
  useEffect(() => {
    const abandon = () => stop('Window lost focus, resized or received another interaction.');
    window.addEventListener('blur', abandon);
    window.addEventListener('keydown', abandon);
    window.addEventListener('pointerdown', abandon);
    window.addEventListener('wheel', abandon, { passive: true });
    window.addEventListener('scroll', abandon, { capture: true, passive: true });
    window.addEventListener('resize', abandon);
    return () => {
      window.removeEventListener('blur', abandon);
      window.removeEventListener('keydown', abandon);
      window.removeEventListener('pointerdown', abandon);
      window.removeEventListener('wheel', abandon);
      window.removeEventListener('scroll', abandon, true);
      window.removeEventListener('resize', abandon);
      clearTimeout(deadline.current);
      active.current = null;
      workload.current?.controller.abort();
      workload.current?.stopSession();
      workload.current = null;
    };
  }, [stop]);
  useEffect(() => {
    const run = active.current;
    if (!run) return;
    run.observeCommit(state, search, performance.now());
    let cancelled = false;
    let second = 0;
    const task = run.ready(state, search)
      ? setTimeout(() => {
          if (!cancelled && active.current === run)
            run.observeScheduling(state, search, 'postCommitTaskMs', performance.now());
        }, 0)
      : undefined;
    const first = requestAnimationFrame(() => {
      if (cancelled || active.current !== run) return;
      if (state.blocked || !state.online || state.message || !unobstructed) {
        stop('A request failed or the results were obstructed.');
        return;
      }
      if (!run.ready(state, search)) return;
      run.observeScheduling(state, search, 'firstFrameMs', performance.now());
      second = requestAnimationFrame(() => {
        const elapsedAt = performance.now();
        if (cancelled || active.current !== run) return;
        if (!document.hasFocus() || document.visibilityState !== 'visible') {
          stop('Window was not visible and focused.');
          return;
        }
        if (
          viewport.current?.width !== window.innerWidth ||
          viewport.current?.height !== window.innerHeight ||
          viewport.current?.devicePixelRatio !== window.devicePixelRatio
        ) {
          stop('Viewport changed during timing.');
          return;
        }
        run.observeScheduling(state, search, 'secondFrameMs', elapsedAt);
        // Hashing occurs after the timing boundary and before the next sample.
        const bytes = new TextEncoder().encode(JSON.stringify(state.view!.result));
        void crypto.subtle
          .digest('SHA-256', bytes)
          .then((hash) => {
            if (cancelled || active.current !== run) return;
            try {
              const digest = [...new Uint8Array(hash)]
                .map((byte) => byte.toString(16).padStart(2, '0'))
                .join('');
              run.record(state, search, elapsedAt, digest);
              if (run.samples.length === timingCount) stop(null);
              else {
                armDeadline();
                setSearch(run.begin(state, performance.now()));
              }
            } catch (error) {
              stop(error instanceof Error ? error.message : 'Timing failed.');
            }
          })
          .catch(() => {
            if (!cancelled && active.current === run) stop('Result hashing failed.');
          });
      });
    });
    return () => {
      cancelled = true;
      clearTimeout(task);
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
    };
  }, [state, search, setSearch, stop, armDeadline, unobstructed]);
  function start() {
    if (
      !timingQueryIsUnfiltered(state) ||
      !unobstructed ||
      active.current ||
      !document.hasFocus() ||
      evidence.length >= 16
    )
      return false;
    const run = new InventoryTimingRun(search);
    viewport.current = {
      width: window.innerWidth,
      height: window.innerHeight,
      devicePixelRatio: window.devicePixelRatio,
    };
    active.current = run;
    setRunning(true);
    armDeadline();
    setSearch(run.begin(state, performance.now()));
    return true;
  }
  async function startMixed(kind: 'report' | 'individual') {
    if (
      working ||
      active.current ||
      workload.current ||
      !state.view ||
      !root.trim() ||
      !timingQueryIsUnfiltered(state) ||
      !unobstructed ||
      evidence.length >= 16 ||
      !document.hasFocus()
    )
      return;
    const workloadSchema =
      kind === 'individual'
        ? 'companion-individual-timing-work-1'
        : 'companion-report-timing-work-1';
    const id = crypto.randomUUID();
    const controller = new AbortController();
    const basis = {
      expected_context: structuredClone(state.view.context),
      generation_id: state.view.generation_id,
      policy_revision: state.view.policy_revision,
      business_date: state.view.result.planning.as_of_date,
    };
    let stopSession = () => {};
    setWorking(true);
    workloadId.current = id;
    workloadKind.current = kind;
    const owned = { controller, stopSession: () => stopSession() };
    workload.current = owned;
    try {
      const onRunning = () => {
        if (!start()) {
          controller.abort();
          throw new Error('The Inventory window was not ready for mixed timing.');
        }
      };
      let result;
      if (kind === 'individual') {
        const session = new ServiceIndividualSession(instanceId, window.localStorage);
        stopSession = session.start();
        if (!(await session.refreshCatalog()))
          throw new Error('Work Order source could not be verified.');
        result = await runIndividualTimingWork(
          session,
          root.trim().toUpperCase(),
          basis,
          controller.signal,
          onRunning,
        );
      } else {
        const session = new ServiceReportSession(instanceId, window.localStorage);
        stopSession = session.start();
        if (!(await session.refreshBasis()))
          throw new Error('Report source could not be verified.');
        result = await runReportTimingWork(
          session,
          root.trim(),
          basis,
          controller.signal,
          onRunning,
        );
      }
      if (workload.current !== owned) return;
      if (result.error) stop(result.error);
      setWorkEvidence((retained) => [
        ...retained,
        JSON.stringify(
          {
            schema: workloadSchema,
            id,
            ...result,
            scope:
              'Up to eight separate explicit read-only ' +
              (kind === 'individual' ? 'unit BOM' : 'Report table') +
              ' calculations through the normal authenticated durable session. No retries, preparation, generation or printing. Browser running observations are not native attempt boundaries; verify actual overlap against retained server receipts.',
          },
          null,
          2,
        ),
      ]);
    } catch (error) {
      if (workload.current !== owned) return;
      const message = error instanceof Error ? error.message : 'Mixed timing failed.';
      stop(message);
      setWorkEvidence((retained) => [
        ...retained,
        JSON.stringify(
          {
            schema: workloadSchema,
            id,
            basis,
            error: message,
          },
          null,
          2,
        ),
      ]);
    } finally {
      stopSession();
      if (workload.current === owned) {
        workload.current = null;
        setWorking(false);
      }
    }
  }
  return (
    <aside
      className="shrink-0 border-b border-surface-3 px-6 py-2 text-xs"
      aria-label="Preview timing check"
    >
      <button
        className="rounded border px-2 py-1 disabled:opacity-50"
        onClick={() => {
          workloadId.current = null;
          workloadKind.current = null;
          start();
        }}
        disabled={
          running ||
          working ||
          !unobstructed ||
          !timingQueryIsUnfiltered(state) ||
          evidence.length >= 16
        }
      >
        {running ? 'Measuring 32 searches…' : 'Measure Inventory responsiveness'}
      </button>
      <span className="ml-3 text-steel">
        Preview check: clear filters and close details. Keep this window focused.
      </span>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <input
          className="rounded border px-2 py-1"
          aria-label="Preview workload root part"
          value={root}
          maxLength={256}
          disabled={running || working}
          onChange={(event) => setRoot(event.target.value)}
        />
        <button
          className="rounded border px-2 py-1 disabled:opacity-50"
          onClick={() => void startMixed('report')}
          disabled={
            running ||
            working ||
            !root.trim() ||
            !unobstructed ||
            !timingQueryIsUnfiltered(state) ||
            evidence.length >= 16
          }
        >
          {working ? 'Checking workload…' : 'Measure with Report calculations'}
        </button>
        <button
          className="rounded border px-2 py-1 disabled:opacity-50"
          onClick={() => void startMixed('individual')}
          disabled={
            running ||
            working ||
            !root.trim() ||
            !unobstructed ||
            !timingQueryIsUnfiltered(state) ||
            evidence.length >= 16
          }
        >
          {working ? 'Checking workload…' : 'Measure with Work Order BOMs'}
        </button>
        <span>
          Preview only: up to eight read-only tables or unit BOMs; no print. Keep focused.
        </span>
      </div>
      {evidence.length >= 16 && (
        <span className="ml-3">Session limit reached. Preserve the evidence before closing.</span>
      )}
      {!running && evidence.length > 0 && (
        <textarea
          className="mt-2 block h-24 w-full font-mono"
          readOnly
          aria-label="Inventory timing evidence"
          value={'[\n' + evidence.join(',\n') + '\n]'}
        />
      )}
      {!working && workEvidence.length > 0 && (
        <textarea
          className="mt-2 block h-24 w-full font-mono"
          readOnly
          aria-label="Document workload evidence"
          value={'[\n' + workEvidence.join(',\n') + '\n]'}
        />
      )}
    </aside>
  );
}
