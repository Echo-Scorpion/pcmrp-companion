import { beforeEach, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CoverageGrid } from './CoverageGrid';
import { MatrixEditor } from './MatrixEditor';
import NamedMatrices from './NamedMatrices';
import { sidecarCall } from '../../hooks/useSidecar';
import type { SkillCoverage, SkillsMatrices, SkillsMatrixEdition } from '../generated/types.gen';
import { LeanCommands } from '../leanCommands';
import type { LeanOwner } from '../leanClient';
import { training } from '../skillsClient';
import { matrixDraft, matrixProblem, retireMatrix } from './matrixDraft';
import { matrixCoverage } from './matrixCoverage';
import { matrixDashboard, matrixWorkbook } from './matrixReport';
import { MatrixLabel } from './MatrixLabel';
import { approvedColumn } from './approvedColumn';
import { MatrixAppointments } from './MatrixAppointments';
import { reviewAppointment } from './reviewAppointment';

vi.mock('../../hooks/useSidecar', () => ({ sidecarCall: vi.fn() }));
const call = vi.mocked(sidecarCall);
const context = {
  actor_sid: 'S-1-5-21-1-2-3-1001',
  instance_id: '11111111-1111-4111-8111-111111111111',
};
const owner: LeanOwner = {
  commands: new LeanCommands(),
  context,
  supervise: true,
  purchasing: false,
  procedures: false,
  valid: () => true,
  lost: vi.fn(),
};
const signal = new AbortController().signal;
const one = { employee_id: 'E1', employee: 'Eli', station: 'A', shift: 'Day' };
const two = { ...one, employee_id: 'E2', employee: 'Robin' };
const skill = { skill_id: 'GAUGE', skill: 'Measure clip gap' };
const edition: SkillsMatrixEdition = {
  matrix_id: 'BAY-4',
  version: '2',
  latest_version: '2',
  recorded_at: '2026-12-25T09:00:00Z',
  recorded_by: context.actor_sid,
  recorded_by_name: 'River',
  supervisor_active: true,
  supervisor_name: 'River',
  definition: {
    matrix_id: 'BAY-4',
    name: 'First shift',
    supervisor_sid: context.actor_sid,
    levels: ['Watch', 'Help', 'Work independently', 'Coach'],
    employees: ['E1', 'E2'],
    skills: [{ ...skill, level: 3 }],
    copied_from: { matrix_id: 'BASE', version: '1' },
  },
};
const target: SkillCoverage = {
  version: '4',
  target: { ...one, ...skill, level: 4 },
  level: 3,
  gaps: ['below_target'],
  assessed_on: '2026-12-15',
  expires_on: '2026-12-30',
  current_revision: null,
  assessed_revision: null,
  reverify_since: null,
};
const data: SkillsMatrices = {
  context,
  contract: 'companion-v1',
  today: '2026-12-25',
  checked_at: '2026-12-25T10:00:00Z',
  people: [one, two],
  choices: [skill],
  supervisors: [{ sid: context.actor_sid, name: 'River' }],
  items: [],
  next_offset: null,
  selected: edition,
  targets: [target],
};

beforeEach(() => {
  owner.commands.clear();
  call.mockReset();
  vi.clearAllMocks();
});

it('renders evidence actions and the actual selected requirement, and protects the named view from personal accounts', () => {
  const actions = { openTarget: vi.fn(), createTarget: vi.fn() };
  const grid = renderToStaticMarkup(createElement(CoverageGrid, { data, ...actions }));
  expect(grid).toContain('1 of 2 expectations met');
  expect(grid).toContain('Expiring soon');
  expect(grid).toContain('Individual target 4');
  expect(grid).toContain('Robin E2 · Measure clip gap · — / 3 · Set target');
  const editor = renderToStaticMarkup(
    createElement(MatrixEditor, {
      owner,
      go: vi.fn(),
      reload: vi.fn(),
      data,
      route: { view: 'matrices', id: 'BAY-4', version: '2', edit: 'edit' },
    }),
  );
  expect(editor).toContain('Accountable supervisor');
  expect(editor).toContain('Required level for Measure clip gap');
  for (const [index, name] of edition.definition.levels.entries()) {
    expect(editor).toContain('>' + (index + 1) + ' · ' + name + '</option>');
  }
  expect(editor).toContain('Work independently');
  expect(
    renderToStaticMarkup(
      createElement(NamedMatrices, {
        ...actions,
        go: vi.fn(),
        owner: { ...owner, supervise: false },
        route: { view: 'matrices', id: 'BAY-4' },
      }),
    ),
  ).toBe('');
  expect(call).not.toHaveBeenCalled();
});

