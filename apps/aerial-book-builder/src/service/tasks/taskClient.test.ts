import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { sidecarCall } from '../../hooks/useSidecar';
import { fridayGrid, seriesGrid } from '../../../tests/e2e/checksCourseGrids';
import type { LeanOwner } from '../leanClient';
import { LeanCommands } from '../leanCommands';
import { draftKey, LeanDraftCounts } from '../leanDrafts';
import { showAssignedTask } from './taskDrafts';
import { tasks, taskRun, type TaskEvent, type TaskItem } from './taskClient';
import { exportTasks, taskWorkbook } from './taskExcel';
import TaskView from './TaskView';
import TaskCards from './TaskCards';
import { UiLanguageContext, uiText } from '../interfaceLanguage';
import { mayPrintCard, verifyTaskCard } from './taskCardPrint';
import { cadence, scheduleProblem, taskAction } from './taskDisplay';

vi.mock('../../hooks/useSidecar', () => ({ sidecarCall: vi.fn() }));
const call = vi.mocked(sidecarCall);
const worker = { sid: 'S-1-5-21-1-2-3-1002', name: 'Jules' };
const context = {
  instance_id: '11111111-1111-4111-8111-111111111111',
  actor_sid: worker.sid,
};
const owner: LeanOwner = {
  commands: new LeanCommands(),
  context,
  supervise: false,
  purchasing: false,
  procedures: true,
  valid: () => true,
  lost: vi.fn(),
};
const signal = new AbortController().signal;
const ok = { contract: 'companion-v1', context };
const reply = (value: unknown, status = 200) => ({
  status,
  headers: { 'Content-Type': 'application/json' },
  bodyBase64: btoa(JSON.stringify(value)),
});
const at = '2027-03-12T14:30:00Z';
const started: TaskEvent = {
  event: '1',
  action: 'started',
  actor: worker,
  worker,
  at,
  note: null,
  record_id: null,
  language: null,
  serial: null,
  answers: [],
  failed: [],
  photo: null,
  photo_label: null,
  resolution: null,
  resolved_at: null,
  resolved_by: null,
};
const finished: TaskEvent = {
  ...started,
  event: '2',
  action: 'done',
  record_id: 'R1',
  language: 'en',
  serial: '000042',
  at: '2027-03-12T14:31:03Z',
  note: '=test literal',
  photo_label: 'First clip',
  answers: [{ step: 2, title: 'Measure', value: '12.50', unit: 'mm' }],
};
const item: TaskItem = {
  task_id: 'T0123456789ABCDEF',
  due_on: '2027-03-12',
  procedure_id: 'INS-10',
  revision: '2',
  current: '3',
  title: 'Spacing',
  station: 'Bay 4',
  worker,
  worker_enabled: true,
  assigned_by: worker,
  assigned_at: at,
  original_worker: worker,
  job: 'J-55',
  operation: 'Inspect',
  operation_id: 2,
  serial: '000042',
  due_at: '2027-03-12T09:00:00-06:00',
  instruction: null,
  event: '2',
  status: 'done',
  today: true,
  missed: false,
  reminder: false,
  operation_held: false,
  failed_count: 0,
  was_started: true,
  finished_at: finished.at,
  history: [],
  schedule: {
    first_on: '2027-03-12',
    through: null,
    due_time: '09:00',
    zone: 'America/Chicago',
    repeat: 'once',
    every: 1,
    remind_minutes: 30,
  },
};
const body = {
  ...taskRun({ ...item, event: '1' }),
  language: 'en',
  performed: true,
  serial: '000042',
  answers: [{ step: 2, value: '12.50' }],
  note: null,
  photo: null,
};
const card = {
  now: at,
  item: { ...item, task_id: 'T0085216FE7284BA1', due_on: '2027-01-08' },
  grid: fridayGrid,
  series_grid: seriesGrid,
  next_offset: null,
  reader_print: true,
};

