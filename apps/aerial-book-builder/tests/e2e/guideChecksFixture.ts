import { expect, type Page } from '@playwright/test';
import jsQR from 'jsqr';
import type {
  ProcedureContent,
  ProcedureQuery,
  ProcedureSummary,
  ResolveRecord,
  ServiceContext,
} from '../../src/service/generated/types.gen';
import type {
  Assignment,
  TaskEvent,
  TaskItem,
  TaskQuery,
  tasks,
} from '../../src/service/tasks/taskClient';
import { fridayGrid, procedureGrid, seriesGrid } from './checksCourseGrids';
import { operator, supervisor } from './taskGuideFixture';

const people = { supervisor, worker: operator };
const id = 'T0085216FE7284BA1';
const dates = ['2027-01-08', '2027-01-11', '2027-01-12'];
const friday = dates[0];
const procedure = {
  procedure_id: 'PK-07',
  title: 'Check the packing cart',
  revision: '2',
  station: 'Pack 2',
  operation: null,
};
const content: ProcedureContent = {
  procedure_id: procedure.procedure_id,
  title: procedure.title,
  station: procedure.station,
  language: 'en',
  revision_note: 'Check the cart tag before counting trays.',
  requires_reverification: false,
  steps: [
    {
      title: 'Match the cart',
      instruction: 'Read the tag on the cart and the sign at the station.',
      expected: 'Cart C-07 is at Pack 2.',
      check: { kind: 'pass' },
    },
    {
      title: 'Count the blue trays',
      instruction: 'Count only the blue trays in slots 1 through 4 on cart C-07.',
      expected: 'One blue tray in each of the four slots.',
      warning: 'Set the cart aside and tell the supervisor if any slot is empty.',
      check: { kind: 'measure', minimum: '4', maximum: '4', unit: 'trays' },
    },
  ],
};
const approved: ProcedureSummary = {
  ...procedure,
  part_number: null,
  revision_note: content.revision_note,
  requires_reverification: false,
  signoffs: 1,
  approvals: 1,
  languages: ['en'],
  status: 'approved',
  changed_at: '2027-01-04T15:30:00Z',
};

