import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  calculateServiceReportTable,
  generateServiceReport,
  prepareServiceReport,
  queryInventory,
  readServiceReportJob,
} from './client';
import { ServiceReportSession } from './reportSession';
import { MemoryStorage } from '../pilot/testFixtures';
import {
  context,
  generated,
  inventoryBasis,
  prepared,
  success,
  tableJob,
  tableIntent,
} from './reportTestFixtures';
import type { ReportWorkResponse } from './generated/types.gen';
import type { ReportReference } from './reportProtocol';
import { PrintIntentJournal } from './reportPrintProtocol';
import { printRequest } from './reportPrintTestFixtures';

vi.mock('./client', () => ({
  calculateServiceReportTable: vi.fn(),
  generateServiceReport: vi.fn(),
  prepareServiceReport: vi.fn(),
  queryInventory: vi.fn(),
  readServiceReportJob: vi.fn(),
}));
const table = vi.mocked(calculateServiceReportTable),
  prepare = vi.mocked(prepareServiceReport),
  generate = vi.mocked(generateServiceReport),
  query = vi.mocked(queryInventory),
  read = vi.mocked(readServiceReportJob);
const stops: (() => void)[] = [];
async function fixture(storage = new MemoryStorage()) {
  const session = new ServiceReportSession(context.instance_id, storage);
  const stop = session.start();
  stops.push(stop);
  await session.refreshBasis();
  return { session, storage, stop };
}
beforeEach(() => {
  vi.resetAllMocks();
  query.mockImplementation(async () => success(inventoryBasis()));
  table.mockResolvedValue(success(tableJob()));
  prepare.mockResolvedValue(success(prepared()));
  generate.mockResolvedValue(success(generated()));
  read.mockResolvedValue(success(tableJob()));
});
afterEach(() => {
  stops.splice(0).forEach((stop) => stop());
  vi.useRealTimers();
});

function reference(job: ReportWorkResponse = tableJob()): ReportReference {
  const { kind: _kind, ...request } = tableIntent;
  return {
    version: 1,
    context,
    job_id: job.job_id,
    operation: 'table',
    generation_id: job.generation_id,
    policy_revision: job.policy_revision,
    business_date: job.business_date,
    state: job.state,
    state_revision: job.state_revision,
    error: job.error,
    at: '2026-11-04T12:00:00Z',
    table_request: request,
    preparation_id: null,
    scope_label: 'Sales Orders: SO1',
    visible_count: null,
  };
}
function putReference(storage: MemoryStorage, value: ReportReference) {
  storage.setItem(
    `pcmrp-service:v1:${context.instance_id}:report-job:${value.job_id}`,
    JSON.stringify(value),
  );
}

it('reads a saved table without changing the current PDF or creating another request', async () => {
  const { session, storage } = await fixture();
  await session.calculate({ sales_order: ['SO1'] });
  await session.prepare(['COMP'], true, [], 'COMP');
  expect(prepare.mock.calls[0][0].body.filter_search).toBe('COMP');
  await session.generate(false);
  const before = session.getSnapshot();
  expect(before.selected?.operation).toBe('generate');
  const count = storage.length;
  const baseline = before.references.find((row) => row.operation === 'table')!;
  const saved = tableJob();
  read.mockResolvedValueOnce(
    success({
      ...saved,
      snapshot: {
        scope: { sales_order: ['SO1'], aerials: [], unit_types: [] },
        table_id: saved.table!.table_id,
        root_parts: saved.table!.aerial_parts,
        filter_search: '',
        filter_needs_only: false,
        filter_types: [],
        items: null,
      },
    }),
  );
  const signal = new AbortController().signal;
  expect((await session.snapshot(baseline, signal)).items).toEqual(saved.table!.items);
  expect(read).toHaveBeenCalledWith(
    expect.objectContaining({ signal, body: { job_id: baseline.job_id, include_snapshot: true } }),
  );
  expect(session.getSnapshot()).toEqual(before);
  expect(storage.length).toBe(count);
  expect(table).toHaveBeenCalledTimes(1);
  expect(prepare).toHaveBeenCalledTimes(1);
  expect(generate).toHaveBeenCalledTimes(1);
});

