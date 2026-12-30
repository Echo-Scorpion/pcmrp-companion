import { describe, expect, it } from 'vitest';
import type { TaskQuery, TaskSchedule } from './taskClient';
import {
  activeTaskFilters,
  employeeLabels,
  lastTaskOffset,
  resetTaskFilters,
  taskDateProblem,
  updateTaskFilters,
} from './taskFilters';
import {
  defaultSchedule,
  earlierToday,
  parseTaskCode,
  previewDates,
  scheduleProblem,
  taskCode,
} from './taskDisplay';

const base: TaskSchedule = {
  first_on: '2027-01-01',
  due_time: '08:00',
  zone: 'America/Chicago',
  repeat: 'once',
  through: null,
  every: 1,
  remind_minutes: 30,
};

describe('Station calendar and card invariants', () => {
  it('compares elapsed instants on both sides of skipped and repeated hours', () => {
    // Standard UTC offsets for each supported station. The 2027 transitions
    // occur at 02:00 station time on March 14 and November 7.
    const offsets: Record<string, number> = {
      'America/New_York': 5,
      'America/Chicago': 6,
      'America/Denver': 7,
      'America/Los_Angeles': 8,
      'America/Anchorage': 9,
    };
    for (const [zone, standard] of Object.entries(offsets)) {
      for (const spring of [true, false]) {
        const first_on = spring ? '2027-03-14' : '2027-11-07';
        for (const hour of [0, 1, 2, 3]) {
          for (const minute of ['00', '30', '59']) {
            const due_time = '0' + hour + ':' + minute;
            const schedule = { ...base, first_on, due_time, zone };
            const daylight = spring ? hour >= 3 : hour < 2;
            const deadline =
              Date.parse(first_on + 'T' + due_time + ':00Z') +
              (standard - Number(daylight)) * 3_600_000;
            for (const delta of [-1_800_000, -1, 0, 1, 1_800_000]) {
              const now = new Date(deadline + delta).toISOString();
              expect(earlierToday(schedule, now), [zone, first_on, due_time, now].join(' ')).toBe(
                delta >= 0,
              );
              expect(earlierToday(defaultSchedule(now, zone), now)).toBe(false);
            }
          }
        }
      }
    }
  });

  it('keeps the first day number through short months and century boundaries', () => {
    for (const year of [2000, 2027, 2028, 2099, 2100, 2198]) {
      for (const start of [28, 29, 30, 31]) {
        for (const every of [1, 2, 3, 7, 12, 52]) {
          const first_on = year + '-01-' + start;
          const through = year + 1 + '-12-31';
          const schedule: TaskSchedule = { ...base, first_on, through, repeat: 'monthly', every };
          const expected: string[] = [];
          // Enumerate civil days, independently selecting the anchor or
          // the last shorter day in a month on the selected cadence.
          for (let day = Date.parse(first_on); day <= Date.parse(through); day += 86_400_000) {
            const date = new Date(day);
            const month = (date.getUTCFullYear() - year) * 12 + date.getUTCMonth();
            const last = new Date(day + 86_400_000).getUTCDate() === 1;
            if (
              month % every === 0 &&
              (date.getUTCDate() === start || (last && date.getUTCDate() < start))
            )
              expected.push(date.toISOString().slice(0, 10));
          }
          expect(previewDates(schedule)).toEqual(expected);
          for (const due_on of expected) {
            const key = { task_id: 'T00000F0000000001', due_on };
            expect(parseTaskCode(taskCode(key, false))).toEqual(key);
            expect(parseTaskCode(taskCode(key, true))).toEqual({ task_id: key.task_id });
          }
        }
      }
    }
  });

  it('rejects impossible date and interval combinations before offering a preview', () => {
    const now = '2027-01-01T07:00:00Z';
    for (const repeat of ['once', 'weekdays', 'weekly', 'monthly', 'daily'] as const) {
      for (const every of [0, 1, 1.5, 2, 52, 53]) {
        for (const through of [
          null,
          '2026-12-31',
          '2027-01-01',
          '2027-02-29',
          '2032-01-02',
          '2032-01-03',
        ]) {
          const interval =
            repeat === 'once' || repeat === 'weekdays' ? every === 1 : [1, 2, 52].includes(every);
          const end =
            repeat === 'once'
              ? through === null
              : through === '2027-01-01' || through === '2032-01-02';
          expect(
            scheduleProblem({ ...base, repeat, every, through }, now) === '',
            JSON.stringify({ repeat, every, through }),
          ).toBe(interval && end);
        }
      }
    }
  });
});

