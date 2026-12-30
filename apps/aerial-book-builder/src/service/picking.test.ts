import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import PickLists from './PickLists';
import { pickingScope, pickWorkAccess, pickWorkLink, resumePick } from './pickingVisit';
import type { InventorySession } from './inventorySession';
import { UserAccessContext } from './userAccess';
import { PickActions, PickJournal } from './PickActions';
import { PickDocument } from './PickDocument';
import { filterPicks, movementOptions, makePickCommand, pickTarget } from './pickingRows';
import { beforeEach, expect, it, vi } from 'vitest';
import { sidecarCall } from '../hooks/useSidecar';
import { loadPickJobs, loadSheet, postPick, recheckPickWork } from './pickingClient';
import type {
  PickCommand,
  PickHistory,
  PickSheetResponse,
  UserAccessResponse,
} from './generated/types.gen';

vi.mock('../hooks/useSidecar', () => ({ sidecarCall: vi.fn() }));
const call = vi.mocked(sidecarCall);
const context = {
  instance_id: '11111111-1111-4111-8111-111111111111',
  actor_sid: 'S-1-5-21-1-2-3-1001',
};
const generation = 'a'.repeat(64);
const jobDigest = 'b'.repeat(64);
const owner = { context, generation, onAccessLost: vi.fn() };
const signal = new AbortController().signal;
const envelope = { contract: 'companion-v1' as const, context };
function reply(value: object, status = 200) {
  return {
    status,
    headers: { 'Content-Type': 'application/json' },
    bodyBase64: btoa(JSON.stringify(value)),
  };
}
const job = {
  job_id: 'W-1',
  part_number: 'HOIST',
  revision: 'A',
  quantity: '2',
  required_on: '2026-12-28',
  released_at: '2026-12-24T12:00:00Z',
  completed_at: null,
};
const sheet: PickSheetResponse = {
  ...envelope,
  generation_id: generation,
  revision: '3',
  can_record: true,
  can_supervise: false,
  business_date: '2026-12-24',
  source_check: {
    checked_at: '2026-12-24T12:00:00Z',
    last_success_at: '2026-12-24T12:00:00Z',
    outcome: 'unchanged',
    overdue: false,
  },
  plan: {
    jobs: [
      {
        ...job,
        unit: 'EA',
        finished: '0',
        remaining_output: '2',
        receivable: '1',
        job_digest: jobDigest,
        problem: null,
        unpriced: true,
        wip_value: null,
        output_value: null,
        scrap_value: null,
      },
    ],
    history: [],
    rows: [
      {
        job_id: 'W-1',
        line_id: '010',
        area: 'STORES',
        bin: 'A-12',
        part_number: 'CLIP',
        unit: 'EA',
        description: 'Retaining clip',
        free: '1',
        required: '10',
        gathered: '0',
        staged: '0',
        issued: '6',
        returned: '1',
        consumed: '0',
        scrapped: '0',
        wip: '5',
        remaining: '5',
        suggested: '1',
        short: '4',
        problem: null,
        trace: ['Lot 7 / S1'],
      },
    ],
  },
};
const command: PickCommand = {
  expected_context: context,
  expected_generation: generation,
  expected_revision: '3',
  job_id: 'W-1',
  job_digest: jobDigest,
  move: { action: 'gather', line_id: '010', area: 'STORES', quantity: '1', scan_id: 'P-7' },
};

beforeEach(() => {
  call.mockReset();
  owner.onAccessLost.mockClear();
});

it('reads through service IPC and retries a lost response with one exact movement identity', async () => {
  call.mockResolvedValueOnce(
    reply({ ...envelope, dispatch_available: true, jobs: [job], total: 1 }),
  );
  expect((await loadPickJobs(owner, 'HOIST', signal)).jobs).toEqual([job]);
  call.mockResolvedValueOnce(reply(sheet));
  expect(await loadSheet(owner, { job_ids: ['W-1'] }, signal)).toEqual(sheet);
  call.mockRejectedValueOnce(new Error('lost after commit'));
  await expect(postPick(owner, command, signal)).rejects.toThrow(/confirm/i);
  call.mockResolvedValueOnce(reply({ ...envelope, revision: '4' }));
  expect(await postPick(owner, command, signal)).toBe('4');
  const key = call.mock.calls[2][1]?.commandId;
  expect(key).toMatch(/^[0-9a-f-]{36}$/);
  expect(
    call.mock.calls.map(([method, request]) => [method, request?.path, request?.commandId]),
  ).toEqual([
    ['service.http', '/picking/jobs', ''],
    ['service.http', '/picking/sheet', ''],
    ['service.http', '/picking/command', key],
    ['service.http', '/picking/command', key],
  ]);
  expect(call.mock.calls[3][1]?.body).toBe(JSON.stringify(command));
});

