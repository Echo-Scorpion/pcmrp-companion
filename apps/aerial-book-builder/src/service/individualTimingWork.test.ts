import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { runIndividualTimingWork } from './individualTimingWork';
import { ServiceIndividualSession, type IndividualSessionState } from './individualSession';
import { bomJob, individualBasis } from './individualTestFixtures';
import { MemoryStorage } from '../pilot/testFixtures';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());
function fixture() {
  const controller = new AbortController();
  let count = 0;
  const state: IndividualSessionState = {
    ...new ServiceIndividualSession(
      individualBasis.expected_context.instance_id,
      new MemoryStorage(),
    ).getSnapshot(),
    basis: structuredClone(individualBasis),
    online: true,
  };
  const session = {
    getSnapshot: () => state,
    calculateBom: vi.fn(async () => {
      state.selected = {
        ...bomJob(),
        job_id: (++count).toString(16).padStart(32, '0'),
        state: 'running',
        state_revision: '2',
        bom: null,
      };
      state.selectedId = state.selected.job_id;
      return true;
    }),
    refreshSelected: vi.fn(async () => {
      state.selected = { ...bomJob(), job_id: state.selectedId! };
      return true;
    }),
  };
  return { controller, state, session };
}
const root = 'UTLN-TEST';

it('starts searches during real running BOM work and drains its owned observation after abandonment', async () => {
  const { controller, session } = fixture();
  const onRunning = vi.fn(() => controller.abort());
  const pending = runIndividualTimingWork(
    session,
    root,
    individualBasis,
    controller.signal,
    onRunning,
  );
  expect(onRunning).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(200);
  const evidence = await pending;
  expect(onRunning).toHaveBeenCalledOnce();
  expect(session.calculateBom).toHaveBeenCalledExactlyOnceWith(root);
  expect(evidence.observations.map((row) => row.state)).toEqual(['running', 'completed']);
  expect(evidence.stoppedAdmission).toBe(true);
  expect(evidence.error).toBeNull();
});

it('waits for running rather than queued admission', async () => {
  const { controller, state, session } = fixture();
  session.calculateBom.mockImplementation(async () => {
    state.selected = { ...bomJob(), state: 'queued', state_revision: '1', bom: null };
    state.selectedId = state.selected.job_id;
    return true;
  });
  session.refreshSelected.mockImplementationOnce(async () => {
    state.selected = { ...state.selected!, state: 'running', state_revision: '2' };
    return true;
  });
  const onRunning = vi.fn(() => controller.abort());
  const pending = runIndividualTimingWork(
    session,
    root,
    individualBasis,
    controller.signal,
    onRunning,
  );
  await vi.advanceTimersByTimeAsync(1);
  expect(onRunning).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(400);
  expect((await pending).observations.map((row) => row.state)).toEqual([
    'queued',
    'running',
    'completed',
  ]);
});

it.each(['blocked', 'busy', 'loading', 'storageError', 'historyFull', 'indexFull'] as const)(
  'preserves work when %s blocks admission',
  async (key) => {
    const { controller, state, session } = fixture();
    state[key] = true;
    const evidence = await runIndividualTimingWork(
      session,
      root,
      individualBasis,
      controller.signal,
      vi.fn(),
    );
    expect(evidence.error).toContain('retained work');
    expect(session.calculateBom).not.toHaveBeenCalled();
  },
);

it('leaves unknown durable requests intact without dispatching replacement work', async () => {
  const { controller, state, session } = fixture();
  state.pending = [{ id: 'unknown' } as IndividualSessionState['pending'][number]];
  const evidence = await runIndividualTimingWork(
    session,
    root,
    individualBasis,
    controller.signal,
    vi.fn(),
  );
  expect(evidence.error).toContain('retained work');
  expect(session.calculateBom).not.toHaveBeenCalled();
  expect(state.pending).toHaveLength(1);
});

it('rejects changed source/person context before calculating', async () => {
  const { controller, state, session } = fixture();
  state.basis = {
    ...individualBasis,
    expected_context: { ...individualBasis.expected_context, actor_sid: 'S-1-5-21-1-2-3-1002' },
  };
  const evidence = await runIndividualTimingWork(
    session,
    root,
    individualBasis,
    controller.signal,
    vi.fn(),
  );
  expect(evidence.error).toContain('basis');
  expect(session.calculateBom).not.toHaveBeenCalled();
});

it.each(['failed', 'uncertain', 'cancelled'] as const)(
  'retains a %s job without advancing or retrying',
  async (terminal) => {
    const { controller, state, session } = fixture();
    session.refreshSelected.mockImplementation(async () => {
      state.selected = { ...state.selected!, state: terminal, state_revision: '3' };
      return true;
    });
    const pending = runIndividualTimingWork(
      session,
      root,
      individualBasis,
      controller.signal,
      vi.fn(),
    );
    await vi.advanceTimersByTimeAsync(200);
    expect((await pending).error).toContain('ended ' + terminal);
    expect(session.calculateBom).toHaveBeenCalledOnce();
  },
);

it('refuses a completed BOM for another root', async () => {
  const { controller, state, session } = fixture();
  session.refreshSelected.mockImplementation(async () => {
    const completed = bomJob();
    completed.bom!.root.part_number = 'DIFFERENT';
    state.selected = { ...completed, job_id: state.selectedId! };
    return true;
  });
  const pending = runIndividualTimingWork(
    session,
    root,
    individualBasis,
    controller.signal,
    vi.fn(),
  );
  await vi.advanceTimersByTimeAsync(200);
  expect((await pending).error).toContain('differs');
  expect(session.calculateBom).toHaveBeenCalledOnce();
});

it('bounds new work to eight distinct commands and reports incomplete load', async () => {
  const { controller, session } = fixture();
  const onRunning = vi.fn();
  const pending = runIndividualTimingWork(
    session,
    root,
    individualBasis,
    controller.signal,
    onRunning,
  );
  await vi.advanceTimersByTimeAsync(2000);
  const evidence = await pending;
  expect(session.calculateBom).toHaveBeenCalledTimes(8);
  expect(onRunning).toHaveBeenCalledOnce();
  expect(new Set(evidence.observations.map((row) => row.jobId)).size).toBe(8);
  expect(evidence.error).toContain('Eight Work Order calculations');
});

it('does not admit work after an earlier abandonment', async () => {
  const { controller, session } = fixture();
  controller.abort();
  const evidence = await runIndividualTimingWork(
    session,
    root,
    individualBasis,
    controller.signal,
    vi.fn(),
  );
  expect(session.calculateBom).not.toHaveBeenCalled();
  expect(evidence.startedSearches).toBe(false);
  expect(evidence.stoppedAdmission).toBe(true);
});

it('retains a deadline-expired running observation without replacing or cancelling its command', async () => {
  const { controller, session } = fixture();
  session.refreshSelected.mockResolvedValue(true);
  const pending = runIndividualTimingWork(
    session,
    root,
    individualBasis,
    controller.signal,
    vi.fn(),
  );
  await vi.advanceTimersByTimeAsync(60200);
  expect((await pending).error).toContain('one minute');
  expect(session.calculateBom).toHaveBeenCalledOnce();
  expect(session.getSnapshot().selected?.state).toBe('running');
});