describe('Board filter invariants', () => {
  it('reveals each active restriction and removes only that restriction across every filter subset', () => {
    const t = (value: string) => value;
    const fields = {
      station: 'Bay 4',
      worker_sid: 'other',
      from_on: '2027-01-01',
      to_on: '2027-02-01',
    };
    const entries = Object.entries(fields);
    for (let mask = 0; mask < 2 ** entries.length; mask++) {
      const restrictions = entries.filter((_, index) => mask & (1 << index));
      const query: TaskQuery = {
        view: 'work',
        offset: 20,
        prioritize_missed: true,
        search: 'frame',
        ...Object.fromEntries(restrictions),
      };
      const badges = activeTaskFilters(query, 'Jules', t);
      expect(badges.map(({ key }) => key)).toEqual(restrictions.map(([key]) => key));
      for (const { key, text } of badges) {
        expect(text).toContain(key === 'worker_sid' ? 'Jules' : fields[key]);
        const next = updateTaskFilters(query, { [key]: undefined });
        expect(next).toEqual({ ...query, [key]: undefined, offset: 0 });
        expect(activeTaskFilters(next, 'Jules', t)).toEqual(
          badges.filter((entry) => entry.key !== key),
        );
      }
      const mine = updateTaskFilters(query, { mine: true });
      expect(mine.worker_sid).toBeUndefined();
      expect(mine.offset).toBe(0);
      expect(resetTaskFilters(mine)).toEqual({ mine: true, view: 'work' });
      expect(resetTaskFilters(query)).toEqual({ view: 'work' });
      expect(query.offset).toBe(20);
    }
  });

  it('keeps duplicate employee choices distinct under each permutation and when someone leaves', () => {
    const people = [
      { sid: '1', name: 'Pat' },
      { sid: '2', name: 'Pat' },
      { sid: '3', name: 'Jess' },
    ];
    for (const first of people) {
      const others = people.filter((entry) => entry !== first);
      for (const pair of [others, [...others].reverse()]) {
        const labels = employeeLabels([first, ...pair]);
        expect(new Set(labels.values()).size).toBe(3);
        expect(labels.get('3')).toBe('Jess');
        expect(labels.get('1')).toBe('Pat · 1');
        expect(labels.get('2')).toBe('Pat · 2');
        expect(employeeLabels(pair).has(first.sid)).toBe(false);
      }
    }
  });

  it('accepts open or ordered station date filters and repositions a drained final page', () => {
    const dates = [
      undefined,
      '1999-12-31',
      '2000-01-01',
      '2000-02-29',
      '2100-02-29',
      '2199-12-31',
      '2200-01-01',
    ];
    const valid = new Set([undefined, '2000-01-01', '2000-02-29', '2199-12-31']);
    for (const from_on of dates) {
      for (const to_on of dates) {
        const good =
          valid.has(from_on) && valid.has(to_on) && (!from_on || !to_on || from_on <= to_on);
        expect(taskDateProblem({ view: 'work', from_on, to_on }, (key) => key) === '').toBe(good);
      }
    }
    for (let total = 0; total <= 100; total++) {
      const offset = lastTaskOffset(total);
      expect(offset % 20).toBe(0);
      expect(offset).toBeLessThan(Math.max(1, total));
      expect(total - offset).toBeLessThanOrEqual(20);
    }
  });
});