it('keeps the approved reference for missing targets and rejects unrelated grades', () => {
  const requirement = { ...skill, procedure_id: 'INS-10', level: 3 };
  const selected = { ...edition, definition: { ...edition.definition, skills: [requirement] } };
  const linked = { ...data, choices: [requirement], selected, targets: [] };
  const report = matrixCoverage(linked)!;
  expect(report.rows[0].cells[0].create).toEqual({ ...one, ...requirement });
  expect(matrixCoverage({ ...linked, choices: [skill] })?.unavailable).toBe(2);
  expect(() => matrixCoverage({ ...linked, targets: [target] })).toThrow('incomplete');
  const actions = { openTarget: vi.fn(), createTarget: vi.fn(), openProcedure: vi.fn() };
  const grid = (procedures: boolean) =>
    renderToStaticMarkup(
      createElement(CoverageGrid, { data: linked, owner: { ...owner, procedures }, ...actions }),
    );
  expect(grid(true)).toContain('Open current procedure');
  expect(grid(false)).not.toContain('Open current procedure');
  expect(call).not.toHaveBeenCalled();
  const manual = { code: 'M-1', revision: '2', sha256: 'a'.repeat(64) };
  const document = matrixCoverage({ ...data, choices: [{ ...skill, manual }], targets: [] });
  expect(document?.rows[0].cells[0].create).toEqual({ ...one, ...skill, level: 3, manual });
});

it('keeps each matrix appointment separate from a shared grade and the individual target', () => {
  const record = {
    ...target,
    planned_on: '2026-12-29',
    matrix_plans: { 'BAY-4': null, 'BAY-5': '2027-01-04' },
  };
  const snapshot = (id: string) =>
    matrixCoverage({
      ...data,
      selected: { ...edition, matrix_id: id, definition: { ...edition.definition, matrix_id: id } },
      targets: [record],
    })!;
  expect(snapshot('BAY-4')).toMatchObject({ met: 1, planned: 0 });
  expect(snapshot('BAY-5').rows[0].cells[0].record?.planned_on).toBe('2027-01-04');
  expect(snapshot('BAY-6').rows[0].cells[0].record?.planned_on).toBe('2026-12-29');
  expect(record.planned_on).toBe('2026-12-29');
});

it('counts the team expectation separately from the personal goal and includes missing pairs', () => {
  const report = matrixCoverage(data)!;
  expect(report).toMatchObject({ met: 1, total: 2, missing: 1, expiring: 1 });
  expect(report.rows[0].cells[0]).toMatchObject({ qualified: true, record: target, soon: true });
  expect(report.rows[1].cells[0].create).toEqual({ ...two, ...skill, level: 3 });
  expect(report.rows[1].cells[0].record).toBeUndefined();
  expect(target.target.level).toBe(4);
  expect(target.gaps).toEqual(['below_target']);
});

it('keeps private profile and staffing fields off target writes and applies all display methods to one record', () => {
  const skills = [{ ...skill, level: 3, minimum: 2 }];
  const actions = { openTarget: vi.fn(), createTarget: vi.fn() };
  for (const display of ['numbers', 'quadrants', 'percent'] as const) {
    const definition = { ...edition.definition, display, skills, require_signatures: true };
    const result = {
      ...data,
      people: [one, { ...two, version: '7', has_photo: true, details: { clock_number: '00117' } }],
      selected: { ...edition, definition },
      targets: [{ ...target, planned_on: '2026-12-28' }],
    };
    const counts = matrixCoverage(result)!;
    expect(counts.rows[1].cells[0].create).toEqual({ ...two, ...skill, level: 3 });
    expect(counts).toMatchObject({ met: 1, shortage: 1, planned: 1 });
    const html = renderToStaticMarkup(createElement(CoverageGrid, { ...actions, data: result }));
    expect(html).toContain('1 short');
    expect(html).toContain('2026-12-28');
    expect(html).toContain(
      display === 'percent' ? '75%' : display === 'quadrants' ? 'skills-wheel' : '3 / 3',
    );
    const draft = matrixDraft(context.actor_sid, result.selected);
    expect(draft).toMatchObject({ display, require_signatures: true });
    expect(matrixProblem({ ...draft, employees: ['E1'] }, result)).toMatch(/minimum/i);
  }
});

