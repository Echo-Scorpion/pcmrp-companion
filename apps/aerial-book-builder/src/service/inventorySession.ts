import {
  pollInventoryEvents,
  queryInventory,
  readServiceAccess,
  subscribeInventory,
} from './client';
import type {
  InventoryQuery,
  InventoryResponse,
  ServiceContext,
  UserAccessResponse,
} from './generated/types.gen';
import { canonicalUuid, counter, isContext, record, sameContext } from '../lib/remoteProtocol';
import { pause } from '../pilot/lifecycle';
import { RemoteStreamRejection } from '../lib/remoteFetch';
import { readCapacityOccupied } from './readCapacity';
import { inventoryProblem } from './startupSupport';
import { catalogReads } from './catalogReads';
import { observeViewTiming } from '../lib/acceptanceTiming';

const headers = { 'X-PCMRP-Contract': 'companion-v1' } as const;
const pageSize = 200;
const windowSize = pageSize * 3;
export type InventorySessionState = {
  access?: UserAccessResponse | null;
  windowStart: number;
  view: InventoryResponse | null;
  query: InventoryQuery;
  online: boolean;
  lastRead: 'pending' | 'connected' | 'source-offline' | 'busy' | 'failed';
  loading: boolean;
  loadingMore: boolean;
  message: string;
  blocked: boolean;
};

export function sameSelection(left: InventoryResponse, right: InventoryResponse) {
  return (
    sameContext(left.context, right.context) &&
    left.generation_id === right.generation_id &&
    left.policy_revision === right.policy_revision &&
    left.result.planning.as_of_date === right.result.planning.as_of_date
  );
}

export type InventoryRangePoint = { state: InventorySessionState; index: number; part: string };

export function sameInventoryList(a: InventorySessionState, b: InventorySessionState) {
  return (
    !!a.view &&
    !!b.view &&
    a.query === b.query &&
    a.view.role === b.view.role &&
    a.view.result.total === b.view.result.total &&
    sameSelection(a.view, b.view)
  );
}

function validView(
  value: InventoryResponse | undefined,
  instance: string,
): value is InventoryResponse {
  return (
    !!value &&
    value.contract === 'companion-v1' &&
    (value.role === 'Administrator' || value.role === 'Operator') &&
    isContext(value.context) &&
    value.context.instance_id === instance &&
    counter(value.cursor, true) &&
    counter(value.policy_revision) &&
    /^[0-9a-f]{64}$/.test(value.generation_id) &&
    !!value.result &&
    Number.isSafeInteger(value.result.total) &&
    value.result.total >= 0 &&
    Array.isArray(value.result.items) &&
    value.result.items.length <= 200 &&
    !!value.result.planning &&
    /^\d{4}-\d{2}-\d{2}$/.test(value.result.planning.as_of_date)
  );
}

/** One window's coherent Inventory reads. Nothing writes or replays from here. */
export class InventorySession {
  private readonly listeners = new Set<() => void>();
  private lifetime: AbortController | null = null;
  private request: AbortController | null = null;
  // An aborted fetch can still own a native HTTP operation until it settles.
  private executing: AbortController | null = null;
  private completedRead: Promise<boolean> | null = null;
  private queued: ((result: boolean) => void) | null = null;
  private policyRead: {
    cursor: bigint;
    revision: bigint;
    lifetime: AbortController;
    result: Promise<boolean>;
  } | null = null;
  private accessRequest: Promise<void> | null = null;
  private supportsEventPoll = false;
  private offersPurchasingAccess = true;
  private offersSystems = true;
  private sessionInfoSupported = true;
  private nextFreshnessRead = 0;
  private lastInventoryRead = 0;
  private lastCatalogCheck = 0;
  private identity: ServiceContext | null = null;
  private source: Pick<
    InventoryResponse,
    'context' | 'role' | 'generation_id' | 'policy_revision' | 'freshness' | 'source_check'
  > | null = null;
  private epoch = 0;
  private state: InventorySessionState = {
    windowStart: 0,
    view: null,
    lastRead: 'pending',
    query: { sort_field: 'partno', sort_dir: 'asc' },
    online: false,
    loading: false,
    loadingMore: false,
    message: '',
    blocked: false,
  };

