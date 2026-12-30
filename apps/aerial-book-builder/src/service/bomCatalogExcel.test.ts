import { expect, it, vi } from 'vitest';
import { catalogWorkbook } from './bomCatalogExcel';
import { readBomWorkspace } from './engineeringWorkspaceClient';
import type { BomCatalogPage, BomCatalogRow } from './generated/types.gen';

vi.mock('./engineeringWorkspaceClient', () => ({ readBomWorkspace: vi.fn() }));
const reader = vi.mocked(readBomWorkspace);
const authority = { context: { instance_id: 'fixture', actor_sid: 'test' }, onAccessLost: vi.fn() };
const rows = Array.from(
  { length: 203 },
  (_, index): BomCatalogRow => ({
    part_number: String(index).padStart(6, '0'),
    description: '=A1',
    part_category: 'WELD',
    part_kind: 'A',
    has_source: true,
    source_revision: '01',
    draft_revision: 2,
    revision_label: '1.2',
    status: 'preliminary',
  }),
);
function page(parts: BomCatalogRow[]): BomCatalogPage {
  return { action: 'discover', rows: parts, total: rows.length };
}
const criteria = {
  sort: 'description',
  descending: true,
  filter: 'assemblies',
  category: 'WELD',
  status: 'preliminary',
  query: 'UPR & CIS',
} as const;
const run = () =>
  catalogWorkbook(
    authority,
    criteria,
    page(rows.slice(100)),
    100,
    new AbortController().signal,
    vi.fn(),
  );
it('exports every matching assembly in order, preserving source and preliminary revisions', async () => {
  reader
    .mockResolvedValueOnce(page(rows.slice(0, 200)))
    .mockResolvedValueOnce(page(rows.slice(200)));
  const [table, details] = (await run()).sheets;
  expect(reader).toHaveBeenLastCalledWith(
    authority,
    { action: 'discover', ...criteria, offset: 200, limit: 3 },
    expect.anything(),
  );
  expect(table.rows).toHaveLength(203);
  expect(table.rows.at(-1)).toEqual([
    '000202',
    '=A1',
    'WELD',
    'Assembly',
    '01',
    'Preliminary',
    '1.2',
  ]);
  expect(details.rows).toContainEqual(['Search', criteria.query]);
});
it.each(['changed', 'short', 'repeated', 'revised'])(
  'rejects a %s catalog page',
  async (reason) => {
    const other = page(rows.slice(200));
    if (reason === 'changed') other.total++;
    if (reason === 'short') other.rows.pop();
    if (reason === 'repeated') other.rows[0] = rows[0];
    if (reason === 'revised') other.rows[0] = { ...rows[200], revision_label: '1.3' };
    reader.mockResolvedValueOnce(page(rows.slice(0, 200))).mockResolvedValueOnce(other);
    await expect(run()).rejects.toThrow(/changed/i);
  },
);

it('honors cancellation before and after every catalog page including the final progress update', async () => {
  for (const total of [1, 199, 200, 201, 400, 401]) {
    const parts = Array.from({ length: total }, (_, i) => ({
      ...rows[0],
      part_number: String(i).padStart(6, '0'),
    }));
    const ends = parts.flatMap((_, i) => (i === total - 1 || (i + 1) % 200 === 0 ? [i + 1] : []));
    for (const stop of [0, ...ends, null]) {
      reader.mockReset();
      const controller = new AbortController();
      const published: number[] = [];
      for (let offset = 0; offset < total; offset += 200) {
        reader.mockResolvedValueOnce({ ...page(parts.slice(offset, offset + 200)), total });
      }
      if (stop === 0) controller.abort();
      const pending = catalogWorkbook(
        authority,
        criteria,
        null,
        0,
        controller.signal,
        (done, goal) => {
          expect(goal).toBe(total);
          published.push(done);
          if (done === stop) controller.abort();
        },
      );
      if (stop === null) {
        const book = await pending;
        expect(book.sheets[0].rows.map((r) => r[0])).toEqual(parts.map((r) => r.part_number));
      } else {
        await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
      }
      expect(published).toEqual(ends.filter((n) => stop === null || n <= stop));
      expect(reader).toHaveBeenCalledTimes(published.length);
    }
  }
});
