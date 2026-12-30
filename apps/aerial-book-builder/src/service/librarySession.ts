import { queryLibrary, readLibraryStatus } from './client';
import type {
  LibraryItem,
  LibraryPageResponse,
  LibraryStatusResponse,
} from './generated/types.gen';
import { canonicalUuid, isContext, record, sameContext } from '../lib/remoteProtocol';

const headers = { 'X-PCMRP-Contract': 'companion-v1' } as const;
const PAGE_SIZE = 100;
const printable = (value: string) => [...value].every((char) => char.codePointAt(0)! >= 32);
const MAX_ITEMS = 20_000;
const nil = '00000000-0000-0000-0000-000000000000';
const digest = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const identity = (value: unknown): value is string => canonicalUuid(value) && value !== nil;
const exact = (value: Record<string, unknown>, keys: string) =>
  Object.keys(value).sort().join() === keys;

export function validLibraryStatus(
  value: unknown,
  instance: string,
): value is LibraryStatusResponse {
  return (
    record(value) &&
    exact(value, 'configured,context,contract,generation_id,observed_at,resource_id') &&
    value.contract === 'companion-v1' &&
    isContext(value.context) &&
    value.context.instance_id === instance &&
    (value.configured === false
      ? value.resource_id === null && value.generation_id === null && value.observed_at === null
      : value.configured === true &&
        identity(value.resource_id) &&
        (value.generation_id === null
          ? value.observed_at === null
          : digest(value.generation_id) &&
            typeof value.observed_at === 'string' &&
            value.observed_at.length <= 64 &&
            Number.isFinite(Date.parse(value.observed_at))))
  );
}

function validItem(value: unknown): value is LibraryItem {
  return (
    record(value) &&
    exact(value, 'byte_length,filename,item_id,page_count,sha256') &&
    typeof value.item_id === 'string' &&
    value.item_id.length > 0 &&
    [...value.item_id].length <= 512 &&
    printable(value.item_id) &&
    typeof value.filename === 'string' &&
    value.filename.length > 0 &&
    [...value.filename].length <= 255 &&
    digest(value.sha256) &&
    Number.isSafeInteger(value.byte_length) &&
    (value.byte_length as number) > 0 &&
    (value.byte_length as number) <= 64 * 1024 * 1024 &&
    Number.isSafeInteger(value.page_count) &&
    (value.page_count as number) > 0
  );
}

export function validLibraryPage(
  value: unknown,
  selected: LibraryStatusResponse,
  offset: number,
): value is LibraryPageResponse {
  if (
    !record(value) ||
    !exact(value, 'context,contract,generation_id,items,next_offset,resource_id,total')
  )
    return false;
  if (
    value.contract !== 'companion-v1' ||
    !isContext(value.context) ||
    !sameContext(value.context, selected.context) ||
    value.resource_id !== selected.resource_id ||
    value.generation_id !== selected.generation_id ||
    !Array.isArray(value.items) ||
    value.items.length > PAGE_SIZE ||
    !value.items.every(validItem) ||
    new Set(value.items.map((item) => item.item_id)).size !== value.items.length ||
    !Number.isSafeInteger(value.total) ||
    (value.total as number) < 0 ||
    (value.total as number) > MAX_ITEMS
  )
    return false;
  const count = Math.min(PAGE_SIZE, Math.max(0, (value.total as number) - offset));
  return (
    value.items.length === count &&
    value.next_offset === (offset + count < (value.total as number) ? offset + count : null)
  );
}

export type LibraryView = {
  status: LibraryStatusResponse;
  page: LibraryPageResponse;
  query: string;
  offset: number;
};
export type LibraryState = {
  view: LibraryView | null;
  loading: boolean;
  online: boolean;
  blocked: boolean;
  message: string;
};

/** Explicit browse/refresh, one active read sequence, no polling or transfer retries. */
export class LibrarySession {
  private readonly listeners = new Set<() => void>();
  private active = false;
  private running = false;
  private queuedRefresh = false;
  private epoch = 0;
  private state: LibraryState = {
    view: null,
    loading: false,
    online: false,
    blocked: false,
    message: '',
  };
  private readonly instance: string;
  private readonly initialQuery: string;
  constructor(instance: string, initialQuery = '') {
    this.initialQuery = initialQuery;
    this.instance = instance;
    if (!identity(instance)) throw new Error('Invalid library enrollment');
  }
  getSnapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private update(change: Partial<LibraryState>) {
    this.state = { ...this.state, ...change };
    this.listeners.forEach((listener) => listener());
  }
  denyAccess = () => {
    this.epoch++;
    this.queuedRefresh = false;
    this.update({
      view: null,
      online: false,
      blocked: true,
      message: 'Drawing access is unavailable. Reopen the app after access is restored.',
    });
  };
  start = () => {
    this.active = true;
    void this.refresh();
    return () => {
      this.active = false;
      this.epoch++;
      this.queuedRefresh = false;
    };
  };
  refresh = async () => {
    if (!this.active || this.state.blocked) return;
    if (this.running) {
      this.queuedRefresh = true;
      return;
    }
    await this.read(true, this.state.view?.query ?? this.initialQuery, 0);
  };
  search = (query: string) => this.read(false, query, 0);
  page = (offset: number) => this.read(false, this.state.view?.query ?? '', offset);

  private async read(refresh: boolean, query: string, offset: number) {
    if (
      !this.active ||
      this.running ||
      this.state.blocked ||
      [...query].length > 256 ||
      !printable(query) ||
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      offset > MAX_ITEMS
    )
      return;
    const epoch = this.epoch;
    this.running = true;
    this.update({ loading: true, message: '' });
    const current = () => this.active && epoch === this.epoch;
    const refuse = this.denyAccess;
    try {
      let status = this.state.view?.status;
      if (refresh || !status) {
        const result = await readLibraryStatus({ headers, body: {} });
        if (!current()) return;
        if (result.response?.status === 401 || result.response?.status === 403) {
          refuse();
          return;
        }
        if (!result.response?.ok || !validLibraryStatus(result.data, this.instance))
          throw new Error('Unavailable library');
        status = result.data;
        if (this.state.view && !sameContext(status.context, this.state.view.status.context)) {
          refuse();
          return;
        }
        if (!status.configured || status.generation_id === null) {
          this.update({
            view: null,
            online: true,
            message: status.configured
              ? 'No drawing library has been published yet.'
              : 'The drawing library is not set up yet.',
          });
          return;
        }
      }
      const result = await queryLibrary({
        headers,
        body: {
          resource_id: status.resource_id!,
          generation_id: status.generation_id!,
          query: query.trim().replace(/\.pdf$/i, ''),
          offset,
          limit: PAGE_SIZE,
        },
      });
      if (!current()) return;
      if (result.response?.status === 401 || result.response?.status === 403) {
        refuse();
        return;
      }
      if (
        result.data &&
        isContext(result.data.context) &&
        !sameContext(result.data.context, status.context)
      ) {
        refuse();
        return;
      }
      if (!result.response?.ok || !validLibraryPage(result.data, status, offset))
        throw new Error('Unavailable drawings');
      this.update({ view: { status, page: result.data, query, offset }, online: true });
    } catch {
      if (current())
        this.update({
          online: false,
          message:
            'The selected library is unavailable. Last received results are kept; refresh to reconnect. Downloaded copies can still be opened.',
        });
    } finally {
      this.running = false;
      this.update({ loading: false });
      if (this.active && this.queuedRefresh) {
        this.queuedRefresh = false;
        void this.refresh();
      }
    }
  }
}