  private readonly instanceId: string;
  constructor(instanceId: string) {
    if (!canonicalUuid(instanceId)) throw new Error('Invalid Inventory enrollment');
    this.instanceId = instanceId;
  }
  getSnapshot = () => this.state;
  getActorSid = () => this.identity?.actor_sid ?? null;
  // A new search clears its rows while loading, but keeps the last authenticated source identity.
  getSource = () => (this.state.online && !this.state.blocked ? this.source : null);
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private update(change: Partial<InventorySessionState>) {
    this.state = { ...this.state, ...change };
    this.listeners.forEach((listener) => listener());
  }
  start = () => {
    if (this.lifetime) throw new Error('Inventory session already started');
    const lifetime = (this.lifetime = new AbortController());
    this.lastCatalogCheck = 0;
    const detach = catalogReads.attach(this.getSource, (data) =>
      this.observeCatalog(data, lifetime.signal),
    );
    void this.watch(lifetime.signal);
    // Refresh independent grants even when the catalog and classifications have not changed.
    const accessTimer = globalThis.setInterval(() => void this.refreshAccess(), 30_000);
    return () => {
      globalThis.clearInterval(accessTimer);
      detach();
      lifetime.abort();
      if (this.lifetime === lifetime) {
        this.lifetime = null;
        this.request?.abort();
        this.request = null;
        this.epoch++;
        this.discardQueued();
      }
    };
  };
  refreshAccess = () => {
    const signal = this.lifetime?.signal;
    const context = this.identity;
    if (!signal || signal.aborted || !context || !this.state.online || this.state.blocked)
      return Promise.resolve();
    if (this.accessRequest) return this.accessRequest;
    const result = (async () => {
      try {
        let reply = await readServiceAccess({
          headers,
          body: this.offersSystems
            ? { include_systems: true, include_purchasing: true }
            : this.offersPurchasingAccess
              ? { include_purchasing: true }
              : {},
          signal,
        });
        if (
          this.offersSystems &&
          !signal.aborted &&
          reply.response?.status === 400 &&
          reply.error?.error === 'invalid'
        ) {
          // A pre-rollout service can still supply full Purchasing permissions.
          this.offersSystems = false;
          reply = await readServiceAccess({ headers, body: { include_purchasing: true }, signal });
        }
        if (
          this.offersPurchasingAccess &&
          !signal.aborted &&
          reply.response?.status === 400 &&
          reply.error?.error === 'invalid'
        ) {
          // A prior worker has no Purchasing delegation. Negotiate the read once.
          this.offersPurchasingAccess = false;
          reply = await readServiceAccess({ headers, body: {}, signal });
        }
        const { data, response } = reply;
        if (signal.aborted || !this.state.online || !sameContext(context, this.identity)) return;
        if (response && [401, 403, 426].includes(response.status)) {
          this.block(inventoryProblem(response.status));
          return;
        }
        if (data && !sameContext(context, data.context)) {
          this.block('The service or signed-in account changed. Close and reopen Companion.');
          return;
        }
        if (
          response?.status !== 200 ||
          data?.contract !== 'companion-v1' ||
          !data.permissions ||
          typeof data.permissions.assign_part_types !== 'boolean' ||
          typeof data.permissions.manage_part_types !== 'boolean' ||
          typeof data.permissions.manage_users !== 'boolean'
        ) {
          if (this.state.access) this.update({ access: null });
          return;
        }
        this.supportsEventPoll = data.supports_event_poll === true;
        this.update({ access: data });
      } catch {
        if (!signal.aborted && this.state.access) this.update({ access: null });
      }
    })().finally(() => {
      if (this.accessRequest === result) this.accessRequest = null;
    });
    this.accessRequest = result;
    return result;
  };
  setQuery = (query: InventoryQuery) => {
    // Paging belongs to this owner; detach nested filters from the UI draft.
    const { offset: _offset, limit: _limit, ...criteria } = structuredClone(query);
    void this.load(null, criteria);
  };
  refresh = () => {
    catalogReads.invalidate();
    return this.load(null);
  };
  // A newer catalog cursor may already have triggered the Inventory read that
  // the planning board needs. Let it finish without aborting the operator's read.
  refreshForPlanning = () => this.completedRead ?? this.refresh();

