import { expect, it } from 'vitest';
import type { SkillsAssignment, SkillsEdition, SkillsPreview } from './skillsClient';
import { blankCourse, blankItem } from './skillsTools';
import {
  affectedLearners,
  replacementPlan,
  reviewedTargets,
  type Reassignment,
} from './skillsRevisionImpact';

const item = {
  ...blankItem(),
  skill_id: 'CARD',
  skill: 'Guard check',
  level: 2,
  procedure_id: 'INS-10',
  procedure_revision: '3',
};
const edition: SkillsEdition = {
  revision: '2',
  course: { ...blankCourse(), course_id: 'BAY', sections: [{ title: 'Get ready', items: [item] }] },
};
const learner: SkillsAssignment = {
  code: 'A00112345678',
  version: '3',
  employee_id: '004',
  employee: 'Jules',
  course_id: 'BAY',
  title: 'Bay 4',
  revision: '1',
  done: 0,
  total: 1,
  waiting: 1,
  locked: 0,
  station: 'Bay 4',
  shift: 'Day',
  cancelled: false,
  archived: false,
  due_on: null,
  planned_on: null,
  assigned_at: '',
  updated_at: '',
  skill_ids: ['CARD'],
};
const change = {
  skill_id: 'CARD',
  procedure_id: 'INS-10',
  previous_revision: '1',
  required_since: '2',
  current_revision: '3',
};
const impact = { code: learner.code, changes: [change], problems: [] };
const prior = { code: learner.code, employee_id: '004', expected_version: '3' };
const draft: Reassignment = {
  revision: '2',
  previous: [prior],
  note: '  New interlock.  ',
  signature: { name: ' Lee ', ink: [] },
  due: '2026-07-12',
  session: '',
};

it('pairs each affected learner with one authoritative issue and keeps other edition changes distinct', () => {
  const extra = { ...learner, employee_id: '005', code: 'B00112345678', done: 1, waiting: 0 };
  const rows = affectedLearners(
    edition,
    [learner, extra],
    [{ code: extra.code, changes: [], problems: [] }, impact],
  );
  expect(rows?.map(({ assignment }) => assignment.employee_id)).toEqual(['004', '005']);
  expect(rows?.[0].changes).toEqual([change]);
  expect(affectedLearners(edition, [learner], [impact, impact])).toBeNull();
  expect(affectedLearners(edition, [{ ...learner, course_id: 'OTHER' }], [impact])).toBeNull();
  expect(affectedLearners(edition, [{ ...learner, cancelled: true }], [impact])).toBeNull();
  expect(affectedLearners(edition, [learner], undefined)).toBeNull();
  expect(
    affectedLearners(
      edition,
      [learner],
      [{ ...impact, changes: [{ ...change, required_since: '1' }] }],
    ),
  ).toBeNull();
});

it('requires an explicit, still eligible selection, a reason and signature with unchanged assignment versions', () => {
  const rows = affectedLearners(edition, [learner], [impact])!;
  const build = (changes: Partial<Reassignment>) =>
    replacementPlan(edition, rows, { ...draft, ...changes }, '2026-07-01');
  expect(build({})).toEqual({
    course_id: 'BAY',
    revision: '2',
    targets_only: false,
    employees: ['004'],
    due_on: '2026-07-12',
    planned_on: null,
    replacement: { previous: [prior], note: 'New interlock.', signature: { name: 'Lee', ink: [] } },
  });
  for (const invalid of [
    { previous: [] },
    { previous: [prior, prior] },
    { previous: [{ ...prior, expected_version: '2' }] },
    { previous: [{ ...prior, employee_id: '005' }] },
    { revision: '1' },
    { note: ' ' },
    { signature: { name: '', ink: [] } },
    { session: '2026-07-13' },
    { due: '2026-05-30' },
  ])
    expect(build(invalid)).toBeUndefined();
  expect(
    replacementPlan(edition, [{ ...rows[0], problems: ['Archived'] }], draft, '2026-07-01'),
  ).toBeUndefined();
});

it('checks one exact proposed target per employee and skill before showing the signing step', () => {
  const plan = replacementPlan(
    edition,
    affectedLearners(edition, [learner], [impact])!,
    draft,
    '2026-07-01',
  )!;
  const target = { ...learner, ...item, due_on: plan.due_on };
  const result = {
    target,
    previous_level: 1,
    previous_due_on: null,
    expires_on: null,
    achieved_level: 1,
    version: '3',
  };
  const preview: SkillsPreview = {
    problems: [],
    preview: 'a'.repeat(64),
    today: '2026-07-01',
    targets: [result],
  };
  expect(reviewedTargets(edition, plan, preview)).toBe(true);
  expect(reviewedTargets(edition, plan, { ...preview, targets: [] })).toBe(false);
  expect(reviewedTargets(edition, plan, { ...preview, targets: [result, result] })).toBe(false);
  for (const mismatch of [
    { employee_id: '005' },
    { procedure_id: 'INS-11' },
    { level: 1 },
    { due_on: null },
  ]) {
    expect(
      reviewedTargets(edition, plan, {
        ...preview,
        targets: [{ ...result, target: { ...target, ...mismatch } }],
      }),
    ).toBe(false);
  }
});