it('keeps the exact visible area, bin, order, trace, quantities and shortage on the printed route', () => {
  const stores = sheet.plan.rows[0];
  const paint = {
    ...stores,
    area: 'AREA2' as const,
    bin: 'P-2',
    line_id: '020',
    part_number: 'WIRE',
    unit: 'FT',
    trace: [],
    description: 'Galvanized wire',
    suggested: '0.25',
    short: '0.5',
    required: '0.75',
    remaining: '0.75',
    issued: '0',
    returned: '0',
    wip: '0',
    free: '0.25',
  };
  const data = { ...sheet, plan: { ...sheet.plan, rows: [stores, paint] } };
  const route = filterPicks(data, { area: 'STORES', search: 'CLIP', outstanding: true });
  const screen = renderToStaticMarkup(
    createElement(PickDocument, { sheet: data, route, onSelect: vi.fn() }),
  );
  const paper = renderToStaticMarkup(createElement(PickDocument, { sheet: data, route }));
  const cells = (html: string) =>
    [...(html.match(/<tbody>(.*)<\/tbody>/s)?.[1] ?? '').matchAll(/<td[^>]*>(.*?)<\/td>/gs)].map(
      (match) =>
        match[1]
          .replace(/<[^>]*>/g, ' ')
          .trim()
          .replace(/\s+/g, ' '),
    );
  expect(cells(paper)).toEqual(cells(screen));
  expect(cells(screen)).toEqual([
    'Stores A-12',
    'CLIP Retaining clip Lot 7 / S1',
    'W-1 010',
    '10 EA',
    '0 gathered 0 staged',
    '6 issued 1 returned',
    '5 WIP 0 scrap 0 used',
    '5',
    '1',
    '1',
    '4',
    '',
  ]);
  expect(paper).toContain('2026-12-24');
  expect(paper).toContain('HOIST');
  expect(screen).not.toContain('pick-sheet-stamp');
  const stamp = paper.match(/<tr class="pick-sheet-stamp">(.*?)<\/tr>/s)?.[1] ?? '';
  for (const ref of [
    'Released job',
    '2026-12-24',
    'Journal #3',
    'Source ' + generation.slice(0, 12),
    'Verified',
    '1 of 2 rows',
    'Rehearsal only',
  ])
    expect(stamp).toContain(ref);
  expect(paper).not.toContain('WIRE');
  expect(filterPicks(data, { area: 'all', search: '', outstanding: false }).rows).toEqual([
    stores,
    paint,
  ]);
  expect(filterPicks(data, { area: 'all', search: 'p-2', outstanding: true }).rows).toEqual([
    paint,
  ]);
});

it('keeps a one-line paper order distinct from released work on every page', () => {
  const manual = {
    ...sheet,
    source_check: { ...sheet.source_check, overdue: true },
    plan: { ...sheet.plan, jobs: [{ ...sheet.plan.jobs[0], released_at: null }] },
  };
  const route = { rows: manual.plan.rows, label: 'All areas' };
  const paper = renderToStaticMarkup(createElement(PickDocument, { sheet: manual, route }));
  const stamp = paper.match(/<tr class="pick-sheet-stamp">(.*?)<\/tr>/s)?.[1] ?? '';
  for (const ref of ['Work Order', 'Paper instructions only', '1 of 1 row', 'Check required'])
    expect(stamp).toContain(ref);
  expect(paper).not.toContain('1 of 1 rows');
  expect(paper).toContain('Verify stock');
  expect(paper).toContain('Picked by');
  expect(paper).toContain('Checked by');
  expect(stamp).not.toContain('Rehearsal only');
});

const staged: PickHistory = {
  actor: 'Worker 2',
  revision: '3',
  recorded_at: '2026-12-24T13:00:01Z',
  generation_id: generation,
  reversed_by: null,
  reversible: true,
  open_quantity: '2',
  movement: {
    job_id: 'W-1',
    job_digest: jobDigest,
    line_id: '010',
    action: 'stage',
    quantity: '3',
    stock_change: '0',
    area: 'STORES',
    part_number: 'CLIP',
    bin: 'A-12',
    unit: 'EA',
    reference: '2',
    lot: 'L-2',
    reason: null,
    serial: null,
    scan_id: null,
  },
};

it('turns an open staged balance into an exact linked issue without accepting another job or area', () => {
  const data = { ...sheet, plan: { ...sheet.plan, history: [staged] } };
  const progress = data.plan.jobs[0];
  const row = data.plan.rows[0];
  const options = movementOptions(data, progress, row);
  expect(options.map((o) => o.action)).toEqual(['issue', 'gather', 'put_back', 'output']);
  expect(options[0].limit).toBe('2');
  expect(
    makePickCommand(data, progress, row, options[0], { quantity: '1.5', scan_id: ' B-11 ' }),
  ).toEqual({
    ...command,
    move: { action: 'issue', reference: '3', quantity: '1.5', scan_id: 'B-11' },
  });
  expect(() => makePickCommand(data, progress, row, options[0], { quantity: '2.000001' })).toThrow(
    /quantity/i,
  );
  expect(
    movementOptions(data, progress, { ...row, area: 'AREA2' }).map((o) => o.action),
  ).not.toContain('issue');
  expect(movementOptions({ ...data, can_record: false }, progress, row)).toEqual([]);
  const supervisor = movementOptions({ ...data, can_supervise: true }, progress, row).map(
    (o) => o.action,
  );
  expect(supervisor).toEqual(expect.arrayContaining(['charge', 'reverse']));
  expect(supervisor).not.toContain('final');
  expect(
    movementOptions({ ...data, can_supervise: true }, { ...progress, receivable: '2' }, row).map(
      (o) => o.action,
    ),
  ).toContain('final');
  expect(
    makePickCommand(data, progress, row, options[3], { quantity: '1', area: 'AREA2' }).move,
  ).toEqual({ action: 'output', quantity: '1', area: 'AREA2' });
});

