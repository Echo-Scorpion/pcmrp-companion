import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import type { SopAccessReport } from '../generated/types.gen';
import { AccessReview } from './Review';
import { GroupEditor } from './GroupEditor';
import { addEligibleReaders, policyKey, reviewReady, ruleError } from './rules';

const readers = [
  { sid: 'one', name: 'Lee' },
  { sid: 'dual', name: 'Ash' },
];
const cardReaders = [
  { sid: 'two', name: 'Lee' },
  { sid: 'dual', name: 'Ash' },
];
const base = { name: 'Fabrication', tags: ['Weld'], members: ['one', 'dual'] };
const shared = { ...base, kanban: true, kanban_members: ['two'] };

it('shows protected and released IDs with the local override, and keeps a disabled area locked', () => {
  const report: SopAccessReport = {
    context: { instance_id: 'sample', actor_sid: 'sample' },
    contract: 'companion-v1',
    people: readers,
    kanban_people: cardReaders,
    tags: ['Weld'],
    kanban_tags: ['Receiving'],
    folders: [],
    reviewers: [],
    changed_at: null,
    changed_by: null,
    reason: null,
    revision: '3',
    policy: { groups: [shared] },
    preview: {
      digest: 'd'.repeat(64),
      linked: 0,
      examples: [],
      restricted: 0,
      unmatched: [],
      outstanding: 0,
      kanban_examples: ['BIN-A'],
      kanban_cards: 1,
      kanban_open: 1,
      kanban_removed: 1,
      kanban_removed_examples: ['BIN-B'],
      kanban_changed: true,
      kanban_private_tags: ['Locked crib'],
      kanban_supervisor_only: 1,
    },
  };
  const html = renderToStaticMarkup(
    createElement(AccessReview, {
      review: report,
      policy: { groups: [base] },
      reason: '',
      change: vi.fn(),
    }),
  );
  expect(html).toContain('BIN-A');
  expect(html).toContain('BIN-B');
  expect(html).toContain('Locked crib');
  expect(html).toContain('remain supervisor-only');
  const locked = renderToStaticMarkup(
    createElement(GroupEditor, {
      data: { ...report, kanban_people: undefined },
      group: shared,
      update: vi.fn(),
      remove: vi.fn(),
    }),
  );
  expect(locked).toContain('Enable Kanban');
  expect(locked).not.toContain('Add eligible procedure readers');
});

it('starts independent and copies only eligible exact accounts on request, retaining card-only readers', () => {
  expect(addEligibleReaders(shared, cardReaders)).toEqual(['two', 'dual']);
  expect(shared.kanban_members).toEqual(['two']);
  expect(addEligibleReaders({ ...shared, kanban_members: ['dual'] }, cardReaders)).toEqual([
    'dual',
  ]);
  expect(addEligibleReaders(shared, [])).toEqual(['two']);
  expect(ruleError({ groups: [shared] }, readers, cardReaders)).toBe('');
  expect(ruleError({ groups: [shared] }, readers, readers)).toMatch(/Kanban/);
  expect(ruleError({ groups: [{ ...shared, kanban: false }] }, readers, cardReaders)).toMatch(
    /Kanban/,
  );
  expect(
    ruleError({ groups: [{ ...shared, folders: ['Bay'], tags: [] }] }, readers, cardReaders),
  ).toMatch(/tag/);
  expect(ruleError({ groups: [{ ...shared, tags: ['A,B'] }] }, readers, cardReaders)).toMatch(
    /tag/,
  );
});

it('revokes stale previews and requires explicit confirmation for a shared access change', () => {
  const key = policyKey({ groups: [shared] });
  expect(key).not.toEqual(policyKey({ groups: [base] }));
  expect(key).not.toEqual(policyKey({ groups: [{ ...shared, kanban_members: [] }] }));
  expect(policyKey({ groups: [base] })).toBe(
    policyKey({ groups: [{ ...base, kanban: false, kanban_members: [] }] }),
  );
  const preview = {
    digest: 'a'.repeat(64),
    linked: 0,
    restricted: 1,
    examples: [],
    outstanding: 0,
    unmatched: [],
    kanban_changed: true,
  };
  expect(reviewReady('1', '1', preview, 'Shared tags')).toBe(false);
  expect(reviewReady('1', '1', preview, 'Shared tags', true)).toBe(true);
  expect(reviewReady('1', '2', preview, 'Shared tags', true)).toBe(false);
});