it('reads a new report promptly and stops waking the window when it is finished', async () => {
  vi.useFakeTimers();
  table.mockResolvedValue(
    success({ ...tableJob(), state: 'queued', state_revision: '1', table: null }),
  );
  const { session } = await fixture();
  await vi.advanceTimersByTimeAsync(50);
  expect(await session.calculate({ sales_order: ['SO1'] })).toBe(true);
  expect(session.getSnapshot().selected?.state).toBe('queued');
  await vi.advanceTimersByTimeAsync(220);
  expect(session.getSnapshot().selected?.table).toEqual(tableJob().table);
  expect(read).toHaveBeenCalledTimes(1);
  expect(table).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});

it('does not read an already finished report or replay a command after a lost response', async () => {
  vi.useFakeTimers();
  const { session } = await fixture();
  expect(await session.calculate({ sales_order: ['SO1'] })).toBe(true);
  await vi.advanceTimersByTimeAsync(0);
  expect(vi.getTimerCount()).toBe(0);
  table.mockRejectedValueOnce(new Error('lost acknowledgement'));
  expect(await session.calculate({ sales_order: ['SO2'] })).toBe(false);
  await vi.advanceTimersByTimeAsync(5000);
  expect(session.getSnapshot().pending).toHaveLength(1);
  expect(session.getSnapshot().online).toBe(true);
  expect(query).toHaveBeenCalledTimes(2);
  expect(read).not.toHaveBeenCalled();
  expect(table).toHaveBeenCalledTimes(2);
});

it('wakes for a job recorded in another window without replaying its request', async () => {
  vi.useFakeTimers();
  const frame = new EventTarget();
  vi.stubGlobal('window', frame);
  try {
    const { session, storage } = await fixture();
    const queued = { ...tableJob(), state: 'queued' as const, state_revision: '1', table: null };
    putReference(storage, reference(queued));
    frame.dispatchEvent(
      Object.assign(new Event('storage'), { storageArea: storage, key: storage.key(0) }),
    );
    await vi.advanceTimersByTimeAsync(220);
    expect(session.getSnapshot().selected?.state).toBe('completed');
    expect(read).toHaveBeenCalledTimes(1);
    expect(table).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    stops.pop()!();
    vi.unstubAllGlobals();
  }
});

it('refuses new work before dispatch when the retained history is full', async () => {
  const storage = new MemoryStorage();
  for (let index = 1; index <= 256; index++)
    putReference(
      storage,
      reference({ ...tableJob(), job_id: index.toString(16).padStart(32, '0') }),
    );
  read.mockImplementation(async (options) =>
    success({ ...tableJob(), job_id: options.body.job_id }),
  );
  const { session } = await fixture(storage);
  await vi.waitFor(() => expect(session.getSnapshot().selected).not.toBeNull());
  expect(await session.calculate({ sales_order: ['SO2'] })).toBe(false);
  expect(table).not.toHaveBeenCalled();
  expect(session.getSnapshot().pending).toHaveLength(0);
  expect(session.getSnapshot().references).toHaveLength(256);
});

it('keeps a newer status written by another window while an older read is in flight', async () => {
  const storage = new MemoryStorage();
  const queued: ReportWorkResponse = {
    ...tableJob(),
    state: 'queued',
    state_revision: '1',
    table: null,
  };
  putReference(storage, reference(queued));
  let release!: (value: ReturnType<typeof success<ReportWorkResponse>>) => void;
  read.mockImplementationOnce(
    () =>
      new Promise<ReturnType<typeof success<ReportWorkResponse>>>((resolve) => {
        release = resolve;
      }),
  );
  const first = await fixture(storage);
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1));
  const second = await fixture(storage);
  await vi.waitFor(() => expect(second.session.getSnapshot().selected?.state_revision).toBe('3'));
  second.stop();
  release(success({ ...queued, state: 'running', state_revision: '2' }));
  await vi.waitFor(() => expect(first.session.getSnapshot().reading).toBe(false));
  const text = storage.getItem(
    `pcmrp-service:v1:${context.instance_id}:report-job:${queued.job_id}`,
  )!;
  expect(JSON.parse(text).state_revision).toBe('3');
  expect(first.session.getSnapshot().selected?.state_revision).not.toBe('2');
});

