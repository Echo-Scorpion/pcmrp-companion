import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { SoSelectorOrder } from '../types';

const harness = vi.hoisted(() => ({
  values: [] as unknown[],
  cursor: 0,
  effects: [] as (() => unknown)[],
  call: vi.fn(),
  setSalesOrders: vi.fn(),
  setLineItems: vi.fn(),
}));
vi.mock('react', () => ({
  useState: (initial: unknown) => {
    const index = harness.cursor++;
    if (!(index in harness.values))
      harness.values[index] = typeof initial === 'function' ? initial() : initial;
    return [
      harness.values[index],
      (value: unknown) => {
        harness.values[index] = typeof value === 'function' ? value(harness.values[index]) : value;
      },
    ];
  },
  useEffect: (effect: () => unknown) => harness.effects.push(effect),
  useMemo: (calculate: () => unknown) => calculate(),
  useCallback: (callback: unknown) => callback,
  useRef: (current: unknown) => {
    const index = harness.cursor++;
    if (!(index in harness.values)) harness.values[index] = { current };
    return harness.values[index];
  },
}));
vi.mock('lucide-react', () => ({
  Search: 'span',
  X: 'span',
  CheckSquare: 'span',
  Square: 'span',
  ChevronRight: 'span',
  ChevronDown: 'span',
}));
vi.mock('../hooks/useSidecar', () => ({ sidecarCall: harness.call }));
vi.mock('../context/SalesOrderContext', () => ({
  useSalesOrderContext: () => ({
    selectedSalesOrders: ['TEST-SELECTED'],
    setSelectedSalesOrders: harness.setSalesOrders,
    setSelectedLineItems: harness.setLineItems,
  }),
}));
import { SalesOrderSelector } from './SalesOrderSelector';

let cleanups: (() => unknown)[];
const response = (salesOrder: string) => ({
  orders: [
    {
      sales_order: salesOrder,
      customer: 'Test customer',
      description: 'Test order',
      order_type: 'A',
      ship_date: null,
      status: 'NO DATE',
      line_items: [],
    } satisfies SoSelectorOrder,
  ],
});
async function flush() {
  await vi.advanceTimersByTimeAsync(1);
}
function mount() {
  // Exercise the real component effects using the repository's hook harness pattern.
  SalesOrderSelector();
  cleanups = harness.effects
    .map((effect) => effect())
    .filter((cleanup): cleanup is () => unknown => typeof cleanup === 'function');
}
type TestElement = { type: unknown; props: Record<string, unknown> };
function elements(node: unknown): TestElement[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!node || typeof node !== 'object' || !('props' in node)) return [];
  const element = node as TestElement;
  return [element, ...elements(element.props.children)];
}
function renderRows() {
  harness.cursor = 0;
  harness.effects = [];
  return elements(SalesOrderSelector()).filter(
    (element) =>
      element.type === 'div' &&
      typeof element.props.onClick === 'function' &&
      elements(element.props.children).some((child) => child.props.type === 'checkbox'),
  );
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('window', new EventTarget());
  harness.values = [];
  harness.cursor = 0;
  harness.effects = [];
  harness.call.mockReset().mockResolvedValue(response('TEST-OLD'));
  harness.setSalesOrders.mockReset();
  harness.setLineItems.mockReset();
  cleanups = [];
});
afterEach(() => {
  cleanups.forEach((cleanup) => cleanup());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('reloads the mounted order list after data refresh without changing selection', async () => {
  mount();
  await flush();
  expect(harness.values[0]).toEqual(response('TEST-OLD').orders);
  harness.call.mockResolvedValue(response('TEST-NEW'));
  window.dispatchEvent(new Event('data-changed'));
  await flush();
  expect(harness.call).toHaveBeenCalledTimes(2);
  expect(harness.values[0]).toEqual(response('TEST-NEW').orders);
  expect(harness.values[1]).toEqual(new Set(['TEST-SELECTED']));
  expect(harness.setSalesOrders).not.toHaveBeenCalled();
  expect(harness.setLineItems).not.toHaveBeenCalled();
});

it.each(['success', 'failure'])(
  'ignores an older %s after newer orders arrive',
  async (outcome) => {
    let resolveOld!: (value: unknown) => void;
    let rejectOld!: (reason: Error) => void;
    harness.call.mockReturnValueOnce(
      new Promise((resolve, reject) => {
        resolveOld = resolve;
        rejectOld = reject;
      }),
    );
    mount();
    harness.call.mockResolvedValue(response('TEST-NEW'));
    window.dispatchEvent(new Event('data-changed'));
    await flush();
    if (outcome === 'success') resolveOld(response('TEST-OBSOLETE'));
    else rejectOld(new Error('obsolete failure'));
    await flush();
    expect(harness.values[0]).toEqual(response('TEST-NEW').orders);
    expect(harness.values[2]).toBe(false);
    expect(harness.values[3]).toBe('');
  },
);

it('clears a failed load when a later refresh succeeds', async () => {
  harness.call.mockRejectedValueOnce(new Error('temporarily unavailable'));
  mount();
  await flush();
  expect(harness.values[3]).toContain('temporarily unavailable');
  harness.call.mockResolvedValue(response('TEST-RECOVERED'));
  window.dispatchEvent(new Event('data-changed'));
  await flush();
  expect(harness.values[0]).toEqual(response('TEST-RECOVERED').orders);
  expect(harness.values[3]).toBe('');
});

it('retires pending responses and removes the listener on unmount', async () => {
  let finish!: (value: unknown) => void;
  harness.call.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  mount();
  cleanups.forEach((cleanup) => cleanup());
  cleanups = [];
  finish(response('TEST-UNMOUNTED'));
  await flush();
  expect(harness.values[0]).toEqual([]);
  window.dispatchEvent(new Event('data-changed'));
  await flush();
  expect(harness.call).toHaveBeenCalledTimes(1);
});

it.each(['shrinking', 'reordered'])(
  'retires the Shift-click anchor after a %s refresh',
  async (change) => {
    harness.call.mockResolvedValue({
      orders: ['TEST-A', 'TEST-B', 'TEST-C'].flatMap((so) => response(so).orders),
    });
    mount();
    await flush();
    const oldRows = renderRows();
    const checkbox = elements(oldRows[2]).find((element) => element.props.type === 'checkbox')!;
    (checkbox.props.onChange as (event: unknown) => void)({ nativeEvent: undefined });
    const next = change === 'shrinking' ? ['TEST-D'] : ['TEST-D', 'TEST-E', 'TEST-F'];
    harness.call.mockResolvedValue({ orders: next.flatMap((so) => response(so).orders) });
    window.dispatchEvent(new Event('data-changed'));
    await flush();
    const rows = renderRows();
    const shiftClick = rows[0].props.onClick as (event: unknown) => void;
    expect(() => shiftClick({ shiftKey: true, preventDefault: vi.fn() })).not.toThrow();
    expect(harness.values[1]).toEqual(new Set(['TEST-SELECTED', 'TEST-C', 'TEST-D']));
  },
);
