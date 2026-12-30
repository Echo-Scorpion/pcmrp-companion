import { it, expect } from 'vitest';
import type { SopImpact, SkillCoverage, ImpactTask } from '../generated/types.gen';
import { areaOrder, taskState, followup, currentPage } from './impact';

it('puts open follow-up first and never offers a training view to an unauthorized supervisor', () => {
  const manual = {
    parents: [],
    tasks: [{}],
    copies: [{}],
    courses: null,
    training: null,
    more: [],
  } as unknown as SopImpact;
  expect(areaOrder(manual)).toEqual(['copies', 'tasks', 'parents']);
  const full = { ...manual, courses: [], training: [{} as SkillCoverage] };
  expect(areaOrder(full)).toEqual(['copies', 'tasks', 'training', 'parents', 'courses']);
});
it('keeps the selected result page distinct when work is closed by a colleague', () => {
  expect(currentPage('tasks', { task_offset: 20, copy_offset: 40 }, 4)).toBe('21–24');
  expect(currentPage('parents', {}, 0)).toBe('0');
  expect(currentPage('copies', { copy_offset: 20 }, 0)).toBe('List changed');
});
it('separates existing gaps from a planned mandatory reassessment', () => {
  const proposed = { status: 'draft', requires_reverification: true, revision: '4' } as SopImpact;
  const experienced = { assessed_revision: '3', gaps: [] } as unknown as SkillCoverage;
  expect(followup(proposed, experienced)).toBe('Recheck after approval');
  expect(followup({ ...proposed, requires_reverification: false }, experienced)).toBe(
    'Linked skill',
  );
  expect(
    followup({ ...proposed, status: 'approved' }, { ...experienced, assessed_revision: '4' }),
  ).toBe('Current check recorded');
  expect(
    followup({ ...proposed, status: 'approved', requires_reverification: false }, experienced),
  ).toBe('Linked skill');
  expect(followup(proposed, { ...experienced, gaps: ['reverify'] })).toBe('Recheck due now');
  expect(followup(proposed, { ...experienced, assessed_revision: null })).toBe(
    'No linked assessment',
  );
});
it('keeps failed or held attempts distinct from an unstarted miss', () => {
  const missed = { missed: true, was_started: false } as ImpactTask;
  expect(taskState(missed)).toBe('Missed · Not started');
  expect(taskState({ ...missed, was_started: true, held: true })).toBe('Overdue · On hold');
  expect(taskState({ ...missed, was_started: true, recheck: true })).toBe('Overdue · Check again');
});