it('recovers an already-retained request after another window fills normal history', async () => {
  table.mockRejectedValueOnce(new Error('Lost response'));
  const storage = new MemoryStorage(),
    first = await fixture(storage);
  await first.session.calculate({ sales_order: ['SO1'] });
  const command = first.session.getSnapshot().pending[0];
  first.stop();
  for (let index = 1; index <= 256; index++)
    putReference(
      storage,
      reference({ ...tableJob(), job_id: index.toString(16).padStart(32, '0') }),
    );
  read.mockImplementation(async (options) =>
    success({ ...tableJob(), job_id: options.body.job_id }),
  );
  const restarted = await fixture(storage);
  expect(restarted.session.getSnapshot().historyFull).toBe(true);
  expect(await restarted.session.recover(command.id)).toBe(true);
  expect(restarted.session.getSnapshot().pending).toHaveLength(0);
  expect(restarted.session.getSnapshot().references).toHaveLength(257);
  restarted.stop();
  const reopened = await fixture(storage);
  expect(reopened.session.getSnapshot().storageError).toBe(false);
  expect(reopened.session.getSnapshot().references).toHaveLength(257);
  expect(await reopened.session.calculate({ sales_order: ['SO2'] })).toBe(false);
  expect(table).toHaveBeenCalledTimes(2);
});

it('rejects conflicting equal revisions without replacing the other window history', async () => {
  const storage = new MemoryStorage(),
    queued: ReportWorkResponse = {
      ...tableJob(),
      state: 'queued',
      state_revision: '1',
      table: null,
    };
  putReference(storage, reference(queued));
  let release!: (value: ReturnType<typeof success<ReportWorkResponse>>) => void;
  read.mockImplementationOnce(
    () =>
      new Promise<ReturnType<typeof success<ReportWorkResponse>>>((resolve) => {
        release = resolve;
      }),
  );
  const first = await fixture(storage);
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1));
  read.mockResolvedValue(success({ ...tableJob(), state_revision: '2' }));
  const second = await fixture(storage);
  await vi.waitFor(() => expect(second.session.getSnapshot().selected?.state_revision).toBe('2'));
  second.stop();
  release(success({ ...queued, state: 'running', state_revision: '2' }));
  await vi.waitFor(() => expect(first.session.getSnapshot().reading).toBe(false));
  expect(
    JSON.parse(
      storage.getItem(`pcmrp-service:v1:${context.instance_id}:report-job:${queued.job_id}`)!,
    ).state,
  ).toBe('completed');
  expect(first.session.getSnapshot().selected).toBeNull();
  expect(first.session.getSnapshot().storageError).toBe(true);
});

it('opens with a read-only backend-date capture and never dispatches a command automatically', async () => {
  const { session } = await fixture();
  expect(session.getSnapshot().basis?.business_date).toBe('2026-11-04');
  expect(query.mock.calls[0][0].body).toEqual({ limit: 1 });
  expect(table).not.toHaveBeenCalled();
  expect(prepare).not.toHaveBeenCalled();
  expect(generate).not.toHaveBeenCalled();
});

it('retains a lost table response before dispatch and recovers its exact source/date/command after restart', async () => {
  const storage = new MemoryStorage();
  table.mockImplementationOnce(async (options) => {
    const retained = [...storage.values.values()]
      .map((text) => JSON.parse(text))
      .find((value) => value.body);
    expect(retained.id).toBe(options.headers?.['X-PCMRP-Command-Id']);
    expect(retained.body.business_date).toBe('2026-11-04');
    throw new Error('Lost response');
  });
  const first = await fixture(storage);
  expect(await first.session.calculate({ sales_order: ['SO1'] })).toBe(false);
  const original = table.mock.calls[0][0],
    id = first.session.getSnapshot().pending[0].id;
  first.stop();
  query.mockImplementation(async () => {
    const value = inventoryBasis();
    value.generation_id = 'f'.repeat(64);
    value.policy_revision = '2';
    value.result.planning.as_of_date = '2026-11-05';
    return success(value);
  });
  const restarted = await fixture(storage);
  expect(table).toHaveBeenCalledTimes(1);
  expect(await restarted.session.recover(id)).toBe(true);
  expect(table.mock.calls[1][0].body).toEqual(original.body);
  expect(table.mock.calls[1][0].headers).toEqual(original.headers);
  expect(restarted.session.getSnapshot().pending).toHaveLength(0);
  expect(restarted.session.getSnapshot().references[0].table_request?.sales_order).toEqual(['SO1']);
  expect(restarted.session.getSnapshot().selected?.business_date).toBe('2026-11-04');
});

