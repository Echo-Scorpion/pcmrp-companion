import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  pollInventoryEvents,
  queryInventory,
  readServiceAccess,
  subscribeInventory,
} from './client';
import { InventorySession, type InventorySessionState } from './inventorySession';
import { inventoryWorkbook, partsWorkbook } from './inventoryExcel';
import type { InventoryResponse } from './generated/types.gen';
import { observeResponseTiming, viewTiming } from '../lib/acceptanceTiming';
import { RemoteStreamRejection } from '../lib/remoteFetch';
import { sidecarCall } from '../hooks/useSidecar';
import { queryInventory as generatedQuery } from './generated/sdk.gen';

vi.mock('./client', () => ({
  queryInventory: vi.fn(),
  pollInventoryEvents: vi.fn(),
  subscribeInventory: vi.fn(),
  readServiceAccess: vi.fn(),
}));
vi.mock('../hooks/useSidecar', () => ({ sidecarCall: vi.fn() }));
const query = vi.mocked(queryInventory);
const instance = '11111111-1111-4111-8111-111111111111';
const context = { instance_id: instance, actor_sid: 'S-1-5-21-1-2-3-1001' };
const stops: (() => void)[] = [];
function page(parts = ['A'], total = 3): InventoryResponse {
  return {
    contract: 'companion-v1',
    role: 'Administrator',
    context,
    generation_id: 'a'.repeat(64),
    policy_revision: '1',
    cursor: '1',
    freshness: { last_load: '2026-10-08T12:00:00Z', is_stale: false, offline: false },
    result: {
      total,
      items: parts.map((partno) => ({
        partno,
        descript: '',
        parttype: 'FAB',
        onhand: -2,
        area2qty: 0,
        onorder: 5,
        avail: -2,
        system_demand: 10,
        allocated_supply: 5,
        open_purchase_supply: 5,
        to_make: 7,
        locate: '',
        ltime: 12,
        lead_days: 2.5,
        lead_source: 'override',
      })),
      planning: {
        as_of_date: '2026-10-08',
        authoritative_path: 'canonical',
        mode: 'canonical',
        policy_version: 'test',
        snapshot_id: 'test',
        writes_permitted: false,
      },
      aggregates: {
        onhand: -2,
        area2qty: 0,
        onorder: 5,
        avail: -2,
        system_demand: 10,
        allocated_supply: 5,
        open_purchase_supply: 5,
        to_make: 7,
      },
    },
  };
}
const success = (data: InventoryResponse) => ({
  data,
  response: new Response('', { status: 200 }),
  request: new Request('https://fixture.invalid'),
});
async function session() {
  const value = new InventorySession(instance);
  stops.push(value.start());
  await vi.waitFor(() => expect(value.getSnapshot().online).toBe(true));
  return value;
}
beforeEach(() => {
  vi.resetAllMocks();
  query.mockResolvedValue(success(page()));
  vi.mocked(subscribeInventory).mockImplementation(async (options) => ({
    stream: (async function* () {
      await new Promise<void>((resolve) => {
        options.signal?.addEventListener('abort', () => resolve(), { once: true });
        if (options.signal?.aborted) resolve();
      });
      yield* [];
    })(),
  }));
});
afterEach(() => {
  stops.splice(0).forEach((stop) => stop());
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

it('exports all filtered Engineering parts with the same number sort and filters', async () => {
  const ids = Array.from({ length: 510 }, (_, i) => String(i).padStart(6, '0'));
  const view = page(ids.slice(0, 100), ids.length);
  query.mockResolvedValueOnce(success(page(ids.slice(0, 500), ids.length)));
  query.mockResolvedValueOnce(success(page(ids.slice(500), ids.length)));
  const book = await partsWorkbook(
    view,
    { search: 'UPR & CIS', type_filter: 'FAB' },
    vi.fn(),
    new AbortController().signal,
    vi.fn(),
  );
  expect(book.sheets[0].rows.map((row) => row[0])).toEqual(ids);
  expect(query).toHaveBeenLastCalledWith(
    expect.objectContaining({
      body: expect.objectContaining({
        offset: 500,
        limit: 10,
        sort_field: 'partno',
        sort_dir: 'asc',
        search: 'UPR & CIS',
        type_filter: 'FAB',
      }),
    }),
  );
});

it('keeps missing Stores, Paint and PO quantities blank and preserves actual zeroes and negatives', async () => {
  const result = page(['A', 'B'], 2);
  Object.assign(result.result.items[0], { onhand: null, area2qty: null, onorder: null });
  query.mockResolvedValue(success(result));
  const book = await partsWorkbook(result, {}, vi.fn(), new AbortController().signal, vi.fn());
  const [inventory] = book.sheets;
  expect(inventory.rows[0].slice(3, 6)).toEqual([null, null, null]);
  expect(inventory.rows[1].slice(3, 6)).toEqual([-2, 0, 5]);
});

it('exports all filtered inventory rows without moving the virtual window', async () => {
  const ids = Array.from({ length: 505 }, (_, i) => String(505 - i).padStart(6, '0'));
  query.mockImplementation(async ({ body: { offset = 0, limit = 200 } }) =>
    success(page(ids.slice(offset, offset + limit), ids.length)),
  );
  const value = await session();
  const criteria = { search: '*UPR* & *CIS*', sort_dir: 'desc', type_filter: 'FAB' } as const;
  await value.setQuery(criteria);
  await vi.waitFor(() => expect(value.getSnapshot().view?.result.items.length).toBe(200));
  const before = value.getSnapshot();
  const progress = vi.fn();
  const book = await inventoryWorkbook(value, before, new AbortController().signal, progress);
  expect(book.sheets[0].rows.map((row) => row[0])).toEqual(ids);
  expect(book.sheets[0].rows.at(-1)?.slice(0, 5)).toEqual(['000001', '', 'FAB', -2, 0]);
  expect(query.mock.calls.at(-1)?.[0].body).toMatchObject({ ...criteria, offset: 500, limit: 5 });
  expect(value.getSnapshot().view).toBe(before.view);
  expect(progress).toHaveBeenLastCalledWith(505, 505);
});

it('can clear only the list filters for Excel and keep the screen, sort and access requirements intact', async () => {
  const view = page(['Z'], 1);
  const filters = {
    search: 'Z',
    column_filters: { partno: { type: 'set' as const, values: ['Z'] } },
    sort_field: 'descript' as const,
    sort_dir: 'desc' as const,
    require_purchasing: true,
  };
  query.mockResolvedValueOnce(success(page(['Z', 'X', 'Y'], 3)));
  const book = await partsWorkbook(
    view,
    filters,
    vi.fn(),
    new AbortController().signal,
    vi.fn(),
    'all',
  );
  expect(query.mock.calls.at(-1)?.[0].body).toMatchObject({
    search: null,
    column_filters: {},
    sort_field: 'descript',
    sort_dir: 'desc',
    require_purchasing: true,
  });
  expect(book.sheets[0].rows.map((row) => row[0])).toEqual(['Z', 'X', 'Y']);
  expect(book.sheets[1].rows).toContainEqual(['Parts', 3]);
  expect(filters.search).toBe('Z');
  expect(filters.column_filters.partno.values).toEqual(['Z']);
});

it('exports every checked part across searches in checked order and rejects any missing or substituted part', async () => {
  const ids = Array.from({ length: 501 }, (_, i) => String(i).padStart(5, '0'));
  const view = page([], 0);
  const read = () =>
    partsWorkbook(view, { search: 'none' }, vi.fn(), new AbortController().signal, vi.fn(), ids);
  query
    .mockResolvedValueOnce(success(page(ids.slice(0, 500).reverse(), 500)))
    .mockResolvedValueOnce(success(page(ids.slice(500), 1)));
  const book = await read();
  expect(book.sheets[0].rows.map((row) => row[0])).toEqual(ids);
  expect(query.mock.calls.at(-1)?.[0].body.column_filters?.partno).toEqual({
    type: 'set',
    values: ['00500'],
  });
  for (const leftovers of [[], ['OTHER']]) {
    query
      .mockResolvedValueOnce(success(page(ids.slice(0, 500), 500)))
      .mockResolvedValueOnce(success(page(leftovers, leftovers.length)));
    await expect(read()).rejects.toThrow(/changed/i);
  }
});

it.each([
  'quantity revision',
  'list size',
  'same row twice',
  'access revoked',
  'search changed',
  'abort',
])('does not export a mixed or incomplete table after %s', async (failure) => {
  const ids = Array.from({ length: 501 }, (_, i) => String(i).padStart(6, '0'));
  query.mockResolvedValue(success(page(ids.slice(0, 200), ids.length)));
  const value = await session();
  const before = value.getSnapshot();
  const request = new AbortController();
  query.mockResolvedValueOnce(success(page(ids.slice(0, 500), ids.length)));
  const last = page(
    [failure === 'same row twice' ? ids[0] : ids[500]],
    failure === 'list size' ? 502 : 501,
  );
  if (failure === 'quantity revision') last.policy_revision = '2';
  query.mockResolvedValueOnce(
    failure === 'access revoked'
      ? { ...success(last), response: new Response('', { status: 403 }) }
      : success(last),
  );
  await expect(
    inventoryWorkbook(value, before, request.signal, () => {
      if (failure === 'abort') request.abort();
      if (failure === 'search changed') value.setQuery({ search: 'paint' });
    }),
  ).rejects.toThrow();
  if (failure === 'access revoked') expect(value.getSnapshot().blocked).toBe(true);
});

it('lets Purchasing join a publication read and refresh an idle view after midnight', async () => {
  const active = await session();
  const published = { ...page(), cursor: '2', policy_revision: '2' };
  query.mockResolvedValueOnce(success(published));
  const inventory = active.refresh();
  const purchasing = active.refreshForPlanning();
  await expect(inventory).resolves.toBe(true);
  await expect(purchasing).resolves.toBe(true);
  expect(query).toHaveBeenCalledTimes(2);
  expect(active.getSnapshot().view?.policy_revision).toBe('2');

  const nextDay = structuredClone(published);
  nextDay.result.planning.as_of_date = '2026-10-09';
  query.mockResolvedValueOnce(success(nextDay));
  await expect(active.refreshForPlanning()).resolves.toBe(true);
  expect(query).toHaveBeenCalledTimes(3);
  expect(active.getSnapshot().view?.result.planning.as_of_date).toBe('2026-10-09');
});

it('keeps the source check through searches only for the same generation', async () => {
  const checked = '2026-10-08T12:30:00Z';
  const receipt = {
    outcome: 'unchanged' as const,
    checked_at: checked,
    last_success_at: checked,
    overdue: false,
  };
  query.mockResolvedValueOnce(success({ ...page(), source_check: receipt }));
  const active = await session();
  query.mockResolvedValueOnce(success(page(['B'])));
  active.setQuery({ search: 'B' });
  await vi.waitFor(() => expect(active.getSnapshot().view?.result.items[0].partno).toBe('B'));
  expect(active.getSource()?.source_check).toEqual(receipt);
  query.mockResolvedValueOnce(success({ ...page(['C']), generation_id: 'b'.repeat(64) }));
  active.setQuery({ search: 'C' });
  await vi.waitFor(() => expect(active.getSnapshot().view?.result.items[0].partno).toBe('C'));
  expect(active.getSource()?.source_check).toBeUndefined();
});

it('collects the signed session summary with Inventory and falls back once on an older service', async () => {
  query.mockResolvedValueOnce({
    data: undefined,
    response: new Response('', { status: 400 }),
    request: new Request('https://fixture.invalid'),
    error: { error: 'invalid' },
  });
  const active = await session();
  expect(query.mock.calls[0][0].body.include_session_info).toBe(true);
  expect(query.mock.calls[1][0].body).not.toHaveProperty('include_session_info');
  await active.refresh();
  expect(query.mock.calls[2][0].body).not.toHaveProperty('include_session_info');
});

async function renewingSession() {
  let closeStream!: () => void;
  vi.mocked(subscribeInventory).mockImplementationOnce(async () => ({
    stream: (async function* () {
      await new Promise<void>((resolve) => {
        closeStream = resolve;
      });
      yield* [];
    })(),
  }));
  const value = await session();
  vi.useFakeTimers();
  closeStream();
  await vi.advanceTimersByTimeAsync(0);
  return value;
}

function pollReply(view = page(), resync = false) {
  return {
    request: new Request('https://fixture.invalid'),
    response: new Response('', { status: 200 }),
    data: {
      context: view.context,
      contract: view.contract,
      events: [],
      cursor: view.cursor,
      next_cursor: view.cursor,
      generation_id: view.generation_id,
      policy_revision: view.policy_revision,
      resync,
    },
  };
}

async function pollingSession() {
  vi.useFakeTimers();
  vi.mocked(readServiceAccess).mockResolvedValue({
    request: new Request('https://fixture.invalid'),
    response: new Response('', { status: 200 }),
    data: {
      context,
      contract: 'companion-v1',
      role: 'Operator',
      supports_event_poll: true,
      permissions: {
        assign_part_types: false,
        manage_part_types: false,
        manage_users: false,
        submit_suggestions: false,
      },
    },
  });
  vi.mocked(pollInventoryEvents).mockResolvedValue(pollReply());
  const value = new InventorySession(instance);
  stops.push(value.start());
  await vi.advanceTimersByTimeAsync(0);
  return value;
}

function desktopEvents() {
  const frame = new EventTarget();
  const document = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  vi.stubGlobal('window', frame);
  vi.stubGlobal('document', document);
  stops.push(() => vi.unstubAllGlobals());
  return { frame, document };
}

it('brings another employee’s changes forward on return and replaces the original poll', async () => {
  const { frame, document } = desktopEvents();
  const value = await pollingSession();
  const next = { ...page(['B']), cursor: '2', policy_revision: '2' };
  vi.mocked(pollInventoryEvents).mockResolvedValue(pollReply(next));
  query.mockResolvedValue(success(next));
  await vi.advanceTimersByTimeAsync(2200);
  document.visibilityState = 'hidden';
  document.dispatchEvent(new Event('visibilitychange'));
  frame.dispatchEvent(new Event('focus'));
  await vi.advanceTimersByTimeAsync(300);
  expect(pollInventoryEvents).not.toHaveBeenCalled();
  document.visibilityState = 'visible';
  document.dispatchEvent(new Event('visibilitychange'));
  frame.dispatchEvent(new Event('focus'));
  frame.dispatchEvent(new Event('online'));
  await vi.advanceTimersByTimeAsync(250);
  expect(pollInventoryEvents).toHaveBeenCalledTimes(1);
  expect(value.getSnapshot().view?.result.items[0].partno).toBe('B');
  expect(query).toHaveBeenCalledTimes(2);
  frame.dispatchEvent(new Event('focus'));
  await vi.advanceTimersByTimeAsync(3550);
  expect(pollInventoryEvents).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(2500);
  expect(pollInventoryEvents).toHaveBeenCalledTimes(2);
});

it('ignores noisy focus events during a recent read, a refused poll or shutdown', async () => {
  const { frame } = desktopEvents();
  const value = await pollingSession();
  await vi.advanceTimersByTimeAsync(1500);
  await value.refresh();
  frame.dispatchEvent(new Event('focus'));
  await vi.advanceTimersByTimeAsync(250);
  expect(pollInventoryEvents).not.toHaveBeenCalled();
  vi.mocked(pollInventoryEvents).mockResolvedValueOnce({
    response: new Response('', { status: 503 }),
    request: new Request('https://fixture.invalid'),
    error: { error: 'capacity' },
    data: undefined,
  });
  await vi.advanceTimersByTimeAsync(1400);
  frame.dispatchEvent(new Event('focus'));
  await vi.advanceTimersByTimeAsync(250);
  expect(pollInventoryEvents).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1500);
  frame.dispatchEvent(new Event('focus'));
  frame.dispatchEvent(new Event('online'));
  await vi.advanceTimersByTimeAsync(3200);
  expect(pollInventoryEvents).toHaveBeenCalledTimes(1);
  const stop = stops.pop()!;
  stop();
  frame.dispatchEvent(new Event('focus'));
  await vi.advanceTimersByTimeAsync(40_000);
  expect(pollInventoryEvents).toHaveBeenCalledTimes(1);
});

it('cancels a pending return when hidden, reading newer data or closing', async () => {
  const { frame, document } = desktopEvents();
  const value = await pollingSession();
  await vi.advanceTimersByTimeAsync(1200);
  frame.dispatchEvent(new Event('focus'));
  document.visibilityState = 'hidden';
  await vi.advanceTimersByTimeAsync(250);
  document.visibilityState = 'visible';
  document.dispatchEvent(new Event('visibilitychange'));
  await value.refresh();
  await vi.advanceTimersByTimeAsync(1200);
  frame.dispatchEvent(new Event('focus'));
  stops.pop()!();
  await vi.advanceTimersByTimeAsync(30_000);
  expect(pollInventoryEvents).not.toHaveBeenCalled();
  expect(query).toHaveBeenCalledTimes(2);
});

it('interrupts the offline retry on network return without reconnecting a blocked user', async () => {
  const { frame } = desktopEvents();
  vi.useFakeTimers();
  query.mockRejectedValueOnce(new Error('network unavailable'));
  const value = new InventorySession(instance);
  stops.push(value.start());
  await vi.advanceTimersByTimeAsync(1250);
  expect(value.getSnapshot().online).toBe(false);
  frame.dispatchEvent(new Event('online'));
  await vi.advanceTimersByTimeAsync(250);
  expect(value.getSnapshot().online).toBe(true);
  value.denyAccess();
  frame.dispatchEvent(new Event('online'));
  await vi.advanceTimersByTimeAsync(6000);
  expect(query).toHaveBeenCalledTimes(2);
});

it('keeps a quiet desktop current with short polls and renews source freshness and business date while idle', async () => {
  const value = await pollingSession();
  await vi.advanceTimersByTimeAsync(28_000);
  expect(vi.mocked(pollInventoryEvents).mock.calls.length).toBeGreaterThanOrEqual(4);
  expect(vi.mocked(pollInventoryEvents).mock.lastCall?.[0].headers['Last-Event-ID']).toBe('1');
  expect(subscribeInventory).not.toHaveBeenCalled();
  expect(query).toHaveBeenCalledTimes(1);
  const changed = page();
  changed.freshness.is_stale = true;
  changed.result.planning.as_of_date = '2026-10-09';
  query.mockResolvedValue(success(changed));
  await vi.advanceTimersByTimeAsync(55_000);
  expect(query).toHaveBeenCalledTimes(2);
  expect(value.getSnapshot().view).toEqual(changed);
});

it('reconciles many changes in one read and resumes from the new view cursor', async () => {
  const value = await pollingSession();
  const next = { ...page(['CURRENT']), cursor: '155', generation_id: 'b'.repeat(64) };
  vi.mocked(pollInventoryEvents)
    .mockResolvedValueOnce(pollReply(next, true))
    .mockResolvedValue(pollReply(next));
  query.mockResolvedValueOnce(success(next));
  await vi.advanceTimersByTimeAsync(13_000);
  expect(value.getSnapshot().view).toEqual(next);
  expect(query).toHaveBeenCalledTimes(2);
  expect(vi.mocked(pollInventoryEvents).mock.lastCall?.[0].headers['Last-Event-ID']).toBe('155');
});

it('finishes the active search when a newer poll returns and shares that search result', async () => {
  const value = await pollingSession();
  let finishPoll!: (reply: ReturnType<typeof pollReply>) => void;
  vi.mocked(pollInventoryEvents).mockImplementationOnce(
    () =>
      new Promise<ReturnType<typeof pollReply>>((resolve) => {
        finishPoll = resolve;
      }),
  );
  await vi.advanceTimersByTimeAsync(6001);
  let finishSearch!: (reply: ReturnType<typeof success>) => void;
  query.mockImplementationOnce(
    () =>
      new Promise<ReturnType<typeof success>>((resolve) => {
        finishSearch = resolve;
      }),
  );
  value.setQuery({ search: 'CURRENT' });
  const signal = query.mock.lastCall?.[0]?.signal;
  const next = { ...page(['CURRENT']), cursor: '2', policy_revision: '2' };
  finishPoll(pollReply(next));
  await vi.advanceTimersByTimeAsync(1);
  expect(signal?.aborted).toBe(false);
  finishSearch(success(next));
  await vi.advanceTimersByTimeAsync(1);
  expect(value.getSnapshot().view).toEqual(next);
  expect(query).toHaveBeenCalledTimes(2);
});

it.each([401, 403, 426])('withdraws cached access and ends polling on %i', async (status) => {
  const value = await pollingSession();
  vi.mocked(pollInventoryEvents).mockResolvedValueOnce({
    request: new Request('https://fixture.invalid'),
    response: new Response('', { status }),
    data: undefined,
    error: { error: 'forbidden' },
  });
  await vi.advanceTimersByTimeAsync(16_000);
  expect(value.getSnapshot()).toMatchObject({
    view: null,
    blocked: true,
    online: false,
    access: null,
  });
  expect(pollInventoryEvents).toHaveBeenCalledTimes(1);
  expect(subscribeInventory).not.toHaveBeenCalled();
});

it('backs off a busy notification read without taking Inventory offline or reloading it', async () => {
  const value = await pollingSession();
  vi.mocked(pollInventoryEvents).mockResolvedValueOnce({
    request: new Request('https://fixture.invalid'),
    response: new Response('', { status: 503 }),
    data: undefined,
    error: { error: 'capacity' },
  });
  await vi.advanceTimersByTimeAsync(11_000);
  expect(pollInventoryEvents).toHaveBeenCalledTimes(1);
  expect(query).toHaveBeenCalledTimes(1);
  expect(value.getSnapshot()).toMatchObject({ online: true, view: page(), blocked: false });
  await vi.advanceTimersToNextTimerAsync();
  expect(pollInventoryEvents).toHaveBeenCalledTimes(2);
  stops.pop()!();
  await vi.advanceTimersByTimeAsync(90_000);
  expect(pollInventoryEvents).toHaveBeenCalledTimes(2);
});

it('clears the previous employee view when a poll returns another identity', async () => {
  const value = await pollingSession();
  const other = { ...page(), context: { ...context, actor_sid: 'S-1-5-21-1-2-3-1002' } };
  vi.mocked(pollInventoryEvents).mockResolvedValueOnce(pollReply(other));
  await vi.advanceTimersByTimeAsync(6001);
  expect(value.getSnapshot()).toMatchObject({ blocked: true, online: false, view: null });
});

it('uses the legacy event stream on a mixed-version gateway that rejects the new route', async () => {
  await pollingSession();
  vi.mocked(pollInventoryEvents).mockResolvedValueOnce({
    request: new Request('https://fixture.invalid'),
    response: new Response('', { status: 400 }),
    data: undefined,
    error: { error: 'invalid' },
  });
  await vi.advanceTimersByTimeAsync(16_000);
  expect(pollInventoryEvents).toHaveBeenCalledTimes(1);
  expect(subscribeInventory).toHaveBeenCalledTimes(1);
});

it('lets an active authenticated search satisfy routine stream renewal without cancelling it', async () => {
  const value = await renewingSession();
  let complete!: (result: ReturnType<typeof success>) => void;
  query.mockImplementationOnce(
    () =>
      new Promise<ReturnType<typeof success>>((resolve) => {
        complete = resolve;
      }),
  );
  value.setQuery({ search: 'CURRENT' });
  const signal = query.mock.lastCall?.[0]?.signal;
  try {
    await vi.advanceTimersByTimeAsync(1000);
    expect(signal?.aborted).toBe(false);
    expect(query).toHaveBeenCalledTimes(2);
  } finally {
    complete(success(page(['CURRENT'])));
    await vi.advanceTimersByTimeAsync(0);
  }
  expect(value.getSnapshot().view?.result.items[0].partno).toBe('CURRENT');
  expect(query).toHaveBeenCalledTimes(2);
  expect(subscribeInventory).toHaveBeenCalledTimes(2);
});

it('follows the latest queued search when the read shared by renewal becomes obsolete', async () => {
  const value = await renewingSession();
  const completions: ((result: ReturnType<typeof success>) => void)[] = [];
  query.mockImplementation(
    () => new Promise<ReturnType<typeof success>>((resolve) => completions.push(resolve)),
  );
  value.setQuery({ search: 'OLD' });
  await vi.advanceTimersByTimeAsync(1000);
  value.setQuery({ search: 'LATEST' });
  completions[0](success(page(['OLD'])));
  await vi.advanceTimersByTimeAsync(0);
  expect(query).toHaveBeenCalledTimes(3);
  expect(query.mock.lastCall?.[0]?.signal?.aborted).toBe(false);
  completions[1](success(page(['LATEST'])));
  await vi.advanceTimersByTimeAsync(0);
  expect(value.getSnapshot().view?.result.items[0].partno).toBe('LATEST');
  expect(query).toHaveBeenCalledTimes(3);
  expect(subscribeInventory).toHaveBeenCalledTimes(2);
});

it('performs the renewal read after a shared search fails', async () => {
  const value = await renewingSession();
  let fail!: (reason: Error) => void;
  query.mockImplementationOnce(
    () =>
      new Promise<ReturnType<typeof success>>((_resolve, reject) => {
        fail = reject;
      }),
  );
  value.setQuery({ search: 'CURRENT' });
  await vi.advanceTimersByTimeAsync(1000);
  fail(new Error('Transport interrupted'));
  await vi.advanceTimersByTimeAsync(0);
  expect(query).toHaveBeenCalledTimes(3);
  expect(query.mock.lastCall?.[0]?.body).toMatchObject({ search: 'CURRENT' });
  expect(value.getSnapshot()).toMatchObject({ online: true, loading: false, message: '' });
});

it.each([401, 403, 426])('blocks renewal when the shared read reports %i', async (status) => {
  const value = await renewingSession();
  let complete!: (result: ReturnType<typeof success>) => void;
  query.mockImplementationOnce(
    () =>
      new Promise<ReturnType<typeof success>>((resolve) => {
        complete = resolve;
      }),
  );
  value.setQuery({ search: 'CURRENT' });
  await vi.advanceTimersByTimeAsync(1000);
  complete({ ...success(page()), response: new Response('', { status }) });
  await vi.advanceTimersByTimeAsync(0);
  expect(value.getSnapshot()).toMatchObject({ blocked: true, view: null, online: false });
  expect(query).toHaveBeenCalledTimes(2);
  expect(subscribeInventory).toHaveBeenCalledTimes(1);
});

it('does not restart a stopped lifetime when the renewal-shared read settles', async () => {
  const value = await renewingSession();
  let complete!: (result: ReturnType<typeof success>) => void;
  query.mockImplementationOnce(
    () =>
      new Promise<ReturnType<typeof success>>((resolve) => {
        complete = resolve;
      }),
  );
  value.setQuery({ search: 'CURRENT' });
  await vi.advanceTimersByTimeAsync(1000);
  stops.pop()!();
  complete(success(page()));
  await vi.advanceTimersByTimeAsync(0);
  expect(query).toHaveBeenCalledTimes(2);
  expect(subscribeInventory).toHaveBeenCalledTimes(1);
  expect(value.getSnapshot().view).toBeNull();
});

it('still refreshes after a newer source event supersedes an active search', async () => {
  let notify!: () => void;
  vi.mocked(subscribeInventory).mockImplementationOnce(async () => ({
    stream: (async function* () {
      await new Promise<void>((resolve) => {
        notify = resolve;
      });
      yield {
        contract: 'companion-v1' as const,
        context,
        cursor: '2',
        kind: 'source_published' as const,
        generation_id: 'b'.repeat(64),
        policy_revision: '1',
      };
    })(),
  }));
  const value = await session();
  vi.useFakeTimers();
  let complete!: (result: ReturnType<typeof success>) => void;
  query.mockImplementationOnce(
    () =>
      new Promise<ReturnType<typeof success>>((resolve) => {
        complete = resolve;
      }),
  );
  value.setQuery({ search: 'CURRENT' });
  const signal = query.mock.lastCall?.[0]?.signal;
  notify();
  await vi.advanceTimersByTimeAsync(0);
  expect(signal?.aborted).toBe(true);
  query.mockResolvedValueOnce(
    success({ ...page(['NEW']), cursor: '2', generation_id: 'b'.repeat(64) }),
  );
  complete(success(page(['OLD'])));
  await vi.advanceTimersByTimeAsync(0);
  expect(query).toHaveBeenCalledTimes(3);
  expect(value.getSnapshot().view).toMatchObject({ cursor: '2', generation_id: 'b'.repeat(64) });
  expect(value.getSnapshot().view?.result.items[0].partno).toBe('NEW');
});

it.each(['receipt', 'event'] as const)(
  'reconciles a committed policy cursor once when the %s arrives first',
  async (first) => {
    let notify!: () => void;
    vi.mocked(subscribeInventory).mockImplementationOnce(async () => ({
      stream: (async function* () {
        await new Promise<void>((resolve) => {
          notify = resolve;
        });
        yield {
          contract: 'companion-v1' as const,
          context,
          cursor: '4',
          kind: 'policy_changed' as const,
          generation_id: null,
          policy_revision: '2',
        };
      })(),
    }));
    const value = await session();
    let complete!: (result: ReturnType<typeof success>) => void;
    query.mockImplementationOnce(
      () =>
        new Promise<ReturnType<typeof success>>((resolve) => {
          complete = resolve;
        }),
    );
    const receipt = first === 'receipt' ? value.refreshPolicy('4', '2') : null;
    notify();
    await vi.waitFor(() => expect(query).toHaveBeenCalledTimes(2));
    const read = receipt ?? value.refreshPolicy('4', '2');
    await Promise.resolve();
    expect(query.mock.lastCall?.[0]?.signal?.aborted).toBe(false);
    complete(success({ ...page(), cursor: '4', policy_revision: '2' }));
    expect(await read).toBe(true);
    expect(await value.refreshPolicy('4', '2')).toBe(true);
    expect(query).toHaveBeenCalledTimes(2);
    expect(value.getSnapshot().view?.policy_revision).toBe('2');
  },
);

it('starts a separate read for a later committed policy and never treats an unavailable read as current', async () => {
  const value = await session();
  query.mockRejectedValueOnce(new Error('Inventory capacity'));
  expect(await value.refreshPolicy('2', '2')).toBe(false);
  expect(value.getSnapshot().online).toBe(false);
  query.mockResolvedValueOnce(success({ ...page(), cursor: '3', policy_revision: '3' }));
  expect(await value.refreshPolicy('3', '3')).toBe(true);
  expect(value.getSnapshot().online).toBe(true);
  expect(query).toHaveBeenCalledTimes(3);
  value.denyAccess();
  expect(await value.refreshPolicy('3', '3')).toBe(false);
  expect(query).toHaveBeenCalledTimes(3);
});

it('carries preview timings to the validated view and never inherits them across refreshes', async () => {
  vi.stubEnv('VITE_SERVICE_ACCEPTANCE', 'true');
  const reply = success(page());
  observeResponseTiming(reply.response, {
    ipcMs: 35,
    nativeHttpMs: 30,
    decodeMs: 2,
    responseReadyAt: performance.now(),
  });
  query.mockResolvedValueOnce(reply);
  const value = await session();
  const view = value.getSnapshot().view!;
  expect(view).not.toBe(reply.data);
  expect(viewTiming(view)).toMatchObject({ ipcMs: 35, nativeHttpMs: 30, decodeMs: 2 });
  await value.refresh();
  expect(viewTiming(value.getSnapshot().view!)).toBeUndefined();
});

it('publishes one coherent loading snapshot and one completed result for a search', async () => {
  const value = await session();
  const observed: InventorySessionState[] = [];
  const unsubscribe = value.subscribe(() => observed.push(value.getSnapshot()));
  value.setQuery({ search: 'A' });
  await vi.waitFor(() => expect(value.getSnapshot().loading).toBe(false));
  unsubscribe();
  expect(observed).toHaveLength(2);
  expect(observed[0]).toMatchObject({ query: { search: 'A' }, view: null, loading: true });
  expect(observed[1]).toMatchObject({ query: { search: 'A' }, loading: false, online: true });
  expect(observed[1].view?.result.items[0].partno).toBe('A');
});

it('keeps only the latest search queued until the actual native read settles', async () => {
  const value = await session();
  const completions: ((result: ReturnType<typeof success>) => void)[] = [];
  query.mockImplementation(
    () => new Promise<ReturnType<typeof success>>((resolve) => completions.push(resolve)),
  );
  const running = value.refresh();
  for (let index = 0; index < 20; index++) value.setQuery({ search: `TERM-${index}` });
  expect(query).toHaveBeenCalledTimes(2);
  expect(value.getSnapshot()).toMatchObject({
    query: { search: 'TERM-19' },
    view: null,
    loading: true,
  });
  completions[0](success(page(['OBSOLETE'])));
  await running;
  await vi.waitFor(() => expect(query).toHaveBeenCalledTimes(3));
  expect(query.mock.lastCall?.[0]?.body).toMatchObject({ search: 'TERM-19', offset: 0 });
  expect(value.getSnapshot().view).toBeNull();
  completions[1](success(page(['LATEST'])));
  await vi.waitFor(() => expect(value.getSnapshot().view?.result.items[0].partno).toBe('LATEST'));
  expect(value.getSnapshot().loading).toBe(false);
});

it.each(['stop', 'deny'] as const)(
  'discards queued searches on %s before native completion',
  async (mode) => {
    const value = await session();
    let complete!: (result: ReturnType<typeof success>) => void;
    query.mockImplementationOnce(
      () =>
        new Promise<ReturnType<typeof success>>((resolve) => {
          complete = resolve;
        }),
    );
    const running = value.refresh();
    value.setQuery({ search: 'QUEUED' });
    if (mode === 'stop') stops.pop()!();
    else value.denyAccess();
    complete(success(page(['OBSOLETE'])));
    await running;
    await Promise.resolve();
    expect(query).toHaveBeenCalledTimes(2);
    expect(value.getSnapshot().view).toBeNull();
  },
);

it('settles superseded refresh callers and sends the latest selection after a failed old read', async () => {
  const value = await session();
  let fail!: (error: Error) => void;
  query.mockImplementationOnce(
    () =>
      new Promise<ReturnType<typeof success>>((_resolve, reject) => {
        fail = reject;
      }),
  );
  const running = value.refresh();
  const superseded = value.refresh();
  value.setQuery({ search: 'LATEST' });
  const latest = value.refresh();
  expect(await superseded).toBe(false);
  expect(query).toHaveBeenCalledTimes(2);
  query.mockResolvedValueOnce(success(page(['LATEST'])));
  fail(new Error('Old transport failed'));
  expect(await running).toBe(false);
  expect(await latest).toBe(true);
  expect(query).toHaveBeenCalledTimes(3);
  expect(query.mock.lastCall?.[0]?.body).toMatchObject({ search: 'LATEST', offset: 0 });
  expect(value.getSnapshot()).toMatchObject({ online: true, loading: false, message: '' });
});

it('waits for a stopped lifetime native read before starting its replacement lifetime', async () => {
  const value = await session();
  let complete!: (result: ReturnType<typeof success>) => void;
  query.mockImplementationOnce(
    () =>
      new Promise<ReturnType<typeof success>>((resolve) => {
        complete = resolve;
      }),
  );
  const running = value.refresh();
  stops.pop()!();
  stops.push(value.start());
  expect(query).toHaveBeenCalledTimes(2);
  query.mockResolvedValueOnce(success(page(['NEW LIFETIME'])));
  complete(success(page(['OLD LIFETIME'])));
  await running;
  await vi.waitFor(() =>
    expect(value.getSnapshot().view?.result.items[0].partno).toBe('NEW LIFETIME'),
  );
  expect(query).toHaveBeenCalledTimes(3);
});

it('keeps the server quantities and appends only the same coherent selection', async () => {
  const value = await session();
  query.mockResolvedValueOnce(success(page(['B'])));
  await value.loadMore();
  expect(value.getSnapshot().view?.result.items.map((row) => row.partno)).toEqual(['A', 'B']);
  expect(value.getSnapshot().view?.result.items[0]).toMatchObject({
    to_make: 7,
    lead_days: 2.5,
    onhand: -2,
  });
  expect(query.mock.lastCall?.[0]?.body).toMatchObject({ offset: 1, limit: 200 });
});

it.each(['source', 'policy', 'date'])(
  'reloads page one instead of mixing a changed %s',
  async (kind) => {
    const value = await session();
    const changed = page(['B']);
    if (kind === 'source') changed.generation_id = 'b'.repeat(64);
    if (kind === 'policy') changed.policy_revision = '2';
    if (kind === 'date') changed.result.planning.as_of_date = '2026-10-09';
    const refreshed = {
      ...changed,
      result: { ...changed.result, items: page(['C']).result.items },
    };
    query.mockResolvedValueOnce(success(changed)).mockResolvedValueOnce(success(refreshed));
    await value.loadMore();
    await vi.waitFor(() =>
      expect(value.getSnapshot().view?.result.items.map((row) => row.partno)).toEqual(['C']),
    );
    expect(query.mock.lastCall?.[0]?.body?.offset).toBe(0);
  },
);

it.each([
  [401, 'Sign in'],
  [403, 'review your access'],
  [426, 'version'],
  [503, 'connection'],
] as const)('gives a safe next step on a first read with HTTP %i', async (status, next) => {
  query.mockResolvedValueOnce({
    data: undefined,
    error: { error: 'unavailable' },
    response: new Response('', { status }),
    request: new Request('https://fixture.invalid'),
  });
  const value = new InventorySession(instance);
  stops.push(value.start());
  await vi.waitFor(() => expect(value.getSnapshot().message).toContain(next));
  expect(value.getSnapshot().blocked).toBe(status !== 503);
});

it('retains last received results without displaying a raw transport exception', async () => {
  const value = await session();
  query.mockRejectedValueOnce(new Error('Connection refused: confidential transport details'));
  await value.refresh();
  expect(value.getSnapshot().online).toBe(false);
  expect(value.getSnapshot().message).toContain('OP-');
  expect(value.getSnapshot().message).not.toContain('confidential');
  expect(value.getSnapshot().view?.result.items[0].partno).toBe('A');
});

it('keeps an established session on an occupied read lane and retries the current selection', async () => {
  const value = await session();
  vi.useFakeTimers();
  query.mockResolvedValueOnce({
    data: undefined,
    error: { error: 'capacity' },
    response: new Response('', { status: 503 }),
    request: new Request('https://fixture.invalid'),
  });
  expect(await value.refresh()).toBe(false);
  expect(value.getSnapshot()).toMatchObject({ online: true, blocked: false, loading: false });
  expect(value.getSnapshot().view?.result.items[0].partno).toBe('A');
  query.mockResolvedValueOnce(success(page(['B'])));
  await vi.advanceTimersByTimeAsync(3100);
  expect(value.getSnapshot().view?.result.items[0].partno).toBe('B');
  expect(query).toHaveBeenCalledTimes(3);
});

it('loads changed Inventory for four concurrent windows through two occupied read slots', async (ctx) => {
  const clients: InventorySession[] = [];
  for (let i = 0; i < 4; i++) clients.push(await session());
  const connected: boolean[] = [];
  for (const client of clients)
    stops.push(client.subscribe(() => connected.push(client.getSnapshot().online)));
  query.mockImplementation(generatedQuery);
  let occupied = 0;
  let refusals = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const wire = (body: unknown, status: number) => ({
    status,
    headers: { 'Content-Type': 'application/json' },
    bodyBase64: btoa(JSON.stringify(body)),
  });
  vi.mocked(sidecarCall).mockImplementation(async (method, params) => {
    expect([method, params?.path]).toEqual(['service.http', '/inventory/query']);
    if (occupied === 2) {
      refusals++;
      return wire({ error: 'capacity' }, 503);
    }
    occupied++;
    await gate;
    occupied--;
    return wire(page(['CHANGED']), 200);
  });
  const started = performance.now();
  const reads = clients.map((client) => client.refresh());
  try {
    await vi.waitFor(
      () => expect(clients.filter((c) => c.getSnapshot().message.includes('busy'))).toHaveLength(2),
      { timeout: 10000 },
    );
    expect(refusals).toBe(6);
  } finally {
    release();
  }
  const slotsReturned = performance.now();
  await Promise.all(reads);
  await vi.waitFor(
    () => {
      expect(clients.every((c) => c.getSnapshot().view?.result.items[0].partno === 'CHANGED')).toBe(
        true,
      );
    },
    { timeout: 10000 },
  );
  expect(connected).not.toContain(false);
  const completed = performance.now();
  await ctx.annotate(
    `Four windows, two occupied slots, ${refusals} capacity refusals and no offline transitions. Updated rows reached all windows in ${Math.round(completed - started)} ms, ${Math.round(completed - slotsReturned)} ms after the slots reopened.`,
  );
}, 25000);

it('checks an interrupted event stream with an authenticated read before changing connection state', async () => {
  const streams = vi.mocked(subscribeInventory);
  streams.mockRejectedValueOnce(new Error('Event connection interrupted'));
  vi.useFakeTimers();
  const value = new InventorySession(instance);
  const snapshots: boolean[] = [];
  stops.push(
    value.subscribe(() => snapshots.push(value.getSnapshot().online)),
    value.start(),
  );
  await vi.advanceTimersByTimeAsync(1000);
  expect(query).toHaveBeenCalledTimes(2);
  expect(snapshots.slice(snapshots.indexOf(true))).not.toContain(false);
  expect(value.getSnapshot().view?.result.items[0].partno).toBe('A');
});

it('keeps a newer search when an earlier busy read comes due for retry', async () => {
  const value = await session();
  vi.useFakeTimers();
  query.mockResolvedValueOnce({
    data: undefined,
    error: { error: 'capacity' },
    response: new Response('', { status: 503 }),
    request: new Request('https://fixture.invalid'),
  });
  await value.refresh();
  value.setQuery({ search: 'NEW' });
  await vi.advanceTimersByTimeAsync(3100);
  expect(query).toHaveBeenCalledTimes(3);
  expect(value.getSnapshot().query.search).toBe('NEW');
});

it('marks a genuine service-unavailable response offline even after a successful read', async () => {
  const value = await session();
  query.mockResolvedValueOnce({
    data: undefined,
    error: { error: 'unavailable' },
    response: new Response('', { status: 503 }),
    request: new Request('https://fixture.invalid'),
  });
  await value.refresh();
  expect(value.getSnapshot()).toMatchObject({ online: false, lastRead: 'failed', access: null });
});

it.each(['open', 'read'])(
  'keeps authenticated Inventory available when the live update stream is busy on %s',
  async (phase) => {
    const refusal = new RemoteStreamRejection(503);
    const streams = vi.mocked(subscribeInventory);
    if (phase === 'open') {
      streams.mockRejectedValueOnce(refusal);
    } else {
      streams.mockImplementationOnce(async (options) => ({
        stream: (async function* () {
          options.onSseError?.(refusal);
          yield* [];
        })(),
      }));
    }
    vi.useFakeTimers();
    const value = new InventorySession(instance);
    stops.push(value.start());
    await vi.advanceTimersByTimeAsync(0);
    expect(value.getSnapshot()).toMatchObject({ online: true, message: '' });
    expect(value.getSnapshot().view?.result.items[0].partno).toBe('A');

    query.mockResolvedValueOnce({
      ...success(page()),
      response: new Response('', { status: 403 }),
    });
    await vi.advanceTimersByTimeAsync(2999);
    expect(query).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(query).toHaveBeenCalledTimes(2);
    expect(value.getSnapshot()).toMatchObject({ online: false, blocked: true, view: null });
    expect(streams).toHaveBeenCalledTimes(1);
  },
);

it('picks up a newer source by polling and resumes live updates from its cursor', async () => {
  const streams = vi.mocked(subscribeInventory);
  streams.mockRejectedValueOnce(new RemoteStreamRejection(503));
  vi.useFakeTimers();
  const value = new InventorySession(instance);
  stops.push(value.start());
  await vi.advanceTimersByTimeAsync(0);

  const next = { ...page(['B']), generation_id: 'b'.repeat(64), cursor: '2' };
  query.mockResolvedValueOnce(success(next));
  await vi.advanceTimersByTimeAsync(3000);

  expect(value.getSnapshot().view).toEqual(next);
  expect(streams).toHaveBeenCalledTimes(2);
  expect(streams.mock.lastCall?.[0].headers).toMatchObject({ 'Last-Event-ID': '2' });
});

it.each([401, 403, 426])(
  'withdraws cached results and stops on authorization/contract status %i',
  async (status) => {
    const value = await session();
    query.mockResolvedValueOnce({
      data: undefined,
      error: { error: 'forbidden' },
      response: new Response('', { status }),
      request: new Request('https://fixture.invalid'),
    });
    await value.refresh();
    expect(value.getSnapshot()).toMatchObject({ view: null, blocked: true, online: false });
    await value.loadMore();
    expect(query).toHaveBeenCalledTimes(2);
  },
);

it('never adopts another actor during the same window session', async () => {
  const value = await session();
  const changed = page();
  changed.context = { ...context, actor_sid: 'S-1-5-21-1-2-3-1002' };
  query.mockResolvedValueOnce(success(changed));
  await value.refresh();
  expect(value.getSnapshot()).toMatchObject({ view: null, blocked: true });
});

it('discards an obsolete filter response before dispatching the latest search', async () => {
  const value = await session();
  let complete!: (result: ReturnType<typeof success>) => void;
  query
    .mockImplementationOnce(
      () =>
        new Promise<ReturnType<typeof success>>((resolve) => {
          complete = resolve;
        }),
    )
    .mockResolvedValueOnce(success(page(['CURRENT'])));
  value.setQuery({ search: 'OLD' });
  expect(value.getSnapshot().view).toBeNull();
  value.setQuery({ search: 'CURRENT' });
  expect(query).toHaveBeenCalledTimes(2);
  complete(success(page(['OLD'])));
  await vi.waitFor(() => expect(value.getSnapshot().view?.result.items[0].partno).toBe('CURRENT'));
  expect(value.getSnapshot().view?.result.items[0].partno).toBe('CURRENT');
});

it('rejects overlapping pages instead of duplicating quantities', async () => {
  const value = await session();
  query.mockResolvedValueOnce(success(page(['A'])));
  await value.loadMore();
  expect(value.getSnapshot().view?.result.items).toHaveLength(1);
  expect(value.getSnapshot().online).toBe(false);
});

it('keeps loaded pages when renewing an unchanged immutable selection', async () => {
  const value = await session();
  query.mockResolvedValueOnce(success(page(['B'])));
  await value.loadMore();
  query.mockResolvedValueOnce(success(page(['A'])));
  await value.refresh();
  expect(value.getSnapshot().view?.result.items.map((row) => row.partno)).toEqual(['A', 'B']);
});

it('loads a bounded window when scrolling, jumps directly, and restores evicted rows on return', async () => {
  query.mockImplementation(async ({ body }) => {
    const offset = body.offset ?? 0;
    return success(
      page(
        Array.from({ length: Math.min(200, 1405 - offset) }, (_, i) => 'P' + (offset + i)),
        1405,
      ),
    );
  });
  const value = new InventorySession(instance);
  stops.push(value.start());
  await vi.waitFor(() => expect(value.getSnapshot().online).toBe(true));
  for (const last of [199, 399, 599]) {
    value.showRange(last - 12, last);
    await vi.waitFor(() => expect(value.getSnapshot().loadingMore).toBe(false));
  }
  expect(value.getSnapshot().windowStart).toBe(200);
  expect(value.getSnapshot().view?.result.items).toHaveLength(600);
  value.showRange(1390, 1404);
  await vi.waitFor(() => expect(value.getSnapshot().windowStart).toBe(1200));
  value.showRange(1390, 1404);
  await vi.waitFor(() =>
    expect(value.getSnapshot().view?.result.items.at(-1)?.partno).toBe('P1404'),
  );
  expect(value.getSnapshot().windowStart).toBe(1200);
  value.showRange(0, 15);
  await vi.waitFor(() => expect(value.getSnapshot().view?.result.items[0].partno).toBe('P0'));
  expect(value.getSnapshot().windowStart).toBe(0);
  expect(query.mock.calls.map((call) => call[0].body.offset)).toEqual([
    0, 200, 400, 600, 1200, 1400, 0,
  ]);
});

it('cannot restore a view from a pending read after a detail request reports revoked access', async () => {
  const value = await session();
  let complete!: (result: ReturnType<typeof success>) => void;
  query.mockImplementationOnce(
    () =>
      new Promise<ReturnType<typeof success>>((resolve) => {
        complete = resolve;
      }),
  );
  const pending = value.refresh();
  value.denyAccess();
  complete(success(page(['LATE'])));
  await pending;
  expect(value.getSnapshot()).toMatchObject({
    view: null,
    online: false,
    blocked: true,
    loading: false,
  });
});

async function scrollAcrossUnloadedParts() {
  const parts = Array.from({ length: 1000 }, (_, i) => 'P' + (999 - i));
  query.mockImplementation(async ({ body }) => {
    const start = body.offset ?? 0;
    return success(page(parts.slice(start, start + (body.limit ?? 200)), parts.length));
  });
  const inventory = await session();
  inventory.setQuery({ search: 'P', sort_field: 'partno', sort_dir: 'desc' });
  await vi.waitFor(() => expect(inventory.getSnapshot().loading).toBe(false));
  const first = { state: inventory.getSnapshot(), index: 192, part: parts[192] };
  inventory.showRange(802, 821);
  await vi.waitFor(() => expect(inventory.getSnapshot().windowStart).toBe(800));
  const last = { state: inventory.getSnapshot(), index: 802, part: parts[802] };
  return { parts, inventory, first, last };
}

it('reads missing sorted range pages with the same filters and keeps the displayed window', async () => {
  const { inventory, parts, first, last } = await scrollAcrossUnloadedParts();
  const count = query.mock.calls.length;
  const range = await inventory.readSelectionRange(last, first, new AbortController().signal);
  expect(range).toEqual(parts.slice(192, 803));
  expect(inventory.getSnapshot()).toBe(last.state);
  expect(query.mock.calls.slice(count).map(([{ body }]) => body)).toEqual(
    [200, 400, 600].map((offset) => ({
      search: 'P',
      sort_field: 'partno',
      sort_dir: 'desc',
      limit: 200,
      offset,
    })),
  );
});

it.each(['generation', 'role', 'revision', 'date', 'incomplete', 'duplicate'])(
  'rejects the whole selection when an intermediate range page has a changed %s',
  async (kind) => {
    const { inventory, parts, first, last } = await scrollAcrossUnloadedParts();
    const changed = page(parts.slice(400, 600), parts.length);
    if (kind === 'generation') changed.generation_id = 'b'.repeat(64);
    if (kind === 'role') changed.role = 'Operator';
    if (kind === 'revision') changed.policy_revision = '2';
    if (kind === 'date') changed.result.planning.as_of_date = '2026-10-09';
    if (kind === 'incomplete') changed.result.items.pop();
    if (kind === 'duplicate') changed.result.items[0].partno = parts[192];
    query
      .mockResolvedValueOnce(success(page(parts.slice(200, 400), parts.length)))
      .mockResolvedValueOnce(success(changed));
    await expect(
      inventory.readSelectionRange(first, last, new AbortController().signal),
    ).rejects.toThrow('Inventory changed');
    expect(inventory.getSnapshot()).toBe(last.state);
  },
);

it('discards a delayed range when the operator changes criteria', async () => {
  const { inventory, parts, first, last } = await scrollAcrossUnloadedParts();
  let finish!: (result: ReturnType<typeof success>) => void;
  query.mockImplementationOnce(
    () =>
      new Promise<ReturnType<typeof success>>((resolve) => {
        finish = resolve;
      }),
  );
  const range = inventory.readSelectionRange(first, last, new AbortController().signal);
  inventory.setQuery({ search: 'different' });
  finish(success(page(parts.slice(200, 400), parts.length)));
  await expect(range).rejects.toThrow('Inventory changed');
});

it('withdraws the Inventory view if an unloaded range page has a different signed-in actor', async () => {
  const { inventory, parts, first, last } = await scrollAcrossUnloadedParts();
  const changed = page(parts.slice(200, 400), parts.length);
  changed.context = { ...context, actor_sid: 'S-1-5-21-1-2-3-1002' };
  query.mockResolvedValueOnce(success(changed));
  await expect(
    inventory.readSelectionRange(first, last, new AbortController().signal),
  ).rejects.toThrow('access changed');
  expect(inventory.getSnapshot()).toMatchObject({ view: null, blocked: true });
});

it('picks up a newer employee edit on the next catalog read without waiting for a poll', async () => {
  const active = await session();
  const next = { ...page(['CURRENT']), cursor: '3', policy_revision: '2' };
  const lookup = async (data: unknown) => {
    vi.mocked(sidecarCall).mockResolvedValueOnce({
      status: 200,
      headers: { 'Content-Type': 'application/json' },
      bodyBase64: btoa(JSON.stringify(data)),
    });
    await generatedQuery({ body: { limit: 1 }, headers: { 'X-PCMRP-Contract': 'companion-v1' } });
  };
  await lookup({ ...next, context: { ...context, actor_sid: 'S-1-5-21-1-2-3-1010' } });
  await lookup({ ...next, role: 'Operator' });
  await lookup({ ...next, cursor: 'invalid' });
  await lookup({ ...next, contract: 'unsupported' });
  await lookup(page());
  expect(query).toHaveBeenCalledTimes(1);
  query.mockResolvedValueOnce(success(next));
  await lookup({ ...next, result: page(['OTHER SCREEN']).result });
  await lookup(next);
  await vi.waitFor(() => expect(active.getSnapshot().view?.cursor).toBe('3'));
  expect(active.getSnapshot().view?.result.items[0].partno).toBe('CURRENT');
  await lookup(page());
  expect(query).toHaveBeenCalledTimes(2);
  expect(pollInventoryEvents).not.toHaveBeenCalled();
});

it('lets an in-flight Inventory refresh satisfy simultaneous newer lookups without another request', async () => {
  const active = await session();
  const next = { ...page(['CURRENT']), cursor: '3', policy_revision: '2' };
  let finish!: (reply: ReturnType<typeof success>) => void;
  query.mockImplementationOnce(
    () =>
      new Promise<ReturnType<typeof success>>((resolve) => {
        finish = resolve;
      }),
  );
  const read = active.refresh();
  const signal = query.mock.lastCall?.[0]?.signal;
  vi.mocked(sidecarCall).mockResolvedValue({
    status: 200,
    headers: { 'Content-Type': 'application/json' },
    bodyBase64: btoa(JSON.stringify({ ...next, result: page(['OTHER']).result })),
  });
  await Promise.all(
    [1, 2].map((limit) =>
      generatedQuery({ body: { limit }, headers: { 'X-PCMRP-Contract': 'companion-v1' } }),
    ),
  );
  expect(signal?.aborted).toBe(false);
  finish(success(next));
  await read;
  expect(active.getSnapshot().view).toEqual(next);
  expect(query).toHaveBeenCalledTimes(2);
});

it('counts a current authenticated lookup once and still checks while a window stays busy', async () => {
  await pollingSession();
  const lookup = async (data: InventoryResponse) => {
    vi.mocked(sidecarCall).mockResolvedValueOnce({
      status: 200,
      headers: { 'Content-Type': 'application/json' },
      bodyBase64: btoa(JSON.stringify(data)),
    });
    await generatedQuery({ body: { limit: 1 }, headers: { 'X-PCMRP-Contract': 'companion-v1' } });
  };

  await vi.advanceTimersByTimeAsync(3900);
  await lookup(page());
  await vi.advanceTimersByTimeAsync(2200);
  expect(pollInventoryEvents).not.toHaveBeenCalled();
  await lookup(page());
  await vi.advanceTimersByTimeAsync(3900);
  expect(pollInventoryEvents).toHaveBeenCalledTimes(1);
  expect(query).toHaveBeenCalledTimes(1);
});

it('never postpones a scheduled check for another source, role or revision', async () => {
  await pollingSession();
  await vi.advanceTimersByTimeAsync(3900);
  for (const change of [
    { role: 'Operator' },
    { generation_id: 'b'.repeat(64) },
    { policy_revision: '2' },
  ]) {
    vi.mocked(sidecarCall).mockResolvedValueOnce({
      status: 200,
      headers: { 'Content-Type': 'application/json' },
      bodyBase64: btoa(JSON.stringify({ ...page(), ...change })),
    });
    await generatedQuery({ body: { limit: 1 }, headers: { 'X-PCMRP-Contract': 'companion-v1' } });
  }
  await vi.advanceTimersByTimeAsync(2200);
  expect(pollInventoryEvents).toHaveBeenCalledTimes(1);
});

it.each(['recover', 'replace', 'deny', 'refresh', 'stop', 'repeat'] as const)(
  'keeps a visible Inventory range from bypassing the capacity delay on %s',
  async (mode) => {
    vi.useFakeTimers();
    const parts = Array.from({ length: 400 }, (_, i) => 'P' + i);
    query.mockResolvedValueOnce(success(page(parts.slice(0, 200), 400)));
    const value = new InventorySession(instance);
    stops.push(value.start());
    await vi.advanceTimersByTimeAsync(0);
    const original = value.getSnapshot().view;
    const offsets = () => query.mock.calls.map(([options]) => options.body.offset);
    query.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 1));
      return {
        data: undefined,
        error: { error: 'capacity' as const },
        response: new Response('', { status: 503 }),
        request: new Request('https://fixture.invalid'),
      };
    });

    value.showRange(180, 199);
    const refused = query.mock.lastCall?.[0].signal;
    expect(value.getSnapshot().loadingMore).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(value.getSnapshot()).toMatchObject({
      online: true,
      lastRead: 'busy',
      loadingMore: false,
    });
    expect(value.getSnapshot().view).toBe(original);
    // ServiceApp runs the same visible range again when loadingMore clears.
    value.showRange(180, 199);
    await vi.advanceTimersByTimeAsync(749);
    expect(offsets()).toEqual([0, 200]);

    const replacement = parts.slice(0, 200).map((part) => 'NEW-' + part);
    if (mode === 'stop') {
      stops.pop()!();
      await vi.advanceTimersByTimeAsync(4000);
      expect(offsets()).toEqual([0, 200]);
      return;
    } else if (mode === 'refresh') {
      query.mockResolvedValueOnce(success(page(replacement, 400)));
      expect(await value.refresh()).toBe(true);
    } else if (mode === 'repeat') {
      query.mockResolvedValueOnce({
        data: undefined,
        error: { error: 'capacity' },
        response: new Response('', { status: 503 }),
        request: new Request('https://fixture.invalid'),
      });
    } else if (mode === 'deny') {
      value.denyAccess();
    } else if (mode === 'replace') {
      // Keep offset 200 legal so the end-of-list guard cannot hide an obsolete retry.
      query.mockResolvedValueOnce(success(page(replacement, 400)));
      value.setQuery({ search: 'NEW' });
      expect(query.mock.lastCall?.[0].body).toMatchObject({ search: 'NEW', offset: 0 });
    } else {
      query.mockResolvedValueOnce(success(page(parts.slice(200), 400)));
    }
    await vi.advanceTimersByTimeAsync(151); // 750 ms plus up to 150 ms of jitter.
    if (mode === 'repeat') {
      expect(value.getSnapshot()).toMatchObject({
        online: true,
        lastRead: 'busy',
        loadingMore: false,
      });
      expect(value.getSnapshot().view).toBe(original);
      query.mockResolvedValueOnce(success(page(parts.slice(200), 400)));
      value.showRange(180, 199);
      // A second refusal waits 3000–3150 ms from the first retry, which landed at 750–900 ms.
      await vi.advanceTimersByTimeAsync(2849);
      expect(offsets()).toEqual([0, 200, 200]);
      await vi.advanceTimersByTimeAsync(301);
      expect(offsets()).toEqual([0, 200, 200, 200]);
      expect(value.getSnapshot().view?.result.items.map((row) => row.partno)).toEqual(parts);
      expect(value.getSnapshot().lastRead).toBe('connected');
      return;
    }
    const state = value.getSnapshot();
    if (mode === 'deny') {
      expect(offsets()).toEqual([0, 200]);
      expect(state).toMatchObject({ blocked: true, online: false, view: null });
      return;
    }
    expect(offsets()).toEqual([0, 200, mode === 'recover' ? 200 : 0]);
    expect(query.mock.lastCall?.[0].signal).not.toBe(refused);
    expect(state).toMatchObject({ online: true, lastRead: 'connected', loadingMore: false });
    expect(state.view?.result.items.map((row) => row.partno)).toEqual(
      mode === 'recover' ? parts : replacement,
    );
  },
);