it('clears a changed identity and never automatically retries an unconfirmed write', async () => {
  call.mockResolvedValueOnce(
    reply({ ...sheet, context: { ...context, actor_sid: 'S-1-5-21-1-2-3-1002' } }),
  );
  await expect(loadSheet(owner, { job_ids: ['W-1'] }, signal)).rejects.toThrow(/access/i);
  expect(owner.onAccessLost).toHaveBeenCalledOnce();
  call.mockResolvedValueOnce(reply({ error: 'stale_pick' }, 409));
  await expect(postPick(owner, command, signal)).rejects.toThrow(/refresh/i);
  expect(call).toHaveBeenCalledTimes(2);
});

it('allows a supervisor to attach precise charge amounts and keeps the actor and source out of editable fields', () => {
  const data = { ...sheet, can_supervise: true };
  const job = data.plan.jobs[0];
  const option = { action: 'charge' as const };
  const charge = { amount: '17.15', charge_type: 'labor' as const, reason: 'Bench setup' };
  expect(makePickCommand(data, job, undefined, option, charge).move).toEqual({
    action: 'charge',
    ...charge,
  });
  expect(() =>
    makePickCommand(data, job, undefined, option, { ...charge, amount: '17.159' }),
  ).toThrow(/cents/i);
});

it('shows a worker the exact issue reference and only offers reversal and charges to supervisors', () => {
  const data = { ...sheet, plan: { ...sheet.plan, history: [staged] } };
  const render = (can_supervise: boolean) =>
    renderToStaticMarkup(
      createElement(PickActions, {
        sheet: { ...data, can_supervise },
        job: data.plan.jobs[0],
        row: data.plan.rows[0],
        disabled: false,
        onCommit: vi.fn(),
      }),
    );
  const worker = render(false);
  expect(worker).toContain('Issue to WIP');
  expect(worker).toContain('#3');
  expect(worker).toContain('L-2');
  expect(worker).not.toContain('Reverse');
  expect(worker).not.toContain('Add charge');
  expect(worker).not.toContain('Unit cost');
  expect(render(true)).toContain('Unit cost');
  expect(render(true)).toContain('Reverse');
  const journal = renderToStaticMarkup(createElement(PickJournal, { events: [staged] }));
  expect(journal).toContain('Worker 2');
  expect(journal).toContain('W-1');
  expect(journal).toContain('#2');
});

it('restricts the page to an active matching employee, keeping the independent Work Order option when dispatch is off', () => {
  const view = { context, generation_id: generation, role: 'Operator' };
  const snapshot = { view: null, online: true, blocked: false }; // Search cleared Inventory rows.
  const session = {
    subscribe: () => () => undefined,
    getSnapshot: () => snapshot,
    getSource: () => view,
  } as unknown as InventorySession;
  const access: UserAccessResponse = {
    ...envelope,
    role: 'Operator',
    permissions: {
      assign_part_types: false,
      manage_part_types: false,
      manage_users: false,
      submit_suggestions: false,
      edit_bom_drafts: false,
      release_boms: false,
    },
    systems: { revision: '3', enabled: ['picking'], supervised: [] },
  };
  const page = (value: UserAccessResponse | null, active = true) =>
    renderToStaticMarkup(
      createElement(
        UserAccessContext.Provider,
        { value },
        createElement(PickLists, { active, session }),
      ),
    );
  expect(page(access)).toContain('Work Order reference');
  expect(pickingScope(access, generation)).toBe(
    pickingScope(
      { ...access, systems: { revision: '4', enabled: ['picking', 'sales'], supervised: [] } },
      generation,
    ),
  );
  expect(pickingScope(access, generation)).not.toBe(
    pickingScope(
      { ...access, systems: { revision: '3', enabled: ['picking'], supervised: ['picking'] } },
      generation,
    ),
  );
  expect(pickingScope(access, generation)).not.toBe(pickingScope(access, 'c'.repeat(64)));
  expect(
    pickingScope(
      { ...access, systems: { revision: '4', enabled: [], supervised: [] } },
      generation,
    ),
  ).toBeNull();
  expect(pickingScope(access, generation)).not.toBe(
    pickingScope(
      { ...access, context: { ...context, actor_sid: 'S-1-5-21-1-2-3-1002' } },
      generation,
    ),
  );
  expect(page(access)).toContain('Released jobs are unavailable');
  expect(page(null)).not.toContain('Work Order reference');
  expect(page({ ...access, role: 'Administrator' })).not.toContain('Work Order reference');
  expect(
    page({ ...access, context: { ...context, actor_sid: 'S-1-5-21-1-2-3-1010' } }),
  ).not.toContain('Work Order reference');
  expect(page(access, false)).toBe('');
  snapshot.online = false;
  expect(page(access)).not.toContain('Work Order reference');
});