it('keeps expired, partial, archived and retraining results out of the qualified count', () => {
  for (const change of [
    { level: 2 },
    { level: null, assessed_on: null, gaps: ['unassessed'] as const },
    { expires_on: '2026-12-20', gaps: ['expired'] as const },
    { gaps: ['reverify'] as const },
    { gaps: ['name_conflict'] as const },
    { gaps: ['archived'] as const, target: { ...target.target, archived: true } },
  ]) {
    const item = { ...target, ...change, gaps: [...(change.gaps ?? target.gaps)] };
    expect(matrixCoverage({ ...data, targets: [item] })).toMatchObject({ met: 0, missing: 1 });
  }
  expect(matrixCoverage({ ...data, targets: [], people: [two] })).toMatchObject({
    met: 0,
    unavailable: 1,
    missing: 1,
  });
  expect(matrixCoverage({ ...data, targets: [], choices: [] })).toMatchObject({
    met: 0,
    unavailable: 2,
    missing: 0,
  });
  expect(matrixCoverage({ ...data, selected: { ...edition, latest_version: '3' } })).toBeNull();
  expect(
    matrixCoverage({
      ...data,
      selected: { ...edition, definition: { ...edition.definition, archived: true } },
    }),
  ).toBeNull();
});

it('separates dashboard memberships and reports incomplete data without exposing a name on the station label', () => {
  const other = {
    ...edition.definition,
    matrix_id: 'OTHER',
    name: 'Other shift',
    employees: ['E2'],
  };
  const summaries = [edition.definition, other].map((definition) => ({
    ...edition,
    matrix_id: definition.matrix_id,
    name: definition.name,
    people_count: definition.employees.length,
    skill_count: 1,
    archived: false,
  }));
  const page = {
    ...data,
    selected: null,
    dashboard: [edition.definition, other],
    items: summaries,
    next_offset: 12,
  };
  const dashboard = matrixDashboard(page);
  expect(dashboard.map((d) => [d.grid.met, d.grid.total])).toEqual([
    [1, 2],
    [0, 1],
  ]);
  expect(() => matrixDashboard({ ...page, dashboard: [other] })).toThrow(/Refresh/);
  const workbook = matrixWorkbook(data);
  expect(workbook.sheets.map((s) => s.name)).toEqual(['Matrix', 'By skill', 'People and skills']);
  expect(workbook.sheets[2].rows).toHaveLength(2);
  expect(workbook.sheets.every((s) => s.rows.every((r) => r.length === s.columns.length))).toBe(
    true,
  );
  const label = renderToStaticMarkup(
    createElement(MatrixLabel, { edition: { ...edition, qr: ['111', '101', '111'] } }),
  );
  expect(label).toContain('MATRIX/BAY-4');
  expect(label).toContain('First shift');
  expect(label).not.toMatch(/River|Robin|Eli|1001|achieved/i);
});

it('rejects duplicate, unrelated and inconsistent results instead of displaying a partial count', () => {
  for (const targets of [
    [target, target],
    [{ ...target, target: { ...target.target, employee_id: 'OUTSIDE' } }],
    [{ ...target, target: { ...target.target, skill: 'Another skill' } }],
    [{ ...target, level: null, gaps: [] }],
    [{ ...target, expires_on: '2020-01-01' }],
  ])
    expect(() => matrixCoverage({ ...data, targets })).toThrow(/Refresh/);
});

it('checks eligible selections, pins the source when copying, and never saves achievement data', () => {
  const fresh = matrixDraft(context.actor_sid);
  expect(fresh).toMatchObject({ expected_version: '0', employees: [], skills: [] });
  expect(fresh.levels).toHaveLength(4);
  const edit = matrixDraft(context.actor_sid, edition);
  expect(matrixProblem(edit, data)).toBeNull();
  expect(edit.expected_version).toBe('2');
  expect(edit.copied_from).toBeUndefined();
  expect(retireMatrix(edition)).toEqual({ ...edit, archived: true });
  const copy = matrixDraft('ANOTHER', edition, true);
  expect(copy.matrix_id).not.toBe('BAY-4');
  expect(copy.copied_from).toEqual({ matrix_id: 'BAY-4', version: '2' });
  expect(copy).toMatchObject({
    employees: ['E1', 'E2'],
    skills: [{ ...skill, level: 3 }],
    expected_version: '0',
    supervisor_sid: 'ANOTHER',
  });
  expect(JSON.stringify(copy)).not.toMatch(/assessed|achieved|expires|targets|gaps/);
  expect(matrixProblem(copy, data)).toMatch(/supervisor/);
  expect(matrixProblem({ ...edit, employees: ['E1', 'E1'] }, data)).toBeTruthy();
  expect(matrixProblem(edit, { ...data, people: [one] })).toMatch(/people|person/);
  expect(matrixProblem(edit, { ...data, choices: [{ ...skill, skill: 'Reused' }] })).toMatch(
    /skill/,
  );
  expect(matrixProblem({ ...edit, levels: ['One', 'Two', 'Three', ' THREE '] }, data)).toMatch(
    /description/,
  );
});