it.each([
  [1, 'none'],
  [1, 'forward'],
  [1, 'reverse'],
  [1, 'both'],
  [199, 'none'],
  [199, 'forward'],
  [199, 'reverse'],
  [199, 'both'],
  [200, 'none'],
  [200, 'forward'],
  [200, 'reverse'],
  [200, 'both'],
] as const)(
  'restores exact Inventory rows across eviction with %d final rows and %s capacity refusals',
  async (tail, busy) => {
    vi.useFakeTimers();
    const parts = Array.from({ length: 600 + tail }, (_, i) => 'P' + i);
    query.mockImplementation(async ({ body }) => {
      const start = body.offset ?? 0;
      return success(page(parts.slice(start, start + 200), parts.length));
    });
    const value = new InventorySession(instance);
    stops.push(value.start());
    const expected = [0, 200, 400];
    const checkRequests = () => {
      expect(query.mock.calls.map(([options]) => options.body.offset)).toEqual(expected);
    };
    const checkWindow = (start: number, end: number) => {
      const state = value.getSnapshot();
      expect(state).toMatchObject({
        online: true,
        loadingMore: false,
        lastRead: 'connected',
        windowStart: start,
      });
      expect(state.view?.result.total).toBe(parts.length);
      expect(state.view?.result.items.map((row) => row.partno)).toEqual(parts.slice(start, end));
      checkRequests();
    };
    await vi.advanceTimersByTimeAsync(0);
    for (const last of [199, 399]) {
      value.showRange(last - 12, last);
      await vi.advanceTimersByTimeAsync(0);
    }
    checkWindow(0, 600);

    for (const step of [
      { direction: 'forward', first: 580, offset: 600, start: 200, end: parts.length },
      { direction: 'reverse', first: 200, offset: 0, start: 0, end: 600 },
    ]) {
      const show = () => value.showRange(step.first, step.first + 19);
      const previous = value.getSnapshot().view;
      const refused = busy === 'both' || busy === step.direction;
      if (refused) {
        query.mockResolvedValueOnce({
          data: undefined,
          error: { error: 'capacity' },
          response: new Response('', { status: 503 }),
          request: new Request('https://fixture.invalid'),
        });
      }
      expected.push(step.offset);
      show();
      expect(value.getSnapshot().loadingMore).toBe(true);
      await vi.advanceTimersByTimeAsync(0);
      if (refused) {
        expect(value.getSnapshot()).toMatchObject({ lastRead: 'busy', loadingMore: false });
        show();
        await vi.advanceTimersByTimeAsync(749);
        checkRequests();
        expect(value.getSnapshot().view).toBe(previous);
        expected.push(step.offset);
        await vi.advanceTimersByTimeAsync(151);
      }
      checkWindow(step.start, step.end);
      show();
      checkRequests();
    }
    await vi.advanceTimersByTimeAsync(3200);
    checkWindow(0, 600);
  },
);