it('keeps component-free jobs selectable without assigning them a filtered-out line', () => {
  const plain = { ...sheet.plan.jobs[0], job_id: 'W-2', part_number: 'PAINT-ONLY' };
  const data = { ...sheet, plan: { ...sheet.plan, jobs: [...sheet.plan.jobs, plain] } };
  const route = filterPicks(data, { area: 'all', search: '', outstanding: false });
  const normal = pickTarget(data, route, '');
  expect(normal.jobsWithoutLines).toEqual([plain]);
  expect(normal.row?.job_id).toBe('W-1');
  const finish = pickTarget(data, route, JSON.stringify([plain.job_id]));
  expect(finish.row).toBeUndefined();
  expect(finish.job).toEqual(plain);
  const hidden = pickTarget(data, { rows: [], label: 'Filtered' }, '');
  expect(hidden.row).toBeUndefined();
  expect(hidden.job).toBeUndefined();
  expect(pickTarget(sheet, { rows: [], label: 'Filtered' }, '').job).toBeUndefined();
});

it('requests an older movement page on the reviewed revision and rejects a changed journal', async () => {
  const journal = { revision: '12001', view: 'all' as const, page: 481 };
  const oldest = {
    ...sheet,
    revision: '12001',
    plan: {
      ...sheet.plan,
      history: [
        {
          ...staged,
          revision: '1',
          movement: { ...staged.movement, action: 'gather' as const, reference: null },
        },
      ],
      journal: { page: 481, pages: 481, total: 12001, view: 'all' as const },
    },
  };
  const selection = { job_ids: ['W-1'], journal };
  call.mockResolvedValueOnce(reply(oldest));
  expect(await loadSheet(owner, selection, signal)).toEqual(oldest);
  expect(JSON.parse(String(call.mock.calls[0][1]?.body)).journal).toEqual(journal);
  call.mockResolvedValueOnce(reply({ ...oldest, revision: '12002' }));
  await expect(loadSheet(owner, selection, signal)).rejects.toThrow(/refresh/i);
  call.mockResolvedValueOnce(
    reply({ ...oldest, plan: { ...oldest.plan, journal: { ...oldest.plan.journal, page: 480 } } }),
  );
  await expect(loadSheet(owner, selection, signal)).rejects.toThrow(/refresh/i);
});

it('presents a bounded journal with navigation to older holdings, receipt links and supervisor corrections', () => {
  const receipt = {
    ...staged,
    revision: '12001',
    movement: { ...staged.movement, action: 'output' as const },
    links_page: 2,
    links_pages: 3,
  };
  const journal = { page: 2, pages: 481, total: 12001, view: 'all' as const };
  const render = (canSupervise: boolean) =>
    renderToStaticMarkup(
      createElement(PickJournal, {
        events: [receipt],
        journal,
        canSupervise,
        onNavigate: vi.fn(),
      }),
    );
  const worker = render(false);
  expect(worker).toContain('12001 entries');
  expect(worker).toContain('Show older entries');
  expect(worker).toContain('Show newer entries');
  expect(worker).toContain('Open material');
  expect(worker).toContain('Next links for #12001');
  expect(worker).toContain('Previous links for #12001');
  expect(worker).not.toContain('Reversible entries');
  expect(render(true)).toContain('Reversible entries');
});

it('shows when the printed and screen traces continue in the journal', () => {
  const route = { rows: [{ ...sheet.plan.rows[0], trace_extra: 28 }], label: 'All areas' };
  const render = (onSelect?: () => void) =>
    renderToStaticMarkup(createElement(PickDocument, { sheet, route, onSelect }));
  expect(render()).toContain('28 more labels');
  expect(render(vi.fn())).toContain('28 more labels');
});

it('uses the original reference on filtered pages after thousands of later entries', async () => {
  const original = { ...staged, revision: '2', movement: { ...staged.movement, reference: '1' } };
  for (const view of ['open', 'reversible'] as const) {
    const journal = { revision: '12002', view, page: 1 };
    const snapshot = {
      ...sheet,
      revision: journal.revision,
      can_supervise: view === 'reversible',
      plan: { ...sheet.plan, history: [original], journal: { page: 1, pages: 1, total: 1, view } },
    };
    call.mockResolvedValueOnce(reply(snapshot));
    const result = await loadSheet(owner, { job_ids: ['W-1'], journal }, signal);
    const [job] = result.plan.jobs;
    const [row] = result.plan.rows;
    const action = view === 'open' ? 'issue' : 'reverse';
    const option = movementOptions(result, job, row).find((entry) => entry.action === action);
    expect(option).toBeDefined();
    const fields = view === 'open' ? { quantity: '2' } : { reason: 'Wrong tray' };
    const cmd = makePickCommand(result, job, row, option!, fields);
    expect(cmd.expected_revision).toBe('12002');
    expect(cmd.move).toEqual({ action, reference: '2', ...fields });
  }
});

