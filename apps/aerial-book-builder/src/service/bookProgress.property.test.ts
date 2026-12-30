import { beforeEach, expect, it, vi } from 'vitest';
import { readBookProgress, readConfirmedBookSources, updateBookProgress } from './bookProgress';
import { bookJob, bookPage } from './bookTestFixtures';
import type { BookWorkResponse } from './generated/types.gen';
import { context, inventoryBasis } from './reportTestFixtures';

const api = vi.hoisted(() => ({
  readServiceBook: vi.fn(),
  readLibraryStatus: vi.fn(),
  pause: vi.fn(),
}));
vi.mock('./client', () => api);
vi.mock('../pilot/lifecycle', () => api);

const signal = () => new AbortController().signal;
beforeEach(() => {
  vi.resetAllMocks();
});

it('applies only newer progress for the selected Book and never reopens a terminal job', () => {
  const completed = bookJob();
  const working = {
    ...completed,
    reviewed: null,
    state: 'running',
    planned_components: bookPage(),
  } as const;
  const states: BookWorkResponse['state'][] = ['completed', 'cancelled', 'failed', 'uncertain'];
  for (const state of states) {
    const terminal: BookWorkResponse = {
      ...completed,
      state,
      reviewed: state === 'completed' ? completed.reviewed : null,
      error: state === 'failed' || state === 'uncertain' ? 'worker_lost' : null,
    };
    for (const start of [1n, 9007199254740991n]) {
      const jobs: BookWorkResponse[] = [
        { ...working, planned_components: null, state: 'queued', state_revision: String(start) },
        { ...working, state_revision: String(start + 1n) },
        { ...terminal, state_revision: String(start + 2n) },
      ];
      for (const order of [
        [0, 1, 2],
        [0, 2, 1],
        [1, 0, 2],
        [1, 2, 0],
        [2, 0, 1],
        [2, 1, 0],
      ]) {
        let current: BookWorkResponse | null = jobs[0];
        let high = 0;
        for (const event of order) {
          high = Math.max(high, event);
          current = updateBookProgress(current, jobs[event]);
          expect(current).toEqual(jobs[high]);
          expect(updateBookProgress(current, { ...jobs[event], job_id: '2'.repeat(32) })).toBe(
            current,
          );
          expect(updateBookProgress(null, jobs[event])).toBeNull();
        }
      }
    }
  }
});

it('downgrades only unsupported Book read options and remembers the negotiated status request', async () => {
  const book = bookJob();
  for (const stage of ['components', 'completion']) {
    const active: BookWorkResponse = {
      ...book,
      state: 'running',
      reviewed: null,
      planned_components: stage === 'completion' ? bookPage() : null,
    };
    for (const failures of [[], [400], [422], [400, 422], [422, 400], [400, 400], [422, 422]]) {
      const support = { wait: true, planned: true };
      const requests: unknown[] = [];
      api.readServiceBook.mockImplementation(({ body }) => {
        const status = failures[requests.length];
        requests.push(body);
        return status ? { response: { status } } : { response: { status: 200 }, data: book };
      });
      const deny = vi.fn();
      const plain = { job_id: book.job_id, components: {} };
      const forms = [
        { ...plain, wait_for: stage, wait_ms: 750 },
        { ...plain, wait_ms: 750 },
        plain,
      ];
      await expect(readBookProgress(active, support, signal(), deny)).resolves.toBe(book);
      expect(requests).toEqual(forms.slice(0, failures.length + 1));
      await expect(readBookProgress(active, support, signal(), deny)).resolves.toBe(book);
      expect(requests.slice(failures.length + 1)).toEqual([forms[failures.length]]);
      expect(deny).not.toHaveBeenCalled();
    }
  }
});

