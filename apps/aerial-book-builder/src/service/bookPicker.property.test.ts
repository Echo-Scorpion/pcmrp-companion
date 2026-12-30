import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { searchBookRoots } from './BookAerialPicker.search';
import { BookSelectedNumbers, BookSelectionGuide } from './BookSelectionPanel';
import { assemblyPage, context } from './individualTestFixtures';
import { usePickerSelection } from './usePickerSelection';

const api = vi.hoisted(() => ({
  searchServiceAssemblies: vi.fn(),
  searchOpenSalesOrders: vi.fn(),
  queryInventory: vi.fn(),
  readReportComponents: vi.fn(),
}));
vi.mock('./client', () => api);

const base = assemblyPage();
const page = (items: unknown[], total = items.length) => ({
  data: { ...base, result: { items, total } },
});
const stock = (partno: string) => ({ partno, descript: 'Synthetic lift' });
const find = (signal = new AbortController().signal) => searchBookRoots('UVI-7', context, signal);

beforeEach(() => {
  vi.resetAllMocks();
  api.searchServiceAssemblies.mockResolvedValue({ data: base });
  api.searchOpenSalesOrders.mockResolvedValue(page([]));
  api.queryInventory.mockResolvedValue(page([]));
});

it('ranks the exact Book aerial once independently of sample order and repeated Sales lines', async () => {
  for (const count of [0, 1, 23, 24, 25, 26, 99]) {
    for (const reverse of [false, true]) {
      for (const sampled of [false, true]) {
        const other = Array.from({ length: count }, (_, i) =>
          stock('UVI-7' + String(i).padStart(2, '0')),
        );
        const sample = sampled ? [stock('UVI-7'), ...other] : other;
        api.queryInventory.mockResolvedValueOnce(
          page(reverse ? [...sample].reverse() : sample, count + 1),
        );
        if (!sampled) api.queryInventory.mockResolvedValueOnce(page([stock('UVI-7')]));
        api.searchOpenSalesOrders.mockResolvedValueOnce(
          page(
            Array.from({ length: 3 }, () => ({
              part_number: ' Uvi-7 ',
              description: 'Synthetic lift',
            })),
          ),
        );
        const result = await find();
        const expected = ['UVI-7', ...other.map(({ partno }) => partno), 'UTLN-TEST'];
        expect(result.items.map(({ partno }) => partno)).toEqual(expected.slice(0, 25));
        expect(result.hasMore).toBe(!sampled || expected.length > 25);
        expect(result.generation).toBe(base.generation_id);
      }
    }
  }
});

it('never merges a mixed Book search or admits a cancelled lookup at any read boundary', async () => {
  for (const failure of ['actor', 'policy', 'source', 'cancel']) {
    for (const step of ['assemblies', 'sample', 'orders', 'exact']) {
      const controller = new AbortController();
      function response(stage: string, data: typeof base | ReturnType<typeof page>['data']) {
        if (step !== stage) return { data };
        if (failure === 'cancel') controller.abort();
        return {
          data: {
            ...data,
            ...(failure === 'actor' && {
              context: { ...context, actor_sid: context.actor_sid + '1' },
            }),
            ...(failure === 'policy' && { policy_revision: '3' }),
            ...(failure === 'source' && { generation_id: '9'.repeat(64) }),
          },
        };
      }
      api.searchServiceAssemblies.mockImplementation(() => response('assemblies', base));
      api.queryInventory.mockImplementation(({ body }) =>
        body.column_filters
          ? response('exact', page([stock('UVI-7')]).data)
          : response('sample', page([], 101).data),
      );
      api.searchOpenSalesOrders.mockImplementation(() => response('orders', page([]).data));
      await expect(find(controller.signal)).rejects.toThrow();
    }
  }
});

it('uses only the visible Book picker page for both directions of every Shift range', () => {
  const ids = ['SO3', 'SO1', 'SO4', 'SO2'];
  for (let mask = 0; mask < 16; mask++) {
    for (let anchor = 0; anchor < ids.length; anchor++) {
      for (let end = 0; end < ids.length; end++) {
        const page = {};
        const initial = ids.filter((_, i) => mask & (1 << i));
        const selected = ['OTHER', ...initial];
        const register = vi.fn<(toggle: ReturnType<typeof usePickerSelection>) => void>();
        function Picker() {
          const onToggle = usePickerSelection(selected, (next, generation) => {
            expect(generation).toBe('current');
            // Preserve the hook's anchor across actions, supplying the next controlled value.
            selected.splice(0, selected.length, ...next);
          });
          register(onToggle);
          return null;
        }
        renderToStaticMarkup(createElement(Picker));
        const [[toggle]] = register.mock.calls;
        toggle(page, 'current', ids, ids[anchor]);
        expect(selected.includes(ids[anchor])).toBe(!initial.includes(ids[anchor]));
        toggle(page, 'current', ids, ids[end], true);
        for (let i = 0; i < ids.length; i++) {
          const between = (i - anchor) * (i - end) <= 0;
          expect(selected.includes(ids[i])).toBe(
            between ? !initial.includes(ids[anchor]) : initial.includes(ids[i]),
          );
        }
        expect(selected[0]).toBe('OTHER');
        expect(new Set(selected).size).toBe(selected.length);
        const before = [...selected];
        toggle({}, 'current', ids, ids[end], true);
        expect(selected).toEqual(
          before.includes(ids[end])
            ? before.filter((id) => id !== ids[end])
            : [...before, ids[end]],
        );
      }
    }
  }
});

it('keeps Book entry and selection actions labelled at both picker limits', () => {
  const noop = () => {};
  for (const sales of [false, true]) {
    for (const disabled of [true, false]) {
      const guide = renderToStaticMarkup(
        createElement(BookSelectionGuide, { sales, disabled, find: noop, enter: noop }),
      );
      expect(guide).toContain(sales ? 'Find an order' : 'Find an aerial');
      expect(guide).toContain('Paste numbers');
      expect(guide.match(/<button[^>]*disabled/g) ?? []).toHaveLength(disabled ? 2 : 0);
      for (const length of [1, 500]) {
        const numbers = Array.from({ length }, (_, i) => 'ORDER-' + i);
        const html = renderToStaticMarkup(
          createElement(BookSelectedNumbers, {
            numbers,
            sales,
            disabled,
            clearDisabled: disabled,
            clear: noop,
            remove: noop,
          }),
        );
        expect(html).toContain(length + ' selected');
        expect(html).toContain('aria-expanded="false"');
        expect(html).toContain('Clear selection');
        expect(html).not.toContain('ORDER-0');
      }
    }
  }
});