it('opens My Work only for a selected release with explicit current permission', () => {
  const worker = pickWorkAccess({
    revision: '1',
    enabled: ['picking', 'dispatch'],
    supervised: ['picking'],
  });
  const supervisor = pickWorkAccess({
    revision: '2',
    enabled: ['picking', 'dispatch'],
    supervised: ['dispatch'],
  });
  const revoked = pickWorkAccess({ revision: '3', enabled: ['picking'], supervised: [] });
  const [legacy] = sheet.plan.jobs;
  const permitted = { ...legacy, can_open_work: true };
  const other = { ...legacy, job_id: 'W-2', can_open_work: false };
  expect(pickWorkLink(permitted, worker, worker)).toEqual({ jobId: 'W-1', canOpenWork: true });
  expect(pickWorkLink(other, worker, worker).canOpenWork).toBe(false);
  expect(pickWorkLink(legacy, supervisor, supervisor).canOpenWork).toBe(false);
  expect(pickWorkLink(permitted, supervisor, worker).canOpenWork).toBe(false);
  expect(pickWorkLink(permitted, supervisor, revoked).canOpenWork).toBe(false);
  const paper = { ...permitted, released_at: null };
  expect(pickWorkLink(paper, worker, worker).canOpenWork).toBe(false);
  const malformed = JSON.parse(JSON.stringify({ ...permitted, can_open_work: 'false' }));
  expect(pickWorkLink(malformed, worker, worker).canOpenWork).toBe(false);
});

it('requires fresh assignments on Back even when both the employee and Dispatch role are unchanged', async () => {
  const before = { ...sheet.plan.jobs[0], can_open_work: true };
  const another = { ...before, job_id: 'W-2', can_open_work: false };
  const queued = pickWorkLink(before, 'employee', 'employee', null);
  expect(queued.canOpenWork).toBe(false);
  const jobs = [
    { ...before, can_open_work: false },
    { ...another, can_open_work: true },
  ];
  call.mockResolvedValueOnce(reply({ ...sheet, revision: '5', plan: { ...sheet.plan, jobs } }));
  const review = await recheckPickWork(owner, ['W-1', 'W-2'], signal);
  expect(pickWorkLink(before, 'employee', 'employee', review).canOpenWork).toBe(false);
  expect(pickWorkLink(another, 'employee', 'employee', review).canOpenWork).toBe(true);
  expect(
    pickWorkLink({ ...another, job_digest: 'c'.repeat(64) }, 'employee', 'employee', review)
      .canOpenWork,
  ).toBe(false);
  expect(pickWorkLink(another, 'employee', undefined, review).canOpenWork).toBe(false);
  expect(sheet.revision).toBe('3');
  expect(call).toHaveBeenCalledTimes(1);
  expect(call.mock.calls[0][1]?.path).toBe('/picking/sheet');
  expect(JSON.parse(String(call.mock.calls[0][1]?.body))).toEqual({
    expected_context: context,
    job_ids: ['W-1', 'W-2'],
  });
});

it('fails closed on an old, ambiguous, canceled or unauthorized assignment review', async () => {
  const permitted = { ...sheet.plan.jobs[0], can_open_work: true };
  call.mockResolvedValueOnce(reply(sheet));
  const legacy = await recheckPickWork(owner, ['W-1'], signal);
  expect(pickWorkLink(permitted, 'employee', 'employee', legacy).canOpenWork).toBe(false);

  call.mockResolvedValueOnce(
    reply({ ...sheet, plan: { ...sheet.plan, jobs: [permitted, permitted] } }),
  );
  await expect(recheckPickWork(owner, ['W-1', 'W-2'], signal)).rejects.toThrow(/source/i);
  const canceled = new AbortController();
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  call.mockReturnValueOnce(
    held.then(() => reply({ ...sheet, plan: { ...sheet.plan, jobs: [permitted] } })),
  );
  const previousVisit = recheckPickWork(owner, ['W-1'], canceled.signal);
  await vi.waitFor(() => expect(call).toHaveBeenCalledTimes(3));
  canceled.abort();
  release();
  await expect(previousVisit).rejects.toMatchObject({ name: 'AbortError' });
  expect(owner.onAccessLost).not.toHaveBeenCalled();

  call.mockResolvedValueOnce(reply({ error: 'forbidden' }, 403));
  await expect(recheckPickWork(owner, ['W-1'], signal)).rejects.toThrow(/access/i);
  expect(owner.onAccessLost).toHaveBeenCalledOnce();
  expect(call.mock.calls.every(([, request]) => request?.path === '/picking/sheet')).toBe(true);
});