it('captures an explicit empty visible membership and leaves all quantities on the server', async () => {
  const { session } = await fixture();
  expect(await session.calculate({ sales_order: ['SO1'] })).toBe(true);
  expect(await session.prepare([], true, [])).toBe(true);
  const body = prepare.mock.calls[0][0].body;
  expect(body.visible_parts).toEqual([]);
  expect(body.table_id).toBe('b'.repeat(64));
  expect(body).toEqual({
    sales_order: ['SO1'],
    expected_context: context,
    generation_id: 'a'.repeat(64),
    policy_revision: '1',
    business_date: '2026-11-04',
    table_id: 'b'.repeat(64),
    visible_parts: [],
    filter_needs_only: true,
    filter_types: [],
  });
  expect(session.getSnapshot().selected?.operation).toBe('prepare');
});

it.each(['uncertain', 'cancelled', 'failed', 'disconnected', 'closed'] as const)(
  'drops queued PDF continuation after the preparation is %s',
  async (outcome) => {
    const { preparation_id, ...result } = prepared();
    const complete = {
      ...result,
      job_id: preparation_id,
      operation: 'prepare' as const,
      table: null,
      pdf: null,
    };
    prepare.mockResolvedValue(
      success({
        ...prepared(),
        state: 'queued',
        state_revision: '1',
        reviewed: null,
      }),
    );
    const { session, storage, stop } = await fixture();
    await session.calculate({ sales_order: ['SO1'] });
    const action = session.createPdf(['COMP'], true, []);
    await vi.waitFor(() => expect(session.getSnapshot().selected?.state).toBe('queued'));
    if (outcome === 'closed') {
      stop();
    } else {
      if (outcome === 'disconnected') read.mockRejectedValueOnce(new Error('Connection lost'));
      else
        read.mockResolvedValueOnce(
          success({
            ...complete,
            state: outcome,
            state_revision: '2',
            reviewed: null,
            error: outcome === 'cancelled' ? null : 'worker_lost',
          }),
        );
      await session.refreshSelected();
    }
    expect(await action).toBe(false);
    if (outcome !== 'closed') stop();
    read.mockImplementation(async ({ body }) => {
      if (body.job_id === preparation_id) return success(complete);
      if (body.job_id === tableJob().job_id) return success(tableJob());
      throw new Error('Unknown fixture Report');
    });
    const restarted = await fixture(storage);
    // Instant fixture jobs can share a timestamp. Review the original preparation from history.
    await vi.waitFor(() => expect(restarted.session.getSnapshot().selected).not.toBeNull());
    expect(await restarted.session.select(preparation_id)).toBe(true);
    expect(restarted.session.getSnapshot().selected?.reviewed).toEqual(result.reviewed);
    expect(generate).not.toHaveBeenCalled();
  },
);