// One Friday in January in Chicago. Monday and Tuesday are future dates throughout.
// Both employees read the same saved assignment, events and resolution.
function cartAudit() {
  let now = '';
  let assignedAt = '';
  let plan: Assignment | undefined;
  const history: TaskEvent[] = [];
  const writes: string[] = [];
  function task(day: string, assignment: Assignment): TaskItem {
    const today = day === friday;
    const events = today ? history : [];
    const latest = events.at(0);
    const done = latest?.action === 'done';
    const hold = history[0]?.action === 'failed' && !history[0].resolution;
    const deadline = day + 'T' + assignment.schedule.due_time + ':00-06:00';
    const until = Date.parse(deadline) - Date.parse(now);
    let status: TaskItem['status'] = today ? 'due' : 'planned';
    if (latest?.action === 'failed') status = hold ? 'held' : 'recheck';
    if (latest?.action === 'started' || latest?.action === 'done') status = latest.action;
    return {
      ...procedure,
      task_id: id,
      station: assignment.station,
      schedule: assignment.schedule,
      instruction: assignment.instruction,
      job: 'AUDIT-' + id,
      operation: assignment.station,
      operation_id: null,
      serial: null,
      worker: operator,
      original_worker: operator,
      worker_enabled: true,
      assigned_by: supervisor,
      assigned_at: assignedAt,
      current: procedure.revision,
      due_on: day,
      due_at: deadline,
      today,
      status,
      missed: Date.parse(done ? latest.at : now) > Date.parse(deadline),
      reminder: !done && until >= 0 && until <= assignment.schedule.remind_minutes * 60_000,
      operation_held: hold,
      was_started: events.length > 0,
      failed_count: events.filter((entry) => entry.action === 'failed').length,
      finished_at: done ? latest.at : null,
      event: latest?.event ?? '0',
      history: events,
    };
  }

  function handle(path: string, raw: string, command?: string) {
    const body = JSON.parse(raw);
    const context: ServiceContext = body.expected_context;
    const actor = Object.values(people).find((person) => person.sid === context.actor_sid);
    const forbidden = { status: 403, data: { error: 'forbidden' } };
    const conflict = { status: 409, data: { error: 'task_changed' } };
    if (!actor) return forbidden;
    const ok = (data: object) => ({
      status: 200,
      data: structuredClone({ contract: 'companion-v1', context, ...data }),
    });
    if (command) writes.push(actor.name + ' ' + path);
    if (path === '/lean/procedures') return ok({ items: [approved], next_offset: null });
    if (path === '/lean/task-options') {
      if (actor !== supervisor) return forbidden;
      return ok({
        now,
        employees: [supervisor, operator],
        procedures: !body.search || procedure.procedure_id.includes(body.search) ? [procedure] : [],
        next_offset: null,
      });
    }
    if (path === '/lean/task-assign') {
      const draft: Assignment = body;
      const s = draft.schedule;
      if (actor !== supervisor) return forbidden;
      if (
        plan ||
        !command ||
        draft.worker_sid !== operator.sid ||
        draft.procedure_id !== procedure.procedure_id ||
        draft.revision !== procedure.revision ||
        draft.station !== procedure.station ||
        !draft.instruction ||
        draft.job ||
        draft.serial ||
        draft.operation ||
        draft.operation_id ||
        s.first_on !== friday ||
        s.through !== dates[2] ||
        s.zone !== 'America/Chicago' ||
        s.due_time !== '09:00' ||
        s.repeat !== 'weekdays' ||
        s.every !== 1 ||
        s.remind_minutes !== 15
      )
        return conflict;
      plan = draft;
      assignedAt = now;
      return ok({ outcome: 'saved', reference: id, revision: draft.revision });
    }
    if (path === '/lean/task-board') {
      const query: TaskQuery = body;
      const saved = plan;
      const all =
        saved && (!query.mine || actor === operator) && (!query.task_id || query.task_id === id)
          ? dates.map((day) => task(day, saved))
          : [];
      const views = {
        all,
        work: all.filter((i) => i.today && i.status !== 'done'),
        today: all.filter((i) => i.today),
        planned: all.filter((i) => !i.today),
        missed: all.filter((i) => i.missed),
        failed: all.filter((i) => i.failed_count),
        done: all.filter((i) => i.status === 'done'),
        cancelled: [],
      };
      return ok({
        now,
        counts: Object.fromEntries(
          Object.entries(views).map(([key, items]) => [key, items.length]),
        ),
        items: views[query.view].map((item) => ({ ...item, history: [] })),
        next_offset: null,
      });
    }
    if (!plan) return conflict;
    const item = task(friday, plan);
    if (path === '/lean/procedure') {
      const query: ProcedureQuery = body;
      if (
        actor !== operator ||
        item.status !== 'started' ||
        query.job !== item.job ||
        query.operation !== item.operation ||
        query.procedure_id !== item.procedure_id ||
        query.revision !== item.revision
      )
        return conflict;
      return ok({
        selected: approved,
        latest: approved,
        current: approved,
        content,
        grid: procedureGrid,
        author: supervisor.sid,
        author_name: supervisor.name,
        history: [approved],
        reviews: [],
        held: item.operation_held,
        next_offset: null,
      });
    }
    if (path === '/lean/resolve-record') {
      const resolution: ResolveRecord = body;
      if (actor !== supervisor) return forbidden;
      if (
        !command ||
        item.status !== 'held' ||
        !resolution.resolution.trim() ||
        resolution.procedure_id !== item.procedure_id ||
        resolution.revision !== item.revision ||
        resolution.record_id !== history[0].record_id
      )
        return conflict;
      Object.assign(history[0], {
        resolution: resolution.resolution,
        resolved_by: actor,
        resolved_at: now,
      });
      return ok({ outcome: 'resolved', revision: item.revision, reference: resolution.record_id });
    }
    if (body.task_id !== id || body.due_on !== friday) return conflict;
    if (path === '/lean/task-detail')
      return ok({
        now,
        item,
        grid: fridayGrid,
        series_grid: seriesGrid,
        reader_print: true,
        next_offset: null,
      });
    if (actor !== operator) return forbidden;
    if (
      !command ||
      body.expected_event !== item.event ||
      body.revision !== item.revision ||
      body.expected_current !== item.current ||
      item.operation_held
    )
      return conflict;
    const event: TaskEvent = {
      event: String(history.length + 1),
      at: now,
      action: 'started',
      actor,
      worker: actor,
      language: null,
      serial: null,
      record_id: null,
      note: null,
      photo: null,
      photo_label: null,
      answers: [],
      failed: [],
      resolution: null,
      resolved_by: null,
      resolved_at: null,
    };
    if (path === '/lean/task-start' && (item.status === 'due' || item.status === 'recheck')) {
      history.unshift(event);
      return ok({ outcome: 'saved', reference: id, revision: event.event });
    }
    if (path !== '/lean/task-submit' || item.status !== 'started') return conflict;
    const submission: Parameters<typeof tasks.submit>[1] = body;
    const [tag, count] = submission.answers;
    if (
      !submission.performed ||
      submission.language !== 'en' ||
      submission.serial ||
      submission.photo ||
      submission.answers.length !== 2 ||
      tag.step !== 1 ||
      tag.value !== 'pass' ||
      count.step !== 2 ||
      !/^\d+$/.test(count.value)
    )
      return conflict;
    const failed = Number(count.value) !== 4;
    if (failed && !submission.note?.trim()) return conflict;
    event.action = failed ? 'failed' : 'done';
    event.record_id = 'R' + event.event.padStart(30, '0');
    event.language = submission.language;
    event.note = submission.note;
    event.failed = failed ? [2] : [];
    event.answers = submission.answers.map((answer) => {
      const step = content.steps[answer.step - 1];
      return { ...answer, title: step.title, unit: step.check?.unit ?? null };
    });
    history.unshift(event);
    return ok({
      outcome: failed ? 'held' : 'recorded',
      revision: item.revision,
      reference: event.record_id,
    });
  }
  return {
    handle,
    writes,
    advance(time: string) {
      now = friday + 'T' + time + ':00-06:00';
      return new Date(now);
    },
  };
}