it('keeps the original pick visit when Back restores a job and queues a different job until retry', () => {
  expect(resumePick(null, false, {})).toBeNull();
  const visit = resumePick(null, true, { jobId: 'W-1' })!;
  expect(visit.selection).toEqual({ job_ids: ['W-1'] });
  expect(resumePick(visit, false, {})).toBe(visit);
  expect(resumePick(visit, true, { jobId: 'W-1' })).toBe(visit);
  expect(resumePick(visit, true, {})).toBe(visit);
  const waiting = resumePick(visit, true, { jobId: 'W-2' }, command)!;
  expect(waiting.selection).toBe(visit.selection);
  expect(waiting.deferred?.jobId).toBe('W-2');
  expect(resumePick(waiting, false, {}, command)).toBe(waiting);
  expect(resumePick(waiting, true, { jobId: 'W-2' })).toBe(waiting);
  const another = resumePick(visit, true, { jobId: 'W-2' })!;
  expect(another.key).not.toBe(visit.key);
  expect(another.selection).toEqual({ job_ids: ['W-2'] });
  const tickets = [{ work_order: 'P-7', part_number: 'HOIST', quantity: 2 }];
  const paper = resumePick(null, true, { workOrders: tickets })!;
  expect(resumePick(paper, false, {})).toBe(paper);
  expect(resumePick(paper, true, { workOrders: structuredClone(tickets) })).toBe(paper);
});

it('distinguishes Back to a focused job from a fresh My Work link after the operator changed orders', () => {
  const multi = { ...resumePick(null, true, {})!, selection: { job_ids: ['W-1', 'W-2'] } };
  const link = { target: { page: 'picking', jobId: 'W-1' } } as const;
  const destination = { jobId: 'W-1', link };
  const back = resumePick(multi, true, destination, command, 'W-1')!;
  expect(back.selection).toBe(multi.selection);
  expect(back.deferred).toBeUndefined();

  const changed = { ...back, selection: { job_ids: ['W-2'] } };
  expect(resumePick(changed, true, destination, undefined, 'W-2')).toBe(changed);
  const fresh = { ...destination, link: { ...link } };
  const second = { ...command, job_id: 'W-2' };
  const blocked = resumePick(changed, true, fresh, second, 'W-2')!;
  expect(blocked.selection).toBe(changed.selection);
  expect(blocked.deferred?.jobId).toBe('W-1');
  expect(resumePick(changed, true, fresh, undefined, 'W-2')?.selection).toEqual({
    job_ids: ['W-1'],
  });
});

it('keeps the exact issue receipt after an Inventory detour, including its idempotency key', async () => {
  const issue: PickCommand = {
    ...command,
    move: { action: 'issue', reference: '2', quantity: '1.5', scan_id: 'T-8' },
  };
  call.mockRejectedValueOnce(new Error('lost after committing the issue'));
  await expect(postPick(owner, issue, signal)).rejects.toThrow(/confirm/i);
  call.mockResolvedValueOnce(reply({ ...sheet, revision: '4' }));
  await loadSheet(owner, { job_ids: ['W-1'] }, signal);
  call.mockResolvedValueOnce(reply({ ...envelope, revision: '4' }));
  expect(await postPick(owner, issue, signal)).toBe('4');
  const requests = call.mock.calls.filter(([, request]) => request?.path === '/picking/command');
  expect(requests).toHaveLength(2);
  expect(requests[1][1]?.commandId).toBe(requests[0][1]?.commandId);
  expect(requests[1][1]?.body).toBe(requests[0][1]?.body);
});