  // The event stream and the local command receipt can announce the same committed transaction.
  // Keep source publication and manual refresh semantics independent of this policy-only read.
  refreshPolicy = async (cursor: string, revision: string) => {
    const lifetime = this.lifetime;
    if (!lifetime || lifetime.signal.aborted || this.state.blocked) return false;
    const after = BigInt(cursor),
      required = BigInt(revision);
    const view = this.state.view;
    if (
      this.state.online &&
      view &&
      BigInt(view.cursor) >= after &&
      BigInt(view.policy_revision) >= required
    )
      return true;
    const active = this.policyRead;
    if (active?.lifetime === lifetime && active.cursor >= after && active.revision >= required)
      return active.result;
    const read = { cursor: after, revision: required, lifetime, result: this.refresh() };
    this.policyRead = read;
    try {
      return await read.result;
    } finally {
      if (this.policyRead === read) this.policyRead = null;
    }
  };
  async readSelectionRange(
    first: InventoryRangePoint,
    last: InventoryRangePoint,
    signal: AbortSignal,
  ) {
    const basis = last.state;
    const view = basis.view;
    const assertCurrent = () => {
      signal.throwIfAborted();
      if (!this.lifetime || this.state.blocked || !sameInventoryList(basis, this.state))
        throw new Error('Inventory changed. Select the range again.');
    };
    assertCurrent();
    if (
      !view ||
      !sameInventoryList(first.state, basis) ||
      [first, last].some(
        (point) =>
          point.state.view?.result.items[point.index - point.state.windowStart]?.partno !==
          point.part,
      )
    ) {
      throw new Error('Inventory changed. Select the range again.');
    }
    const low = Math.min(first.index, last.index);
    const high = Math.max(first.index, last.index);
    const numbers: string[] = [];
    const windows = [first.state, last.state];
    for (let index = low; index <= high; ) {
      const cached = windows.find(
        ({ windowStart, view }) =>
          index >= windowStart && index < windowStart + view!.result.items.length,
      );
      if (cached) {
        const offset = index - cached.windowStart;
        const rows = cached.view!.result.items.slice(offset, offset + high - index + 1);
        numbers.push(...rows.map((row) => row.partno));
        index += rows.length;
        continue;
      }
      // Fill only the missing span. Reading a range never moves the displayed window.
      const nextWindow = Math.min(
        high + 1,
        ...windows.map((w) => w.windowStart).filter((start) => start > index),
      );
      const limit = Math.min(pageSize, nextWindow - index);
      if (!this.state.online) throw new Error('Connect to Inventory to select the full range.');
      const reply = await queryInventory({
        headers,
        body: { ...basis.query, offset: index, limit },
        signal,
      });
      assertCurrent();
      if ([401, 403, 426].includes(reply.response?.status ?? 0)) {
        this.block(inventoryProblem(reply.response?.status));
        throw new Error('Inventory access changed.');
      }
      const page = reply.data;
      if (!this.state.online || reply.response?.status !== 200 || !page)
        throw new Error('The full range could not be read. Select the range again.');
      if (!validView(page, this.instanceId) || !sameContext(page.context, view.context)) {
        this.block('The service or Windows identity changed. Close and reopen the app.');
        throw new Error('Inventory access changed.');
      }
      if (
        !sameSelection(view, page) ||
        page.role !== view.role ||
        page.result.total !== view.result.total ||
        page.result.items.length !== limit
      ) {
        throw new Error('Inventory changed. Select the range again.');
      }
      numbers.push(...page.result.items.map((row) => row.partno));
      index += limit;
    }
    if (
      new Set(numbers).size !== numbers.length ||
      numbers[first.index - low] !== first.part ||
      numbers[last.index - low] !== last.part
    ) {
      throw new Error('Inventory changed. Select the range again.');
    }
    return numbers;
  }
  loadMore = () => this.load(this.state.windowStart + (this.state.view?.result.items.length ?? 0));
  showRange = (first: number, last: number) => {
    // Clearing loadingMore after a capacity refusal replays this observer.
    // Only the scheduled retry or an explicit refresh may start the next read.
    const { view, windowStart, online, loading, loadingMore, lastRead } = this.state;
    if (!view || !online || loading || loadingMore || lastRead === 'busy' || last < first) return;
    const end = windowStart + view.result.items.length;
    const total = view.result.total;
    if (!total || first >= total) return;
    if (first >= end || last < windowStart) {
      void this.load(Math.floor(first / pageSize) * pageSize);
    } else if (first < windowStart + 20 && windowStart > 0) {
      void this.load(Math.max(0, windowStart - pageSize));
    } else if (last >= end - 20 && end < total) {
      void this.load(end);
    }
  };
  denyAccess = () =>
    this.block('Access is unavailable. Close and reopen the app after access is restored.');
  private block(message: string) {
    this.lifetime?.abort();
    this.request?.abort();
    this.request = null;
    this.epoch++;
    this.discardQueued();
    this.update({
      view: null,
      access: null,
      online: false,
      blocked: true,
      loading: false,
      loadingMore: false,
      message,
    });
  }

