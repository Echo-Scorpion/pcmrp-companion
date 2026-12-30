import { beforeEach, expect, it, vi } from 'vitest';

// Minimal render/effect harness, matching the existing server-query regressions.
// Native desktop acceptance additionally exercises real React and its compiler.
const harness = vi.hoisted(() => ({
  values: [] as unknown[],
  cursor: 0,
  dirty: false,
  effects: [] as (() => void)[],
  cleanups: [] as (() => void)[],
  call: vi.fn(),
  toast: vi.fn(),
  execute: vi.fn(),
}));
vi.mock('react', () => {
  const effect = (fn: () => (() => void) | void, deps: unknown[]) => {
    const index = harness.cursor++;
    const previous = harness.values[index] as unknown[] | undefined;
    if (!previous || deps.some((value, i) => !Object.is(value, previous[i]))) {
      harness.values[index] = deps;
      harness.effects.push(() => {
        const cleanup = fn();
        if (cleanup) harness.cleanups.push(cleanup);
      });
    }
  };
  return {
    useState: (value: unknown) => {
      const index = harness.cursor++;
      if (!(index in harness.values)) harness.values[index] = value;
      return [
        harness.values[index],
        (next: unknown) => {
          harness.values[index] = typeof next === 'function' ? next(harness.values[index]) : next;
          harness.dirty = true;
        },
      ];
    },
    useRef: (current: unknown) => {
      const index = harness.cursor++;
      if (!(index in harness.values)) harness.values[index] = { current };
      return harness.values[index];
    },
    useCallback: (fn: unknown) => fn,
    useLayoutEffect: effect,
    useEffect: effect,
  };
});
vi.mock('./useSidecar', () => ({ sidecarCall: harness.call }));
vi.mock('./useToast', () => ({ useToast: () => ({ addToast: harness.toast }) }));
import { useDrawingPreflight, type DocumentAction } from './useDrawingPreflight';

const warning = {
  preparation_id: 'reviewed-packet',
  warning_ids: ['reviewed-packet:drawings'],
  missing_drawings: ['PART'],
  drawing_problems: [{ part_number: 'PART', filename: 'PART.pdf', reason: 'unreadable_file' }],
};
function render(
  part = 'PART',
  params: Record<string, unknown> = { items: [{ part_number: part, qty: 3 }] },
  ready = true,
) {
  let result;
  do {
    harness.cursor = 0;
    harness.dirty = false;
    // eslint-disable-next-line react-hooks/rules-of-hooks
    result = useDrawingPreflight(params, harness.execute, ready);
  } while (harness.dirty);
  harness.effects.splice(0).forEach((effect) => effect());
  return result;
}
beforeEach(() => {
  harness.values = [];
  harness.effects = [];
  harness.cleanups = [];
  harness.call.mockReset().mockResolvedValue(warning);
  harness.execute.mockReset();
  harness.toast.mockReset();
});

it.each<DocumentAction>(['print', 'preview', 'save'])(
  'requires explicit continuation for %s and consumes it once',
  async (action) => {
    await render().run(action);
    const checked = render();
    expect(checked.pending?.result).toEqual(warning);
    expect(harness.execute).not.toHaveBeenCalled();
    checked.proceed();
    checked.proceed();
    expect(harness.execute).toHaveBeenCalledExactlyOnceWith(action, warning);
    expect(render().pending).toBeNull();
  },
);

it('discards a warning when selection changes, including a later return to the old selection', async () => {
  await render().run('print');
  const old = render();
  expect(old.pending).not.toBeNull();
  expect(render('NEW').pending).toBeNull();
  old.proceed();
  expect(render().pending).toBeNull();
  old.proceed();
  expect(harness.execute).not.toHaveBeenCalled();
});

it.each(['change', 'cancel', 'unmount'])('ignores a late clear result after %s', async (change) => {
  let finish!: (value: unknown) => void;
  harness.call.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  const old = render();
  const request = old.run('print');
  if (change === 'change') {
    render('NEW');
    render();
  } else if (change === 'cancel') old.cancel();
  else harness.cleanups.forEach((cleanup) => cleanup());
  finish({ missing_drawings: [] });
  await request;
  expect(harness.execute).not.toHaveBeenCalled();
});

it('runs a clear selection directly, and keeps failed preflight from generating output', async () => {
  harness.call.mockResolvedValueOnce({ missing_drawings: [] });
  await render().run('preview');
  expect(harness.execute).toHaveBeenCalledExactlyOnceWith('preview', { missing_drawings: [] });
  harness.call.mockRejectedValueOnce(new Error('Synthetic unavailable source'));
  await render().run('print');
  expect(harness.execute).toHaveBeenCalledTimes(1);
  expect(harness.toast).toHaveBeenCalledOnce();
  expect(render().checking).toBe(false);
});

it('requires confirmation of stale source data even with every drawing present', async () => {
  const stale = {
    preparation_id: 'stale-packet',
    missing_drawings: [],
    warning_ids: ['stale-packet:source'],
    source: { last_load: '2026-09-01T08:00:00', is_stale: true, offline: false },
  };
  harness.call.mockResolvedValueOnce(stale);
  await render().run('preview');
  expect(harness.execute).not.toHaveBeenCalled();
  const checked = render();
  expect(checked.pending?.result).toEqual(stale);
  checked.proceed();
  expect(harness.execute).toHaveBeenCalledExactlyOnceWith('preview', stale);
});

it.each(['visible_parts', 'table_id', 'sales_order'])(
  'discards Report confirmation after %s changes',
  async (field) => {
    const params = {
      document_type: 'production_orders_report',
      visible_parts: ['PART'],
      table_id: 'table-1',
      sales_order: ['SO-1'],
    };
    await render('PART', params).run('print');
    const old = render('PART', params);
    expect(old.pending).not.toBeNull();
    expect(
      render('PART', { ...params, [field]: field === 'table_id' ? 'table-2' : [] }).pending,
    ).toBeNull();
    old.proceed();
    expect(harness.execute).not.toHaveBeenCalled();
  },
);

it.each(['print', 'preview', 'save'] as const)(
  'retires %s evidence during a same-selection refresh',
  async (action) => {
    await render().run(action);
    const old = render();
    expect(old.pending).not.toBeNull();
    const refreshing = render('PART', undefined, false);
    await refreshing.run(action);
    await old.run(action);
    old.proceed();
    expect(refreshing.pending).toBeNull();
    expect(render().pending).toBeNull();
    old.proceed();
    expect(harness.call).toHaveBeenCalledTimes(1);
    expect(harness.execute).not.toHaveBeenCalled();
    await render().run(action);
    render().proceed();
    expect(harness.execute).toHaveBeenCalledExactlyOnceWith(action, warning);
  },
);