it('keeps demand and trace cells identical on every filtered pick route and its printout', () => {
  const rows = Array.from({ length: 8 }, (_, index) => ({
    ...sheet.plan.rows[0],
    job_id: index < 4 ? 'W-1' : 'W-2',
    line_id: 'line-' + Math.floor(index / 2),
    area: index % 2 ? ('AREA2' as const) : ('STORES' as const),
    bin: index % 2 ? 'P-12' : 'S-10',
    part_number: 'CLIP-' + Math.floor(index / 2),
    trace: ['Lot-' + index + '-長' + 'X'.repeat(index * 17)],
    remaining: Math.floor(index / 2) % 2 ? '0' : '5',
  }));
  const jobs = [sheet.plan.jobs[0], { ...sheet.plan.jobs[0], job_id: 'W-2' }];
  const data = { ...sheet, plan: { ...sheet.plan, rows, jobs } };
  const bySearch: [string, number[]][] = [
    ['', [0, 1, 2, 3, 4, 5, 6, 7]],
    [' w-2 ', [4, 5, 6, 7]],
    ['line-1', [2, 3]],
    ['p-12', [1, 3, 5, 7]],
    ['lot-4-長', [4]],
    ['missing', []],
  ];
  const cells = (markup: string) =>
    Array.from(
      (markup.match(/<tbody>(.*)<\/tbody>/s)?.[1] ?? '').matchAll(/<td[^>]*>(.*?)<\/td>/gs),
      (match) => match[1].replace(/<[^>]*>/g, ''),
    );
  for (const area of ['all', 'STORES', 'AREA2'] as const) {
    for (const outstanding of [true, false]) {
      for (const [search, indexed] of bySearch) {
        const expected = indexed
          .filter(
            (index) =>
              (area === 'all' || index % 2 === (area === 'STORES' ? 0 : 1)) &&
              (!outstanding || [0, 1, 4, 5].includes(index)),
          )
          .map((index) => rows[index]);
        const route = filterPicks(data, { area, outstanding, search });
        expect(route.rows).toEqual(expected);
        const screen = renderToStaticMarkup(
          createElement(PickDocument, { sheet: data, route, onSelect: vi.fn() }),
        );
        const paper = renderToStaticMarkup(createElement(PickDocument, { sheet: data, route }));
        const printed = cells(paper);
        expect(printed).toEqual(cells(screen));
        expect(printed).toHaveLength(expected.length * 12);
        if (expected.length) {
          const stamp = paper.match(/<tr class="pick-sheet-stamp">(.*?)<\/tr>/s)?.[1];
          expect(stamp).toContain(expected.length + ' of 8 rows');
          expect(stamp).toContain('Journal #3');
          expect(stamp).toContain('Source ' + generation.slice(0, 12));
        }
        expected.forEach((entry, index) => {
          expect(printed[index * 12 + 1]).toContain(entry.trace[0]);
          expect(printed[index * 12 + 2]).toEqual(entry.job_id + entry.line_id);
        });
        const manual = {
          ...data,
          can_record: false,
          plan: { ...data.plan, jobs: jobs.map((entry) => ({ ...entry, released_at: null })) },
        };
        const readOnly = renderToStaticMarkup(
          createElement(PickDocument, { sheet: manual, route, forPrint: false }),
        );
        const hardCopy = renderToStaticMarkup(
          createElement(PickDocument, { sheet: manual, route, forPrint: true }),
        );
        expect(cells(readOnly)).toEqual(cells(hardCopy));
        expect(cells(readOnly)).toHaveLength(expected.length * 9);
        expect(readOnly).not.toContain('Picked by');
        expect(readOnly).not.toContain('<button');
        expect(hardCopy.includes('Picked by')).toBe(Boolean(expected.length));
      }
    }
  }
});

it('permits linked pick actions only on their original open job line and area', () => {
  const row = sheet.plan.rows[0];
  const allowed = {
    gather: ['stage', 'put_back'],
    stage: ['issue', 'put_back'],
    issue: ['return'],
  };
  for (const action of ['gather', 'stage', 'issue'] as const) {
    for (const supervisor of [false, true]) {
      // Each bit introduces a different reason the reference cannot be spent.
      for (let mask = 0; mask < 64; mask++) {
        const event: PickHistory = {
          ...staged,
          reversible: false,
          reversed_by: mask & 1 ? '4' : null,
          open_quantity: mask & 2 ? '0' : '2',
          movement: {
            ...staged.movement,
            action,
            job_id: mask & 4 ? 'W-2' : row.job_id,
            line_id: mask & 8 ? '020' : row.line_id,
            area: mask & 16 ? 'AREA2' : row.area,
          },
        };
        const data = {
          ...sheet,
          can_record: !(mask & 32),
          can_supervise: supervisor,
          plan: { ...sheet.plan, history: [event] },
        };
        const linked = movementOptions(data, data.plan.jobs[0], row).filter(
          (option) => option.source,
        );
        const actions = [...allowed[action]];
        if (action === 'issue' && supervisor) actions.push('scrap');
        expect(linked.map((option) => option.action)).toEqual(mask ? [] : actions);
        for (const option of linked) {
          const fields = { quantity: '2', reason: 'Recount' };
          const build = (quantity: string) =>
            makePickCommand(data, data.plan.jobs[0], row, option, { ...fields, quantity });
          expect(build('2').move).toEqual({ ...fields, action: option.action, reference: '3' });
          expect(() => build('2.000001')).toThrow(/no greater than 2/);
        }
      }
    }
  }
});

it('describes both the open pick balance and original amount before a partial issue', () => {
  const data = { ...sheet, plan: { ...sheet.plan, history: [staged] } };
  const rendered = renderToStaticMarkup(
    createElement(PickActions, {
      sheet: data,
      job: data.plan.jobs[0],
      row: data.plan.rows[0],
      disabled: false,
      onCommit: vi.fn(),
    }),
  );
  const help = rendered.match(/<p id="([^"]+)"><strong class="pick-reference">(.*?)<\/strong>/s);
  expect(help?.[2]).toContain(
    'Stage #3 · CLIP · Line 010 · Stores · A-12 · 2 EA open of 3 EA · Lot L-2',
  );
  expect(rendered).toContain('aria-describedby="' + help?.[1] + '"');
  expect(rendered).toContain('name="quantity"');
});