it('removes and restores the same completed PDF and keeps unconfirmed prints reachable', async () => {
  const { session, storage, stop } = await fixture();
  await session.calculate({ sales_order: ['SO1'] });
  expect(await session.createPdf(['COMP'], true, [])).toBe(true);
  const pdf = session.getSnapshot().selected!;
  const print = new PrintIntentJournal(context.instance_id, storage);
  const pending = printRequest();
  print.retain(pending);
  expect(session.moveHistory(pdf.job_id)).toBe(false);
  expect(session.getSnapshot().message).toContain('pending print');
  print.acknowledge(pending);
  expect(session.moveHistory(pdf.job_id)).toBe(true);
  expect(session.getSnapshot().selectedId).toBeNull();
  expect(session.getSnapshot().references.some((item) => item.job_id === pdf.job_id)).toBe(false);
  stop();
  const { preparation_id, ...captured } = prepared();
  read.mockResolvedValue(
    success({
      ...captured,
      job_id: preparation_id,
      operation: 'prepare',
      table: null,
      pdf: null,
    }),
  );
  const reopened = await fixture(storage);
  await vi.waitFor(() => expect(reopened.session.getSnapshot().reading).toBe(false));
  expect(reopened.session.getSnapshot().removed.map((item) => item.job_id)).toEqual([pdf.job_id]);
  expect(reopened.session.moveHistory(pdf.job_id, true)).toBe(true);
  read.mockResolvedValue(success(pdf));
  expect(await reopened.session.select(pdf.job_id)).toBe(true);
  expect(reopened.session.getSnapshot().selected?.pdf).toEqual(pdf.pdf);
  expect(generate).toHaveBeenCalledTimes(1);
});

it('keeps an active report in history for recovery', async () => {
  table.mockResolvedValue(success({ ...tableJob(), state: 'running', table: null }));
  const { session } = await fixture();
  await session.calculate({ sales_order: ['SO1'] });
  expect(session.moveHistory(tableJob().job_id)).toBe(false);
  expect(session.getSnapshot().removed).toHaveLength(0);
});

it('requires warning acknowledgement and generates only the retained preparation after a source change', async () => {
  prepare.mockResolvedValue(success(prepared(true)));
  const { session } = await fixture();
  await session.calculate({ sales_order: ['SO1'] });
  await session.prepare(['COMP'], true, []);
  query.mockImplementation(async () => {
    const value = inventoryBasis();
    value.generation_id = 'f'.repeat(64);
    value.policy_revision = '2';
    value.result.planning.as_of_date = '2026-11-05';
    return success(value);
  });
  await session.refreshBasis();
  expect(await session.generate(false)).toBe(false);
  expect(generate).not.toHaveBeenCalled();
  expect(await session.generate(true)).toBe(true);
  expect(generate.mock.calls[0][0].body).toEqual({
    expected_context: context,
    preparation_id: '2'.repeat(32),
    accepted_warning_ids: [`${'2'.repeat(32)}:source`],
  });
  expect(session.getSnapshot().selected?.generation_id).toBe('a'.repeat(64));
});

it('does not send new work when the intent cannot be durably retained', async () => {
  const storage = new MemoryStorage(),
    { session } = await fixture(storage);
  vi.spyOn(storage, 'setItem').mockImplementation(() => {
    throw new Error('Full storage');
  });
  expect(await session.calculate({ sales_order: ['SO1'] })).toBe(false);
  expect(table).not.toHaveBeenCalled();
  expect(session.getSnapshot().storageError).toBe(true);
});

it('preserves a confirmed job and pending identity when local acknowledgement is lost', async () => {
  const storage = new MemoryStorage(),
    first = await fixture(storage);
  const remove = vi.spyOn(storage, 'removeItem').mockImplementation(() => {
    throw new Error('Lost local acknowledgement');
  });
  expect(await first.session.calculate({ sales_order: ['SO1'] })).toBe(false);
  const command = first.session.getSnapshot().pending[0],
    original = table.mock.calls[0][0];
  expect(first.session.getSnapshot().references[0].job_id).toBe('1'.repeat(32));
  first.stop();
  remove.mockRestore();
  const restarted = await fixture(storage);
  expect(table).toHaveBeenCalledTimes(1);
  expect(await restarted.session.recover(command.id)).toBe(true);
  expect(table.mock.calls[1][0].headers).toEqual(original.headers);
  expect(restarted.session.getSnapshot().references).toHaveLength(1);
});

