import { beforeEach, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CoverageSheet } from './CoverageSheet';
import { sidecarCall } from '../../hooks/useSidecar';
import { LeanCommands } from '../leanCommands';
import type { LeanOwner } from '../leanClient';
import type { SkillCoverage } from '../generated/types.gen';
import type { SkillsAssignment, SkillsReport } from '../skillsClient';
import { readCoverage, verifyCoverage } from './coverage';

vi.mock('../../hooks/useSidecar', () => ({ sidecarCall: vi.fn() }));
const call = vi.mocked(sidecarCall);
const owner: LeanOwner = {
  commands: new LeanCommands(),
  context: {
    instance_id: '11111111-1111-4111-8111-111111111111',
    actor_sid: 'S-1-5-21-1-2-3-1002',
  },
  supervise: true,
  purchasing: false,
  procedures: true,
  valid: () => true,
  lost: vi.fn(),
};
const signal = new AbortController().signal;
const scope = { station: 'Bay 4', shift: 'Evening' };
const skill = { ...scope, skill_id: 'INS', skill: 'Inspect clip' };
const today = '2026-12-25';
const current: SkillCoverage = {
  version: '1',
  target: { ...skill, employee: 'Private Name', employee_id: 'CLOCK-1', level: 4 },
  assessed_on: today,
  assessed_revision: null,
  current_revision: null,
  reverify_since: null,
  level: 4,
  expires_on: '2027-01-24',
  gaps: [],
};
const report: SkillsReport = {
  today,
  goals: [{ ...skill, level: 3, minimum: 3, revision: '1' }],
  targets: [
    current,
    ...Array.from(
      { length: 100 },
      (_, index): SkillCoverage => ({
        ...current,
        target: { ...current.target, employee_id: 'P-' + index },
        expires_on: '2026-12-24',
        gaps: ['expired'],
      }),
    ),
    {
      ...current,
      target: { ...current.target, employee_id: 'CLOCK-2' },
      level: 3,
      gaps: ['below_target'],
      expires_on: null,
    },
    {
      ...current,
      target: { ...current.target, employee_id: 'CLOCK-3', archived: true },
      gaps: ['archived'],
    },
  ],
  assignments: [],
  history: [],
  activity: [],
};
function reply(body: object, status = 200) {
  call.mockResolvedValueOnce({
    status,
    headers: { 'Content-Type': 'application/json' },
    bodyBase64: btoa(JSON.stringify({ contract: 'companion-v1', context: owner.context, ...body })),
  });
}
beforeEach(() => {
  call.mockReset();
  vi.clearAllMocks();
});

it('reads the signed whole shift, including qualified people beyond the first matrix page', async () => {
  reply(report);
  const filters = { ...scope, search: 'Private Name' };
  const board = await readCoverage(owner, filters, signal);
  expect(call).toHaveBeenCalledOnce();
  const [method, request] = call.mock.calls[0];
  expect(method).toBe('service.http');
  expect(request?.path).toBe('/lean/skills-report');
  expect(JSON.parse(String(request?.body))).toEqual({ ...scope, expected_context: owner.context });
  expect(board).toMatchObject({
    today,
    shifts: [
      { ...scope, rows: [{ qualified: 2, shortage: 1, met: 1, required: 102, expiring: 1 }] },
    ],
  });
  expect(JSON.stringify(board)).not.toMatch(/Private Name|CLOCK-|actor_sid|employee/);
});

