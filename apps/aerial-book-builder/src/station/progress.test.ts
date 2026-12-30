import { describe, it, expect } from 'vitest';
import type { SkillsItem, StationLesson } from '../service/generated/types.gen';
import { answerFor, guardRefresh, learningPlan, submissionResult, type Evidence } from './progress';

const item: SkillsItem = {
  skill_id: 'A',
  level: 2,
  skill: 'Measure',
  check: 'quiz',
  material: 'Check your work',
  questions: [{ prompt: 'Which length?', choices: ['1', '2'] }],
};
const raw = {
  course: {
    course_id: 'SAFE',
    title: 'Class',
    require_signature: true,
    sections: [
      {
        title: 'Practice',
        items: [item, { ...item, skill_id: 'B', procedure_id: 'FORM', procedure_revision: '1' }],
      },
    ],
  },
  assignment: {
    employee: 'Operator',
    employee_id: 'U',
    code: 'AAAABBBBCCCC',
    version: '12',
    station_pass: true,
    course_id: 'SAFE',
    revision: '2',
    total: 2,
    done: 0,
  },
  results: [
    { skill_id: 'A', remaining: 1, state: 'open' },
    { skill_id: 'B', remaining: 2, state: 'open' },
  ],
  blocked: {},
  today: '2026-12-25',
} as StationLesson;
const keys = { station: 'D'.repeat(32), ticket: 'C'.repeat(32) };
const evidence: Evidence = {
  answers: [0],
  signature: { name: 'Operator', ink: [] },
  confirmed: true,
  read: false,
  note: ' ',
};
const request = () => answerFor(raw, item, evidence, keys);
describe('practice station progress', () => {
  it('picks the earliest available open activity and counts only accepted work', () => {
    const view = learningPlan({ ...raw, blocked: { A: 'Tell a trainer' } });
    expect(view.open.map((i) => i.skill_id)).toEqual(['B']);
    expect(view.done).toBe(0);
    expect(view.total).toBe(2);
  });
  it('uses only the employee, account and revision the service provided', () => {
    const submission = request();
    expect(submission.expected_version).toBe('12');
    expect(submission.code).toBe('AAAABBBBCCCC');
    expect(submission.note).toBeUndefined();
    expect(submission.answers).toEqual([0]);
    expect(() => answerFor({ ...raw, blocked: { A: 'Held' } }, item, evidence, keys)).toThrow();
    expect(() => answerFor({ ...raw, results: [] }, item, evidence, keys)).toThrow();
  });
  it('binds the lesson review to the failed try before another answer can be sent', () => {
    const lesson = {
      ...raw,
      results: [{ ...raw.results[0], attempts: 2, review_required: true }],
    };
    expect(() => answerFor(lesson, item, evidence, keys)).toThrow(/review/i);
    expect(answerFor(lesson, item, { ...evidence, reviewed: true }, keys).reviewed_attempt).toBe(2);
    expect(request().reviewed_attempt).toBeUndefined();
  });
  it('requires every question, signature, photo, acknowledgement and linked step before sending', () => {
    for (const fields of [
      { confirmed: false },
      { answers: [] },
      { answers: [1.2] },
      { answers: [2] },
      { signature: { name: ' ', ink: [] } },
    ]) {
      expect(() => answerFor(raw, item, { ...evidence, ...fields }, keys)).toThrow();
    }
    expect(() =>
      answerFor({ ...raw, course: { ...raw.course, require_photo: true } }, item, evidence, keys),
    ).toThrow();
    expect(() => answerFor(raw, raw.course.sections[0].items[1], evidence, keys)).toThrow();
  });
  it('keeps a personal assignment on refresh without changing it into a station assignment', () => {
    const personal = { ...raw, assignment: { ...raw.assignment, station_pass: undefined } };
    expect(guardRefresh(personal, personal)).toBe(true);
    expect(guardRefresh(personal, raw)).toBe(false);
    expect(guardRefresh(raw, personal)).toBe(false);
    expect(guardRefresh(personal, { ...personal, blocked: { A: 'Access changed' } })).toBe(false);
  });
  it('asks for the requested kind of photo, preserves the work default and drops unrequested evidence', () => {
    const photo = { mime: 'image/png' as const, alt: 'Sample', data: 'AA==' };
    const course = { ...raw.course, require_photo: true, require_signature: false };
    const identity = { ...raw, course: { ...course, trainee_photo: true } };
    expect(() => answerFor(identity, item, evidence, keys)).toThrow(/photo of yourself/);
    expect(() => answerFor({ ...raw, course }, item, evidence, keys)).toThrow(/photo of your work/);
    const withPhoto = { ...evidence, photo };
    expect(answerFor(identity, item, withPhoto, keys)).toMatchObject({ photo });
    expect(answerFor(identity, item, withPhoto, keys)).not.toHaveProperty('signature');
    expect(answerFor(raw, item, withPhoto, keys)).not.toHaveProperty('photo');
  });
  it('abandons work on reassignment, expired revision or loss of access', () => {
    expect(guardRefresh(raw, raw)).toBe(true);
    for (const change of [
      { employee_id: 'V' },
      { code: 'F'.repeat(12) },
      { version: '13' },
      { course_id: 'H' },
      { revision: '4' },
      { cancelled: true },
      { archived: true },
    ]) {
      expect(guardRefresh(raw, { ...raw, assignment: { ...raw.assignment, ...change } })).toBe(
        false,
      );
    }
    expect(guardRefresh(raw, { ...raw, blocked: { A: 'Removed' } })).toBe(false);
  });
  it('does not turn waiting work into passed work or issue a second read for a finished course', () => {
    const last = {
      ...raw,
      results: [raw.results[0], { ...raw.results[1], state: 'done' as const }],
    };
    expect(submissionResult(last, 'A', 'assessed')).toBe('finished');
    expect(submissionResult(last, 'A', 'recorded')).toBe('refresh');
    expect(submissionResult(raw, 'A', 'assessed')).toBe('refresh');
  });
});
