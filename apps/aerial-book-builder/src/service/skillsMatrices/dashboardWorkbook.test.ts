import { expect, it, vi } from 'vitest';
import type { SkillsMatrices } from '../generated/types.gen';
import { workbookProblem } from '../excelWorkbook';
import { dashboardWorkbook } from './dashboardWorkbook';

const context = {
  actor_sid: 'S-1-5-21-1-2-3-1001',
  instance_id: '11111111-2222-3333-4444-555555555555',
};
const person = { employee_id: 'E01', employee: 'Private learner', shift: 'Day', station: 'Bay 4' };
const skill = { skill: 'Clip', skill_id: 'GAUGE' };
const today = '2026-12-25';
const checked_at = today + 'T10:00:00Z';
function page(id: string, next: number | null, level = 2): SkillsMatrices {
  const name = 'Shift ' + id;
  return {
    contract: 'companion-v1',
    context,
    today,
    checked_at,
    selected: null,
    people: [person],
    choices: [skill],
    supervisors: [],
    next_offset: next,
    dashboard: [
      {
        matrix_id: id,
        name,
        supervisor_sid: context.actor_sid,
        employees: ['E01'],
        skills: [{ ...skill, level: 2 }],
        levels: ['Watch', 'Assist', 'Work', 'Coach'],
      },
    ],
    items: [
      {
        matrix_id: id,
        name,
        version: '4',
        archived: false,
        supervisor_active: true,
        supervisor_name: 'River',
        skill_count: 1,
        people_count: 1,
        recorded_at: checked_at,
        recorded_by: context.actor_sid,
        recorded_by_name: 'River',
      },
    ],
    targets: [
      {
        version: '3',
        target: { ...person, ...skill, level: 2 },
        level,
        assessed_on: '2026-12-12',
        expires_on: '2026-12-26',
        planned_on: '2026-12-23',
        current_revision: null,
        assessed_revision: null,
        reverify_since: null,
        gaps: level < 2 ? ['below_target'] : [],
      },
    ],
  };
}
const signal = new AbortController().signal;
const first = page('A', 1),
  second = page('B', null, 1);
const query = { search: 'Shift', offset: 1 };

it('exports all matching matrix pages with the same live coverage and planned dates, even from page two', async () => {
  const read = vi.fn(async (offset: number) => (offset === 0 ? first : second));
  const book = await dashboardWorkbook(second, query, read, signal);
  expect(workbookProblem(book)).toBeNull();
  expect(book.sheets.map((s) => s.name)).toEqual(['Dashboard', 'By skill', 'Scope']);
  const [summary, skills] = book.sheets;
  expect(summary.rows.map((r) => r[0])).toEqual(['A', 'B']);
  const column = (label: string) => summary.rows.map((r) => r[summary.columns.indexOf(label)]);
  expect(column('Met')).toEqual([1, 0]);
  expect(column('Planned')).toEqual([1, 1]);
  expect(column('Past plan')).toEqual([1, 1]);
  expect(column('Expires in 30 days')).toEqual([1, 0]);
  expect(skills.rows.map((r) => r[skills.columns.indexOf('Still needed')])).toEqual([0, 1]);
  expect(JSON.stringify(book)).not.toMatch(/Private learner|E01|S-1-5/);
  expect(read.mock.calls).toEqual([[0], [1], [0], [1]]);
});

it('rejects incomplete, repeated, stale or changed coverage and a cancelled read without returning a partial workbook', async () => {
  const stale = { ...second, today: '2026-12-26' };
  for (const next of [
    page('A', null),
    stale,
    { ...second, items: [] },
    { ...second, context: { ...context, actor_sid: 'other' } },
    { ...second, next_offset: 1 },
    page('B', null, 2),
  ]) {
    await expect(
      dashboardWorkbook(second, query, async (offset) => (offset ? next : first), signal),
    ).rejects.toThrow();
  }
  let count = 0;
  await expect(
    dashboardWorkbook(
      second,
      query,
      async (offset) => (++count === 3 ? page('A', 1, 1) : offset ? second : first),
      signal,
    ),
  ).rejects.toThrow();
  const cancelled = new AbortController();
  await expect(
    dashboardWorkbook(
      second,
      query,
      async () => {
        cancelled.abort();
        return first;
      },
      cancelled.signal,
    ),
  ).rejects.toThrow();
});
