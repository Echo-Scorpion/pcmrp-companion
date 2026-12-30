import { createHash } from 'node:crypto';
import type { Page } from '@playwright/test';
import type { ProcedureResponse } from '../../src/service/generated/types.gen';
import type {
  Assignment,
  TaskEvent,
  TaskItem,
  TaskQuery,
} from '../../src/service/tasks/taskClient';
import { leanGuideHandler } from './leanGuideFixture';

export const supervisor = { sid: 'S-1-5-21-1-2-3-1001', name: 'River' };
export const operator = { sid: 'S-1-5-21-1-2-3-1002', name: 'Jules' };
const now = '2027-03-12T14:30:00Z';
const taskId = 'T0123456789ABCDEF';
const procedure = {
  procedure_id: 'INS-10',
  revision: '3',
  title: 'Verify clip spacing',
  station: 'Bay 4',
  operation: 'Inspect',
};

// ReportLab grids for TASK/T0123456789ABCDEF and TASK/T0123456789ABCDEF/2027-03-12.
const [series_grid, grid] = [
  [
    '1111111000110111001111111',
    '1000001010110001001000001',
    '1011101010111010101011101',
    '1011101011101011101011101',
    '1011101000101111001011101',
    '1000001001000110001000001',
    '1111111010101010101111111',
    '0000000010111100000000000',
    '1000001011111011011001110',
    '1111110110000010011110101',
    '0000101100101001111000001',
    '0001000111010010001101100',
    '1000011001000111110101010',
    '1101010011101111010000110',
    '1001001110100110000110101',
    '1010010000001111101110100',
    '1001111000001011111111001',
    '0000000010000001100010011',
    '1111111000001111101011101',
    '1000001000110011100010010',
    '1011101001010001111111000',
    '1011101001001100100110001',
    '1011101001100110011001001',
    '1000001001001101010101000',
    '1111111011011100011000111',
  ],
  [
    '1111111001111010101111111',
    '1000001011110001001000001',
    '1011101001101010101011101',
    '1011101001010000001011101',
    '1011101010000110101011101',
    '1000001001000110001000001',
    '1111111010101010101111111',
    '0000000000100001100000000',
    '1010101000110011000010010',
    '0011010001101100100001010',
    '1100111010101010011011101',
    '0110110101010101010000111',
    '1110001010011010100000000',
    '0010110011111000001101101',
    '1000101100011101100101001',
    '0101110100101010010001011',
    '1011001111010010111110101',
    '0000000010110010100011000',
    '1111111000100110101010110',
    '1000001001010110100011010',
    '1011101010101010111110101',
    '1011101000111101011001100',
    '1011101011011001111010101',
    '1000001001101100001000011',
    '1111111010111011001101101',
  ],
];

export async function taskEmployee(page: Page, person: typeof supervisor, top = false) {
  await page.addInitScript(
    ({ person, supervisor, operator, top }) => {
      window.__serviceContext = { actor_sid: person.sid };
      if (top) window.__personalSettings = { default_menu: 'top', menu_revision: '1' };
      window.__pilotSettings = {
        revision: '1',
        settings: [
          {
            system: 'procedures',
            mode: 'pilot',
            revision: '1',
            members: [supervisor.sid, operator.sid],
            supervisors: [supervisor.sid],
            changed_by: supervisor.sid,
            changed_at: '2027-03-12T13:00:00Z',
          },
        ],
      };
    },
    { person, supervisor, operator, top },
  );
}

