import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { queryLibrary, readLibraryStatus } from './client';
import { LibrarySession, validLibraryPage, validLibraryStatus } from './librarySession';
import type { LibraryPageResponse, LibraryStatusResponse } from './generated/types.gen';

vi.mock('./client', () => ({ queryLibrary: vi.fn(), readLibraryStatus: vi.fn() }));
const query = vi.mocked(queryLibrary);
const status = vi.mocked(readLibraryStatus);
const instance = '11111111-1111-4111-8111-111111111111';
const resource = '22222222-2222-4222-8222-222222222222';
const context = { instance_id: instance, actor_sid: 'S-1-5-21-1-2-3-1001' };
const stops: (() => void)[] = [];
function selected(generation = 'a'): LibraryStatusResponse {
  return {
    contract: 'companion-v1',
    context,
    configured: true,
    resource_id: resource,
    generation_id: generation.repeat(64),
    observed_at: '2026-10-29T12:00:00Z',
  };
}
function page(offset = 0, total = 103, generation = 'a'): LibraryPageResponse {
  const count = Math.min(100, Math.max(0, total - offset));
  return {
    contract: 'companion-v1',
    context,
    resource_id: resource,
    generation_id: generation.repeat(64),
    total,
    next_offset: offset + count < total ? offset + count : null,
    items: Array.from({ length: count }, (_, i) => ({
      item_id: `item-${offset + i}`,
      filename: `Drawing ${offset + i}.pdf`,
      sha256: 'c'.repeat(64),
      byte_length: 23,
      page_count: 1,
    })),
  };
}
function success<T>(data: T) {
  return {
    data,
    response: new Response('', { status: 200 }),
    request: new Request('https://fixture.invalid'),
  };
}
async function session() {
  const value = new LibrarySession(instance);
  stops.push(value.start());
  await vi.waitFor(() => expect(value.getSnapshot().online).toBe(true));
  return value;
}
beforeEach(() => {
  vi.resetAllMocks();
  status.mockResolvedValue(success(selected()));
  query.mockResolvedValue(success(page()));
});
afterEach(() => {
  stops.splice(0).forEach((stop) => stop());
});

it('pins browsing and paging until explicit refresh selects the new generation', async () => {
  const value = await session();
  status.mockResolvedValue(success(selected('b')));
  query.mockResolvedValue(success(page(100)));
  await value.page(100);
  expect(query.mock.lastCall?.[0].body).toMatchObject({
    generation_id: 'a'.repeat(64),
    offset: 100,
    limit: 100,
  });
  expect(status).toHaveBeenCalledTimes(1);
  expect(value.getSnapshot().view?.offset).toBe(100);
  query.mockResolvedValue(success(page(0, 1)));
  await value.search('Drawing 3');
  expect(query.mock.lastCall?.[0].body).toMatchObject({
    generation_id: 'a'.repeat(64),
    query: 'Drawing 3',
    offset: 0,
  });
  query.mockResolvedValue(success(page(0, 1, 'b')));
  await value.refresh();
  expect(value.getSnapshot().view?.page.generation_id).toBe('b'.repeat(64));
  expect(value.getSnapshot().view?.query).toBe('Drawing 3');
});

it('searches a pasted complete PDF filename using the library stem and preserves the entered name', async () => {
  const value = await session();
  await value.search('701-0514 Drawing.PDF');
  expect(query.mock.lastCall?.[0].body?.query).toBe('701-0514 Drawing');
  expect(value.getSnapshot().view?.query).toBe('701-0514 Drawing.PDF');
});

it('keeps the exact last view on disconnection and reconnects without substituting content', async () => {
  const value = await session();
  const previous = value.getSnapshot().view;
  status.mockRejectedValue(new Error('offline'));
  await value.refresh();
  expect(value.getSnapshot()).toMatchObject({
    view: previous,
    online: false,
    blocked: false,
    loading: false,
  });
  expect(value.getSnapshot().message).toContain('Last received results');
  status.mockResolvedValue(success(selected()));
  await value.refresh();
  expect(value.getSnapshot().online).toBe(true);
});