it('limits all counts to the chosen team and counts a pending check once per course item', async () => {
  const course: SkillsAssignment = {
    ...scope,
    code: '123456ABCDEF',
    title: 'Private course',
    employee: 'Private Name',
    employee_id: 'CLOCK-1',
    course_id: 'TRAIN',
    assigned_at: today,
    updated_at: today,
    due_on: null,
    planned_on: today,
    archived: false,
    cancelled: false,
    skill_ids: ['INS', 'CLIP', 'CUT'],
    revision: '1',
    version: '2',
    done: 1,
    total: 3,
    waiting: 1,
    locked: 0,
  };
  reply({
    today,
    goals: [
      { ...report.goals[0], skill_id: 'CLIP', skill: 'Fit clip' },
      { ...report.goals[0], station: 'Hidden station' },
    ],
    targets: [
      current,
      { ...current, target: { ...current.target, employee_id: 'CLOCK-4', shift: 'Hidden shift' } },
    ],
    assignments: [
      course,
      { ...course, archived: true },
      { ...course, cancelled: true },
      { ...course, station: 'Hidden station' },
      { ...course, shift: 'Hidden shift' },
    ],
    history: [{ evidence: 'Confidential' }],
    activity: [{ signed_name: 'Private', score: 9, answers: [1] }],
  });
  const board = await readCoverage(owner, scope, signal);
  expect(board.shifts).toHaveLength(1);
  expect(board.shifts[0]).toMatchObject({
    openCourses: 1,
    waiting: 1,
    rows: [
      { skill_id: 'CLIP', shortage: 3, required: 0 },
      { skill_id: 'INS', minimum: 0 },
    ],
  });
  expect(JSON.stringify(board)).not.toMatch(
    /Private|CLOCK|Hidden|Confidential|score|answers|123456/,
  );
});

it('does not read for an operator and clears the signed visit if the supervisor loses access', async () => {
  await expect(readCoverage({ ...owner, supervise: false }, {}, signal)).rejects.toThrow();
  expect(call).not.toHaveBeenCalled();
  reply({ error: 'forbidden' }, 403);
  await expect(readCoverage(owner, {}, signal)).rejects.toThrow();
  expect(owner.lost).toHaveBeenCalledOnce();
});

it('withholds incomplete totals and never repeats a service error on a shared screen', async () => {
  for (const partial of [
    { today: 'not a date' },
    { goals: undefined },
    { assignments: [{ station: scope.station, shift: scope.shift }] },
    { targets: [current, current] },
    { targets: [{ ...current, level: null, assessed_on: null }] },
    { goals: [{ ...report.goals[0], level: undefined }] },
    { next_offset: 100 },
  ]) {
    reply({ ...report, ...partial });
    await expect(readCoverage(owner, scope, signal)).rejects.toThrow(/incomplete/i);
  }
  reply({ error: 'skills_narrow' }, 409);
  await expect(readCoverage(owner, scope, signal)).rejects.toThrow(/station.*shift/i);
  call.mockRejectedValueOnce(new Error('Private information'));
  await expect(readCoverage(owner, scope, signal)).rejects.toThrow(/coverage unavailable/i);
});

it('shows the same dated team progress and gaps on the wall and on paper without naming people', async () => {
  reply(report);
  const coverage = await readCoverage(owner, scope, signal);
  const html = renderToStaticMarkup(createElement(CoverageSheet, { coverage, checkedAt: '14:53' }));
  expect(html).toContain('Bay 4');
  expect(html).toContain('Evening');
  expect(html).toContain('Inspect clip');
  expect(html).toContain('2026-12-25');
  expect(html).toContain('14:53');
  expect(html).toContain('2 of 3');
  expect(html).toContain('Level 3+');
  expect(html).toContain('1 more needed');
  expect(html).toContain('1 of 102');
  expect(html).toContain('101 gaps');
  expect(html).toContain('Expires in 30 days');
  expect(html).toContain('Pending trainer checks');
  expect(html).toMatch(/<progress .*?value="2" max="3"/);
  expect(html).not.toMatch(/CLOCK|Private|name=|employee|account|signed_name/);
});

it('rechecks the signed snapshot before each print and refuses a changed day, minimum or grant', async () => {
  reply(report);
  const coverage = await readCoverage(owner, scope, signal);
  const verify = () => verifyCoverage(owner, scope, coverage, signal);
  reply(report);
  await expect(verify()).resolves.toBeUndefined();
  reply({ ...report, today: '2026-12-26' });
  await expect(verify()).rejects.toThrow(/changed/i);
  reply({ ...report, goals: [{ ...report.goals[0], minimum: 2 }] });
  await expect(verify()).rejects.toThrow(/changed/i);
  reply({ error: 'forbidden' }, 403);
  await expect(verify()).rejects.toThrow();
  expect(owner.lost).toHaveBeenCalledOnce();
  expect(call).toHaveBeenCalledTimes(5);
});