it('keeps older or read-only task details available without granting print access', () => {
  const screen = (reader_print?: boolean) =>
    renderToStaticMarkup(
      createElement(TaskView, { owner, detail: { ...card, reader_print }, saved: vi.fn() }),
    );
  expect(screen(true)).toContain('Print Kamishibai card');
  for (const value of [undefined, false]) {
    expect(screen(value)).toContain('Bay 4');
    expect(screen(value)).not.toContain('Print Kamishibai card');
  }
});

it('offers quick completion beside the full check only for the current assignee and date', () => {
  const ready: TaskItem = {
    ...item,
    status: 'due',
    current: '2',
    event: '0',
    was_started: false,
    finished_at: null,
    quick_language: 'en',
  };
  const screen = (changes: Partial<TaskItem>, valid = true) =>
    renderToStaticMarkup(
      createElement(TaskView, {
        owner: { ...owner, valid: () => valid },
        detail: { ...card, item: { ...ready, ...changes } },
        saved: vi.fn(),
      }),
    );
  expect(screen({})).toContain('I completed this task');
  expect(screen({})).toContain('Start check');
  expect(screen({}, false)).not.toContain('I completed this task');
  const blocked: Partial<TaskItem>[] = [
    { quick_language: undefined },
    { worker: { sid: 'other', name: 'Other' } },
    { worker_enabled: false },
    { today: false },
    { missed: true },
    { operation_held: true },
    { current: '3' },
    { failed_count: 1 },
    { was_started: true },
    { status: 'planned' },
    { status: 'held' },
    { status: 'recheck' },
    { status: 'done' },
    { status: 'cancelled' },
  ];
  for (const changes of blocked)
    expect(screen(changes), JSON.stringify(changes)).not.toContain('I completed this task');
  expect(screen({ missed: true })).toContain('Start check');
  expect(screen({ quick_language: undefined })).toContain('Start check');
});

it('labels quick completion in history without inventing observations or elapsed time', () => {
  const record: TaskEvent = {
    ...started,
    action: 'done',
    quick_complete: true,
    record_id: 'R1',
    language: 'en',
    serial: item.serial,
  };
  const completed = { ...item, event: '1', was_started: false, history: [record] };
  const html = renderToStaticMarkup(
    createElement(TaskView, { owner, detail: { ...card, item: completed }, saved: vi.fn() }),
  );
  expect(html).toContain('Quick completion');
  expect(html).not.toContain('I completed this task');
  const { sheets } = taskWorkbook('done', [completed]);
  expect(sheets[1].rows[0]).toContain('Quick completion');
  expect(sheets[1].rows[0][sheets[1].columns.indexOf('Elapsed seconds')]).toBeNull();
  expect(sheets[2].rows).toHaveLength(0);
});

it('gates start and print independently across assignment, access, hold and terminal states', () => {
  const statuses = ['planned', 'due', 'held', 'recheck', 'done', 'cancelled'] as const;
  for (const status of statuses) {
    for (let bits = 0; bits < 32; bits++) {
      const [mine, enabled, held, print, authorized] = [1, 2, 4, 8, 16].map(
        (mask) => !!(bits & mask),
      );
      const viewer = { ...owner, valid: () => authorized };
      const record = {
        ...item,
        status,
        operation_held: held,
        worker_enabled: enabled,
        worker: mine ? worker : { sid: 'other', name: 'Other' },
      };
      const detail = { ...card, item: record, reader_print: print };
      const rendered = renderToStaticMarkup(
        createElement(TaskView, { owner: viewer, detail, saved: vi.fn() }),
      );
      const open = mine && enabled && !held && (status === 'due' || status === 'recheck');
      const mayPrint =
        authorized && print && status !== 'cancelled' && (enabled || status === 'done');
      expect(taskAction(record, worker.sid) === 'Open check').toBe(open);
      expect(/Start (?:re)?check<\/button>/.test(rendered), JSON.stringify({ status, bits })).toBe(
        authorized && open,
      );
      expect(mayPrintCard(viewer, detail)).toBe(mayPrint);
      expect(rendered.includes('Print Kamishibai card')).toBe(mayPrint);
      if (!authorized) expect(rendered).not.toContain(item.station);
      if (authorized && status === 'held')
        expect(rendered).toContain('Stop and contact your supervisor.');
    }
  }
});

