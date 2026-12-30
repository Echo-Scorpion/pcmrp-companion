import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { runReportTimingWork } from './reportTimingWork';
import { tableIntent, tableJob } from './reportTestFixtures';
import { ServiceReportSession, type ReportSessionState } from './reportSession';
import { MemoryStorage } from '../pilot/testFixtures';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());
const { expected_context, generation_id, policy_revision, business_date } = tableIntent;
const basis = { expected_context, generation_id, policy_revision, business_date };
function fixture() {
  const controller = new AbortController();
  let count = 0;
  const state: ReportSessionState = {
    ...new ServiceReportSession(expected_context.instance_id, new MemoryStorage()).getSnapshot(),
    basis: structuredClone(basis),
    online: true,
  };
  const session = {
    getSnapshot: () => state,
    calculate: vi.fn(async () => {
      state.selected = {
        ...tableJob(),
        job_id: (++count).toString(16).padStart(32, '0'),
        state: 'running',
        state_revision: '2',
        table: null,
      };
      state.selectedId = state.selected.job_id;
      return true;
    }),
    refreshSelected: vi.fn(async () => {
      state.selected = { ...tableJob(), job_id: state.selectedId! };
      return true;
    }),
  };
  return { controller, state, session };
}

it('starts searches only during running work, stops admission and observes the owned job to completion', async () => {
  const { controller, session } = fixture();
  const onRunning = vi.fn(() => controller.abort());
  const result = runReportTimingWork(session, 'ROOT', basis, controller.signal, onRunning);
  expect(onRunning).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(200);
  const evidence = await result;
  expect(onRunning).toHaveBeenCalledOnce();
  expect(session.calculate).toHaveBeenCalledExactlyOnceWith({
    aerials: ['ROOT'],
    sales_order: [],
    unit_types: [],
  });
  expect(evidence.observations.map((row) => row.state)).toEqual(['running', 'completed']);
  expect(evidence.stoppedAdmission).toBe(true);
  expect(evidence.error).toBeNull();
});

it('does not treat queued admission as a running native attempt', async () => {
  const { controller, state, session } = fixture();
  session.calculate.mockImplementation(async () => {
    state.selected = { ...tableJob(), state: 'queued', state_revision: '1', table: null };
    state.selectedId = state.selected.job_id;
    return true;
  });
  session.refreshSelected.mockImplementationOnce(async () => {
    state.selected = { ...state.selected!, state: 'running', state_revision: '2' };
    return true;
  });
  const onRunning = vi.fn(() => controller.abort());
  const result = runReportTimingWork(session, 'ROOT', basis, controller.signal, onRunning);
  await vi.advanceTimersByTimeAsync(1);
  expect(onRunning).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(400);
  expect((await result).observations.map((row) => row.state)).toEqual([
    'queued',
    'running',
    'completed',
  ]);
});

it('preserves unknown durable requests without sending a replacement', async () => {
  const { controller, state, session } = fixture();
  state.pending = [{ id: 'pending', body: tableIntent } as ReportSessionState['pending'][number]];
  const result = await runReportTimingWork(session, 'ROOT', basis, controller.signal, vi.fn());
  expect(result.error).toContain('retained work');
  expect(session.calculate).not.toHaveBeenCalled();
  expect(state.pending).toHaveLength(1);
});

it('rejects changed source/person context before calculating', async () => {
  const { controller, state, session } = fixture();
  state.basis = {
    ...basis,
    expected_context: { ...expected_context, actor_sid: 'S-1-5-21-1-2-3-1002' },
  };
  const result = await runReportTimingWork(session, 'ROOT', basis, controller.signal, vi.fn());
  expect(result.error).toContain('basis');
  expect(session.calculate).not.toHaveBeenCalled();
});

it('retains a failed attempt and never advances or retries it', async () => {
  const { controller, state, session } = fixture();
  session.refreshSelected.mockImplementation(async () => {
    state.selected = {
      ...state.selected!,
      state: 'failed',
      state_revision: '3',
      error: 'table_failed',
    };
    return true;
  });
  const result = runReportTimingWork(session, 'ROOT', basis, controller.signal, vi.fn());
  await vi.advanceTimersByTimeAsync(200);
  expect((await result).error).toContain('ended failed');
  expect(session.calculate).toHaveBeenCalledOnce();
});

it('bounds a still-running preview to eight separate commands and records incomplete load', async () => {
  const { controller, session } = fixture();
  const onRunning = vi.fn();
  const result = runReportTimingWork(session, 'ROOT', basis, controller.signal, onRunning);
  await vi.advanceTimersByTimeAsync(2000);
  const evidence = await result;
  expect(session.calculate).toHaveBeenCalledTimes(8);
  expect(onRunning).toHaveBeenCalledOnce();
  expect(new Set(evidence.observations.map((row) => row.jobId)).size).toBe(8);
  expect(evidence.error).toContain('Eight Report calculations');
});

it('never dispatches when the timing check was already abandoned', async () => {
  const { controller, session } = fixture();
  controller.abort();
  const result = await runReportTimingWork(session, 'ROOT', basis, controller.signal, vi.fn());
  expect(session.calculate).not.toHaveBeenCalled();
  expect(result.startedSearches).toBe(false);
  expect(result.stoppedAdmission).toBe(true);
});

it('leaves a nonterminal timed-out job recoverable without replacement or cancellation', async () => {
  const { controller, session } = fixture();
  session.refreshSelected.mockResolvedValue(true);
  const result = runReportTimingWork(session, 'ROOT', basis, controller.signal, vi.fn());
  await vi.advanceTimersByTimeAsync(60200);
  expect((await result).error).toContain('one minute');
  expect(session.calculate).toHaveBeenCalledOnce();
  expect(session.getSnapshot().selected?.state).toBe('running');
});
