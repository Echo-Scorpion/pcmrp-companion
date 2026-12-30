import { readFileSync } from 'node:fs';
import { beforeEach, expect, it, vi } from 'vitest';
import { aerialPrefixes, searchBookRoots } from './BookAerialPicker.search';
import { assemblyPage, context } from './individualTestFixtures';

const api = vi.hoisted(() => ({
  searchServiceAssemblies: vi.fn(),
  searchOpenSalesOrders: vi.fn(),
  queryInventory: vi.fn(),
  readReportComponents: vi.fn(),
}));
vi.mock('./client', () => api);
const base = assemblyPage();
const search = (term: string) => searchBookRoots(term, context, new AbortController().signal);
const stock = (partno: string, descript: string) => ({ partno, descript, parttype: 'PURCHASED' });
const line = (part_number: string, description: string) => ({
  sales_order: 'SO-DEMO',
  customer: 'Customer',
  part_number,
  description,
});
const page = (items: unknown[], total = items.length) => ({
  data: { ...base, result: { total, items } },
});
beforeEach(() => {
  vi.resetAllMocks();
  api.searchServiceAssemblies.mockResolvedValue({
    data: { ...base, result: { ...base.result, items: [], total: 0 } },
  });
  api.searchOpenSalesOrders.mockResolvedValue(page([]));
  api.queryInventory.mockResolvedValue(page([]));
  api.readReportComponents.mockResolvedValue(page([]));
});

it('matches the aerial prefixes used by the production Book selection', () => {
  const models = readFileSync(
    new URL('../../../../python/pcmrp/models.py', import.meta.url),
    'utf8',
  );
  const declaration = models.match(/^AERIAL_PREFIXES\s*=\s*\(([^)]*)\)/m);
  expect(declaration).not.toBeNull();
  expect(aerialPrefixes).toEqual(
    [...declaration![1].matchAll(/["']([A-Z]+)["']/g)].map((match) => match[1]),
  );
});

it('returns a P aerial from the master, including a closed aerial; ordinary purchased inventory is excluded', async () => {
  api.queryInventory.mockResolvedValue(
    page([stock('UVI00042', 'Lift'), stock('BOLT', 'Lift bolt')]),
  );
  expect((await search('Lift')).items).toEqual([{ partno: 'UVI00042', descript: 'Lift' }]);
});
it('merges sales descriptions and assemblies, verifies sales-only parts, and counts duplicate order lines once', async () => {
  const asm = base.result.items[0];
  api.searchServiceAssemblies.mockResolvedValue({
    data: {
      ...base,
      result: { ...base.result, items: [{ ...asm, partno: '099001', parttype: 'WELD' }] },
    },
  });
  api.searchOpenSalesOrders.mockResolvedValue(
    page([
      line('UVI00042', 'Lift special'),
      line('UVI00042', 'Lift special'),
      line('KIT-1', 'Lift kit'),
      line('ARP00011', 'Lift missing'),
      line('UJN00077', 'Unrelated line on same sales order'),
    ]),
  );
  api.queryInventory
    .mockResolvedValueOnce(page([]))
    .mockResolvedValueOnce(page([stock('UVI00042', 'Model 35')]));
  expect((await search('Lift')).items.map((p) => p.partno)).toEqual(['UVI00042', '099001']);
  expect(api.queryInventory.mock.calls[1][0].body.column_filters.partno.values).toEqual([
    'UVI00042',
    'ARP00011',
  ]);
});
it('bounds broad searches, signals truncation, and avoids walking either catalog', async () => {
  api.queryInventory
    .mockResolvedValueOnce(page([stock('BOLT', 'Steel')], 30000))
    .mockResolvedValueOnce(page([]));
  api.searchOpenSalesOrders.mockResolvedValueOnce(page([line('KIT', 'Steel')], 5000));
  const result = await search('steel');
  expect(result.items).toEqual([]);
  expect(result.hasMore).toBe(true);
  expect(api.queryInventory).toHaveBeenCalledTimes(2);
  expect(api.queryInventory.mock.calls[1][0].body.column_filters.partno.values).toEqual(['STEEL']);
  expect(api.searchOpenSalesOrders).toHaveBeenCalledTimes(1);
});
it.each([
  ['UVI00077', 0, true],
  ['099002', 2, true],
  ['BOLT', 0, false],
] as const)(
  'checks exact %s outside a broad sample without admitting purchased hardware',
  async (part, count, eligible) => {
    api.queryInventory
      .mockResolvedValueOnce(page([stock('OTHER', part)], 10000))
      .mockResolvedValueOnce(page([stock(part, 'Master')]));
    api.readReportComponents.mockResolvedValue(page([], count));
    const result = await search(part);
    expect(result.items.map((row) => row.partno)).toEqual(eligible ? [part] : []);
    expect(api.readReportComponents).toHaveBeenCalledTimes(part.startsWith('UVI') ? 0 : 1);
  },
);
it.each(['generation', 'account'] as const)('discards mixed %s results', async (which) => {
  const mismatch = page([stock('UVI00042', 'Lift')]);
  if (which === 'generation') mismatch.data.generation_id = '0'.repeat(64);
  else mismatch.data.context = { ...context, actor_sid: 'S-1-5-21-1-2-3-1002' };
  api.queryInventory.mockResolvedValue(mismatch);
  await expect(search('Lift')).rejects.toThrow('source changed');
});
it('aborts an obsolete search even if its transport still returns a response', async () => {
  const abort = new AbortController();
  api.queryInventory.mockImplementation(async () => {
    abort.abort();
    return page([stock('UVI00042', 'Lift')]);
  });
  await expect(searchBookRoots('Lift', context, abort.signal)).rejects.toMatchObject({
    name: 'AbortError',
  });
});
