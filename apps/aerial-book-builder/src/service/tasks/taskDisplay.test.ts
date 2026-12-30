import { describe, expect, it } from 'vitest';
import type { TaskItem, TaskSchedule } from './taskClient';
import {
  cadence,
  defaultSchedule,
  dueLabel,
  earlierToday,
  firstDeadline,
  localDay,
  parseTaskCode,
  previewDates,
  scheduleProblem,
  stateLabel,
  taskAction,
  taskCode,
  taskTimestamp,
} from './taskDisplay';

const now = '2027-02-01T05:30:00Z';
const item = {
  task_id: 'T0123456789ABCDEF',
  due_on: '2027-01-31',
  due_at: '2027-01-31T23:45:00-06:00',
  schedule: {
    first_on: '2027-01-31',
    through: '2027-04-30',
    zone: 'America/Chicago',
    due_time: '23:45',
    repeat: 'monthly',
    every: 1,
    remind_minutes: 15,
  },
  status: 'due',
  worker: { sid: 'J', name: 'Jules' },
  worker_enabled: true,
  reminder: true,
} as TaskItem;

describe('shop dates and task cards', () => {
  it('keeps station dates independent of the viewing computer, including the next hour', () => {
    expect(localDay(now, 'UTC')).toBe('2027-02-01');
    expect(taskTimestamp(now, 'America/Chicago')).toBe('Jan 31, 2027 · 11:30 PM CST');
    expect(localDay(now, item.schedule.zone)).toBe('2027-01-31');
    expect(defaultSchedule(now)).toMatchObject({
      first_on: '2027-02-01',
      through: null,
      due_time: '00:00',
      repeat: 'once',
    });
    expect(dueLabel(item)).toMatch(/Jan 31, 2027 · 11:45 PM CST/);
    expect(previewDates(defaultSchedule(now))).toEqual(['2027-02-01']);
    expect(earlierToday(item.schedule, now)).toBe(false);
    expect(earlierToday({ ...item.schedule, due_time: '23:10' }, now)).toBe(true);
    expect(defaultSchedule('2027-11-07T06:30:00Z').due_time).toBe('02:00');
    expect(defaultSchedule('2027-03-14T07:30:00Z').due_time).toBe('03:00');
  });

  it('anchors the calendar to the first day number after February', () => {
    expect(previewDates(item.schedule)).toEqual([
      '2027-01-31',
      '2027-02-28',
      '2027-03-31',
      '2027-04-30',
    ]);
    const leap = { ...item.schedule, first_on: '2028-01-31', through: '2028-03-31' };
    expect(previewDates(leap)).toEqual(['2028-01-31', '2028-02-29', '2028-03-31']);
    expect(cadence({ ...leap, every: 3 })).toBe('Every 3 months');
  });

  it('keeps the first deadline in the Friday inspection preview in local time', () => {
    for (const [start, monday, tuesday, deadline] of [
      ['2027-01-08', '2027-01-11', '2027-01-12', 'Jan 8, 2027 · 9:00 AM CST'],
      ['2027-03-12', '2027-03-15', '2027-03-16', 'Mar 12, 2027 · 9:00 AM CST'],
      ['2027-07-09', '2027-07-12', '2027-07-13', 'Jul 9, 2027 · 9:00 AM CDT'],
      ['2027-11-05', '2027-11-08', '2027-11-09', 'Nov 5, 2027 · 9:00 AM CDT'],
    ]) {
      const schedule: TaskSchedule = {
        ...item.schedule,
        first_on: start,
        through: tuesday,
        repeat: 'weekdays',
        due_time: '09:00',
      };
      expect(previewDates(schedule)).toEqual([start, monday, tuesday]);
      expect(taskTimestamp(firstDeadline(schedule), schedule.zone)).toBe(deadline);
    }
  });

  it('previews only real weekdays and preserves the interval across a clock change', () => {
    const schedule: TaskSchedule = {
      ...item.schedule,
      first_on: '2027-03-12',
      through: '2027-03-16',
      repeat: 'weekdays',
    };
    expect(previewDates(schedule)).toEqual(['2027-03-12', '2027-03-15', '2027-03-16']);
    expect(scheduleProblem(schedule, now)).toBe('');
    expect(scheduleProblem({ ...schedule, first_on: '2027-03-13' }, now)).toMatch(/Monday/);
    expect(
      previewDates({ ...schedule, repeat: 'weekly', every: 2, through: '2027-04-10' }),
    ).toEqual(['2027-03-12', '2027-03-26', '2027-04-09']);
    expect(scheduleProblem({ ...schedule, through: '2033-01-01' }, now)).toMatch(/five years/);
    expect(scheduleProblem({ ...schedule, due_time: '25:01' }, now)).toMatch(/time/);
    expect(scheduleProblem({ ...schedule, every: 0 }, now)).toMatch(/interval/);
    expect(scheduleProblem({ ...schedule, first_on: '2027-01-30' }, now)).toMatch(/later/);
  });

  it('accepts only an entire series ID or a valid calendar date on an exact card', () => {
    const { task_id, due_on } = item;
    expect(parseTaskCode(taskCode(item, true))).toEqual({ task_id });
    expect(parseTaskCode(taskCode(item, false))).toEqual({ task_id, due_on });
    expect(parseTaskCode(' ' + task_id.toLowerCase() + '\r')).toEqual({ task_id });
    for (const invalid of [
      task_id + '/2027-02-29',
      task_id + '/2027-02-1',
      task_id + '/2027-03-12/finish',
      'https://example.invalid/TASK/' + task_id,
      'SOP/' + task_id,
      task_id + 'X',
    ])
      expect(parseTaskCode(invalid)).toBeNull();
  });

  it('gives a concrete action to the assignee and names holds and late passes in words', () => {
    expect(stateLabel(item)).toBe('Due soon');
    expect(taskAction(item, 'J')).toBe('Open check');
    expect(taskAction(item, 'R')).toBe('View task');
    expect(taskAction({ ...item, worker_enabled: false }, 'J')).toBe('View task');
    expect(taskAction({ ...item, status: 'planned' }, 'J')).toBe('View task');
    expect(stateLabel({ ...item, status: 'planned', reminder: true })).toBe('Due soon · Planned');
    expect(stateLabel({ ...item, status: 'planned', reminder: false })).toBe('Planned');
    expect(taskAction({ ...item, status: 'started' }, 'J')).toBe('Resume check');
    expect(stateLabel({ ...item, operation_held: true })).toBe('On hold');
    expect(stateLabel({ ...item, status: 'held', operation_held: true })).toBe('Failed · On hold');
    expect(stateLabel({ ...item, status: 'recheck' })).toBe('Check again');
    expect(stateLabel({ ...item, missed: true })).toBe('Missed');
    expect(stateLabel({ ...item, status: 'done', missed: true })).toBe('Completed late');
  });
});