  private discardQueued() {
    const resolve = this.queued;
    this.queued = null;
    resolve?.(false);
  }

  private async load(
    pageOffset: number | null,
    criteria?: InventoryQuery,
    retryDelay = 750,
  ): Promise<boolean> {
    const paging = pageOffset !== null;
    if (!this.lifetime || this.lifetime.signal.aborted || this.state.blocked) {
      if (criteria) this.update({ query: criteria, view: null });
      return false;
    }
    const previous = criteria ? null : this.state.view;
    if (
      paging &&
      (!previous || !this.state.online || this.executing || pageOffset >= previous.result.total)
    )
      return false;
    if (this.executing) {
      this.executing.abort();
      this.epoch++;
      this.discardQueued();
      this.update({
        ...(criteria ? { query: criteria, view: null, windowStart: 0 } : {}),
        loading: true,
        loadingMore: false,
        message: '',
      });
      // Keep one latest selection, not one native request per keystroke.
      return new Promise<boolean>((resolve) => {
        this.queued = resolve;
      });
    }
    this.request?.abort();
    const request = (this.request = new AbortController());
    this.executing = request;
    const epoch = ++this.epoch;
    const current = () => epoch === this.epoch && !request.signal.aborted;
    let completeRead!: (received: boolean) => void;
    this.completedRead = new Promise((resolve) => {
      completeRead = resolve;
    });
    let received = false;
    // Query and loading belong to one snapshot. Publishing them separately
    // makes external-store subscribers render an intermediate empty result.
    const oldStart = this.state.windowStart;
    const offset = criteria ? 0 : (pageOffset ?? oldStart);
    this.update({
      ...(criteria ? { query: criteria, view: null, windowStart: 0 } : {}),
      loading: !paging,
      loadingMore: paging,
      message: '',
    });
    let reload = false;
    let failure: string | undefined;
    try {
      const body = { ...this.state.query, limit: pageSize, offset };
      const withSummary = !paging && !criteria && this.sessionInfoSupported;
      const fetchPage = (summary: boolean) =>
        queryInventory({
          headers,
          body: summary ? { ...body, include_session_info: true } : body,
          signal: request.signal,
        });
      let reply = await fetchPage(withSummary);
      // Legacy hosts reject unknown fields. Negotiate once on the idempotent
      // read only. Never reinterpret access, capacity or transport failures.
      if (
        current() &&
        withSummary &&
        reply.response?.status === 400 &&
        reply.error?.error === 'invalid'
      ) {
        reply = await fetchPage(false);
        if (current() && reply.response?.status === 200) this.sessionInfoSupported = false;
      }
      if (!current()) return false;
      if (!reply.data || reply.response?.status !== 200) {
        if ([401, 403, 426].includes(reply.response?.status ?? 0)) {
          this.block(inventoryProblem(reply.response?.status));
          return false;
        }
        if (readCapacityOccupied(reply.error, reply.response?.status) && this.state.online) {
          this.update({
            lastRead: 'busy',
            message: 'The shared service is busy. Retrying Inventory shortly.',
          });
          const signal = this.lifetime.signal;
          // Return quickly after the first burst, then poll gently if other
          // work continues to occupy both gateway slots.
          void pause(signal, retryDelay + Math.random() * 150).then(() => {
            if (current() && !signal.aborted) void this.load(pageOffset, undefined, 3000);
          });
          return false;
        }
        failure = inventoryProblem(reply.response?.status, reply.error);
        throw new Error(failure);
      }
      if (
        !validView(reply.data, this.instanceId) ||
        (this.identity && !sameContext(this.identity, reply.data.context))
      ) {
        this.block('The service or Windows identity changed. Close and reopen the app.');
        return false;
      }
      const view = reply.data;
      this.identity = view.context;
      if (
        paging &&
        previous &&
        (!sameSelection(previous, view) || previous.result.total !== view.result.total)
      ) {
        // Never append a page from another generation, policy, or business date.
        reload = true;
        return false;
      }
      const retainedTail =
        !paging &&
        previous &&
        sameSelection(previous, view) &&
        previous.result.total === view.result.total &&
        view.result.items.every(
          (row, index) => previous.result.items[index]?.partno === row.partno,
        );
      let windowStart = offset;
      let items = view.result.items;
      if (paging && previous && offset === oldStart + previous.result.items.length) {
        items = [...previous.result.items, ...items];
        const excess = Math.max(0, items.length - windowSize);
        // Evict whole pages to keep reverse scrolling aligned, including a short final page.
        const trim = excess ? Math.min(pageSize, previous.result.items.length) : 0;
        items = items.slice(trim);
        windowStart = oldStart + trim;
      } else if (paging && previous && offset + items.length === oldStart) {
        items = [...items, ...previous.result.items].slice(0, windowSize);
      } else if (retainedTail) {
        items = [...items, ...previous!.result.items.slice(items.length)];
      }
      if (!paging && !items.length && offset > 0 && offset >= view.result.total) {
        this.update({ windowStart: 0, view: null });
        reload = true;
        return false;
      }
      if (
        new Set(items.map((row) => row.partno)).size !== items.length ||
        windowStart + items.length > view.result.total ||
        (paging && !view.result.items.length && offset < view.result.total)
      ) {
        throw new Error('Inventory paging changed; refresh the results.');
      }
      const recheckAccess = !this.state.online || (previous && previous.role !== view.role);
      const renderedView = { ...view, result: { ...view.result, items } };
      if (import.meta.env.VITE_SERVICE_ACCEPTANCE === 'true') {
        observeViewTiming(renderedView, reply.response, performance.now());
      }
      this.request = null;
      received = true;
      // The publication cursor does not change at midnight or when a source check finds no
      // changes. Any successful Inventory read renews those fields; stagger idle renewals.
      this.lastInventoryRead = Date.now();
      this.nextFreshnessRead = this.lastInventoryRead + 60_000 + Math.random() * 15_000;
      const { context, generation_id, policy_revision, freshness } = view;
      // Searches and page reads omit the check. Keep the last summary for this
      // source only, without masking a missing check on an explicit refresh.
      const previousSource = this.getSource();
      this.source = {
        context,
        role: view.role,
        generation_id,
        policy_revision,
        freshness,
        source_check:
          !withSummary &&
          view.source_check === undefined &&
          previousSource?.generation_id === generation_id
            ? previousSource.source_check
            : view.source_check,
      };
      this.update({
        windowStart,
        lastRead: view.freshness.offline ? 'source-offline' : 'connected',
        view: renderedView,
        ...(recheckAccess && { access: null }),
        online: true,
        loading: false,
        loadingMore: false,
        message: '',
      });
      if (recheckAccess) void this.refreshAccess();
      return true;
    } catch (error) {
      if (current())
        this.update({
          online: false,
          access: null,
          lastRead: 'failed',
          message: failure ?? inventoryProblem(undefined, error),
        });
      return false;
    } finally {
      const receivedCurrent = received && current();
      this.executing = null;
      this.completedRead = null;
      if (current()) {
        this.request = null;
        if (this.state.loading || this.state.loadingMore)
          this.update({ loading: false, loadingMore: false });
        if (reload) void this.refresh();
      }
      const queued = this.queued;
      this.queued = null;
      if (queued) void this.load(null).then(queued);
      completeRead(receivedCurrent);
    }
  }

