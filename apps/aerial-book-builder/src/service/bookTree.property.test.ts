import { afterEach, expect, it, vi } from 'vitest';
import {
  bookAnchorReader,
  BookPageUnavailable,
  confirmedBookType,
  createPageReader,
  restoreBookAnchor,
} from './bookTree';
import { bookJob, bookPage } from './bookTestFixtures';

const read = vi.hoisted(() => vi.fn());
vi.mock('./client', () => ({ readServiceBook: read }));

afterEach(() => {
  vi.unstubAllGlobals();
  read.mockReset();
});

it('restores the latest Book component offset in the workspace, stacked body or document', () => {
  vi.stubGlobal('getComputedStyle', (element: { overflowY: string }) => element);
  for (const owner of ['inner', 'outer', 'document'] as const) {
    for (const movement of [-100, 0, 75.5]) {
      for (const inserted of [-53, -45, 0, 34.25, 72]) {
        const panel = (name: string) => ({
          scrollTop: 300,
          overflowY: name === owner ? 'auto' : 'visible',
          getBoundingClientRect: () => ({ top: 124 }),
        });
        const inner = panel('inner');
        const outer = panel('outer');
        const document = panel('document');
        const table = { scrollLeft: 0 };
        const viewport = { inner, outer, document }[owner];
        let content = 550;
        const row = {
          isConnected: true,
          ownerDocument: { scrollingElement: document },
          closest: (selector: string) =>
            selector === '.bom-overflow' ? table : selector === '.book-body' ? outer : inner,
          getBoundingClientRect: () => ({ top: 124 + content - viewport.scrollTop }),
        };
        const element = row as unknown as HTMLTableRowElement;
        const snapshot = bookAnchorReader(element, '0/1', 'FRAME');
        // Scroll after clicking, while the replacement review is in transit.
        viewport.scrollTop += movement;
        table.scrollLeft = 85.5;
        const top = row.getBoundingClientRect().top;
        const anchor = snapshot()!;
        content += inserted;
        table.scrollLeft = 0;
        restoreBookAnchor(element, anchor);
        expect(row.getBoundingClientRect().top, owner).toBe(top);
        expect(table.scrollLeft).toBe(85.5);
        for (const untouched of [inner, outer, document].filter((p) => p !== viewport))
          expect(untouched.scrollTop).toBe(300);
        row.isConnected = false;
        expect(snapshot()).toBeUndefined();
      }
    }
  }
});

it('overlays a confirmed Book type only until each branch reaches the receipt revision', () => {
  for (const start of [1n, 9007199254740991n, 9223372036854775804n]) {
    for (const type of [null, 'FAB', 'SUB ASSEMBLY']) {
      for (let branch = 0; branch < 4; branch++) {
        for (let edit = 0; edit < 4; edit++) {
          const receipt = { type, revision: String(start + BigInt(edit)) };
          expect(confirmedBookType(receipt, String(start + BigInt(branch)))).toBe(
            edit > branch ? type : undefined,
          );
        }
      }
    }
  }
});

it('serves only the requested Book packet, ancestor path and page, reserving capacity for edits', async () => {
  for (const mode of ['ready', 'planned', 'replacing']) {
    const book = bookJob();
    const planned = mode === 'planned';
    const first = bookPage();
    const reader = createPageReader(
      planned ? { ...book, state: 'running', reviewed: null, planned_components: first } : book,
      first,
      vi.fn(),
      mode === 'replacing',
    );
    let active = 0;
    let peak = 0;
    const reads: string[] = [];
    read.mockImplementation(async ({ body }) => {
      active++;
      peak = Math.max(peak, active);
      const { packet, path, offset } = body.components;
      const identity = JSON.stringify([packet, path, offset]);
      reads.push(identity);
      expect(body.job_id).toBe(book.job_id);
      expect(body.wait_for).toBe(planned ? 'components' : undefined);
      await Promise.resolve();
      active--;
      const page = { ...first, first_unit: identity };
      return {
        response: { status: 200 },
        data: planned
          ? { ...book, state: 'running', reviewed: null, planned_components: page }
          : { ...book, reviewed: { ...book.reviewed, components: page } },
      };
    });
    const { signal } = new AbortController();
    const work = [];
    for (const packet of [0, 1]) {
      for (const path of [[], [1], [10], [1, 0], [0, 1]]) {
        for (const offset of [0, 100, 200]) {
          work.push({ packet, path, offset });
        }
      }
    }
    for (const batch of [work, [...work].reverse()]) {
      await Promise.all(
        batch.map(async ({ packet, path, offset }) => {
          const result = await reader(packet, path.join('/'), offset, signal);
          if (!packet && !path.length && !offset) expect(result).toBe(first);
          else expect(result.first_unit).toBe(JSON.stringify([packet, path, offset]));
        }),
      );
      expect(reads).toHaveLength(work.length - 1);
      expect(new Set(reads).size).toBe(work.length - 1);
      expect(peak).toBe(mode === 'ready' ? 2 : 1);
    }
  }
});

it('rejects mismatched, denied and cancelled Book component replies without poisoning a retry', async () => {
  const book = bookJob();
  const { signal } = new AbortController();
  const valid = { response: { status: 200 }, data: book };
  for (const changed of [
    { contract: 'other' },
    { generation_id: '0'.repeat(64) },
    { policy_revision: '4' },
    { business_date: '2026-12-19' },
    { job_id: 'c'.repeat(32) },
    { operation: 'generate' },
    { reviewed: { ...book.reviewed, preparation_id: 'c'.repeat(32) } },
    { context: { ...book.context, actor_sid: book.context.actor_sid + '1' } },
    { context: { ...book.context, instance_id: 'other' } },
  ]) {
    const lost = vi.fn();
    const reader = createPageReader(book, undefined, lost);
    read
      .mockResolvedValueOnce({ ...valid, data: { ...book, ...changed } })
      .mockResolvedValueOnce(valid);
    await expect(reader(0, '1', 0, signal)).rejects.toThrow();
    expect(lost).toHaveBeenCalledTimes('context' in changed ? 1 : 0);
    await expect(reader(0, '1', 0, signal)).resolves.toBe(book.reviewed!.components);
  }
  for (const status of [401, 403, 426, 404, 503]) {
    const lost = vi.fn();
    const reader = createPageReader(book, undefined, lost, true);
    read.mockResolvedValueOnce({ response: { status } }).mockResolvedValueOnce(valid);
    const result = reader(0, '', 0, signal);
    if (status === 503) await expect(result).rejects.toBeInstanceOf(BookPageUnavailable);
    else await expect(result).rejects.toThrow();
    expect(lost).toHaveBeenCalledTimes([401, 403, 426].includes(status) ? 1 : 0);
    await expect(reader(0, '', 0, signal)).resolves.toBe(book.reviewed!.components);
  }
  const abort = new AbortController();
  const reader = createPageReader(book, bookPage(), vi.fn());
  read
    .mockImplementationOnce(() => {
      abort.abort();
      return valid;
    })
    .mockResolvedValueOnce(valid);
  await expect(reader(0, '0', 0, abort.signal)).rejects.toMatchObject({ name: 'AbortError' });
  await expect(reader(0, '', 0, abort.signal)).rejects.toMatchObject({ name: 'AbortError' });
  await expect(reader(0, '0', 0, signal)).resolves.toBe(book.reviewed!.components);
});