it('localizes schedule warnings and cadence without changing printed labels or identities', () => {
  const es = uiText('es');
  const en = uiText('en');
  for (const invalid of [
    { first_on: '2027-01-01' },
    { due_time: '24:00' },
    { every: 53 },
    { repeat: 'weekdays' as const, first_on: '2027-03-13', through: '2027-03-15' },
    { repeat: 'weekly' as const, through: null },
  ]) {
    const schedule = { ...item.schedule, ...invalid };
    expect(scheduleProblem(schedule, at, es)).toBeTruthy();
    expect(scheduleProblem(schedule, at, es)).not.toBe(scheduleProblem(schedule, at, en));
  }
  for (const repeat of ['once', 'weekdays', 'daily', 'weekly', 'monthly'] as const) {
    for (const customized of [false, true]) {
      const schedule = {
        ...item.schedule,
        repeat,
        every: repeat === 'once' || repeat === 'weekdays' ? 1 : 3,
        through: repeat === 'once' ? null : '2027-06-30',
      };
      const detail = {
        ...card,
        item: { ...card.item, schedule },
        cards: customized ? { pending_label: 'Check fixture', passed_label: 'Approved' } : null,
      };
      const translated = (value: 'en' | 'es') =>
        renderToStaticMarkup(
          createElement(
            UiLanguageContext.Provider,
            { value },
            createElement(TaskCards, { owner, detail, close: vi.fn() }),
          ),
        );
      const english = translated('en');
      const spanish = translated('es');
      const paper = (html: string) => html.split('class="lean-preview">')[1];
      const id =
        'TASK/' + detail.item.task_id + (repeat === 'once' ? '/' + detail.item.due_on : '');
      expect(english).toContain('Back to task');
      expect(spanish).toContain('Volver a la tarea');
      expect(paper(spanish)).toBe(paper(english));
      expect(paper(spanish).split('aria-label="' + id + '"')).toHaveLength(3);
      expect(cadence(schedule, es)).not.toBe(cadence(schedule, en));
      if (repeat !== 'once') expect(paper(spanish)).toContain(cadence(schedule, en));
    }
  }
});

it('rechecks print privilege, assignment, approved messages and exact QR before printing', async () => {
  const verify = () => verifyTaskCard(owner, card, false, signal);
  call.mockResolvedValueOnce(reply({ ...ok, ...card }));
  await expect(verify()).resolves.toBeUndefined();
  call.mockResolvedValueOnce(reply({ ...ok, ...card }));
  await expect(verifyTaskCard(owner, card, true, signal)).resolves.toBeUndefined();
  const swapped = { ...card, grid: seriesGrid };
  call.mockResolvedValueOnce(reply({ ...ok, ...swapped }));
  await expect(verifyTaskCard(owner, swapped, false, signal)).rejects.toThrow(/printed code/i);
  for (const change of [
    { reader_print: false },
    { reader_print: undefined },
    { item: { ...card.item, procedure_id: 'INS-11' } },
    { item: { ...card.item, station: 'Dock 2' } },
    { cards: { pending_note: 'Different prompt' } },
    { grid: ['111'] },
  ]) {
    call.mockResolvedValueOnce(reply({ ...ok, ...card, ...change }));
    await expect(verify()).rejects.toThrow(/before printing/);
  }
});

