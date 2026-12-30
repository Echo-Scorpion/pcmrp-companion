import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import type { SkillsAnalytics, SkillsMatrices } from '../generated/types.gen';
import type { SkillsPlan, SkillsPreview } from '../skillsClient';
import { analyticsRows, analyticsWorkbook } from './analytics';
import { DateChanges } from './IndividualPlans';
import { reviewedPlan } from './reviewedPlan';

const counts: SkillsAnalytics = {
  since: '2026-11-26',
  expires_through: '2027-01-24',
  active_people: 8,
  recent_people: 3,
  assessments: 43,
  recent_assessments: 13,
  course_completions: 5,
  active_targets: 32,
  planned: 9,
  past_plan: 3,
  expired: 11,
  expiring: 4,
};
const data: SkillsMatrices = {
  contract: 'companion-v1',
  context: {
    actor_sid: 'S-1-5-21-1-2-3-1001',
    instance_id: '11111111-1111-4111-8111-111111111111',
  },
  items: [],
  targets: [],
  selected: null,
  choices: [],
  supervisors: [],
  today: '2026-12-25',
  checked_at: '2026-12-25T16:00:00Z',
  next_offset: null,
  analytics: counts,
  people: [{ employee: 'Keep private', employee_id: 'E', station: 'Bay', shift: 'Day' }],
};
it('keeps the account scope, service dates and numeric activity totals in a private aggregate export', () => {
  const book = analyticsWorkbook(data);
  expect(book.sheets[0].rows.some((row) => row.includes(43))).toBe(true);
  for (const date of ['2026-11-26', '2026-12-25', '2027-01-24'])
    expect(JSON.stringify(book)).toContain(date);
  expect(JSON.stringify(book)).not.toContain('Keep private');
});
it('rejects incomplete analytics, inconsistent scopes and impossible counts', () => {
  for (const analytics of [
    null,
    { ...counts, planned: 33 },
    { ...counts, past_plan: 13 },
    { ...counts, recent_assessments: 44 },
    { ...counts, since: '2026-12-24' },
    { ...counts, expiring: -1 },
  ]) {
    expect(() => analyticsRows({ ...data, analytics })).toThrow();
  }
  expect(() => analyticsRows({ ...data, next_offset: 12 })).toThrow();
});

const plan: SkillsPlan = {
  course_id: 'C',
  revision: '1',
  employees: ['E'],
  due_on: '2026-12-30',
  planned_on: '2026-12-27',
  targets_only: false,
};
const preview: SkillsPreview = {
  today: '2026-12-25',
  preview: 'a'.repeat(64),
  problems: [],
  targets: [
    {
      target: {
        employee_id: 'E',
        employee: 'Eli',
        skill_id: 'LIFT',
        skill: 'Lift',
        station: 'Bay',
        shift: 'Day',
        level: 3,
      },
      version: '8',
      previous_due_on: null,
      previous_level: 2,
      achieved_level: null,
      expires_on: null,
      previous_planned_on: '2026-12-26',
    },
  ],
};
it('authorizes only this exact preview after explaining whose date changes', () => {
  const refreshed = { ...preview };
  expect(reviewedPlan(plan, preview)).toBeUndefined();
  expect(reviewedPlan(plan, preview, refreshed)).toBeUndefined();
  expect(reviewedPlan(plan, preview, preview)).toEqual({
    ...plan,
    preview: preview.preview,
    replace_individual_plans: true,
  });
  expect(plan).not.toHaveProperty('replace_individual_plans');
  const html = renderToStaticMarkup(
    createElement(DateChanges, { preview, plan, approve: () => {} }),
  );
  for (const text of ['Eli', 'LIFT', '2026-12-26', '2026-12-27']) expect(html).toContain(text);
});
it('preserves the old request for unaffected people and makes removal explicit', () => {
  const unaffected = {
    ...preview,
    targets: preview.targets.map((t) => ({ ...t, previous_planned_on: null })),
  };
  expect(reviewedPlan(plan, unaffected)).toEqual({ ...plan, preview: preview.preview });
  expect(
    renderToStaticMarkup(
      createElement(DateChanges, { preview: unaffected, plan, approve: () => {} }),
    ),
  ).toEqual('');
  const html = renderToStaticMarkup(
    createElement(DateChanges, { preview, plan: { ...plan, planned_on: null }, approve: () => {} }),
  );
  expect(html).toContain('No session date');
});