it('clears visible data on person change while preserving the original person history', async () => {
  const { session, storage, stop } = await fixture();
  await session.calculate({ sales_order: ['SO1'] });
  const before = [...storage.values.entries()];
  query.mockImplementation(async () => {
    const value = inventoryBasis();
    value.context = { ...context, actor_sid: 'S-1-5-21-1-2-3-1002' };
    return success(value);
  });
  await session.refreshBasis();
  expect(session.getSnapshot().blocked).toBe(true);
  expect(session.getSnapshot().selected).toBeNull();
  expect(session.getSnapshot().references).toHaveLength(0);
  expect([...storage.values.entries()]).toEqual(before);
  expect(await session.calculate({ sales_order: ['SO2'] })).toBe(false);
  expect(table).toHaveBeenCalledTimes(1);
  stop();
  const other = await fixture(storage);
  expect(other.session.getSnapshot().references).toHaveLength(0);
});

it('keeps capacity refusal recoverable without automatically submitting again', async () => {
  table.mockResolvedValueOnce({
    data: undefined,
    error: { error: 'capacity' },
    request: new Request('https://fixture.invalid'),
    response: new Response('', { status: 503 }),
  });
  const { session } = await fixture();
  expect(await session.calculate({ sales_order: ['SO1'] })).toBe(false);
  expect(session.getSnapshot().pending).toHaveLength(1);
  expect(session.getSnapshot().message).toContain('capacity');
  expect(table).toHaveBeenCalledTimes(1);
  await session.refreshBasis();
  expect(table).toHaveBeenCalledTimes(1);
});

it('does not replace a stale command with a newer implicit calculation', async () => {
  table.mockResolvedValueOnce({
    data: undefined,
    error: { contract: 'companion-v1', context, reason: 'stale_basis' },
    request: new Request('https://fixture.invalid'),
    response: new Response('', { status: 409 }),
  });
  const { session } = await fixture();
  expect(await session.calculate({ sales_order: ['SO1'] })).toBe(false);
  expect(session.getSnapshot().pending).toHaveLength(0);
  expect(session.getSnapshot().references).toHaveLength(0);
  expect(table).toHaveBeenCalledTimes(1);
  expect(session.getSnapshot().message).toContain('changed');
});

it('retains an in-flight command across effect stop/start and ignores its old response', async () => {
  let complete!: (value: ReturnType<typeof success<ReportWorkResponse>>) => void;
  table.mockImplementationOnce(
    () =>
      new Promise<ReturnType<typeof success<ReportWorkResponse>>>((resolve) => {
        complete = resolve;
      }),
  );
  const { session, stop } = await fixture();
  const outstanding = session.calculate({ sales_order: ['SO1'] });
  const command = session.getSnapshot().pending[0],
    original = table.mock.calls[0][0];
  stop();
  expect(session.getSnapshot().busy).toBe(false);
  stops.push(session.start());
  await session.refreshBasis();
  complete(success(tableJob()));
  await outstanding;
  expect(session.getSnapshot().pending[0].id).toBe(command.id);
  expect(session.getSnapshot().references).toHaveLength(0);
  expect(table).toHaveBeenCalledTimes(1);
  expect(await session.recover(command.id)).toBe(true);
  expect(table.mock.calls[1][0].body).toEqual(original.body);
  expect(table.mock.calls[1][0].headers).toEqual(original.headers);
});

it('keeps Report recovery readable at every last-slot boundary and never sends an unrecordable request', async () => {
  for (const size of [997, 998, 999, 1000]) {
    const storage = new MemoryStorage();
    for (let i = 0; i < size; i++) storage.setItem('other-' + i, 'unrelated');
    const { session, stop } = await fixture(storage);
    const original = new Map(storage.values);
    let peak = size;
    const write = storage.setItem.bind(storage);
    vi.spyOn(storage, 'setItem').mockImplementation((key, value) => {
      write(key, value);
      peak = Math.max(peak, storage.length);
    });
    const admitted = size <= 998; // One pending command and one confirmed job before acknowledgement.
    table.mockClear();
    expect(await session.calculate({ sales_order: ['SO1'] })).toBe(admitted);
    expect(table).toHaveBeenCalledTimes(admitted ? 1 : 0);
    expect(peak).toBeLessThanOrEqual(1000);
    if (!admitted) {
      expect(storage.values).toEqual(original);
      expect(session.getSnapshot().message).toContain('space');
    }
    stop();
    const reopened = await fixture(storage);
    await vi.waitFor(() => expect(reopened.session.getSnapshot().reading).toBe(false));
    expect(reopened.session.getSnapshot().storageError).toBe(false);
    expect(reopened.session.getSnapshot().pending).toHaveLength(0);
    expect(reopened.session.getSnapshot().references).toHaveLength(admitted ? 1 : 0);
    reopened.stop();
  }
});

