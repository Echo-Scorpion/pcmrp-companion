import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { SkillGrid } from './SkillGrid';
import type { ProcedureContent, SkillCoverage } from './generated/types.gen';
import type { SkillsAssignment, SkillsReport } from './skillsClient';
import {
  addDays,
  blankCourse,
  blankItem,
  byUrgency,
  courseProblem,
  courseProgress,
  expiring,
  parsePeople,
  stepQuestions,
  taskStatus,
  trainingCode,
} from './skillsTools';
import { overdueTarget, teams } from './skillsTools';
import { skillsWorkbook } from './skillsWorkbook';

const today = '2026-12-24';
const target = {
  employee_id: '00018',
  employee: 'Jules Vale',
  station: 'Bay 4',
  shift: 'Day',
  archived: false,
  skill_id: 'GAUGE',
  skill: 'Measure the gap',
  level: 3,
  due_on: '2026-12-23',
  procedure_id: 'INS-10',
};
const current: SkillCoverage = {
  target,
  version: '3',
  level: 3,
  assessed_on: today,
  assessed_revision: '1',
  expires_on: '2027-01-23',
  current_revision: '1',
  reverify_since: null,
  gaps: [],
};
const late: SkillCoverage = {
  ...current,
  target: { ...target, employee_id: '00019', employee: 'Robin Lake' },
  level: 1,
  expires_on: '2026-12-23',
  gaps: ['expired', 'below_target'],
};
const archived: SkillCoverage = { ...late, target: { ...late.target, archived: true } };
const row: SkillsAssignment = {
  code: '123456ABCDEF',
  version: '3',
  course_id: 'START',
  title: 'First shift',
  revision: '2',
  employee_id: '00018',
  employee: 'Jules Vale',
  station: 'Bay 4',
  shift: 'Day',
  archived: false,
  due_on: '2026-12-23',
  planned_on: null,
  assigned_at: '2026-12-20T09:10:00Z',
  updated_at: today + 'T12:13:00Z',
  done: 1,
  total: 3,
  waiting: 1,
  locked: 1,
  skill_ids: ['CARD', 'GAUGE', 'DRAW'],
  cancelled: false,
};

describe('in-person enrollment and kiosk codes', () => {
  it('preserves extra employee details from the named template without accepting sign-in fields', () => {
    const format = 'Employee ID,Name,Station,Shift,Clock number,Department,Tags\n';
    const person = 'E-12,Sam Hill,Press,Day,0031,Assembly,Relief|Lead';
    expect(parsePeople(format + person, new Set())[0]).toMatchObject({
      account_sid: null,
      details: { clock_number: '0031', department: 'Assembly', tags: ['Relief', 'Lead'] },
    });
    expect(() =>
      parsePeople(format.replace('Department', 'Sign-in') + person, new Set()),
    ).toThrow();
    expect(() => parsePeople(format + person + '| relief', new Set())).toThrow();
    expect(() => parsePeople(format + person + ',EXTRA', new Set())).toThrow();
  });
  it('preserves clock numbers, quoted names and pasted rows without guessing a sign-in', () => {
    const people = parsePeople(
      'Employee ID,Name,Station,Shift\r\n00018,"Vale, Jules",Bay 4,Day\r\n',
      new Set(),
    );
    expect(people).toEqual([
      {
        employee_id: '00018',
        employee: 'Vale, Jules',
        station: 'Bay 4',
        shift: 'Day',
        archived: false,
        account_sid: null,
        expected_version: '0',
      },
    ]);
    expect(parsePeople('e-2\tRobin Lake\tBay 4\tDay', new Set())[0].employee_id).toBe('E-2');
    expect(() => parsePeople('e-2,Robin,Bay 4,Day', new Set(['E-2']))).toThrow(/already exists/);
    expect(() => parsePeople('e-2,Robin,Bay 4,Day\nE-2,Jules,Bay 4,Day', new Set())).toThrow(
      /already exists/,
    );
    expect(() => parsePeople('e-2,Robin,Bay 4,Day,SID', new Set())).toThrow(/four columns/);
    expect(() =>
      parsePeople(Array.from({ length: 101 }, (_, i) => i + ',Robin,A,Day').join('\n'), new Set()),
    ).toThrow(/100 people/);
  });
  it('accepts the scanner prefix or printed code and rejects other shop labels, URLs and partial entries', () => {
    for (const text of [' TR/123456abcdef\r', '123456ABCDEF'])
      expect(trainingCode(text)).toBe(row.code);
    for (const text of [
      'KB/123456ABCDEF',
      'TR/ABC',
      'TR/123456ABCDEF0',
      'https://shop/TR/123456ABCDEF',
      'SOP/INS-10',
      'TR/123456ABCDEX',
    ])
      expect(trainingCode(text)).toBeNull();
  });
});

