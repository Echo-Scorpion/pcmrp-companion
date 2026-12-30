import type { InventorySessionState } from './inventorySession';
import { viewTiming, type IpcWallTiming } from '../lib/acceptanceTiming';

export const timingTerms = ['UTLN*', 'UVN*'] as const;
export const timingCount = 32; // Two first searches, then thirty warm searches.

export function timingQueryIsUnfiltered(state: InventorySessionState) {
  const query = state.query;
  return (
    !state.loading &&
    !state.loadingMore &&
    state.online &&
    !state.blocked &&
    !!state.view &&
    (!query.type_filter || query.type_filter === 'ALL') &&
    !query.quick_filter &&
    !Object.keys(query.column_filters ?? {}).length &&
    (query.sort_field ?? 'partno') === 'partno' &&
    (query.sort_dir ?? 'asc') === 'asc'
  );
}

type RenderScheduling = {
  postCommitTaskMs: number | null;
  firstFrameMs: number | null;
  secondFrameMs: number | null;
};

export type TimingSample = {
  term: string;
  elapsedMs: number;
  queryCommitMs: number | null;
  resultCommitMs: number | null;
  renderScheduling: RenderScheduling;
  transport: {
    ipcMs: number;
    nativeHttpMs: number | null;
    nativeCallMs: number | null;
    nativeQueueMs: number | null;
    wallClock: IpcWallTiming | null;
    decodeMs: number;
    parseAndValidateMs: number;
    viewReadyMs: number;
  } | null;
  generation: string;
  policy: string;
  cursor: string;
  planningDate: string;
  capturedAt: string | null;
  total: number;
  rows: number;
  resultSha256: string;
};

export function timingPercentile(samples: TimingSample[]) {
  if (samples.length !== timingCount) throw new Error('Timing batch is incomplete.');
  const warm = samples
    .slice(2)
    .map((sample) => sample.elapsedMs)
    .sort((a, b) => a - b);
  if (warm.some((value) => !Number.isFinite(value) || value < 0))
    throw new Error('Invalid elapsed time.');
  return warm[Math.ceil(warm.length * 0.95) - 1];
}

/** Records only a fresh, matching rendered response; never performs requests. */
export class InventoryTimingRun {
  readonly samples: TimingSample[] = [];
  readonly observedAtUtc = new Date().toISOString();
  private started = 0;
  private previousView: InventorySessionState['view'] = null;
  private queryCommitMs: number | null = null;
  private resultCommit: { view: InventorySessionState['view']; elapsedMs: number } | null = null;
  private scheduling:
    | (RenderScheduling & {
        view: InventorySessionState['view'];
      })
    | null = null;
  private offset: number;

  constructor(previousSearch: string) {
    this.offset = previousSearch === timingTerms[0] ? 1 : 0;
  }
  get term() {
    return timingTerms[(this.offset + this.samples.length) % timingTerms.length];
  }
  begin(state: InventorySessionState, now: number) {
    if (this.samples.length >= timingCount) throw new Error('Timing batch already finished.');
    this.started = now;
    this.previousView = state.view;
    this.queryCommitMs = null;
    this.resultCommit = null;
    this.scheduling = null;
    return this.term;
  }
  /** React effect observations, not dispatch, wire or physical-paint timestamps. */
  observeCommit(state: InventorySessionState, search: string, now: number) {
    if (
      !Number.isFinite(now) ||
      now < this.started ||
      search !== this.term ||
      state.query.search !== this.term
    )
      return;
    if (state.loading && !state.view && this.queryCommitMs === null)
      this.queryCommitMs = now - this.started;
    if (this.ready(state, search) && this.resultCommit?.view !== state.view)
      this.resultCommit = { view: state.view, elapsedMs: now - this.started };
  }
  ready(state: InventorySessionState, search: string) {
    return (
      timingQueryIsUnfiltered(state) &&
      !state.message &&
      state.view !== this.previousView &&
      state.query.search === this.term &&
      search === this.term
    );
  }
  /** Diagnostic callbacks for this exact rendered response; never redefine the timing boundary. */
  observeScheduling(
    state: InventorySessionState,
    search: string,
    phase: keyof RenderScheduling,
    now: number,
  ) {
    if (!state.view || !this.ready(state, search) || !Number.isFinite(now) || now < this.started)
      return;
    if (!this.scheduling || this.scheduling.view !== state.view)
      this.scheduling = {
        view: state.view,
        postCommitTaskMs: null,
        firstFrameMs: null,
        secondFrameMs: null,
      };
    // Keep the first callback observation, including a legitimate zero.
    if (this.scheduling[phase] === null) this.scheduling[phase] = now - this.started;
  }
  record(state: InventorySessionState, search: string, now: number, digest: string) {
    if (!this.ready(state, search) || !state.view)
      throw new Error('Rendered response does not match the timed search.');
    const elapsedMs = now - this.started;
    if (!Number.isFinite(elapsedMs) || elapsedMs < 0 || !/^[a-f0-9]{64}$/.test(digest))
      throw new Error('Invalid timing evidence.');
    if (elapsedMs >= 10000) throw new Error('Search exceeded its ten-second deadline.');
    const view = state.view;
    const transport = viewTiming(view);
    const phase = (name: keyof RenderScheduling) => {
      const value = this.scheduling?.view === view ? this.scheduling[name] : null;
      return value !== null && value <= elapsedMs ? value : null;
    };
    if (!view.result.items.length || view.result.items.length !== Math.min(200, view.result.total))
      throw new Error('Representative search did not return a complete first page.');
    const sample = {
      term: this.term,
      elapsedMs,
      transport:
        transport && transport.viewReadyAt >= this.started && transport.viewReadyAt <= now
          ? {
              ipcMs: transport.ipcMs,
              nativeHttpMs: transport.nativeHttpMs,
              nativeCallMs: transport.nativeCallMs ?? null,
              nativeQueueMs: transport.nativeQueueMs ?? null,
              wallClock: transport.wallClock ?? null,
              decodeMs: transport.decodeMs,
              parseAndValidateMs: transport.parseAndValidateMs,
              viewReadyMs: transport.viewReadyAt - this.started,
            }
          : null,
      queryCommitMs:
        this.queryCommitMs !== null && this.queryCommitMs <= elapsedMs ? this.queryCommitMs : null,
      resultCommitMs:
        this.resultCommit?.view === view && this.resultCommit.elapsedMs <= elapsedMs
          ? this.resultCommit.elapsedMs
          : null,
      renderScheduling: {
        postCommitTaskMs: phase('postCommitTaskMs'),
        firstFrameMs: phase('firstFrameMs'),
        secondFrameMs: phase('secondFrameMs'),
      },
      generation: view.generation_id,
      policy: view.policy_revision,
      cursor: view.cursor,
      planningDate: view.result.planning.as_of_date,
      capturedAt: view.freshness.last_load,
      total: view.result.total,
      rows: view.result.items.length,
      resultSha256: digest,
    };
    const prior = this.samples.find(
      (row) =>
        row.term === sample.term &&
        row.generation === sample.generation &&
        row.policy === sample.policy &&
        row.planningDate === sample.planningDate,
    );
    if (prior && prior.resultSha256 !== sample.resultSha256)
      throw new Error('The same source and policy returned different results.');
    this.samples.push(sample);
  }
}