it('keeps exactly one visible copy through every short remove and restore sequence', async () => {
  const { session, storage, stop } = await fixture();
  const jobs = [tableJob(), { ...tableJob(), job_id: '7'.repeat(32) }];
  read.mockImplementation(async ({ body }) =>
    success(jobs.find((job) => job.job_id === body.job_id)!),
  );
  for (const job of jobs) {
    table.mockResolvedValueOnce(success(job));
    expect(await session.calculate({ sales_order: ['SO1'] })).toBe(true);
  }
  const captured = new Map(
    session.getSnapshot().references.map((item) => [item.job_id, structuredClone(item)]),
  );
  const archived = new Set<string>();
  function check(current: ServiceReportSession) {
    const state = current.getSnapshot();
    expect(state.storageError).toBe(false);
    for (const { job_id } of jobs) {
      const active = state.references.filter((row) => row.job_id === job_id);
      const removed = state.removed.filter((row) => row.job_id === job_id);
      expect(active).toEqual(archived.has(job_id) ? [] : [captured.get(job_id)]);
      expect(removed).toEqual(archived.has(job_id) ? [captured.get(job_id)] : []);
    }
  }
  for (let code = 0; code < 64; code++) {
    for (const job of jobs)
      if (archived.delete(job.job_id)) expect(session.moveHistory(job.job_id, true)).toBe(true);
    for (let step = 0; step < 3; step++) {
      const action = (code >> (2 * step)) & 3;
      const id = jobs[action >> 1].job_id;
      const restore = !!(action & 1);
      const permitted = restore === archived.has(id);
      expect(session.moveHistory(id, restore)).toBe(permitted);
      if (restore) archived.delete(id);
      else archived.add(id);
      check(session);
    }
  }
  stop();
  const restarted = await fixture(storage);
  check(restarted.session);
  expect(prepare).not.toHaveBeenCalled();
  expect(generate).not.toHaveBeenCalled();
});

it('preserves Report history when another window takes the last slot or a restore removal fails', async () => {
  for (const failure of ['full', 'ignored-remove', 'concurrent-write']) {
    const { session, storage, stop } = await fixture();
    const id = tableJob().job_id;
    if (failure === 'concurrent-write') {
      for (let i = 0; i < 998; i++) storage.setItem('other-' + i, 'unrelated');
      const write = storage.setItem.bind(storage);
      vi.spyOn(storage, 'setItem').mockImplementationOnce((key, value) => {
        write('other-window', 'saved');
        write(key, value);
      });
      table.mockClear();
      expect(await session.calculate({ sales_order: ['SO1'] })).toBe(false);
      expect(table).not.toHaveBeenCalled();
      expect(storage.length).toBe(999);
      expect(storage.getItem('other-window')).toBe('saved');
    } else {
      expect(await session.calculate({ sales_order: ['SO1'] })).toBe(true);
      expect(session.moveHistory(id)).toBe(true);
      if (failure === 'full') {
        for (let i = 0; i < 999; i++) storage.setItem('other-' + i, 'unrelated');
      } else vi.spyOn(storage, 'removeItem').mockImplementationOnce(() => {});
      expect(session.moveHistory(id, true)).toBe(false);
      expect(storage.length).toBeLessThanOrEqual(1000);
    }
    stop();
    const reopened = await fixture(storage);
    expect(reopened.session.getSnapshot().storageError).toBe(false);
    expect(reopened.session.getSnapshot().pending).toHaveLength(0);
    expect(reopened.session.getSnapshot().references).toHaveLength(0);
    expect(reopened.session.getSnapshot().removed.map((row) => row.job_id)).toEqual(
      failure === 'concurrent-write' ? [] : [id],
    );
    reopened.stop();
  }
});