it('switches task card controls while keeping both printed faces and codes identical', () => {
  const view = createElement(TaskCards, { owner, detail: card, close: vi.fn() });
  const en = renderToStaticMarkup(view);
  const es = renderToStaticMarkup(createElement(UiLanguageContext.Provider, { value: 'es' }, view));
  expect(en).toContain('Back to task');
  expect(es).toContain('Volver a la tarea');
  expect(es).toContain('Tamaño de corte');
  expect(es).toContain('7 × 5 pulgadas');
  expect(es).toContain('Compruebe la asignación vigente antes de cada uso.');
  const faces = (html: string) => html.split('class="lean-preview">')[1];
  expect(faces(es)).toContain('TASK/T0085216FE7284BA1/2027-01-08');
  expect(faces(es)).toBe(faces(en));
});

it('keeps the date and series targets independent of the chosen task card labels', () => {
  const view = (repeat: 'once' | 'daily') =>
    renderToStaticMarkup(
      createElement(TaskCards, {
        owner,
        close: vi.fn(),
        detail: {
          ...card,
          item: { ...card.item, schedule: { ...item.schedule, repeat } },
          cards: {
            pending_note: 'Ask for Lex',
            passed_label: 'Cleared',
            pending_label: 'Check now',
            passed_first: true,
          },
        },
      }),
    );
  const dated = view('once');
  expect(dated).toContain('Cleared');
  expect(dated.indexOf('Cleared')).toBeLessThan(dated.indexOf('Check now'));
  expect(dated.match(/Ask for Lex/g)).toHaveLength(1);
  expect(dated.match(/aria-label="TASK\/T0085216FE7284BA1\/2027-01-08"/g)).toHaveLength(2);
  expect(view('daily').match(/aria-label="TASK\/T0085216FE7284BA1"/g)).toHaveLength(2);
  expect(dated).not.toMatch(/red facing out|Show green|Keep red/);
});
const page = (record: TaskItem) =>
  reply({ ...ok, items: [record], counts: { done: 1 }, next_offset: null });
const detail = (history: TaskEvent[], next_offset: number | null = null) =>
  reply({ ...ok, item: { ...item, history }, next_offset });

beforeEach(() => {
  owner.commands.clear();
  call.mockReset();
  vi.clearAllMocks();
});

it('sends only the original assignment, answer and command ID after a lost reply', async () => {
  const discard = vi.fn();
  call.mockRejectedValueOnce(new Error('lost'));
  await expect(tasks.submit(owner, body, signal, discard)).rejects.toThrow();
  expect(owner.commands.snapshot()?.status).toBe('unconfirmed');
  const submitted = call.mock.calls[0][1]!;
  expect(submitted.path).toBe('/lean/task-submit');
  expect(submitted.commandId).toBeTruthy();
  expect(JSON.parse(String(submitted.body))).toEqual({ ...body, expected_context: context });
  await expect(tasks.submit(owner, { ...body, note: 'changed' }, signal)).rejects.toThrow(
    /original/,
  );
  for (const error of ['lean_missing', 'task_employee']) {
    call.mockResolvedValueOnce(reply({ error }, 409));
    await expect(owner.commands.retry(owner, signal)).rejects.toThrow();
    expect(owner.commands.snapshot()?.status).toBe('unconfirmed');
    expect(discard).not.toHaveBeenCalled();
  }
  call.mockResolvedValueOnce(reply({ ...ok, outcome: 'recorded', revision: '2', reference: 'R1' }));
  await expect(owner.commands.retry(owner, signal)).resolves.toMatchObject({ reference: 'R1' });
  expect(discard).toHaveBeenCalledOnce();
  expect(owner.commands.snapshot()?.status).toBe('verified');
  expect(call).toHaveBeenCalledTimes(4);
  for (const request of call.mock.calls) expect(request).toEqual(call.mock.calls[0]);
});

