import { readServiceBook } from './client';
import { checkBookAccess, sameBookBasis } from './bookBasis';
import type { BookComponentPage, BookWorkResponse } from './generated/types.gen';

export type ConfirmedBookType = { type: string | null; revision: string };

export class BookPageUnavailable extends Error {}

export function createPageReader(
  book: BookWorkResponse,
  initialPage: BookComponentPage | null | undefined,
  onAccessLost: () => void,
  replacing = false,
) {
  const pages = new Map<string, BookComponentPage>();
  if (initialPage) pages.set('0::0', initialPage);
  // The ordinary native lane has two slots. Leave one for concurrent Inventory
  // reads when updating already-expanded branches after a part-type change.
  const browsing = book.state === 'running';
  const lanes = Array.from({ length: browsing || replacing ? 1 : 2 }, () => Promise.resolve());
  let nextLane = 0;
  return (packet: number, path: string, offset: number, signal: AbortSignal) => {
    if (signal.aborted) return Promise.reject(signal.reason);
    const key = `${packet}:${path}:${offset}`;
    const cached = pages.get(key);
    if (cached) return Promise.resolve(cached);
    const lane = nextLane;
    nextLane = (lane + 1) % lanes.length;
    const request = lanes[lane].then(async () => {
      signal.throwIfAborted();
      const { data, response } = await readServiceBook({
        headers: { 'X-PCMRP-Contract': 'companion-v1' },
        body: {
          job_id: book.job_id,
          components: { packet, path: path ? path.split('/').map(Number) : [], offset },
          ...(browsing && { wait_for: 'components' }),
        },
        signal,
      });
      signal.throwIfAborted();
      checkBookAccess({ response, data }, book.context, onAccessLost);
      if (!response || response.status >= 500) throw new BookPageUnavailable();
      const page =
        data?.state === 'completed' && data.reviewed?.preparation_id === book.job_id
          ? data.reviewed.components
          : browsing && data?.state === 'running' && !data.reviewed
            ? data.planned_components
            : null;
      if (
        response.status !== 200 ||
        data?.contract !== 'companion-v1' ||
        !sameBookBasis(book, data) ||
        !page
      ) {
        throw new Error('Unable to load components from this Book.');
      }
      pages.set(key, page);
      return page;
    });
    lanes[lane] = request.then(
      () => {},
      () => {},
    );
    return request;
  };
}

type Expansion = 'top' | 'all' | 'none';
export type BookTreeLayout = {
  packet: number;
  showDetails: boolean;
  expansion: { mode: Expansion; toggled: Set<string> };
  offsets: Map<string, number>;
  anchor?: { path: string; part: string; top: number; left: number };
};

export function confirmedBookType(
  receipt: ConfirmedBookType | undefined,
  revision: string | undefined,
) {
  return receipt && revision && BigInt(receipt.revision) > BigInt(revision)
    ? receipt.type
    : undefined;
}

function scrollPanel(row: HTMLTableRowElement) {
  // At narrow widths the selection and the review scroll together in .book-body.
  for (const selector of ['.book-workspace-scroll', '.book-body']) {
    const panel = row.closest(selector);
    if (panel && ['auto', 'scroll'].includes(getComputedStyle(panel).overflowY)) return panel;
  }
  return row.ownerDocument.scrollingElement ?? row.ownerDocument.documentElement;
}

export function bookAnchorReader(row: HTMLTableRowElement, path: string, part: string) {
  return () => {
    if (!row.isConnected) return undefined;
    const panel = scrollPanel(row);
    return {
      path,
      part,
      top: row.getBoundingClientRect().top - panel.getBoundingClientRect().top,
      left: row.closest('.bom-overflow')?.scrollLeft ?? 0,
    };
  };
}

export function restoreBookAnchor(
  row: HTMLTableRowElement,
  anchor: NonNullable<BookTreeLayout['anchor']>,
) {
  const panel = scrollPanel(row);
  panel.scrollTop +=
    row.getBoundingClientRect().top - panel.getBoundingClientRect().top - anchor.top;
  const table = row.closest('.bom-overflow');
  if (table) table.scrollLeft = anchor.left;
}
