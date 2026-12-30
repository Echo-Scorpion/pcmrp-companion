import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const harness = vi.hoisted(() => ({
  effects: [] as (() => unknown)[],
  call: vi.fn(),
  cacheGet: vi.fn(),
  values: [] as unknown[],
  cursor: 0,
}));
vi.mock('react', () => ({
  useState: (value: unknown) => {
    const index = harness.cursor++;
    if (!(index in harness.values)) harness.values[index] = value;
    return [
      harness.values[index],
      (next: unknown) => {
        harness.values[index] = typeof next === 'function' ? next(harness.values[index]) : next;
      },
    ];
  },
  useRef: (current: unknown) => {
    const index = harness.cursor++;
    if (!(index in harness.values)) harness.values[index] = { current };
    return harness.values[index];
  },
  useCallback: (fn: unknown) => fn,
  useMemo: (fn: () => unknown) => fn(),
  useEffect: (fn: () => unknown) => harness.effects.push(fn),
  useLayoutEffect: (fn: () => unknown) => harness.effects.push(fn),
  startTransition: (fn: () => void) => fn(),
}));
vi.mock('./useSidecar', () => ({ sidecarCall: harness.call }));
vi.mock('../lib/sidecarCache', async (original) => ({
  ...(await original<typeof import('../lib/sidecarCache')>()),
  cacheGet: harness.cacheGet,
  cacheSet: vi.fn(),
  deduplicatedFetch: (_method: string, _params: unknown, fetch: () => unknown) => fetch(),
}));
import { useServerQuery } from './useServerQuery';
import { useReactiveData } from './useReactiveData';

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('window', new EventTarget());
  harness.effects = [];
  harness.values = [];
  harness.cursor = 0;
  harness.cacheGet.mockReset().mockReturnValue(null);
  harness.call.mockReset().mockResolvedValue({ items: [], total: 0, aggregates: {} });
});

it.each(['empty', 'cached', 'debouncing'])(
  'does not restore obsolete Book data after selecting %s criteria',
  async (replacement) => {
    let finishOld!: (value: unknown) => void;
    harness.call.mockReturnValueOnce(
      new Promise((resolve) => {
        finishOld = resolve;
      }),
    );
    const renderSelection = (selection: string[]) => {
      harness.cursor = 0;
      harness.effects = [];
      // Drive the real hook through the same render harness used by server-query regressions.
      // eslint-disable-next-line react-hooks/rules-of-hooks
      return useReactiveData('explode_bom', selection, (aerials) => ({ aerials }));
    };
    renderSelection(['OLD']);
    const cleanups = harness.effects.map((effect) => effect());
    await vi.advanceTimersByTimeAsync(1);
    cleanups.forEach((cleanup) => {
      if (typeof cleanup === 'function') cleanup();
    });
    if (replacement === 'cached')
      harness.cacheGet.mockReturnValue({ fresh: true, data: ['CURRENT'] });
    renderSelection(replacement === 'empty' ? [] : ['CURRENT']);
    harness.effects.forEach((effect) => effect());
    await vi.advanceTimersByTimeAsync(replacement === 'debouncing' ? 1 : 151);
    finishOld(['OBSOLETE']);
    await vi.advanceTimersByTimeAsync(1);
    const displayed = renderSelection(replacement === 'empty' ? [] : ['CURRENT']);
    expect(displayed.data).toEqual(replacement === 'cached' ? ['CURRENT'] : null);
    expect(displayed.ready).toBe(replacement === 'cached');
  },
);

it('refreshes the current selection when an edit from the previous table completes', async () => {
  const render = (selection: string[]) => {
    harness.cursor = 0;
    harness.effects = [];
    // eslint-disable-next-line react-hooks/rules-of-hooks
    return useReactiveData('explode_bom', selection, (sales_order) => ({ sales_order }));
  };
  harness.call.mockResolvedValueOnce(['first']).mockResolvedValue(['second']);
  const editing = render(['OLD']);
  const cleanups = harness.effects.map((e) => e());
  await vi.advanceTimersByTimeAsync(1);
  cleanups.forEach((c) => {
    if (typeof c === 'function') c();
  });
  expect(render(['NEW'])).toMatchObject({ data: ['first'], refreshing: true, ready: false });
  harness.effects.forEach((e) => e());
  await editing.refetch();
  expect(harness.call).toHaveBeenLastCalledWith('explode_bom', { sales_order: ['NEW'] });
  expect(render(['NEW'])).toMatchObject({ data: ['second'], refreshing: false, ready: true });
});