it('forgets completed and cleared results and ignores navigation', () => {
  const edits = new LeanDraftCounts();
  const slot = ['task-work', item.task_id, item.due_on, item.event, item.revision];
  const empty = { note: '', answers: {}, photo: null };
  edits.changed('shop', ['task-page'], 'board');
  edits.changed('shop', ['task-filters'], 'done');
  expect(edits.snapshot()).toBe(0);
  edits.changed('shop', slot, { ...empty, answers: { 1: 'pass' } });
  edits.changed('shop', slot, { ...empty, photo: { alt: 'Clip' } });
  expect(edits.snapshot()).toBe(1);
  edits.changed('shop', slot, empty);
  expect(edits.snapshot()).toBe(0);
  for (const observation of [{ proof: { 1: { alt: 'Gauge' } } }, { comments: { 1: 'Scratch' } }]) {
    edits.changed('shop', slot, { ...empty, ...observation });
    expect(edits.snapshot()).toBe(1);
    edits.changed('shop', slot, empty);
    expect(edits.snapshot()).toBe(0);
  }
  edits.changed('shop', slot, { ...empty, note: 'Loose' });
  edits.forget('shop', slot);
  expect(edits.snapshot()).toBe(0);
});

it('distinguishes a stopped attempt and the individual step observation in Excel', () => {
  const evidence = {
    mime: 'image/png',
    size: 55,
    role: 'show',
    sha256: 'a'.repeat(64),
    alt: 'Split clip',
  } as const;
  const failure: TaskEvent = {
    ...finished,
    action: 'failed',
    failed: [2],
    stopped: true,
    answers: [{ ...finished.answers[0], comment: 'Separate red bin', evidence }],
  };
  const { sheets } = taskWorkbook('failed', [{ ...item, history: [failure] }]);
  expect(sheets[1].rows[0]).toContain('Stopped early');
  expect(sheets[2].rows[0]).toEqual(
    expect.arrayContaining(['Separate red bin', 'Split clip', 'Failed']),
  );
  expect(JSON.stringify(sheets)).not.toContain(evidence.sha256);
});

it('exports all event pages without photos and preserves literal IDs, values and elapsed time', async () => {
  call
    .mockResolvedValueOnce(page(item))
    .mockResolvedValueOnce(detail([finished], 1))
    .mockResolvedValueOnce(detail([started]))
    .mockResolvedValueOnce(page(item));
  const progress = vi.fn();
  const workbook = await exportTasks(owner, { view: 'done', offset: 20 }, signal, progress);
  expect(progress).toHaveBeenCalledWith(1, 1);
  expect(workbook).toEqual(taskWorkbook('done', [{ ...item, history: [finished, started] }]));
  const [dates, events, results] = workbook.sheets;
  for (const sheet of workbook.sheets)
    for (const row of sheet.rows) expect(row.length).toBe(sheet.columns.length);
  expect(dates.rows[0]).toContain(item.task_id);
  expect(events.rows[1]).toEqual(
    expect.arrayContaining(['000042', '=test literal', 'First clip', 63]),
  );
  expect(results.rows[0]).toEqual(expect.arrayContaining(['000042', '12.50', 'mm', 'Passed']));
  const requests = call.mock.calls.map(([, args]) => JSON.parse(String(args?.body)));
  expect(requests.map((request) => request.offset)).toEqual([0, 0, 1, 0]);
  expect(requests[1].include_photos).toBe(false);
  for (const [, args] of call.mock.calls) expect(args?.commandId).toBe('');
});

it('rejects an incomplete history, equal-count handoff or lost access before export', async () => {
  const exportDone = () => exportTasks(owner, { view: 'done' }, signal, vi.fn());
  call.mockResolvedValueOnce(page(item)).mockResolvedValueOnce(detail([finished, finished]));
  await expect(exportDone()).rejects.toThrow(/changed/);
  call
    .mockResolvedValueOnce(page(item))
    .mockResolvedValueOnce(detail([finished, started]))
    .mockResolvedValueOnce(page({ ...item, worker: { name: 'Someone else', sid: 'other' } }));
  await expect(exportDone()).rejects.toThrow(/changed/);
  call
    .mockResolvedValueOnce(page(item))
    .mockResolvedValueOnce(detail([finished, started]))
    .mockResolvedValueOnce(reply({ error: 'forbidden' }, 403));
  await expect(exportDone()).rejects.toThrow(/access/);
  expect(owner.lost).toHaveBeenCalledOnce();
});