it('keeps single-step production balances exclusive to final receipt and enforces exact limits', () => {
  for (const remaining of ['0.000001', '0.000002', '1', '999999999999.999999']) {
    for (const can_supervise of [false, true]) {
      const data = { ...sheet, can_supervise };
      const progress = { ...data.plan.jobs[0], remaining_output: remaining, receivable: remaining };
      const choices = movementOptions(data, progress);
      const partial = choices.find((entry) => entry.action === 'output');
      const final = choices.find((entry) => entry.action === 'final');
      expect(Boolean(partial)).toBe(remaining !== '0.000001');
      expect(Boolean(final)).toBe(can_supervise);
      const fields = { quantity: remaining, area: 'AREA2' as const };
      if (partial) {
        expect(() => makePickCommand(data, progress, undefined, partial, fields)).toThrow(
          /Final receipt/,
        );
        const smaller = makePickCommand(data, progress, undefined, partial, {
          ...fields,
          quantity: '.000001',
        });
        expect(smaller.move.quantity).toBe('0.000001');
      }
      if (final) {
        expect(makePickCommand(data, progress, undefined, final, fields).move.quantity).toBe(
          remaining,
        );
        if (remaining !== '0.000001')
          expect(() =>
            makePickCommand(data, progress, undefined, final, { ...fields, quantity: '.000001' }),
          ).toThrow(/all remaining/);
      }
    }
  }
});

it('keeps a pending pick on its original multi-job sheet through every short detour', () => {
  const current = { ...resumePick(null, true, {})!, selection: { job_ids: ['W-1', 'W-2'] } };
  const destinations: Parameters<typeof resumePick>[2][] = [
    {},
    { jobId: 'W-1' },
    { jobId: 'W-2' },
    { jobId: 'W-3' },
    { workOrders: [{ work_order: 'P-7', part_number: 'HOIST', quantity: 2 }] },
  ];
  for (const pendingJob of current.selection.job_ids) {
    const pending = { ...command, job_id: pendingJob };
    for (const first of destinations) {
      for (const second of destinations) {
        let visit = resumePick(current, false, first, pending);
        expect(visit).toBe(current);
        for (const destination of [first, second]) {
          const resumed = resumePick(visit, true, destination, pending, 'W-2')!;
          expect(resumed.selection).toBe(current.selection);
          const alternate =
            destination.workOrders || (destination.jobId && destination.jobId !== pendingJob);
          expect(resumed.deferred).toEqual(alternate ? destination : undefined);
          visit = resumePick(resumed, false, {}, pending);
          expect(visit).toBe(resumed);
        }
      }
    }
  }
});

it('honors only the latest matching assignment review on a restored pick sheet', () => {
  const access = [undefined, 'employee', 'supervisor'] as const;
  const reviews = [
    null,
    new Map(),
    new Map([['W-2', jobDigest]]),
    new Map([['W-1', 'a'.repeat(64)]]),
    new Map([['W-1', jobDigest]]),
  ];
  for (const previous of access) {
    for (const current of access) {
      for (const released of [true, false]) {
        for (const granted of [undefined, false, true]) {
          const target = {
            ...sheet.plan.jobs[0],
            released_at: released ? job.released_at : null,
            can_open_work: granted,
          };
          expect(pickWorkLink(target, previous, current).canOpenWork).toBe(
            !!current && current === previous && released && granted === true,
          );
          for (const review of reviews) {
            const permitted = Boolean(current) && released && review === reviews.at(-1);
            expect(pickWorkLink(target, previous, current, review).canOpenWork).toBe(permitted);
          }
        }
      }
    }
  }
});

it('reuses the exact pick command through uncertain receipts across the safe integer boundary', async () => {
  for (const revision of ['0', '9007199254740991', '9007199254740992', '9223372036854775806']) {
    const correct = String(BigInt(revision) + 1n);
    const issue: PickCommand = {
      ...command,
      expected_revision: revision,
      move:
        revision === '0'
          ? command.move
          : { action: 'issue', reference: '2', quantity: '1.25', scan_id: 'TEST-' + revision },
    };
    const start = call.mock.calls.length;
    for (const receipt of ['', revision, '0' + correct, String(BigInt(correct) + 1n)]) {
      call.mockResolvedValueOnce(reply({ ...envelope, revision: receipt }));
      await expect(postPick(owner, issue, signal)).rejects.toThrow(/confirm/i);
    }
    call.mockResolvedValueOnce(reply({ ...envelope, revision: correct }));
    await expect(postPick(owner, issue, signal)).resolves.toBe(correct);
    const attempts = call.mock.calls.slice(start).map(([, request]) => request);
    expect(attempts).toHaveLength(5);
    expect(attempts[0]?.commandId).toBeTruthy();
    expect(new Set(attempts.map((request) => request?.commandId)).size).toBe(1);
    expect(attempts.every((request) => request?.body === JSON.stringify(issue))).toBe(true);
  }
});
