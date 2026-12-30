import { afterEach, expect, it, vi } from 'vitest';
import { createDispatchFixture, guideJobId } from '../../tests/e2e/dispatchFixture';
import { sidecarCall } from '../hooks/useSidecar';
import { DispatchSession } from './dispatchSession';
import type { DispatchJob } from './generated/types.gen';

vi.mock('../hooks/useSidecar', () => ({ sidecarCall: vi.fn() }));
afterEach(() => {
  vi.resetAllMocks();
});

const otherJob = 'WO-0000000000000002';
const revisions = ['same', 'concealed', 'moved', 'new-version', 'new-account'] as const;
type Revision = (typeof revisions)[number];

function shift() {
  const original = createDispatchFixture()(
    '/dispatch/job',
    JSON.stringify({ job_id: guideJobId }),
    '',
  ).data as DispatchJob;
  const { context, employee } = original;
  const storage = new Map<string, string>();
  const writes: { body: string; key: string }[] = [];
  let confirmed = 0;
  let revision: Revision = 'same';
  const page = new DispatchSession(
    context,
    false,
    {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => {
        storage.set(key, value);
      },
      removeItem: (key) => {
        storage.delete(key);
      },
    },
    () => {},
    () => {
      confirmed++;
    },
  );
  const reply = (data: unknown, status = 200) => ({
    status,
    bodyBase64: btoa(JSON.stringify(data)),
    headers: { 'Content-Type': 'application/json' },
  });
  vi.mocked(sidecarCall).mockImplementation(async (_method, params = {}) => {
    const raw = String(params.body);
    if (params.path === '/dispatch/job') {
      const { job_id } = JSON.parse(raw);
      const changed = job_id === guideJobId ? revision : 'same';
      if (changed === 'concealed') return reply({ error: 'not_found' }, 404);
      const operations = [1, 2].map((operation_id) => ({
        ...original.operations[0],
        assigned: operation_id !== 1 || changed !== 'moved',
        progress: { ...original.operations[0].progress, operation_id },
      }));
      return reply({
        ...original,
        job_id,
        operations,
        supervisor: false,
        version:
          changed === 'new-version' || (writes.length === 2 && job_id === guideJobId) ? '2' : '1',
        employee:
          changed === 'new-account' ? { ...employee, sid: 'S-1-5-21-1-2-3-9999' } : employee,
      });
    }
    if (params.path === '/dispatch/action') {
      writes.push({ body: raw, key: String(params.commandId) });
      if (writes.length === 1) throw new Error('Connection interrupted before acknowledgement');
      return reply({
        contract: 'companion-v1',
        context,
        kind: 'start',
        job_id: guideJobId,
        version: '2',
        at: original.as_of,
      });
    }
    if (params.path === '/dispatch/receipt') return reply({ error: 'not_found' }, 404);
    throw new Error('Unexpected route');
  });
  return {
    page,
    storage,
    writes,
    confirmations: () => confirmed,
    change: (next: Revision) => {
      revision = next;
    },
  };
}

it('only retries the original operation after a fresh assignment check at every recovery boundary', async () => {
  for (const boundary of ['back', 'receipt', 'retry'] as const) {
    for (const next of revisions) {
      const { page, storage, writes, confirmations, change } = shift();
      for (const id of [otherJob, guideJobId]) {
        await page.lookup(id);
        const draft = page.getSnapshot().draft!;
        draft.write('reason', 'Note for ' + id, 1, '');
      }
      expect(page.unsavedJobs).toBe(2);
      await page.change({
        kind: 'start',
        phase: 'rework',
        reason: 'Note for ' + guideJobId,
        operation_id: 1,
      });
      expect(confirmations()).toBe(0);
      expect(page.unsavedJobs).toBe(1);
      expect([...storage.values()]).toEqual([writes[0].key]);
      page.stop();
      await page.retry();
      expect(page.getSnapshot().job).toBeNull();
      expect(writes).toHaveLength(1);

      if (boundary === 'back') change(next);
      // A different link cannot replace a pending save.
      await page.activate({ initialJobId: otherJob });
      if (boundary === 'receipt') change(next);
      await page.recover();
      expect(confirmations()).toBe(0);
      expect(page.getSnapshot().canRetry).toBe(next === 'same' || boundary === 'retry');
      if (boundary === 'retry') change(next);
      await page.retry();
      const state = page.getSnapshot();
      if (next === 'same') {
        expect(writes).toHaveLength(2);
        expect(writes[1]).toEqual(writes[0]);
        expect(state.job?.job_id).toBe(guideJobId);
        expect(state.pending).toBeNull();
        expect(storage.size).toBe(0);
        expect(confirmations()).toBe(1);
      } else {
        expect(writes).toHaveLength(1);
        expect(confirmations()).toBe(0);
        expect(state.canRetry).toBe(false);
        expect(state.draft?.read('reason', 1)).toBeUndefined();
        if (next !== 'new-version') expect(state.job).toBeNull();
        expect([...storage.values()]).toEqual([writes[0].key]);
      }
      expect(page.unsavedJobs).toBe(next === 'new-account' ? 0 : 1);
      if (next === 'same') {
        await page.lookup(otherJob);
        expect(page.getSnapshot().draft?.read('reason', 1)).toBe('Note for ' + otherJob);
      }
    }
  }
});