describe('course checks', () => {
  it('uses concrete defaults and catches invalid nested items before the save', () => {
    const course = blankCourse();
    expect(course).toMatchObject({ minutes: 15, retries: 1, require_signature: true });
    expect(course.levels).toHaveLength(4);
    expect(courseProblem(course)).toMatch(/course ID/);
    const quiz = {
      ...blankItem(),
      skill_id: 'INS',
      skill: 'Inspect',
      material: 'Check the marks.',
      check: 'quiz' as const,
      questions: [{ prompt: 'Which mark?', choices: ['Top', 'Bottom'], correct: 1 }],
    };
    Object.assign(course, {
      course_id: 'BAY-4',
      title: 'Inspect a clip',
      description: 'Measure the gap.',
    });
    course.sections[0].items = [quiz];
    expect(courseProblem(course)).toBe('');
    course.sections.push({ title: 'Recheck', items: [quiz] });
    expect(courseProblem(course)).toMatch(/only once/);
    course.sections.pop();
    quiz.questions[0].choices[1] = ' TOP ';
    expect(courseProblem(course)).toMatch(/different choices/);
    quiz.questions[0].choices[1] = 'Bottom';
    course.sections[0].items[0] = { ...quiz, procedure_id: 'INS-10' };
    expect(courseProblem(course)).toMatch(/approved procedure revision/);
    course.sections[0].items[0] = { ...quiz, renew_days: 0 };
    expect(courseProblem(course)).toMatch(/renewal/);
  });
  it('drafts editable choices using only the approved source and skips ambiguous alternatives', () => {
    const source: ProcedureContent = {
      language: 'en',
      station: 'Bay 4',
      title: 'Gauge check',
      procedure_id: 'INS-10',
      requires_reverification: false,
      revision_note: 'Original',
      steps: [
        { title: 'Locate', instruction: 'Find the marks', expected: 'Marks visible' },
        { title: 'Read', instruction: 'Read the gauge', expected: '13 mm' },
      ],
    };
    const questions = stepQuestions(source);
    expect(questions).toHaveLength(4);
    expect(questions.map((q) => q.choices[q.correct!])).toEqual([
      'Marks visible',
      '13 mm',
      'Locate',
      'Read',
    ]);
    expect(questions[0].correct).not.toBe(questions[1].correct);
    expect(stepQuestions({ ...source, steps: source.steps.slice(0, 1) })).toEqual([]);
  });
});