it('keeps new cached filter results when an older unfiltered request finishes later', async () => {
  let finishOld!: (value: unknown) => void;
  harness.call.mockReturnValue(
    new Promise((resolve) => {
      finishOld = resolve;
    }),
  );
  useServerQuery('query_inventory', {});
  const oldCleanups = harness.effects.map((effect) => effect());
  await vi.advanceTimersByTimeAsync(1);
  expect(harness.call).toHaveBeenCalledTimes(1);

  oldCleanups.forEach((cleanup) => {
    if (typeof cleanup === 'function') cleanup();
  });
  harness.cursor = 0;
  harness.effects = [];
  harness.cacheGet.mockReturnValue({
    fresh: true,
    data: {
      items: [{ partno: 'UTLN1000' }],
      total: 1,
      aggregates: {},
    },
  });
  useServerQuery('query_inventory', { search: 'UTLN*' });
  harness.effects.forEach((effect) => effect());
  await vi.advanceTimersByTimeAsync(1);
  expect(harness.values[0]).toEqual([{ partno: 'UTLN1000' }]);

  finishOld({ items: [{ partno: 'UNRELATED' }], total: 200, aggregates: {} });
  await vi.advanceTimersByTimeAsync(1);
  expect(harness.values[0]).toEqual([{ partno: 'UTLN1000' }]);
  expect(harness.values[1]).toBe(1);
});

it.each(['filter', 'refetch', 'data-changed', 'disable'])(
  'clears pending pagination when a query is replaced by %s',
  async (replacement) => {
    const originalItems = [{ partno: 'A1' }, { partno: 'A2' }];
    harness.call.mockResolvedValueOnce({ items: originalItems, total: 6, aggregates: {} });
    const renderQuery = (search = 'A', enabled = true) => {
      harness.cursor = 0;
      harness.effects = [];
      // React is mocked above; this harness drives a render without a component tree.
      // eslint-disable-next-line react-hooks/rules-of-hooks
      return useServerQuery('query_inventory', { search }, { pageSize: 2, enabled });
    };

    renderQuery();
    const cleanups = harness.effects.map((effect) => effect());
    await vi.advanceTimersByTimeAsync(1);

    let finishOldPage!: (value: unknown) => void;
    harness.call.mockReturnValueOnce(
      new Promise((resolve) => {
        finishOldPage = resolve;
      }),
    );
    renderQuery().loadMore();
    expect(renderQuery().loadingMore).toBe(true);

    const search = replacement === 'filter' ? 'B' : 'A';
    const replacementItems = [{ partno: `${search}1` }, { partno: `${search}2` }];
    harness.cacheGet.mockReturnValue({
      fresh: true,
      data: { items: replacementItems, total: 6, aggregates: {} },
    });
    if (replacement === 'filter' || replacement === 'disable') {
      cleanups.forEach((cleanup) => {
        if (typeof cleanup === 'function') cleanup();
      });
      renderQuery(search, replacement !== 'disable');
      harness.effects.forEach((effect) => effect());
    } else if (replacement === 'refetch') {
      renderQuery().refetch();
    } else {
      window.dispatchEvent(new Event('data-changed'));
    }
    await vi.advanceTimersByTimeAsync(1);

    let result = renderQuery(search, replacement !== 'disable');
    expect(result.loadingMore).toBe(false);
    expect(result.items).toEqual(replacement === 'disable' ? [] : replacementItems);
    finishOldPage({ items: [{ partno: 'STALE' }], total: 6, aggregates: {} });
    await vi.advanceTimersByTimeAsync(1);
    result = renderQuery(search, replacement !== 'disable');
    expect(result.loadingMore).toBe(false);
    expect(result.items).toEqual(replacement === 'disable' ? [] : replacementItems);

    if (replacement !== 'disable') {
      harness.call.mockResolvedValueOnce({
        items: [{ partno: `${search}3` }, { partno: `${search}4` }],
        total: 6,
        aggregates: {},
      });
      result.loadMore();
      await vi.advanceTimersByTimeAsync(1);
      expect(harness.call).toHaveBeenLastCalledWith('query_inventory', {
        search,
        limit: 2,
        offset: 2,
      });
      expect(renderQuery(search).items).toHaveLength(4);
    }
  },
);
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('dispatches already-debounced inventory criteria without a second typing delay', async () => {
  useServerQuery('query_inventory', { search: 'FRAME*' });
  harness.effects.forEach((effect) => effect());
  await vi.advanceTimersByTimeAsync(1);
  expect(harness.call).toHaveBeenCalledWith('query_inventory', {
    search: 'FRAME*',
    limit: 200,
    offset: 0,
  });
});

