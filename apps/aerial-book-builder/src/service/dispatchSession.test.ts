import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { sidecarCall } from '../hooks/useSidecar';
import { DispatchSession, dispatchAccess, dispatchScope } from './dispatchSession';
import type { UserAccessResponse } from './generated/types.gen';

vi.mock('../hooks/useSidecar', () => ({ sidecarCall: vi.fn() }));
const call = vi.mocked(sidecarCall);
const context = {
  instance_id: '11111111-1111-4111-8111-111111111111',
  actor_sid: 'S-1-5-21-1-2-3-1002',
};
const contract = 'companion-v1';
const access: UserAccessResponse = {
  contract,
  context,
  role: 'Operator',
  permissions: {
    manage_users: false,
    assign_part_types: false,
    manage_part_types: false,
    submit_suggestions: false,
  },
  systems: { enabled: ['dispatch'], supervised: [], revision: '2' },
};
const jobId = 'WO-0123456789ABCDEF';
const job = {
  contract,
  context,
  supervisor: false,
  employee: { sid: context.actor_sid, name: 'Casey' },
  job_id: jobId,
  version: '2',
  operations: [{ assigned: true }],
  events: [],
  sessions: [],
  source: { components: [] },
};
const queue = {
  contract,
  context,
  supervisor: false,
  items: [],
  employee: { sid: context.actor_sid, name: 'Casey' },
};
const reply = (body: unknown, status = 200) => ({
  status,
  headers: { 'Content-Type': 'application/json' },
  bodyBase64: btoa(JSON.stringify(body)),
});
const records = new Map<string, string>();
const storage = {
  getItem: (key: string) => records.get(key) ?? null,
  setItem: (key: string, value: string) => {
    records.set(key, value);
  },
  removeItem: (key: string) => {
    records.delete(key);
  },
};
const lost = vi.fn();
function open() {
  return new DispatchSession(context, false, storage, lost);
}