describe('coverage across refresh, print and Excel', () => {
  it('uses inclusive service days across year boundaries and excludes inactive people', () => {
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(expiring(current, today)).toBe(true);
    expect(expiring({ ...current, expires_on: today }, today)).toBe(true);
    expect(expiring({ ...current, expires_on: '2027-01-24' }, today)).toBe(false);
    expect(expiring(late, today)).toBe(false);
    expect(overdueTarget(late, today)).toBe(true);
    expect(overdueTarget(current, today)).toBe(false);
    expect(overdueTarget(archived, today)).toBe(false);
    expect(teams([current, late, archived], today)).toMatchObject([
      { required: 2, met: 1, expiring: 1, overdue: 1 },
    ]);
    const html = renderToStaticMarkup(
      createElement(SkillGrid, { rows: [current, late], today, open: () => {} }),
    );
    expect(html).toContain('Renew by 2027-01-23');
    expect(html).toContain('Overdue · 2026-12-23');
  });
  it('sorts unfinished courses by due date and counts actual completions only', () => {
    const done = { ...row, done: row.total, locked: 0, waiting: 0 };
    const cancelled = { ...row, cancelled: true };
    const noDate = { ...row, due_on: null };
    expect(taskStatus(row, today)).toBe('Overdue · Trainer check · Needs coaching');
    expect(taskStatus(done, today)).toBe('Complete');
    expect([done, noDate, row].sort(byUrgency)).toEqual([row, noDate, done]);
    expect(courseProgress([row, done, cancelled, { ...row, archived: true }])).toEqual({
      items: 6,
      done: 4,
      assigned: 2,
      complete: 1,
    });
  });
  it('exports typed data for every view with retained decision references and zero scores', () => {
    const report: SkillsReport = {
      today,
      goals: [],
      targets: [current],
      assignments: [row],
      history: [],
      activity: [
        {
          code: row.code,
          version: '2',
          employee_id: row.employee_id,
          skill_id: 'GAUGE',
          score: 0,
          questions: 1,
          action: 'fail',
          recorded_at: row.updated_at,
          recorded_by: 'the-account',
          recorded_by_name: row.employee,
          signed_name: row.employee,
          planned_on: null,
          has_ink: true,
          has_photo: true,
          note: '=keep as text',
          due_on: null,
        },
      ],
    };
    const { sheets } = skillsWorkbook(report, { employee_id: row.employee_id });
    expect(sheets.map((s) => s.name)).toEqual([
      'Selection',
      'Coverage',
      'Targets',
      'Assignments',
      'Course activity',
      'Matrix history',
    ]);
    for (const sheet of sheets)
      for (const data of sheet.rows) {
        expect(data).toHaveLength(sheet.columns.length);
        expect(data).not.toContain(undefined);
      }
    expect(sheets[2].rows[0].slice(0, 8)).toEqual([
      '00018',
      'Jules Vale',
      'Bay 4',
      'Day',
      'GAUGE',
      'Measure the gap',
      3,
      3,
    ]);
    expect(sheets[4].rows[0]).toContain('=keep as text');
    expect(sheets[4].rows[0]).toContain(0);
  });
});

it('counts a shift minimum independently and never counts stale, archived or out-of-area evidence', () => {
  const goal = {
    station: target.station,
    shift: target.shift,
    skill_id: target.skill_id,
    skill: target.skill,
    level: 2,
    minimum: 3,
    revision: '1',
  };
  const progressing: SkillCoverage = {
    ...current,
    level: 2,
    gaps: ['below_target'],
    target: { ...target, employee_id: '00022' },
  };
  const changed: SkillCoverage = {
    ...current,
    gaps: ['reverify'],
    target: { ...target, employee_id: '00023' },
  };
  const other: SkillCoverage = {
    ...current,
    target: { ...target, employee_id: '00024', shift: 'Night' },
  };
  const ordered = teams(
    [
      { ...current, planned_on: today } as SkillCoverage,
      progressing,
      late,
      archived,
      changed,
      other,
    ],
    today,
    [goal],
  );
  expect(ordered).toMatchObject([
    { shift: 'Day', required: 4, met: 1, qualified: 2, shortage: 1, scheduled: 1 },
    { shift: 'Night', required: 1, met: 1, shortage: 0 },
  ]);
  expect(teams([], today, [goal])).toMatchObject([{ shortage: 3, required: 0 }]);
  expect(teams([], today, [{ ...goal, minimum: 0 }])).toEqual([]);
  const report: SkillsReport = {
    today,
    targets: [current, progressing, late],
    goals: [goal],
    assignments: [],
    activity: [],
    history: [],
  };
  expect(skillsWorkbook(report, {}).sheets[1].rows[0].slice(-4)).toEqual([2, 3, 2, 1]);
});