it('preserves both owners through edit, history and archive, and starts a new copy with its creator', () => {
  const second = { sid: 'S-1-5-21-1-2-3-1005', name: 'Robin' };
  const pair = {
    ...edition,
    second_supervisor_active: true,
    second_supervisor_name: second.name,
    definition: { ...edition.definition, second_supervisor_sid: second.sid },
  };
  const options = { ...data, selected: pair, supervisors: [...data.supervisors, second] };
  const edit = matrixDraft(context.actor_sid, pair);
  expect(edit.second_supervisor_sid).toBe(second.sid);
  expect(retireMatrix(pair).second_supervisor_sid).toBe(second.sid);
  expect(matrixDraft(context.actor_sid, pair, true).second_supervisor_sid).toBeUndefined();
  expect(matrixProblem(edit, options)).toBeNull();
  expect(matrixProblem(edit, data)).toMatch(/supervisor/i);
  expect(matrixProblem({ ...edit, second_supervisor_sid: context.actor_sid }, options)).toMatch(
    /supervisor/i,
  );
  expect(matrixWorkbook(options).sheets[0].rows).toContainEqual(['Second supervisor', 'Robin']);
});

function reply(body: object, status = 200) {
  return {
    status,
    headers: { 'Content-Type': 'application/json' },
    bodyBase64: btoa(JSON.stringify({ context, contract: 'companion-v1', ...body })),
  };
}

it('rechecks a clicked heading and opens only the current approval in the same signed context', async () => {
  const enabled = { ...owner, procedures: true };
  await expect(approvedColumn(owner, 'INS-10', signal)).rejects.toThrow();
  await expect(
    approvedColumn({ ...enabled, supervise: false }, 'INS-10', signal),
  ).rejects.toThrow();
  expect(call).not.toHaveBeenCalled();
  const current = { procedure_id: 'INS-10', status: 'approved', revision: '4' };
  for (const item of [
    null,
    { ...current, status: 'draft' },
    { ...current, procedure_id: 'INS-20' },
    { ...current, revision: '0' },
  ]) {
    call.mockResolvedValueOnce(reply({ current: item }));
    await expect(approvedColumn(enabled, 'INS-10', signal)).rejects.toThrow('latest approval');
  }
  call.mockResolvedValueOnce(reply({ current }));
  expect(await approvedColumn(enabled, 'INS-10', signal)).toEqual({
    procedureId: 'INS-10',
    revision: '4',
  });
  for (const [, req] of call.mock.calls) {
    expect(req?.path).toBe('/lean/procedure');
    expect(req?.commandId).toBe('');
    expect(JSON.parse(String(req?.body))).toEqual({
      expected_context: context,
      procedure_id: 'INS-10',
    });
  }
  call.mockResolvedValueOnce(reply({ error: 'forbidden' }, 403));
  await expect(approvedColumn(enabled, 'INS-10', signal)).rejects.toThrow(/access/);
  expect(owner.lost).toHaveBeenCalledOnce();
});

it('only offers a date to a supervisor on an active matrix with an eligible target', () => {
  const render = (source: SkillsMatrices, supervise = true) =>
    renderToStaticMarkup(
      createElement(MatrixAppointments, {
        owner: { ...owner, supervise },
        data: source,
        refresh: vi.fn(),
      }),
    );
  expect(render(data)).toContain('Plan for this matrix');
  expect(render(data, false)).toBe('');
  expect(render({ ...data, selected: null })).toBe('');
  expect(render({ ...data, targets: [] })).toBe('');
  expect(render({ ...data, selected: { ...edition, latest_version: '3' } })).toBe('');
});

