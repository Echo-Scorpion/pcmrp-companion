import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import type { SopApprovalPlan, SopAccessReport } from '../generated/types.gen';
import { decideReview } from '../procedureLibrary/batchApproval';
import { approvalError, routingProblem } from './approval';
import { policyKey, reviewReady } from './rules';
import { ApprovalRules } from './ApprovalRules';
import { RouteHint } from './RouteHint';
import { AccessReview } from './Review';

const people = ['Cal', 'Ann', 'Eli'].map((name) => ({ name, sid: name }));
const rule = {
  mode: 'any' as const,
  name: 'Inspection',
  tags: ['Quality'],
  required: ['Cal', 'Ann'],
};
const plan: SopApprovalPlan = {
  independent: true,
  required: [],
  unavailable: [],
  rules: [rule.name],
  pools: [{ name: rule.name, members: rule.required }],
  candidates: rule.required,
  pool_preview: '1'.repeat(64),
};
const preview = {
  approval_changed: true,
  digest: '1'.repeat(64),
  restricted: 0,
  examples: [],
  linked: 0,
  outstanding: 0,
  unmatched: [],
};

it('detects changing or removing the new rules and requires an informed acknowledgement', () => {
  expect(policyKey({ routes: [rule] })).not.toBe(policyKey({ routes: [{ ...rule, mode: 'all' }] }));
  expect(policyKey({ hold_unassigned: true })).not.toBe(policyKey({}));
  expect(policyKey({ require_tags: true })).not.toBe(policyKey({}));
  expect(reviewReady('1', '1', preview, 'Keep the evening shift covered')).toBe(false);
  expect(reviewReady('1', '1', preview, 'Keep the evening shift covered', false, true)).toBe(true);
  expect(
    reviewReady(
      '1',
      '1',
      { ...preview, kanban_changed: true },
      'Keep the evening shift covered',
      false,
      true,
    ),
  ).toBe(false);
});

it('accepts alternate groups only with two to eight different eligible supervisors', () => {
  expect(approvalError([{ ...rule, required: people.map((p) => p.sid) }], people)).toBe('');
  expect(approvalError([{ ...rule, required: ['Cal'] }], people)).toMatch(/two/i);
  expect(approvalError([{ ...rule, required: ['Cal', 'Cal'] }], people)).toMatch(/once/i);
  expect(
    approvalError([{ ...rule, required: Array.from({ length: 9 }, (_, i) => String(i)) }], people),
  ).toMatch(/eight/i);
  expect(approvalError([rule], people.slice(0, 1))).toMatch(/unavailable/i);
});

it('keeps drafts on hold, enforces a required tag and accepts only a checked group or specific matching reviewers', () => {
  expect(routingProblem({ ...plan, missing_tag: true }, [], 'Writer')).toMatch(/tag/i);
  expect(routingProblem({ ...plan, pools: [], hold_unassigned: true }, [], 'Writer')).toBe('');
  expect(
    routingProblem({ ...plan, pools: [], hold_unassigned: true }, [], 'Writer', ['Eli']),
  ).toMatch(/hold/i);
  expect(routingProblem(plan, [], 'Writer')).toBe('');
  expect(routingProblem({ ...plan, pool_preview: null }, [], 'Writer')).toMatch(/reviewer/i);
  expect(routingProblem({ ...plan, candidates: [] }, [], 'Writer')).toMatch(/reviewer/i);
  expect(routingProblem(plan, ['Cal'], 'Writer')).toBe('');
  expect(routingProblem(plan, ['Eli'], 'Writer')).toContain('Inspection');
  expect(
    routingProblem({ ...plan, candidates: ['Ann'] }, ['Cal', 'Ann'], 'Writer', ['Cal']),
  ).toMatch(/cannot/i);
  expect(routingProblem({ ...plan, candidates: ['Ann'] }, ['Cal', 'Ann'], 'Writer', ['Ann'])).toBe(
    '',
  );
});

it('a library move never converts alternate names to fixed signers or bypasses an unassigned hold', () => {
  const first = decideReview({ people, route: plan }, 'Writer', people.slice(0, 2), 1, true);
  expect(first).toMatchObject({
    ready: true,
    pool_preview: plan.pool_preview,
    approvers: [],
    signoffs: 1,
  });
  expect(first.route).toContain('Ann');
  expect(decideReview({ people }, 'Writer', people.slice(0, 2), 1, true).ready).toBe(false);
  expect(
    decideReview(
      { people, route: { ...plan, pools: [], rules: [], hold_unassigned: true } },
      'Writer',
      [],
      1,
    ).ready,
  ).toBe(false);
  expect(
    decideReview({ people, route: { ...plan, missing_tag: true } }, 'Writer', [], 1).message,
  ).toMatch(/tag/i);
  const revision = decideReview(
    { people, route: { ...plan, pool_preview: 'c'.repeat(64) } },
    'Writer',
    [],
    1,
  );
  expect(first.ready && revision.ready && first.reviewerKey !== revision.reviewerKey).toBe(true);
});

it('distinguishes the selected group from a missing prior group and an unassigned hold', () => {
  const view = {
    plan,
    problem: '',
    poolPreview: plan.pool_preview,
    waiting: false,
    error: undefined,
    reload: vi.fn(),
    names: new Map(people.map(({ sid, name }) => [sid, name])),
    restrictedTags: undefined,
  };
  const props = { assigned: [], count: 1, accept: vi.fn() };
  const read = renderToStaticMarkup(createElement(RouteHint, { ...props, view }));
  expect(read).toContain('One signature is needed.');
  expect(read).toContain('draft for review to Cal, Ann');
  expect(read).not.toContain('Eli');
  const missing = renderToStaticMarkup(
    createElement(RouteHint, {
      ...props,
      view: {
        ...view,
        plan: undefined,
        poolPreview: undefined,
        problem: 'Choose another reviewer.',
      },
    }),
  );
  expect(missing).toContain('Choose another reviewer.');
  const held = renderToStaticMarkup(
    createElement(RouteHint, {
      ...props,
      view: {
        ...view,
        plan: { ...plan, rules: [], hold_unassigned: true, pools: [] },
        poolPreview: undefined,
      },
    }),
  );
  expect(held).toContain('puts this draft on hold');
  expect(held).not.toContain('draft for review to');
});

it('shows the policy impact beside the existing settings before applying the changes', () => {
  const policy = { routes: [rule], require_tags: true, hold_unassigned: true };
  const data: SopAccessReport = {
    context: { instance_id: 'demo', actor_sid: 'lead' },
    contract: 'companion-v1',
    policy: {},
    preview,
    people: [],
    reviewers: people,
    tags: ['Quality'],
    folders: [],
    changed_at: null,
    changed_by: null,
    reason: null,
    revision: '1',
  };
  const edit = renderToStaticMarkup(
    createElement(ApprovalRules, { data, policy, changePolicy: vi.fn() }),
  );
  expect(edit).toContain('Alternate reviewers');
  expect(edit).toContain('Require at least one tag');
  expect(edit).toContain('Hold drafts without named reviewers');
  const summary = renderToStaticMarkup(
    createElement(AccessReview, { review: data, policy, reason: '', change: vi.fn() }),
  );
  expect(summary).toContain('Tags optional.');
  expect(summary).toContain('At least one tag required.');
  expect(summary).toContain('Any one · Cal, Ann');
  expect(summary).toContain('Unassigned drafts are held');
});