it.each([401, 403])('clears results and blocks on access refusal %i', async (code) => {
  const value = await session();
  query.mockResolvedValue({
    data: undefined,
    error: { error: 'forbidden' },
    response: new Response('', { status: code }),
    request: new Request('https://fixture.invalid'),
  });
  await value.search('new');
  expect(value.getSnapshot()).toMatchObject({ view: null, blocked: true, online: false });
  const count = query.mock.calls.length;
  await value.refresh();
  expect(query).toHaveBeenCalledTimes(count);
});

it('blocks a changed actor even on a successful pinned page', async () => {
  const value = await session();
  query.mockResolvedValue(
    success({ ...page(), context: { ...context, actor_sid: 'S-1-5-21-1-2-3-1002' } }),
  );
  await value.search('new');
  expect(value.getSnapshot()).toMatchObject({ blocked: true, view: null });
});

it.each([false, true])('shows setup/publication absence explicitly (%s)', async (configured) => {
  status.mockResolvedValue(
    success({
      ...selected(),
      configured,
      resource_id: configured ? resource : null,
      generation_id: null,
      observed_at: null,
    }),
  );
  const value = await session();
  expect(value.getSnapshot().view).toBeNull();
  expect(value.getSnapshot().message).toContain(configured ? 'published' : 'set up');
  expect(query).not.toHaveBeenCalled();
});

it('rejects mixed generations, malformed pages and wrong instance/status shapes', () => {
  expect(validLibraryStatus(selected(), instance)).toBe(true);
  expect(validLibraryStatus({ ...selected(), configured: false }, instance)).toBe(false);
  expect(validLibraryStatus({ ...selected(), observed_at: 'invalid' }, instance)).toBe(false);
  expect(validLibraryStatus(selected(), resource)).toBe(false);
  expect(validLibraryPage(page(), selected(), 0)).toBe(true);
  for (const change of [
    { generation_id: 'b'.repeat(64) },
    { next_offset: null },
    { total: 20_001 },
    { items: [] },
    { extra: 'path' },
  ]) {
    expect(validLibraryPage({ ...page(), ...change }, selected(), 0)).toBe(false);
  }
  const duplicated = page();
  duplicated.items[1] = duplicated.items[0];
  expect(validLibraryPage(duplicated, selected(), 0)).toBe(false);
  const invalid = page();
  invalid.items[0].byte_length = 64 * 1024 * 1024 + 1;
  expect(validLibraryPage(invalid, selected(), 0)).toBe(false);
});

it('never follows a newer generation returned for an older page', async () => {
  const value = await session();
  const old = value.getSnapshot().view;
  query.mockResolvedValue(success(page(0, 1, 'b')));
  await value.search('new');
  expect(value.getSnapshot()).toMatchObject({ online: false, view: old });
});

it('does not overlap reads and ignores a completed prior mount before one fresh read', async () => {
  let resolve!: (value: ReturnType<typeof success<LibraryStatusResponse>>) => void;
  status.mockImplementationOnce(
    () =>
      new Promise<ReturnType<typeof success<LibraryStatusResponse>>>((done) => {
        resolve = done;
      }),
  );
  const value = new LibrarySession(instance);
  const firstStop = value.start();
  firstStop();
  stops.push(value.start());
  await value.search('must not overlap');
  expect(status).toHaveBeenCalledTimes(1);
  expect(query).not.toHaveBeenCalled();
  resolve(success(selected('b')));
  await vi.waitFor(() => expect(value.getSnapshot().online).toBe(true));
  expect(status).toHaveBeenCalledTimes(2);
  expect(query).toHaveBeenCalledTimes(1);
  expect(value.getSnapshot().view?.status.generation_id).toBe('a'.repeat(64));
});