  private async renew(signal: AbortSignal) {
    // A current successful read checks identity, authorization and contract.
    // Routine stream renewal can share it instead of aborting the user's search.
    // Source events and explicit refresh still require their own fresh read.
    while (!signal.aborted && this.completedRead) {
      if (await this.completedRead) return;
    }
    if (!signal.aborted) await this.refresh();
  }

  private observeCatalog(data: unknown, signal: AbortSignal) {
    const view = this.state.view;
    if (
      !view ||
      !record(data) ||
      data.contract !== 'companion-v1' ||
      data.role !== view.role ||
      !record(data.result) ||
      !record(data.freshness) ||
      !isContext(data.context) ||
      !sameContext(this.identity, data.context) ||
      !counter(data.cursor, true) ||
      !counter(data.policy_revision) ||
      typeof data.generation_id !== 'string' ||
      !/^[0-9a-f]{64}$/.test(data.generation_id)
    )
      return;
    if (BigInt(data.cursor) > BigInt(view.cursor)) {
      void this.followCursor(signal, data.cursor).catch(() => {});
    } else if (
      data.cursor === view.cursor &&
      data.generation_id === view.generation_id &&
      data.policy_revision === view.policy_revision
    ) {
      this.lastCatalogCheck = Date.now();
    }
  }