it('refuses same-count changes to exported date cells at either board reconciliation step', async () => {
  for (const update of [
    { station: 'Dock 2' },
    { revision: '1' },
    { job: 'J-200' },
    { assigned_by: { ...worker, name: 'New supervisor' } },
    { original_worker: { ...worker, name: 'Original employee' } },
    { schedule: { ...item.schedule, zone: 'UTC' } },
    { instruction: 'Check again' },
    { serial: '000043' },
    { failed_count: 1 },
    { due_at: '2027-03-12T12:00:00Z' },
    { worker_enabled: false },
  ]) {
    for (const atDetail of [true, false]) {
      call.mockReset();
      const changed = { ...item, ...update };
      call
        .mockResolvedValueOnce(page(item))
        .mockResolvedValueOnce(
          reply({
            ...ok,
            item: { ...(atDetail ? changed : item), history: [finished, started] },
            next_offset: null,
          }),
        )
        .mockResolvedValueOnce(page(atDetail ? item : changed));
      await expect(
        exportTasks(owner, { view: 'done' }, signal, vi.fn()),
        JSON.stringify({ update, atDetail }),
      ).rejects.toThrow(/changed/);
      expect(call).toHaveBeenCalledTimes(atDetail ? 2 : 3);
    }
  }
});

it('keeps a mismatched receipt unconfirmed and never turns it into a pass', async () => {
  call.mockResolvedValueOnce(
    reply({ ...ok, outcome: 'saved', revision: '2', reference: item.task_id }),
  );
  await expect(tasks.submit(owner, body, signal)).rejects.toThrow(/receipt/);
  expect(owner.commands.snapshot()?.status).toBe('unconfirmed');
  call.mockResolvedValueOnce(reply({ ...ok, outcome: 'held', revision: '2', reference: 'R1' }));
  await expect(owner.commands.retry(owner, signal)).resolves.toMatchObject({ outcome: 'held' });
  expect(call.mock.calls[0]).toEqual(call.mock.calls[1]);
});

it('restores the first dated task after the supervisor verifies a lost assignment reply', async () => {
  const plan = {
    procedure_id: item.procedure_id,
    revision: item.revision,
    worker_sid: worker.sid,
    station: item.station,
    schedule: item.schedule,
    job: null,
    operation: null,
    operation_id: null,
    serial: null,
    instruction: null,
  };
  const lead = { ...owner, scope: 'Bay 4', supervise: true };
  call.mockRejectedValueOnce(new Error('lost'));
  await expect(tasks.assign(lead, plan, signal)).rejects.toThrow();
  call.mockResolvedValueOnce(
    reply({ ...ok, outcome: 'saved', revision: '2', reference: item.task_id }),
  );
  await lead.commands.retry(lead, signal);
  const verified = lead.commands.snapshot();
  if (verified?.status !== 'verified') throw new Error('Verification failed');
  const book = { scope: 'another tab', values: new Map<string, unknown>() };
  showAssignedTask(book, verified);
  expect(book.values.get(draftKey(lead.scope, ['task-page']))).toEqual({
    page: 'detail',
    key: { task_id: item.task_id, due_on: item.schedule.first_on },
  });
  expect(book.values.get(draftKey(lead.scope, ['task-filters']))).toEqual({
    view: 'all',
    task_id: item.task_id,
  });
  expect(book.values.has(draftKey(book.scope, ['task-page']))).toBe(false);
});