it('rejects access loss, unavailable reads and superseded Books at each progress stage', async () => {
  const job = bookJob();
  for (const drop of [0, 1, 2]) {
    for (const fault of [
      401,
      403,
      426,
      404,
      500,
      503,
      'cancel',
      'identity',
      'generation',
      'policy',
      'day',
      'operation',
    ]) {
      const support = { wait: true, planned: true };
      const stop = new AbortController();
      const deny = vi.fn();
      let count = 0;
      api.readServiceBook.mockImplementation(() => {
        if (count++ < drop) return { response: { status: 422 } };
        if (typeof fault === 'number') return { response: { status: fault } };
        if (fault === 'cancel') stop.abort();
        return {
          response: { status: 200 },
          data: {
            ...job,
            ...(fault === 'identity' && { context: { ...context, actor_sid: 'other' } }),
            ...(fault === 'policy' && { policy_revision: '7' }),
            ...(fault === 'day' && { business_date: '2026-12-16' }),
            ...(fault === 'generation' && { generation_id: '1'.repeat(64) }),
            ...(fault === 'operation' && { operation: 'generate' }),
          },
        };
      });
      await expect(
        readBookProgress({ ...job, state: 'running', reviewed: null }, support, stop.signal, deny),
      ).rejects.toThrow();
      expect(count).toBe(drop + 1);
      expect(deny).toHaveBeenCalledTimes(
        fault === 'identity' || [401, 403, 426].includes(Number(fault)) ? 1 : 0,
      );
      expect(support).toEqual({ wait: drop < 2, planned: drop === 0 });
    }
  }
});

it('joins a confirmed Book type edit only to a current permitted view within three reads', async () => {
  for (const refreshMisses of [0, 1, 2, 3]) {
    for (const libraryMisses of [0, 1, 2, 3]) {
      const view = {
        ...inventoryBasis(),
        role: 'Administrator' as const,
        policy_revision: '9007199254740992',
      };
      let refreshes = 0;
      let reads = 0;
      const session = {
        denyAccess: vi.fn(),
        getSnapshot: () => ({ blocked: false, online: refreshes > 0, view }),
        refreshPolicy: async () => {
          if (++refreshes > refreshMisses) view.policy_revision = '9007199254740993';
          return refreshes > refreshMisses;
        },
      };
      api.readLibraryStatus.mockImplementation(() =>
        ++reads > libraryMisses ? { data: { context } } : { response: { status: 503 } },
      );
      const result = readConfirmedBookSources(
        session,
        context,
        '9007199254740993',
        () => true,
        signal(),
      );
      if (refreshMisses + libraryMisses < 3) {
        const [source] = await result;
        expect(source.data.policy_revision).toBe('9007199254740993');
        expect(reads).toBe(libraryMisses + 1);
      } else {
        await expect(result).rejects.toThrow('unavailable');
        expect(reads).toBe(3 - refreshMisses);
      }
      expect(refreshes).toBe(Math.min(3, refreshMisses + 1));
    }
  }
});

it('discards a confirmed Book refresh when selection, connection or authority changes during a read', async () => {
  for (const at of ['refresh', 'library']) {
    for (const fault of [
      'blocked',
      'different operator',
      'no grant',
      'selection',
      'cancel',
      'offline',
    ]) {
      const stop = new AbortController();
      const state = { online: false, blocked: false, view: inventoryBasis() };
      state.view.role = 'Administrator';
      let current = true;
      const change = () => {
        if (fault === 'blocked') state.blocked = true;
        if (fault === 'different operator')
          state.view.context = { ...context, actor_sid: 'different' };
        if (fault === 'no grant') state.view.role = 'Operator';
        if (fault === 'selection') current = false;
        if (fault === 'cancel') stop.abort();
        if (fault === 'offline') state.online = false;
      };
      const session = {
        denyAccess: vi.fn(),
        getSnapshot: () => state,
        refreshPolicy: async () => {
          state.online = true;
          if (at === 'refresh') change();
          return true;
        },
      };
      let reads = 0;
      api.readLibraryStatus.mockImplementation(() => {
        reads++;
        if (at === 'library') change();
        return { data: { context } };
      });
      await expect(
        readConfirmedBookSources(session, context, '1', () => current, stop.signal),
      ).rejects.toThrow();
      expect(reads).toBe(at === 'refresh' ? 0 : fault === 'offline' ? 3 : 1);
    }
  }
});