  // Only shorten an existing idle wait. The watch loop still owns every request,
  // including the authorization, cursor and capacity checks after waking up.
  private async idleWait(signal: AbortSignal, duration: number, since: number) {
    if (signal.aborted || typeof window === 'undefined' || typeof document === 'undefined') {
      await pause(signal, duration);
      return false;
    }
    const wake = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const eligible = () =>
      !signal.aborted &&
      document.visibilityState === 'visible' &&
      !this.completedRead &&
      !this.state.blocked &&
      this.state.lastRead !== 'busy' &&
      Date.now() - Math.max(since, this.lastInventoryRead, this.lastCatalogCheck) >= 1000;
    const onReturn = () => {
      if (timer !== undefined || !eligible()) return;
      // A network reconnection can wake the whole office together.
      timer = setTimeout(
        () => {
          timer = undefined;
          if (eligible()) wake.abort();
        },
        40 + Math.random() * 150,
      );
    };
    const idle = AbortSignal.any([signal, wake.signal]);
    window.addEventListener('focus', onReturn, { signal: idle });
    window.addEventListener('online', onReturn, { signal: idle });
    document.addEventListener('visibilitychange', onReturn, { signal: idle });
    try {
      await pause(idle, duration);
      return wake.signal.aborted;
    } finally {
      clearTimeout(timer);
      wake.abort();
    }
  }

  private async waitForPoll(signal: AbortSignal, failures: number) {
    const start = Date.now();
    const interval = 4000 + Math.random() * 2000;
    if (failures) return pause(signal, interval * 2 ** Math.min(failures, 2));
    if (await this.idleWait(signal, interval, start)) return;
    // A current authenticated catalog reply checked the same committed head.
    // Allow one postponement per poll, never a second delay or a later retry.
    if (signal.aborted || this.lastCatalogCheck <= start) return;
    const now = Date.now();
    const remaining = Math.min(
      interval,
      this.lastCatalogCheck + interval - now,
      this.nextFreshnessRead - now,
    );
    if (remaining > 0) await this.idleWait(signal, remaining, start);
  }

