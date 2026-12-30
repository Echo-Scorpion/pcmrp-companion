import { expect, it } from 'vitest';
import {
  ruleError,
  policyKey,
  reviewReady,
  labelsFor,
  emptyGroup,
  readerLabels,
  permittedCopies,
} from './rules';

it('revokes a preview on the last print check without disabling legacy approved copies', () => {
  expect(() => permittedCopies(false)).toThrow(/on-screen/);
  expect(() => permittedCopies(true)).not.toThrow();
  expect(() => permittedCopies()).not.toThrow();
});

const people = [
  { sid: 'one', name: 'John D.' },
  { sid: 'two', name: 'John D.' },
  { sid: 'three', name: null },
];
const machine = {
  name: 'Cell one',
  folders: ['Machining / Lathe'],
  tags: ['A-10'],
  members: ['one', 'two'],
};
const policy = { reader_print: true, groups: [machine] };

it('starts open, distinguishes an intentional restriction with no readers and keeps exact identities', () => {
  expect(policyKey({})).toBe(policyKey({ reader_print: true, groups: [] }));
  expect(ruleError({ groups: [emptyGroup()] }, people)).toMatch(/name/i);
  expect(ruleError({ groups: [{ ...emptyGroup(), name: 'Tool crib' }] }, people)).toMatch(
    /folder|tag/i,
  );
  expect(ruleError({ groups: [{ ...machine, members: [] }] }, people)).toBe('');
  expect(ruleError(policy, people.slice(1))).toMatch(/unavailable/i);
  expect(readerLabels(people)).toEqual(
    new Map([
      ['one', 'John D. · one'],
      ['two', 'John D. · two'],
      ['three', 'three'],
    ]),
  );
});
it('catches empty path segments, repeated rules and duplicate labels without changing the stored key', () => {
  expect(ruleError({ groups: [machine, { ...machine, name: ' cell ONE ' }] }, people)).toMatch(
    /different name/i,
  );
  expect(ruleError({ groups: [{ ...machine, folders: ['/ /'] }] }, people)).toMatch(/folder/i);
  expect(
    ruleError(
      { groups: [{ ...machine, folders: [...machine.folders, 'machining//lathe'] }] },
      people,
    ),
  ).toMatch(/twice/i);
  expect(labelsFor(['Cell A', 'Lathe'], ['cell a', 'Cabinet'])).toEqual([
    'cell a',
    'Lathe',
    'Cabinet',
  ]);
  expect(labelsFor(['Bench', 'Stores', 'Weld'], ['Weld'])).toEqual(['Bench', 'Stores', 'Weld']);
  expect(labelsFor(['Stock/Stores'], ['Stock / Stores'], true)).toEqual(['Stock / Stores']);
  expect(policyKey(policy)).toBe(policyKey({ groups: [{ ...machine, members: ['two', 'one'] }] }));
  expect(policyKey(policy)).not.toBe(policyKey({ ...policy, reader_print: false }));
});
it('requires a fresh signed preview at the saved revision and a reason before saving', () => {
  const preview = {
    digest: 'b'.repeat(64),
    restricted: 2,
    linked: 1,
    examples: ['ADAPT'],
    outstanding: 1,
    unmatched: [],
  };
  expect(reviewReady('3', '3', preview, 'Use digital copies')).toBe(true);
  const linked = { ...preview, link_pause_changed: true };
  expect(policyKey({ pause_changed_links: false })).toBe(policyKey({}));
  expect(policyKey({ pause_changed_links: true })).not.toBe(policyKey({}));
  expect(reviewReady('3', '3', linked, 'Pause', true, true, true)).toBe(false);
  expect(reviewReady('3', '3', linked, 'Pause', false, false, false, true)).toBe(true);
  expect(reviewReady('3', '2', preview, 'Use digital copies')).toBe(false);
  expect(reviewReady('3', '3', preview, '  ')).toBe(false);
  expect(reviewReady('3', '3', { ...preview, digest: 'ABC' }, 'hold')).toBe(false);
  expect(reviewReady('3', '3', null, 'hold')).toBe(false);
});
