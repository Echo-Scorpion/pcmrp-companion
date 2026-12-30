import { expect, it } from 'vitest';
import type { SkillsAssignment } from '../skillsClient';
import { assignmentGroups, inFocus } from './grouping';

const sample: SkillsAssignment = {
  code: 'A11111111111',
  employee_id: '001',
  employee: 'Casey',
  station: 'Laser',
  shift: 'Day',
  course_id: 'LOAD',
  title: 'Load the fixture',
  revision: '1',
  assigned_at: '2026-12-18T12:00:00Z',
  updated_at: '2026-12-19T12:00:00Z',
  due_on: null,
  planned_on: null,
  done: 1,
  total: 2,
  waiting: 1,
  locked: 0,
  skill_ids: ['CARD', 'GAUGE'],
  version: '3',
  cancelled: false,
  archived: false,
};
const rows = [
  sample,
  { ...sample, code: 'B22222222222', employee_id: '0010', waiting: 0, locked: 1, done: 0 },
  { ...sample, code: 'C33333333333', course_id: 'HEAT', title: 'Warm up', waiting: 0, done: 2 },
  {
    ...sample,
    code: 'D44444444444',
    employee_id: '002',
    revision: '2',
    assigned_at: '2026-12-23T14:00:00Z',
    title: 'Load the fixture safely',
    waiting: 0,
    done: 2,
  },
];

it('preserves unique IDs despite same names and separates finished, trainer, coaching and unfinished items', () => {
  const person = assignmentGroups(rows, 'person');
  expect(person.map((x) => x.id)).toEqual(['001', '0010', '002']);
  expect(person[0]).toMatchObject({
    assignments: 2,
    completed: 1,
    done: 3,
    total: 4,
    waiting: 1,
    locked: 0,
    open: 0,
  });
  expect(person[1]).toMatchObject({
    assignments: 1,
    done: 0,
    total: 2,
    waiting: 0,
    locked: 1,
    open: 1,
  });
  expect(
    rows.filter((row) => inFocus(row, { by: 'person', id: '001' })).map((a) => a.code),
  ).toEqual([sample.code, 'C33333333333']);
  expect(rows.filter((row) => inFocus(row, { by: 'person', id: 'missing' }))).toEqual([]);
});

it('retains the newest course name and aggregates editions without granting a level for work awaiting a trainer', () => {
  const courses = assignmentGroups([...rows].reverse(), 'course');
  expect(courses.find((c) => c.id === 'LOAD')).toMatchObject({
    name: 'Load the fixture safely',
    assignments: 3,
    completed: 1,
    done: 3,
    total: 6,
    waiting: 1,
    locked: 1,
    open: 1,
  });
  expect(rows.filter((row) => inFocus(row, { by: 'course', id: 'LOAD' }))).toHaveLength(3);
  expect(rows.filter((row) => inFocus(row, { by: 'course' }))).toEqual(rows);
  expect(rows.filter((row) => inFocus(row, { by: 'list' }))).toEqual(rows);
});

it('keeps retired records visible as history, without counting them toward active totals', () => {
  const [item] = assignmentGroups(
    [...rows, { ...sample, archived: true }, { ...sample, cancelled: true, done: 2, waiting: 0 }],
    'person',
  );
  expect(item).toMatchObject({
    history: 2,
    assignments: 2,
    completed: 1,
    done: 3,
    total: 4,
    waiting: 1,
  });
  const [retired] = assignmentGroups([{ ...sample, cancelled: true }], 'course');
  expect(retired).toMatchObject({
    history: 1,
    assignments: 0,
    completed: 0,
    done: 0,
    total: 0,
    waiting: 0,
    locked: 0,
    open: 0,
  });
});

it('includes the final record of the full queue rather than the first displayed block', () => {
  const many = Array.from({ length: 5000 }, (_, i) => ({
    ...sample,
    code: String(i),
    done: i === 4999 ? 2 : 1,
    waiting: i === 4999 ? 0 : 1,
  }));
  expect(assignmentGroups(many, 'person')[0]).toMatchObject({
    assignments: 5000,
    completed: 1,
    done: 5001,
    total: 10000,
    waiting: 4999,
  });
});
