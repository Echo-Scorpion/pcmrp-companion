import { beforeEach, expect, it, vi } from 'vitest';
import { afterWrite, cacheClear, cacheGet, cacheSet, deduplicatedFetch } from './sidecarCache';

beforeEach(cacheClear);

it('keeps inventory fresh when Purchasing takes or releases its Find shortcut', () => {
  cacheSet('query_inventory', {}, ['stock']);
  afterWrite('service.ui.purchasing-find');
  expect(cacheGet('query_inventory')?.fresh).toBe(true);
});

it.each([
  'cancel_production_book_remaining',
  'cancel_production_document_job',
  'retry_production_document_job',
  'reprint_production_document_job',
])('%s refreshes print evidence without invalidating Inventory', (method) => {
  cacheSet('query_inventory', {}, ['unchanged stock']);
  cacheSet('get_production_document_delivery', {}, ['old delivery']);
  afterWrite(method);
  expect(cacheGet('query_inventory')?.fresh).toBe(true);
  expect(cacheGet('get_production_document_delivery')?.fresh).toBe(false);
});

it('keeps ordered Book selections distinct', () => {
  cacheSet('explode_bom', { aerials: ['A', 'B'] }, ['tree A', 'tree B']);
  expect(cacheGet('explode_bom', { aerials: ['B', 'A'] })).toBeNull();
});

it('does not publish an old read as fresh after a source refresh', async () => {
  let finish!: (value: string) => void;
  const old = deduplicatedFetch(
    'query_inventory',
    {},
    () =>
      new Promise<string>((resolve) => {
        finish = resolve;
      }),
  );
  afterWrite('refresh_data');
  finish('old stock');
  await old;
  expect(cacheGet('query_inventory')).toBeNull();
});

it('keeps a replacement request alive when the cleared request finishes', async () => {
  let finishOld!: (value: string) => void;
  let finishNew!: (value: string) => void;
  const old = deduplicatedFetch(
    'query_inventory',
    {},
    () =>
      new Promise<string>((resolve) => {
        finishOld = resolve;
      }),
  );
  cacheClear();
  const current = deduplicatedFetch(
    'query_inventory',
    {},
    () =>
      new Promise<string>((resolve) => {
        finishNew = resolve;
      }),
  );
  finishOld('old stock');
  await old;
  const extra = vi.fn(async () => 'unnecessary request');
  expect(deduplicatedFetch('query_inventory', {}, extra)).toBe(current);
  expect(extra).not.toHaveBeenCalled();
  finishNew('new stock');
  await current;
  expect(cacheGet('query_inventory')?.data).toBe('new stock');
});

it('matches JSON request identity across nested selections with ordered, empty and nullable entries', () => {
  const values: unknown[] = [
    null,
    'null',
    false,
    0,
    1,
    '',
    'a,b',
    'A',
    'B',
    [],
    [null],
    { a: 1, b: [0] },
  ];
  const params: Record<string, unknown>[] = [
    {},
    { selected: [] },
    { selected: [null] },
    { selected: [undefined] },
    { selected: Array(1) },
    { selected: undefined },
    { sort: 'part', selected: [{ a: 1, b: [0] }] },
    { selected: [{ b: [0], a: 1 }], sort: 'part' },
    ...values.flatMap((a) => [{ selected: [a] }, ...values.map((b) => ({ selected: [a, b] }))]),
  ];
  // Independent model. Use the wire encoding and an explicit field order for this finite domain.
  const normalized = params.map((p) => JSON.stringify(p, ['selected', 'sort', 'a', 'b']));
  for (const [i, p] of params.entries()) {
    cacheClear();
    cacheSet('explode_bom', p, i);
    expect(cacheGet('get_production_orders_data', p)).toBeNull();
    const matches = params.flatMap((other, j) =>
      cacheGet('explode_bom', other)?.data === i ? [j] : [],
    );
    const expected = normalized.flatMap((other, j) => (other === normalized[i] ? [j] : []));
    expect(matches, 'request ' + i).toEqual(expected);
  }
});

it('only shares in-flight requests with the same ordered selection and nested options', async () => {
  const calls = vi.fn(async (index: number) => index);
  const requests = [[], [null], [undefined], ['X', 'Y'], ['Y', 'X'], ['X', 'Y']];
  const reads = requests.map((selected, i) =>
    deduplicatedFetch(
      'explode_bom',
      i % 2
        ? { selected, filters: { a: true, b: null } }
        : { filters: { b: null, a: true }, selected },
      () => calls(i),
    ),
  );
  expect(await Promise.all(reads)).toEqual([0, 1, 1, 3, 4, 3]);
  expect(calls).toHaveBeenCalledTimes(4);
});

it('refreshes type choices, plans and book membership together after a complete type move', () => {
  const reads = ['list_part_types', 'query_inventory', 'get_production_orders_data', 'explode_bom'];
  for (const method of [...reads, 'list_print_jobs']) cacheSet(method, {}, ['sample']);
  afterWrite('reorder_part_types');
  for (const method of reads) expect(cacheGet(method)?.fresh).toBe(false);
  expect(cacheGet('list_print_jobs')?.fresh).toBe(true);
});