// Two synthetic employees share the same practice check. Python tests separately
// exercise signing, real appointments, permissions, holds and command replay.
export function taskFixture({ proofRequired = false, simpleTask = false } = {}) {
  const lean = leanGuideHandler();
  const originals = new Map<string, string>();
  const items: TaskItem[] = [];
  const procedures = [{ ...procedure, quick_allowed: false }];
  if (simpleTask)
    procedures.push({
      ...procedure,
      procedure_id: 'INS-20',
      title: 'Return the gauge to its case',
      quick_allowed: true,
    });
  let allowed = true;
  const requests: string[] = [];
  function handle(path: string, raw: string, commandId?: string) {
    requests.push(path);
    const body = JSON.parse(raw);
    const context = body.expected_context;
    const actor = context.actor_sid === supervisor.sid ? supervisor : operator;
    const ok = (data: object) => ({
      status: 200,
      data: structuredClone({ contract: 'companion-v1', context, ...data }),
    });
    const conflict = { status: 409, data: { error: 'task_changed' } };
    if (!allowed) return { status: 403, data: { error: 'forbidden' } };
    if (path === '/lean/task-options')
      return ok({
        now,
        employees: [supervisor, operator],
        procedures,
        next_offset: null,
      });
    if (path === '/lean/task-assign') {
      const plan: Assignment = body;
      const once = plan.schedule.repeat === 'once';
      const selected = procedures.find((p) => p.procedure_id === plan.procedure_id);
      if (
        !commandId ||
        actor !== supervisor ||
        plan.worker_sid !== operator.sid ||
        !selected ||
        (plan.quick_complete && !selected.quick_allowed) ||
        plan.revision !== '3' ||
        plan.station !== 'Bay 4' ||
        plan.job !== (once ? null : 'J-55') ||
        plan.operation !== 'Inspect' ||
        plan.schedule.first_on !== '2027-03-12' ||
        plan.schedule.through !== (once ? null : '2027-03-14') ||
        plan.schedule.due_time !== '09:00' ||
        plan.schedule.zone !== 'America/Chicago' ||
        (!once && plan.schedule.repeat !== 'daily')
      )
        return conflict;
      for (const date of once ? ['2027-03-12'] : ['2027-03-12', '2027-03-13', '2027-03-14']) {
        const today = date === '2027-03-12';
        items.push({
          ...procedure,
          procedure_id: selected.procedure_id,
          title: selected.title,
          quick_language: today && plan.quick_complete ? 'en' : undefined,
          schedule: plan.schedule,
          job: plan.job ?? 'AUDIT-' + taskId,
          operation_id: null,
          serial: plan.serial,
          instruction: plan.instruction,
          task_id: taskId,
          worker: operator,
          original_worker: operator,
          assigned_by: supervisor,
          assigned_at: now,
          worker_enabled: true,
          due_on: date,
          due_at: date + 'T09:00:00' + (date === '2027-03-14' ? '-05:00' : '-06:00'),
          current: '3',
          event: '0',
          status: today ? 'due' : 'planned',
          missed: false,
          today,
          reminder: today,
          operation_held: false,
          was_started: false,
          failed_count: 0,
          finished_at: null,
          history: [],
        });
      }
      return ok({ outcome: 'saved', reference: taskId, revision: '3' });
    }
    if (path === '/lean/task-board') {
      const query: TaskQuery = body;
      const all = items.filter(
        (item) =>
          (!query.task_id || query.task_id === item.task_id) &&
          (!query.mine || item.worker.sid === actor.sid),
      );
      const views = {
        all,
        work: all.filter((i) => i.today && i.status !== 'done' && i.status !== 'cancelled'),
        planned: all.filter((i) => !i.today),
        today: all.filter((i) => i.today && i.status !== 'cancelled'),
        failed: all.filter((i) => i.failed_count),
        done: all.filter((i) => i.status === 'done'),
        missed: [],
        cancelled: all.filter((i) => i.status === 'cancelled'),
      };
      return ok({
        now,
        next_offset: null,
        counts: Object.fromEntries(Object.entries(views).map(([k, v]) => [k, v.length])),
        items: views[query.view].map((item) => ({ ...item, history: [] })),
      });
    }
    const item = items[0];
    if (
      path === '/lean/resolve-record' &&
      commandId &&
      item?.status === 'held' &&
      actor === supervisor
    ) {
      if (body.record_id !== item.history[0].record_id) return conflict;
      item.history[0] = {
        ...item.history[0],
        resolution: body.resolution,
        resolved_by: actor,
        resolved_at: now,
      };
      item.status = 'recheck';
      item.operation_held = false;
      return ok({ outcome: 'resolved', revision: '3', reference: body.record_id });
    }
    if (proofRequired && path === '/lean/procedure') {
      const reply = lean(path, raw, commandId);
      if (reply && reply.status === 200) {
        const detail = reply.data as unknown as ProcedureResponse;
        detail.content.steps[1].require_photo = true;
      }
      return reply;
    }
    if (proofRequired && path === '/lean/sop-upload') {
      const bytes = Buffer.from(body.data, 'base64');
      const hash = createHash('sha256').update(bytes).digest('hex');
      if (
        actor !== operator ||
        !commandId ||
        body.part !== 0 ||
        body.purpose !== 'evidence' ||
        bytes.length !== body.size ||
        hash !== body.sha256
      )
        return conflict;
      originals.set(hash, body.data);
      return ok({ outcome: 'saved', revision: '1', reference: hash });
    }
    if (proofRequired && path === '/lean/sop-media') {
      const attempt = item?.history.find((entry) => entry.record_id === body.record_id);
      if (
        actor !== supervisor ||
        body.procedure_id !== item.procedure_id ||
        body.revision !== '3' ||
        attempt?.answers[0]?.evidence?.sha256 !== body.sha256
      )
        return conflict;
      return ok({ mime: 'image/png', sha256: body.sha256, data: originals.get(body.sha256) });
    }
    if (!path.startsWith('/lean/task-')) return lean(path, raw, commandId);
    if (!item || body.task_id !== taskId || body.due_on !== item.due_on) return conflict;
    if (path === '/lean/task-detail')
      return ok({ now, item, grid, series_grid, reader_print: true, next_offset: null });
    if (!commandId || body.expected_event !== item.event) return conflict;
    const event: TaskEvent = {
      event: String(Number(item.event) + 1),
      action: 'started',
      actor,
      worker: actor,
      at: now,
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
    if (
      path === '/lean/task-change' &&
      actor === supervisor &&
      body.action === 'cancel' &&
      body.reason &&
      item.status === 'due'
    ) {
      item.status = 'cancelled';
      item.reminder = false;
      item.event = event.event;
      item.history.unshift({
        ...event,
        action: 'cancelled',
        actor,
        worker: item.worker,
        note: body.reason,
      });
      return ok({ outcome: 'cancelled', reference: taskId, revision: item.event });
    }
    if (actor !== operator || body.revision !== '3' || body.expected_current !== '3')
      return conflict;
    if (path === '/lean/task-start') {
      item.status = 'started';
      item.was_started = true;
      item.quick_language = undefined;
    } else if (path === '/lean/task-submit' && item.status === 'due' && item.quick_language) {
      if (
        body.quick_complete !== true ||
        body.performed !== true ||
        body.language !== item.quick_language ||
        body.serial !== item.serial ||
        body.answers.length ||
        body.photo !== null ||
        body.note !== null ||
        body.stopped
      )
        return conflict;
      item.status = 'done';
      item.finished_at = now;
      item.reminder = false;
      item.quick_language = undefined;
      Object.assign(event, {
        action: 'done',
        quick_complete: true,
        record_id: 'R' + event.event,
        language: body.language,
        serial: body.serial,
      });
    } else if (path === '/lean/task-submit' && item.status === 'started') {
      const value = body.answers[0]?.value;
      if (!body.performed || body.answers.length !== 1 || body.answers[0].step !== 2 || !value)
        return conflict;
      const failed = Number(value) > 14 || Number(value) < 12;
      const observation = body.answers[0];
      if (
        proofRequired &&
        (!originals.has(observation.evidence?.sha256) ||
          !observation.evidence.alt ||
          (failed && !observation.comment))
      )
        return conflict;
      item.status = failed ? 'held' : 'done';
      item.operation_held = failed;
      item.failed_count += Number(failed);
      if (!failed) item.finished_at = now;
      Object.assign(event, {
        action: failed ? 'failed' : 'done',
        record_id: 'R' + event.event,
        language: body.language,
        serial: body.serial,
        note: body.note,
        photo: body.photo,
        photo_label: body.photo?.alt ?? null,
        failed: failed ? [2] : [],
        answers: [{ ...observation, title: 'Measure the spacing', unit: 'mm' }],
      });
    } else return conflict;
    item.event = event.event;
    item.history.unshift(event);
    return ok({
      outcome: event.action === 'started' ? 'saved' : item.operation_held ? 'held' : 'recorded',
      revision: event.action === 'started' ? event.event : '3',
      reference: event.record_id ?? taskId,
    });
  }
  return {
    handle,
    requests,
    revoke() {
      allowed = false;
    },
  };
}