export async function checksPractice(page: Page) {
  const audit = cartAudit();
  await page.exposeFunction('__leanService', audit.handle);
  await page.addInitScript(({ supervisor, worker }) => {
    // Intercept the app's verified print document. Never call a desktop printer.
    window.print = () => {
      const paper = document.querySelector('body > .lean-paper');
      if (!paper) throw new Error('Missing task card');
      const copy = document.createElement('template');
      copy.id = 'checks-print';
      copy.content.append(paper.cloneNode(true));
      document.body.append(copy);
    };
    document.addEventListener(
      'readystatechange',
      () => {
        const person =
          new URL(location.href).searchParams.get('practice') === 'worker' ? worker : supervisor;
        window.__inventoryScenario.role = 'Operator';
        window.__serviceContext = { actor_sid: person.sid };
        window.__detachedPreview = true;
        window.__pilotSettings = {
          revision: '1',
          settings: [
            {
              system: 'procedures',
              mode: 'pilot',
              revision: '1',
              members: [supervisor.sid, worker.sid],
              supervisors: [supervisor.sid],
              changed_at: '2027-01-04T14:00:00Z',
              changed_by: supervisor.sid,
            },
          ],
        };
      },
      { once: true },
    );
  }, people);
  const advance = (time: string) => page.clock.setFixedTime(audit.advance(time));
  async function signIn(role: keyof typeof people, time: string) {
    await advance(time);
    await page.goto('/?practice=' + role);
    await expect(page.getByRole('status')).toHaveText('Connected');
    expect(await page.evaluate(() => window.__serviceContext?.actor_sid)).toBe(people[role].sid);
  }
  return { advance, signIn, writes: audit.writes };
}

// Decode the QR printed on each face, not its accessible label. The worker
// enters this actual payload to find the saved assignment.
export async function readPrintedCard(page: Page) {
  const copy = page.locator('template#checks-print');
  await expect(copy).toHaveCount(1);
  await expect(page.locator('body > .lean-paper')).toHaveCount(0);
  const sheets = await copy.evaluate((node) => {
    if (!(node instanceof HTMLTemplateElement)) throw new Error('No print document');
    return Array.from(node.content.querySelectorAll('.task-card'), (face) => {
      const qr = face.querySelector('svg.lean-qr');
      if (!(qr instanceof SVGSVGElement)) throw new Error('No task QR');
      const canvas = document.createElement('canvas');
      const width = qr.viewBox.baseVal.width * 4;
      canvas.width = canvas.height = width;
      const context = canvas.getContext('2d')!;
      context.fillStyle = '#fff';
      context.fillRect(0, 0, width, width);
      context.scale(4, 4);
      context.fillStyle = '#000';
      context.fill(new Path2D(qr.querySelector('path')!.getAttribute('d')!));
      return {
        face: face.querySelector('header strong')?.textContent,
        text: face.textContent,
        width,
        pixels: Array.from(context.getImageData(0, 0, width, width).data),
      };
    });
  });
  return sheets.map(({ face, text, pixels, width }) => ({
    face,
    text,
    code: jsQR(new Uint8ClampedArray(pixels), width, width)?.data ?? '',
  }));
}