it('retains an explicitly requested debounce and cancels pending work on unmount', async () => {
  useServerQuery('query_inventory', { search: 'FRAME*' }, { debounceMs: 150 });
  const cleanups = harness.effects.map((effect) => effect());
  await vi.advanceTimersByTimeAsync(100);
  expect(harness.call).not.toHaveBeenCalled();
  cleanups.forEach((cleanup) => {
    if (typeof cleanup === 'function') cleanup();
  });
  await vi.advanceTimersByTimeAsync(100);
  expect(harness.call).not.toHaveBeenCalled();
});

it.each(['another search', 'disabled', 'unmounted'])(
  'finishing an earlier edit refreshes only the current inventory in the %s case',
  async (context) => {
    function useInventory(search: string, enabled: boolean) {
      return useServerQuery('query_inventory', { search }, { enabled, pageSize: 40 });
    }
    function mount() {
      const cleanups = harness.effects.map((effect) => effect());
      return () => {
        for (const cleanup of cleanups) if (typeof cleanup === 'function') cleanup();
      };
    }
    const previous = useInventory('OLD', true);
    const leave = mount();
    await vi.advanceTimersByTimeAsync(1);
    leave();
    if (context !== 'unmounted') {
      harness.cursor = 0;
      harness.effects = [];
      useInventory('LATEST', context !== 'disabled');
      mount();
      await vi.advanceTimersByTimeAsync(1);
    }
    harness.call.mockClear();
    previous.refetch();
    await vi.advanceTimersByTimeAsync(1);
    expect(harness.call.mock.calls).toEqual(
      context === 'another search'
        ? [['query_inventory', { search: 'LATEST', offset: 0, limit: 40 }]]
        : [],
    );
  },
);

it.each(['fresh', 'stale', 'disabled'])(
  'keeps an earlier inventory filter failure out of the %s replacement',
  async (kind) => {
    const draw = (search: string, enabled = true) => {
      harness.cursor = 0;
      harness.effects = [];
      // eslint-disable-next-line react-hooks/rules-of-hooks
      return useServerQuery('query_inventory', { search }, { enabled });
    };
    const mount = () => {
      const cleanups = harness.effects.map((effect) => effect());
      return () =>
        cleanups.forEach((cleanup) => {
          if (typeof cleanup === 'function') cleanup();
        });
    };
    harness.call.mockRejectedValueOnce(Error('Old filter failed'));
    draw('OLD');
    const leave = mount();
    await vi.advanceTimersByTimeAsync(1);
    expect(draw('OLD').error).toContain('Old filter failed');
    leave();
    const cached = { items: ['FRAME'], total: 1, aggregates: { onhand: 8 } };
    harness.cacheGet.mockReturnValue({ data: cached, fresh: kind === 'fresh' });
    let finish!: (data: typeof cached) => void;
    harness.call.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const enabled = kind !== 'disabled';
    draw('FRAME', enabled);
    const done = mount();
    await vi.advanceTimersByTimeAsync(1);
    expect(draw('FRAME', enabled)).toMatchObject({
      ...(enabled ? cached : { items: [], total: 0, aggregates: {} }),
      confirmed: kind === 'fresh',
      loading: false,
      loadingMore: false,
      error: null,
    });
    expect(harness.call).toHaveBeenCalledTimes(kind === 'stale' ? 2 : 1);
    if (kind === 'stale') {
      const fresh = { ...cached, aggregates: { onhand: 9 } };
      finish(fresh);
      await vi.advanceTimersByTimeAsync(1);
      expect(draw('FRAME')).toMatchObject({ ...fresh, error: null, confirmed: true });
    }
    done();
  },
);

it.each(['present', 'absent'] as const)(
  'never labels previous rows or totals as a failed replacement search (cache %s)',
  async (availability) => {
    const cached = availability === 'present';
    const read = (search: string) => {
      harness.cursor = 0;
      harness.effects = [];
      // eslint-disable-next-line react-hooks/rules-of-hooks
      return useServerQuery('query_inventory', { search }, { pageSize: 2 });
    };
    const first = { items: ['A1', 'A2'], total: 400, aggregates: { onhand: 56 } };
    const second = { items: ['B1', 'B2'], total: 3, aggregates: { onhand: 7 } };
    harness.call.mockResolvedValueOnce(first).mockRejectedValueOnce(Error('B failed'));
    read('A');
    const dispose = harness.effects.map((effect) => effect());
    await vi.advanceTimersByTimeAsync(1);
    const earlier = read('A');
    expect(earlier).toMatchObject(first);
    for (const cleanup of dispose) if (typeof cleanup === 'function') cleanup();
    if (cached) harness.cacheGet.mockReturnValue({ data: second, fresh: false });
    read('B');
    harness.effects.forEach((effect) => effect());
    await vi.advanceTimersByTimeAsync(1);
    const failed = read('B');
    expect(failed).toMatchObject({
      ...(cached ? second : { items: [], total: 0, aggregates: {} }),
      confirmed: false,
      loading: false,
      loadingMore: false,
      error: expect.stringContaining('B failed'),
    });
    earlier.loadMore();
    failed.loadMore();
    expect(harness.call).toHaveBeenCalledTimes(2);
    harness.call.mockResolvedValueOnce(second);
    failed.refetch();
    await vi.advanceTimersByTimeAsync(1);
    expect(read('B')).toMatchObject({ ...second, error: null });
    expect(harness.call).toHaveBeenLastCalledWith('query_inventory', {
      search: 'B',
      offset: 0,
      limit: 2,
    });
  },
);