it('previews a single matrix date and retries the same change after a missing receipt', async () => {
  const day = '2026-12-29';
  const change = {
    employee_id: one.employee_id,
    skill_id: skill.skill_id,
    expected_version: target.version,
    matrix_id: edition.matrix_id,
    planned_on: day,
  };
  const preview = {
    digest: 'a'.repeat(64),
    matrix_id: edition.matrix_id,
    level: target.level,
    expires_on: target.expires_on,
    planned_on: day,
  };
  const row = {
    ...one,
    ...skill,
    matrix_id: edition.matrix_id,
    matrix_version: edition.version,
    version: target.version,
    level: target.level,
    expires_on: target.expires_on,
    planned_on: null,
  };
  const page = {
    items: [row, { ...row, matrix_id: 'BAY-5', planned_on: '2026-12-27' }],
    total: 2,
    next_offset: null,
    preview,
  };
  for (const bad of [
    { ...page, preview: { ...preview, matrix_id: null } },
    { ...page, preview: { ...preview, level: 0 } },
    { ...page, items: [row] },
    { ...page, items: [row, row] },
    { ...page, items: [{ ...row, matrix_version: '1' }, page.items[1]] },
  ]) {
    call.mockResolvedValueOnce(reply(bad));
    await expect(reviewAppointment(owner, edition, target, day, signal)).rejects.toThrow();
  }
  const receipt = { outcome: 'saved', revision: '5', reference: 'E1/GAUGE' };
  call
    .mockResolvedValueOnce(reply(page))
    .mockResolvedValueOnce(reply({ ...receipt, revision: '4' }))
    .mockResolvedValueOnce(reply(receipt));
  const save = await reviewAppointment(owner, edition, target, day, signal);
  expect(save).toEqual({ change, preview: preview.digest });
  await expect(training.appointment(owner, save, signal)).rejects.toThrow();
  expect(owner.commands.snapshot()?.status).toBe('unconfirmed');
  await owner.commands.retry(owner, signal);
  const [read, submit, again] = call.mock.calls.slice(-3).map(([, request]) => request);
  expect(read?.path).toBe('/lean/skills-register');
  expect(read?.commandId).toBe('');
  expect(JSON.parse(String(read?.body)).validate_only).toEqual(change);
  expect(submit?.path).toBe('/lean/skills-record');
  expect(submit?.commandId).toBe(again?.commandId);
  expect(submit?.body).toBe(again?.body);
});

it('uses signed read and exact receipt verification for a definition save with a lost response', async () => {
  const edit = matrixDraft(context.actor_sid, edition);
  const receipt = { outcome: 'saved', revision: '3', reference: 'BAY-4' };
  call
    .mockResolvedValueOnce(reply(data))
    .mockResolvedValueOnce(reply({ ...receipt, reference: 'WRONG' }))
    .mockResolvedValueOnce(reply(receipt));
  await training.matrices(owner, { matrix_id: 'BAY-4' }, signal);
  await expect(training.matrix(owner, edit, signal)).rejects.toThrow();
  expect(owner.commands.snapshot()?.status).toBe('unconfirmed');
  await owner.commands.retry(owner, signal);
  expect(owner.commands.snapshot()?.status).toBe('verified');
  const requests = call.mock.calls.map(([, req]) => req);
  expect(requests.map((req) => req?.path)).toEqual([
    '/lean/skills-matrices',
    '/lean/skills-matrix',
    '/lean/skills-matrix',
  ]);
  expect(requests[0]?.commandId).toBe('');
  expect(requests[1]?.commandId).toMatch(/^[a-f0-9-]{36}$/);
  expect(requests[2]?.commandId).toBe(requests[1]?.commandId);
  expect(requests[2]?.body).toBe(requests[1]?.body);
  expect(JSON.parse(String(requests[1]?.body))).toEqual({ ...edit, expected_context: context });
});

it('stops for a version conflict and clears access on a denied refresh', async () => {
  call
    .mockResolvedValueOnce(reply({ error: 'stale_lean' }, 409))
    .mockResolvedValueOnce(reply({ error: 'forbidden' }, 403));
  await expect(training.matrix(owner, retireMatrix(edition), signal)).rejects.toThrow();
  expect(owner.commands.snapshot()).toBeNull();
  await expect(training.matrices(owner, {}, signal)).rejects.toThrow(/access/);
  expect(owner.lost).toHaveBeenCalledOnce();
});