beforeEach(() => {
  records.clear();
  lost.mockClear();
  call.mockReset();
  vi.stubGlobal(
    'fetch',
    vi.fn(() => {
      throw new Error('No network');
    }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
});

it('requires current server identity and opt-in even on a retained administrator page', () => {
  expect(dispatchAccess(access, access, context.actor_sid)).toBe(true);
  expect(dispatchAccess(access, null, context.actor_sid)).toBe(false);
  expect(dispatchAccess(access, access, 'S-1-5-21-1-2-3-9999')).toBe(false);
  expect(
    dispatchAccess(
      { ...access, role: 'Administrator', systems: null },
      { ...access, role: 'Administrator' },
      context.actor_sid,
    ),
  ).toBe(false);
  expect(
    dispatchAccess(
      access,
      { ...access, context: { ...context, instance_id: '22222222-2222-4222-8222-222222222222' } },
      context.actor_sid,
    ),
  ).toBe(false);
});

it('never treats a scan as a write and clears work immediately if a different account replies', async () => {
  const page = open();
  call.mockResolvedValueOnce(reply(queue)).mockResolvedValueOnce(reply(job));
  await page.list({});
  await page.lookup(' wo-0123456789abcdef ');
  expect(page.getSnapshot().job?.job_id).toBe(jobId);
  expect(call.mock.calls.map(([, params]) => [params?.path, params?.commandId])).toEqual([
    ['/dispatch/queue', ''],
    ['/dispatch/job', ''],
  ]);
  call.mockResolvedValueOnce(
    reply({ ...job, context: { ...context, actor_sid: 'S-1-5-21-1-2-3-1234' } }),
  );
  await page.lookup(jobId);
  expect(page.getSnapshot()).toMatchObject({ job: null, queue: null, lost: true });
  expect(lost).toHaveBeenCalledOnce();
});

it('keeps only a receipt key after a lost reply and reopens the committed job without repeating output', async () => {
  const page = open();
  call.mockResolvedValueOnce(reply(job)).mockRejectedValueOnce(new Error('connection lost'));
  await page.lookup(jobId);
  await page.change({
    kind: 'report',
    operation_id: 1,
    good: '5',
    scrap: '1',
    reason: 'Sensitive note',
  });
  const params = call.mock.calls[1][1]!;
  expect(params.path).toBe('/dispatch/action');
  const sent = JSON.parse(String(params.body));
  expect(sent.expected_version).toBe('2');
  expect(sent.expected_context).toEqual(context);
  expect(sent.action).not.toHaveProperty('actor_sid');
  expect([...records.values()]).toEqual([params.commandId]);
  const reopened = open();
  expect(reopened.getSnapshot().pending).toBeTruthy();
  call
    .mockResolvedValueOnce(
      reply({
        contract,
        context,
        kind: 'report',
        version: '3',
        job_id: jobId,
        at: '2026-10-02T09:30:00Z',
      }),
    )
    .mockResolvedValueOnce(reply({ ...job, version: '3' }));
  await reopened.recover();
  expect(records.size).toBe(0);
  expect(reopened.getSnapshot().job?.version).toBe('3');
  expect(call.mock.calls.map(([, p]) => p?.path)).toEqual([
    '/dispatch/job',
    '/dispatch/action',
    '/dispatch/receipt',
    '/dispatch/job',
  ]);
});

it('opens an existing PDF link without release and otherwise offers only the matching build for review', async () => {
  const packet = 'a'.repeat(32);
  const part = 'UTLN-TEST';
  const page = new DispatchSession(context, true, storage, lost);
  const linked = { ...queue, supervisor: true, items: [{ job_id: jobId, part_number: part }] };
  call
    .mockResolvedValueOnce(reply(linked))
    .mockResolvedValueOnce(reply({ ...job, supervisor: true }));
  await page.openPacket(packet, part);
  expect(page.getSnapshot().job?.job_id).toBe(jobId);
  expect(JSON.parse(String(call.mock.calls[0][1]?.body))).toEqual({
    scope: 'team',
    state: 'all',
    packet_id: packet,
    query: part,
  });
  call
    .mockResolvedValueOnce(reply({ ...linked, items: [] }))
    .mockResolvedValueOnce(
      reply({ contract, context, items: [{ part_number: part }], employees: [] }),
    );
  await page.openPacket(packet, part);
  expect(page.getSnapshot().sourceQuery).toEqual({ origin: 'assembly', query: part });
  expect(page.getSnapshot().notice).toContain('Preparation only');
  expect(call.mock.calls.map(([, params]) => [params?.path, params?.commandId])).toEqual([
    ['/dispatch/queue', ''],
    ['/dispatch/job', ''],
    ['/dispatch/queue', ''],
    ['/dispatch/sources', ''],
  ]);
});

it('requires a second review after a changed version and verifies again before printing', async () => {
  const page = open();
  const print = vi.fn();
  call
    .mockResolvedValueOnce(reply(job))
    .mockResolvedValueOnce(reply({ ...job, version: '3' }))
    .mockResolvedValueOnce(reply({ ...job, version: '3' }));
  await page.lookup(jobId);
  await page.print(print);
  expect(print).not.toHaveBeenCalled();
  expect(page.getSnapshot().notice).toContain('Review');
  await page.print(print);
  expect(print).toHaveBeenCalledOnce();
  expect(call.mock.calls.every(([, p]) => p?.path === '/dispatch/job' && !p.commandId)).toBe(true);
});

it('locks the previous action after a stale command and accepts only the refreshed version', async () => {
  const page = open();
  call
    .mockResolvedValueOnce(reply(job))
    .mockResolvedValueOnce(reply({ error: 'dispatch_changed' }, 409));
  await page.lookup(jobId);
  await page.change({ kind: 'start', operation_id: 1 });
  expect(page.getSnapshot()).toMatchObject({ stale: true, pending: null });
  expect(records.size).toBe(0);
  await page.change({ kind: 'start', operation_id: 1 });
  expect(call).toHaveBeenCalledTimes(2);
  call.mockResolvedValueOnce(reply({ ...job, version: '5' }));
  await page.lookup(jobId);
  expect(page.getSnapshot().stale).toBe(false);
});

it('allows explicit retry with the same command and payload only after a missing receipt', async () => {
  const page = open();
  call
    .mockResolvedValueOnce(reply(job))
    .mockRejectedValueOnce(new Error('lost'))
    .mockResolvedValueOnce(reply({ error: 'not_found' }, 404))
    .mockResolvedValueOnce(reply(job));
  await page.lookup(jobId);
  await page.change({ kind: 'start', operation_id: 1 });
  await page.retry();
  expect(call).toHaveBeenCalledTimes(2);
  await page.recover();
  expect(page.getSnapshot().canRetry).toBe(true);
  call
    .mockResolvedValueOnce(reply(job))
    .mockResolvedValueOnce(
      reply({
        contract,
        context,
        kind: 'start',
        version: '3',
        job_id: jobId,
        at: '2026-10-02T09:30:00Z',
      }),
    )
    .mockResolvedValueOnce(reply({ ...job, version: '3' }));
  await page.retry();
  const commands = call.mock.calls
    .filter(([, p]) => p?.path === '/dispatch/action')
    .map(([, p]) => [p?.commandId, p?.body]);
  expect(commands).toHaveLength(2);
  expect(commands[1]).toEqual(commands[0]);
  expect(page.getSnapshot()).toMatchObject({ pending: null, job: { version: '3' } });
});

it('drops the personal queue when access is revoked or the operator gains a different scope', async () => {
  for (const response of [
    reply({ error: 'forbidden' }, 403),
    reply({ ...queue, supervisor: true }),
  ]) {
    const page = open();
    call.mockResolvedValueOnce(reply(queue)).mockResolvedValueOnce(response);
    await page.list();
    await page.list();
    expect(page.getSnapshot()).toMatchObject({ lost: true, job: null, queue: null });
  }
  expect(lost).toHaveBeenCalledTimes(2);
});

it('preserves the exact reviewed demand and routing in one confirmed supervisor release', async () => {
  const page = new DispatchSession(context, true, storage, lost);
  const selection = {
    part_number: 'UTLN-TEST',
    quantity: '8',
    build_on: '2026-12-15',
    required_on: '2026-12-17',
    demand_id: 'demand:SO1:UTLN-TEST:1',
    generation_id: 'f'.repeat(64),
    policy_revision: '2',
  };
  const preview = {
    contract,
    context,
    preview_id: 'e'.repeat(64),
    source: {
      ...selection,
      demand: { demand_id: selection.demand_id },
      components: [{ line_id: 's-1' }],
    },
  };
  const route = {
    revision: '1',
    operations: [
      {
        name: 'Weld',
        work_center: 'Station 2',
        worker_sids: [context.actor_sid],
        line_ids: ['s-1'],
      },
    ],
  };
  await page.release(route);
  expect(call).not.toHaveBeenCalled();
  call
    .mockResolvedValueOnce(reply(preview))
    .mockResolvedValueOnce(
      reply({
        contract,
        context,
        kind: 'release',
        version: '1',
        job_id: jobId,
        at: '2026-12-15T09:30:00Z',
      }),
    )
    .mockResolvedValueOnce(reply({ ...job, supervisor: true, version: '1' }));
  await page.preview(selection);
  await Promise.all([page.release(route), page.release(route)]);
  expect(call.mock.calls.map(([, p]) => p?.path)).toEqual([
    '/dispatch/preview',
    '/dispatch/release',
    '/dispatch/job',
  ]);
  const params = call.mock.calls[1][1]!;
  expect(params.commandId).toBeTruthy();
  expect(JSON.parse(String(params.body))).toEqual({
    expected_context: context,
    preview_id: preview.preview_id,
    selection,
    route,
  });
  expect(page.getSnapshot().job?.job_id).toBe(jobId);
  expect(records.size).toBe(0);
});

it('ignores an in-flight personal reply after the page closes', async () => {
  const page = open();
  call.mockResolvedValueOnce(reply(job));
  const request = page.lookup(jobId);
  page.stop();
  await request;
  expect(page.getSnapshot().job).toBeNull();
  expect(lost).not.toHaveBeenCalled();
});

it('keeps an outstanding receipt from another window intact and keeps employee journals separate', async () => {
  const first = open();
  const second = open();
  call
    .mockResolvedValueOnce(reply(job))
    .mockResolvedValueOnce(reply(job))
    .mockRejectedValueOnce(new Error('lost'));
  await first.lookup(jobId);
  await second.lookup(jobId);
  await first.change({ kind: 'report', operation_id: 1, good: '1' });
  const pending = first.getSnapshot().pending;
  expect(pending).toBeTruthy();
  await second.change({ kind: 'report', operation_id: 1, good: '2' });
  expect(second.getSnapshot().pending).toBe(pending);
  expect([...records.values()]).toEqual([pending]);
  expect(call.mock.calls.filter(([, p]) => p?.path === '/dispatch/action')).toHaveLength(1);
  const other = new DispatchSession(
    { ...context, actor_sid: 'S-1-5-21-1-2-3-2999' },
    false,
    storage,
    lost,
  );
  expect(other.getSnapshot().pending).toBeNull();
});

it('refuses a mismatched quantity or demand in a release preview', async () => {
  const page = new DispatchSession(context, true, storage, lost);
  const selection = {
    part_number: 'UTLN-TEST',
    quantity: '8',
    build_on: '2026-12-15',
    required_on: '2026-12-17',
    demand_id: 'demand:SO1:UTLN-TEST:1',
    generation_id: 'f'.repeat(64),
    policy_revision: '2',
  };
  const source = {
    ...selection,
    demand: { demand_id: selection.demand_id },
    components: [{ line_id: 's-1' }],
  };
  for (const change of [
    { quantity: '9' },
    { demand: { demand_id: 'another' } },
    { policy_revision: '5' },
    { build_on: '2026-12-21' },
  ]) {
    call.mockResolvedValueOnce(
      reply({ contract, context, preview_id: 'e'.repeat(64), source: { ...source, ...change } }),
    );
    await page.preview(selection);
    expect(page.getSnapshot().review).toBeNull();
    expect(page.getSnapshot().error).toContain('no longer matches');
  }
});

it('requires a supervisor to confirm the exact jobs proposed for a shipment before release', async () => {
  const page = new DispatchSession(context, true, storage, lost);
  const selection = {
    part_number: 'UTLN-TEST',
    quantity: '7',
    build_on: '2026-12-15',
    required_on: '2026-12-17',
    demand_id: 'demand:SO1:UTLN-TEST:1',
    generation_id: 'f'.repeat(64),
    policy_revision: '2',
  };
  const preview = {
    contract,
    context,
    preview_id: 'e'.repeat(64),
    already_released: '0',
    shipment: { quantity: '3', job_ids: [jobId] },
    source: {
      ...selection,
      demand: { demand_id: selection.demand_id },
      components: [{ line_id: 's-1' }],
    },
  };
  const route = {
    revision: '1',
    operations: [{ name: 'Weld', work_center: 'Station 2', worker_sids: [context.actor_sid] }],
  };
  call
    .mockResolvedValueOnce(reply(preview))
    .mockResolvedValueOnce(reply({ error: 'dispatch_reconcile' }, 409));
  await page.preview(selection);
  await page.release(route);
  expect(call).toHaveBeenCalledTimes(1);
  await page.release(route, true);
  expect(JSON.parse(String(call.mock.calls[1][1]!.body))).toMatchObject({
    confirmed_shipments: [jobId],
    preview_id: preview.preview_id,
    selection,
    route,
  });
  expect(page.getSnapshot().error).toContain('Reconcile');
  expect(records.size).toBe(0);
});

it('retains the open job on Back and keeps a changed version behind an explicit refresh', async () => {
  const page = open();
  const target = { page: 'dispatch', initialJobId: jobId, initialOperation: 2 } as const;
  const prior = {
    ...job,
    before_version: '2',
    operations: [{ assigned: true }, { assigned: true }],
  };
  call
    .mockResolvedValueOnce(reply(prior))
    .mockResolvedValueOnce(reply(prior))
    .mockResolvedValueOnce(reply({ ...prior, version: '3' }));
  await page.lookup(jobId, '2');
  page.stop();
  await page.list();
  await page.change({ kind: 'start', operation_id: 2 });
  await page.print(() => {
    throw new Error('hidden traveler');
  });
  expect(call).toHaveBeenCalledTimes(1);
  expect(page.getSnapshot().job).toBeNull();
  const back = page.activate({ initialJobId: jobId, link: { target } });
  expect(page.getSnapshot().job).toBeNull();
  await back;
  expect(JSON.parse(String(call.mock.calls[1][1]?.body))).toEqual({
    job_id: jobId,
    before_version: '2',
  });
  expect(page.getSnapshot()).toMatchObject({ job: prior, stale: false });
  page.stop();
  await page.activate();
  expect(page.getSnapshot()).toMatchObject({ job: { ...prior, version: '3' }, stale: true });
  await page.change({ kind: 'start', operation_id: 2 });
  expect(call).toHaveBeenCalledTimes(3);
  call.mockResolvedValueOnce(reply({ error: 'forbidden' }, 403));
  page.stop();
  await page.activate();
  expect(page.getSnapshot()).toMatchObject({ lost: true, job: null, queue: null });
});

it('targets every explicitly opened queue operation while retaining unsent inputs by job and step', async () => {
  for (const length of [2, 3, 40]) {
    const page = open();
    const operations = Array.from({ length }, (_, i) => ({
      assigned: true,
      progress: { operation_id: i + 1 },
    }));
    call.mockResolvedValue(reply({ ...job, operations }));
    await page.lookup(jobId);
    const prior = page.getSnapshot().draft!;
    prior.write('operation', 1);
    prior.write('reason', 'Keep my input', 1);
    for (const selected of [length, 1, Math.ceil(length / 2)]) {
      await page.lookup(jobId, undefined, selected);
      const visible = page.getSnapshot().draft!;
      expect(visible.read('operation')).toBe(selected);
      expect(visible.read('reason', 1)).toBe('Keep my input');
      expect(visible.read('reason', length)).toBeUndefined();
      expect(page.unsavedJobs).toBe(1);
    }
    expect(records.size).toBe(0);
  }
  expect(call.mock.calls.every(([, args]) => !args?.commandId)).toBe(true);
});

it('returns to the employee clock in the current job even after reviewing a different step', async () => {
  const steps = [1, 2, 3];
  for (const clock of steps)
    for (const viewed of steps) {
      const page = open();
      const operations = steps.map((operation_id) => ({
        assigned: true,
        working: operation_id === clock,
        progress: { operation_id },
      }));
      call.mockResolvedValue(reply({ ...job, operations }));
      await page.lookup(jobId, undefined, viewed);
      const draft = page.getSnapshot().draft!;
      draft.write('reason', 'Unsubmitted', viewed);
      await page.lookup(jobId, undefined, 'working');
      expect(page.getSnapshot().draft?.read('operation')).toBe(clock);
      expect(page.getSnapshot().draft?.read('reason', viewed)).toBe('Unsubmitted');
      expect(records.size).toBe(0);
      expect(page.unsavedJobs).toBe(1);
    }
  expect(call.mock.calls.every(([, args]) => !args?.commandId)).toBe(true);
});

it('distinguishes a fresh operation link from Back for every pair of three steps', async () => {
  const options = [1, 2, 3];
  for (const initial of options)
    for (const selected of options) {
      const page = open();
      const makeLink = (index: number) => ({
        target: { page: 'dispatch' as const, initialJobId: jobId, initialOperation: index },
      });
      const operations = options.map((operation_id) => ({
        assigned: true,
        progress: { operation_id },
      }));
      call.mockResolvedValue(reply({ ...job, operations }));
      const link = makeLink(initial);
      await page.activate({ initialJobId: jobId, link });
      page.getSnapshot().draft!.write('operation', selected);
      page.stop();
      await page.activate({ initialJobId: jobId, link });
      expect(page.getSnapshot().draft?.read('operation')).toBe(selected);
      page.stop();
      await page.activate({ initialJobId: jobId, link: makeLink(initial) });
      expect(page.getSnapshot().draft?.read('operation')).toBe(initial);
      expect(page.unsavedJobs).toBe(0);
    }
});

it('keeps an interrupted save and its original retry payload through a hidden visit without storage', async () => {
  const page = new DispatchSession(context, false, null, lost);
  let deliver!: (value: ReturnType<typeof reply>) => void;
  const receipt = new Promise<ReturnType<typeof reply>>((resolve) => {
    deliver = resolve;
  });
  call.mockResolvedValueOnce(reply(job)).mockReturnValueOnce(receipt);
  await page.activate({ initialJobId: jobId });
  const action = page.change({ kind: 'report', operation_id: 1, good: '3', reason: 'First batch' });
  const pending = page.getSnapshot().pending;
  expect(pending).toBeTruthy();
  await vi.waitFor(() => expect(call).toHaveBeenCalledTimes(2));
  page.stop();
  deliver(reply({ contract, context, job_id: jobId, version: '3', kind: 'report' }));
  await action;
  expect(page.getSnapshot()).toMatchObject({ pending, busy: false });
  await page.recover();
  expect(call).toHaveBeenCalledTimes(2);
  call.mockResolvedValueOnce(reply(job));
  await page.activate({ initialJobId: 'WO-AAAAAAAAAAAAAAAA' });
  expect(call).toHaveBeenCalledTimes(3);
  expect(page.getSnapshot().job?.job_id).toBe(jobId);
  call.mockResolvedValueOnce(reply({ error: 'not_found' }, 404)).mockResolvedValueOnce(reply(job));
  await page.recover();
  expect(page.getSnapshot().canRetry).toBe(true);
  page.stop();
  await page.returnAfterCheck();
  await page.retry();
  expect(call).toHaveBeenCalledTimes(5);
  call.mockResolvedValueOnce(reply(job));
  await page.activate();
  expect(page.getSnapshot()).toMatchObject({ pending, canRetry: true });
  call.mockResolvedValueOnce(reply(job)).mockRejectedValueOnce(new Error('lost again'));
  await page.retry();
  expect(call.mock.calls.at(-1)?.[1]?.commandId).toBe(pending);
  expect(call.mock.calls.at(-1)?.[1]?.body).toBe(call.mock.calls[1][1]?.body);
  expect(page.getSnapshot()).toMatchObject({ pending, canRetry: false, checkedMissing: false });
});

it('keeps release edits when Back restores a consumed job link and honors a fresh click', async () => {
  const page = new DispatchSession(context, true, storage, lost);
  const target = { page: 'dispatch', initialJobId: jobId } as const;
  const link = { target };
  const linked = { ...job, supervisor: true };
  call
    .mockResolvedValueOnce(reply(linked))
    .mockResolvedValueOnce(reply({ contract, context, kind: 'start', job_id: jobId, version: '3' }))
    .mockResolvedValueOnce(reply({ ...linked, version: '3' }))
    .mockResolvedValueOnce(reply({ contract, context, items: [], employees: [] }));
  await page.activate({ initialJobId: jobId, link });
  await page.change({ kind: 'start', operation_id: 1 });
  expect(page.getSnapshot().job?.version).toBe('3');
  await page.sources({ query: 'SO1' });
  const prior = page.getSnapshot().sources;
  page.stop();
  await page.activate({ initialJobId: jobId, link });
  expect(page.getSnapshot().sources).toBe(prior);
  expect(call).toHaveBeenCalledTimes(4);
  page.stop();
  call.mockResolvedValueOnce(reply(linked));
  await page.activate({ initialJobId: jobId, link: { target } });
  expect(page.getSnapshot().job?.job_id).toBe(jobId);
});

it('invalidates the retained workspace when either dispatch grant, account or role changes', () => {
  const scope = (a: UserAccessResponse, live = a) => dispatchScope(a, live, a, a.context.actor_sid);
  const changed: UserAccessResponse = {
    ...access,
    systems: { ...access.systems!, supervised: ['dispatch'] },
  };
  expect(scope(access)).toBeTruthy();
  expect(scope(access)).toBe(scope({ ...access }));
  expect(scope(access, changed)).toBeNull();
  expect(scope(changed)).not.toBe(scope(access));
  expect(scope({ ...access, role: 'Administrator' })).not.toBe(scope(access));
  expect(scope({ ...access, context: { ...context, actor_sid: 'S-1-5-21-1-2-3-9999' } })).not.toBe(
    scope(access),
  );
  expect(scope({ ...access, systems: null })).toBeNull();
});

it('conceals a pending job until reassignment is checked on Back and keeps only receipt recovery after denial', async () => {
  const page = open();
  call
    .mockResolvedValueOnce(reply(queue))
    .mockResolvedValueOnce(reply(job))
    .mockRejectedValueOnce(new Error('interrupted'));
  await page.list();
  await page.lookup(jobId);
  await page.change({ kind: 'report', operation_id: 1, good: '3', reason: 'Restricted details' });
  const pending = page.getSnapshot().pending;
  expect(pending).toBeTruthy();
  page.stop();
  const missing = reply({ error: 'not_found' }, 404);
  call.mockResolvedValueOnce(missing).mockResolvedValueOnce(missing);
  const back = page.activate({ initialJobId: jobId });
  expect(page.getSnapshot()).toMatchObject({ pending, job: null, queue: null, canRetry: false });
  await back;
  expect(call.mock.calls.at(-1)?.[1]?.path).toBe('/dispatch/job');
  expect(JSON.stringify(page.getSnapshot())).not.toContain(jobId);
  await page.recover();
  await page.retry();
  expect(page.getSnapshot()).toMatchObject({
    pending,
    checkedMissing: true,
    canRetry: false,
    job: null,
  });
  expect([...records.values()]).toEqual([pending]);
  expect(call.mock.calls.filter(([, p]) => p?.path === '/dispatch/action')).toHaveLength(1);
});

it.each(['receipt', 'retry', 'version', 'removed'])(
  'rechecks authority at %s before a retry can repeat work',
  async (when) => {
    const page = open();
    call.mockResolvedValueOnce(reply(job)).mockRejectedValueOnce(new Error('interrupted'));
    await page.lookup(jobId);
    await page.change({ kind: 'start', operation_id: 1 });
    const pending = page.getSnapshot().pending;
    const missing = reply({ error: 'not_found' }, 404);
    call
      .mockResolvedValueOnce(missing)
      .mockResolvedValueOnce(when === 'receipt' ? missing : reply(job));
    await page.recover();
    expect(page.getSnapshot().canRetry).toBe(when !== 'receipt');
    if (when !== 'receipt')
      call.mockResolvedValueOnce(
        when === 'version'
          ? reply({ ...job, version: '4' })
          : when === 'removed'
            ? reply({ ...job, operations: [{ assigned: false }] })
            : missing,
      );
    await page.retry();
    expect(call.mock.calls.filter(([, p]) => p?.path === '/dispatch/action')).toHaveLength(1);
    expect(call.mock.calls.at(-1)?.[1]?.path).toBe('/dispatch/job');
    expect(page.getSnapshot()).toMatchObject({ pending, checkedMissing: true, canRetry: false });
    if (when !== 'version') expect(page.getSnapshot().job).toBeNull();
  },
);

it('restores only the authorized job and version after A to picking to B and Back twice', async () => {
  const page = open();
  const other = { ...job, job_id: 'WO-AAAAAAAAAAAAAAAA' };
  const target = (id: string) => ({
    initialJobId: id,
    link: { target: { page: 'dispatch' as const, initialJobId: id } },
  });
  const a = target(jobId);
  const b = target(other.job_id);
  call
    .mockResolvedValueOnce(reply(job))
    .mockResolvedValueOnce(reply(other))
    .mockResolvedValueOnce(reply(job))
    .mockResolvedValueOnce(reply({ error: 'not_found' }, 404))
    .mockResolvedValueOnce(reply(job));
  await page.lookup(jobId);
  const draft = page.getSnapshot().draft!;
  draft.write('operation', 2);
  expect(page.unsavedJobs).toBe(0);
  draft.write('reason', 'A work in progress', 2);
  draft.write('counts', { good: '2', scrap: '1', rework: '0' }, 2);
  expect(page.unsavedJobs).toBe(1);
  page.stop();
  expect(page.getSnapshot().draft).toBeNull();
  await page.activate(b);
  expect(page.getSnapshot().draft?.read('reason', 2)).toBeUndefined();
  page.getSnapshot().draft!.write('reason', 'Only for B', 2);
  expect(page.unsavedJobs).toBe(2);
  page.stop();
  const back = page.activate(a);
  expect(page.getSnapshot().job).toBeNull();
  expect(page.getSnapshot().draft).toBeNull();
  await back;
  expect(page.getSnapshot().draft?.read('operation')).toBe(2);
  expect(page.getSnapshot().draft?.read('reason', 2)).toBe('A work in progress');
  expect(page.getSnapshot().draft?.read('counts', 2)).toMatchObject({ good: '2', scrap: '1' });
  expect(page.unsavedJobs).toBe(2);
  page.stop();
  await page.activate(a);
  expect(page.getSnapshot().draft).toBeNull();
  expect(page.unsavedJobs).toBe(1);
  await page.lookup(jobId);
  expect(page.getSnapshot().draft?.read('reason', 2)).toBeUndefined();
});

it('retains only receipt recovery if reassignment wins the race after the retry read', async () => {
  const page = open();
  const hidden = reply({ error: 'not_found' }, 404);
  call
    .mockResolvedValueOnce(reply(job))
    .mockRejectedValueOnce(new Error('lost'))
    .mockResolvedValueOnce(hidden)
    .mockResolvedValueOnce(reply(job))
    .mockResolvedValueOnce(reply(job))
    .mockResolvedValueOnce(hidden);
  await page.lookup(jobId);
  await page.change({ kind: 'start', operation_id: 1 });
  const pending = page.getSnapshot().pending;
  await page.recover();
  await page.retry();
  expect(page.getSnapshot()).toMatchObject({
    pending,
    job: null,
    draft: null,
    canRetry: false,
    checkedMissing: false,
  });
  expect([...records.values()]).toEqual([pending]);
  call.mockResolvedValueOnce(hidden);
  await page.recover();
  expect(page.getSnapshot()).toMatchObject({
    pending,
    job: null,
    draft: null,
    canRetry: false,
    checkedMissing: true,
  });
  expect(call.mock.calls.filter(([, p]) => p?.path === '/dispatch/action')).toHaveLength(2);
});

it('never publishes a pending operation draft after the employee keeps only another step', async () => {
  const page = open();
  call
    .mockResolvedValueOnce(reply(job))
    .mockRejectedValueOnce(new Error('interrupted'))
    .mockResolvedValueOnce(reply({ error: 'not_found' }, 404))
    .mockResolvedValueOnce(
      reply({ ...job, operations: [{ assigned: false }, { assigned: true }] }),
    );
  await page.lookup(jobId);
  page.getSnapshot().draft!.write('reason', 'Unsent note', 1);
  await page.change({ kind: 'start', operation_id: 1 });
  const visible = vi.fn();
  const unsubscribe = page.subscribe(() => {
    if (page.getSnapshot().draft) visible();
  });
  await page.recover();
  unsubscribe();
  expect(visible).not.toHaveBeenCalled();
  expect(page.getSnapshot()).toMatchObject({
    job: null,
    draft: null,
    checkedMissing: true,
    canRetry: false,
  });
});