  private async watch(signal: AbortSignal) {
    await this.refresh();
    await this.accessRequest;
    let legacyGateway = false;
    let pollFailures = 0;
    while (!signal.aborted) {
      if (this.supportsEventPoll && !legacyGateway && this.state.online) {
        // Release the HTTP request between polls and spread reconnects across workstations.
        await this.waitForPoll(signal, pollFailures);
        if (signal.aborted) break;
        if (!this.state.online) continue;
        const outcome = await this.pollChanges(signal);
        legacyGateway = outcome === 'unsupported';
        pollFailures = outcome === 'retry' ? pollFailures + 1 : 0;
        if (
          !signal.aborted &&
          this.state.online &&
          !legacyGateway &&
          Date.now() >= this.nextFreshnessRead
        )
          await this.renew(signal);
        continue;
      }
      let renewalDelay = 1000;
      if (this.state.online && this.state.view) {
        const streamError = (error: unknown) => {
          if (error instanceof RemoteStreamRejection) {
            if ([401, 403, 426].includes(error.status)) {
              this.block(inventoryProblem(error.status));
              return;
            }
            if (error.status === 503) {
              // The gateway reserves separate capacity for Inventory reads.
              // Poll through the normal authenticated read while its event lane is busy.
              renewalDelay = 3000;
              return;
            }
          }
          // A dropped notifications stream does not tell us whether normal
          // authenticated requests work. The renewal read below checks that.
        };
        try {
          const subscription = await subscribeInventory({
            headers: { ...headers, 'Last-Event-ID': this.state.view.cursor },
            signal,
            onSseError: streamError,
          });
          for await (const event of subscription.stream) {
            if (signal.aborted) break;
            if (!sameContext(this.identity, event.context)) {
              this.block('The Windows identity changed. Close and reopen the app.');
              break;
            }
            if ('resync' in event) await this.refresh();
            else if (BigInt(event.cursor) > BigInt(this.state.view?.cursor ?? '0')) {
              if (event.kind === 'policy_changed' && event.policy_revision !== null)
                await this.refreshPolicy(event.cursor, event.policy_revision);
              else await this.refresh();
            }
          }
        } catch (error) {
          streamError(error);
        }
      }
      // A fresh read also checks authorization after a refused/expired stream.
      if (this.state.online) await pause(signal, renewalDelay);
      else await this.idleWait(signal, 3000, Date.now());
      if (!signal.aborted) await this.renew(signal);
    }
  }

  private async pollChanges(signal: AbortSignal) {
    const basis = this.state.view;
    // A new search temporarily clears the view and establishes its own fresh cursor.
    if (!basis) return 'ok';
    let reply;
    try {
      reply = await pollInventoryEvents({
        headers: { ...headers, 'Last-Event-ID': basis.cursor },
        signal,
      });
    } catch (error) {
      if (!signal.aborted && !readCapacityOccupied(error)) await this.renew(signal);
      return 'retry';
    }
    if (signal.aborted) return 'ok';
    const status = reply.response?.status;
    if (status === 401 || status === 403 || status === 426) {
      this.block(inventoryProblem(status));
      return 'ok';
    }
    if (status === 400 || status === 404) return 'unsupported';
    if (status !== 200 || !reply.data) {
      if (!readCapacityOccupied(reply.error, status)) await this.renew(signal);
      return 'retry';
    }
    const batch = reply.data;
    if (
      batch.contract !== 'companion-v1' ||
      !isContext(batch.context) ||
      !sameContext(this.identity, batch.context)
    ) {
      this.block('The service or Windows identity changed. Close and reopen the app.');
      return 'ok';
    }
    if (!counter(batch.cursor, true) || typeof batch.resync !== 'boolean') {
      await this.renew(signal);
      return 'retry';
    }
    // Only the committed head is needed. A single current Inventory read reflects all the
    // changes in a burst, including a gap in journal retention. It also verifies authorization.
    if (
      !batch.resync &&
      batch.cursor === basis.cursor &&
      batch.generation_id === basis.generation_id &&
      batch.policy_revision === basis.policy_revision
    )
      return 'ok';
    const resync =
      batch.resync ||
      basis.generation_id !== batch.generation_id ||
      basis.policy_revision !== batch.policy_revision;
    await this.followCursor(signal, batch.cursor, resync ? basis.cursor : undefined);
    return 'ok';
  }

  private async followCursor(signal: AbortSignal, cursor: string, resyncFrom?: string) {
    // A different panel can come back before the current search. Let the search
    // finish first. Only our own authorized Inventory read can replace this list.
    while (!signal.aborted && this.completedRead) await this.completedRead;
    if (signal.aborted || this.state.blocked || !this.state.online) return;
    const latest = this.state.view;
    if (!latest || BigInt(latest.cursor) < BigInt(cursor) || latest.cursor === resyncFrom)
      await this.refresh();
  }
}
