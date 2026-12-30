import { describe, expect, it } from 'vitest';
import type { TaskItem } from '../tasks/taskClient';
import type { SkillsAssignment } from '../skillsClient';
import { checkStatus, learningList, learningDue, nextCheck } from './reminders';

describe('Shop reminders', () => {
  it('keeps the check state and the difference between not started and unfinished', () => {
    const late = { status: 'due', missed: true, was_started: false } as TaskItem;
    expect(checkStatus(late)).toBe('Missed · Not started');
    expect(checkStatus({ ...late, was_started: true, status: 'started' })).toBe(
      'Overdue · In progress',
    );
    expect(checkStatus({ ...late, status: 'held', operation_held: true })).toBe(
      'Overdue · Failed · On hold',
    );
    expect(checkStatus({ ...late, was_started: true, status: 'recheck' })).toBe(
      'Overdue · Check again',
    );
    expect(checkStatus({ ...late, status: 'done' })).toBe('Completed late');
    expect(checkStatus({ ...late, missed: false, reminder: true })).toBe('Due soon');
  });

  it('uses the training calendar, hides completed and stopped lessons and keeps unscheduled work last', () => {
    const lesson = { total: 3, done: 1, code: 'ONE', due_on: '2026-06-10' } as SkillsAssignment;
    const rows = [
      { ...lesson, code: 'TWO', due_on: null },
      { ...lesson, done: 3 },
      { ...lesson, archived: true },
      { ...lesson, cancelled: true },
      lesson,
      { ...lesson, code: 'OLD', due_on: '2026-06-09' },
    ];
    const ordered = learningList(rows);
    expect(ordered.map((r) => r.code)).toEqual(['OLD', 'ONE', 'TWO']);
    expect(learningDue(ordered[0], '2026-06-10')).toBe('Due Jun 9, 2026');
    expect(learningDue(lesson, '2026-06-10')).toBe('Due today');
    expect(learningDue(ordered[2], '2026-06-10')).toBe('No due date');
    expect(rows[0].code).toBe('TWO');
  });

  it('checks every minute in view, backs off for the optional badge and otherwise stops', () => {
    expect(nextCheck(true, false)).toBe(60_000);
    expect(nextCheck(false, true)).toBe(300_000);
    expect(nextCheck(false, false)).toBeNull();
    expect(nextCheck(true, true)).toBe(60_000);
  });
});