it.each(['success', 'failure'] as const)(
  'holds the confirmed Inventory window for a same-filter refresh (%s)',
  async (result) => {
    const success = result === 'success';
    const read = () => {
      harness.cursor = 0;
      harness.effects = [];
      // eslint-disable-next-line react-hooks/rules-of-hooks
      return useServerQuery('query_inventory', { quick_filter: 'in_stock' }, { pageSize: 2 });
    };
    const rows = (items: string[]) => ({ items, total: 3, aggregates: { onhand: 17 } });
    const first = rows(['A', 'B']);
    const fresh = rows(['C', 'B']);
    harness.call.mockResolvedValueOnce(first).mockResolvedValueOnce(rows(['C']));
    read();
    const dispose = harness.effects.map((effect) => effect());
    await vi.advanceTimersByTimeAsync(1);
    read().loadMore();
    await vi.advanceTimersByTimeAsync(1);
    const earlier = read();
    expect(earlier.items).toEqual(['A', 'B', 'C']);
    harness.cacheGet.mockReturnValue({ data: first, fresh: false });
    let settle!: () => void;
    harness.call.mockReturnValueOnce(
      new Promise((resolve, reject) => {
        settle = () => (success ? resolve(fresh) : reject(Error('Refresh failed')));
      }),
    );
    window.dispatchEvent(new Event('data-changed'));
    const waiting = read();
    expect(waiting.items).toEqual(['A', 'B', 'C']);
    expect(waiting.confirmed).toBe(false);
    waiting.loadMore();
    earlier.loadMore();
    expect(harness.call).toHaveBeenCalledTimes(3);
    settle();
    await vi.advanceTimersByTimeAsync(1);
    expect(read()).toMatchObject({
      items: success ? ['C', 'B'] : ['A', 'B', 'C'],
      total: 3,
      confirmed: success,
      loading: false,
      error: success ? null : expect.stringContaining('Refresh failed'),
    });
    read().loadMore();
    expect(harness.call).toHaveBeenCalledTimes(success ? 4 : 3);
    if (success)
      expect(harness.call).toHaveBeenLastCalledWith('query_inventory', {
        quick_filter: 'in_stock',
        offset: 2,
        limit: 2,
      });
    for (const cleanup of dispose) if (typeof cleanup === 'function') cleanup();
  },
);

it('ignores a scroll callback from an earlier page even before the new rows paint', async () => {
  const read = () => {
    harness.cursor = 0;
    harness.effects = [];
    // eslint-disable-next-line react-hooks/rules-of-hooks
    return useServerQuery('query_inventory', {}, { pageSize: 2 });
  };
  const rows = (items: string[]) => ({ items, total: 6, aggregates: {} });
  harness.call
    .mockResolvedValueOnce(rows(['A', 'B']))
    .mockResolvedValueOnce(rows(['C', 'D']))
    .mockResolvedValueOnce(rows(['E', 'F']));
  read();
  const dispose = harness.effects.map((effect) => effect());
  await vi.advanceTimersByTimeAsync(1);
  const first = read();
  first.loadMore();
  await vi.advanceTimersByTimeAsync(1);
  first.loadMore();
  expect(harness.call).toHaveBeenCalledTimes(2);
  expect(read().items).toEqual(['A', 'B', 'C', 'D']);
  read().loadMore();
  await vi.advanceTimersByTimeAsync(1);
  expect(read().items).toEqual(['A', 'B', 'C', 'D', 'E', 'F']);
  expect(harness.call.mock.calls.map(([, query]) => query.offset)).toEqual([0, 2, 4]);
  for (const cleanup of dispose) if (typeof cleanup === 'function') cleanup();
});
