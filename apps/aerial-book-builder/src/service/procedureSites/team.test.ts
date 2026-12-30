import { describe, it, expect } from 'vitest';
import type { SopSiteTeam } from '../generated/types.gen';
import { teamChanges, teamProblem, sameTeam, matchesReview } from './team';
import { readerLabels, policyKey } from '../procedureAccess/rules';

const team: SopSiteTeam = {
  context: {
    instance_id: '11111111-1111-4111-8111-111111111111',
    actor_sid: 'S-1-5-21-1-2-3-1101',
  },
  contract: 'companion-v1',
  site: 'North',
  revision: '5',
  candidates: [
    { sid: 'reader-1', name: 'Drew' },
    { sid: 'reader-2', name: 'Drew' },
    { sid: 'reader-3', name: 'Lee' },
  ],
  current: { members: ['reader-1', 'reader-3'], tags: ['Bench', 'Finish'] },
  protected: ['reader-3'],
  fixed_readers: 3,
  preview: null,
};
const next = { members: ['reader-2', 'reader-3'], tags: ['Bench', 'New'] };
const reviewed = {
  ...team,
  preview: { added: 1, removed: 1, instructions: 3, outstanding: 1, digest: 'a'.repeat(64) },
};

describe('one delegated site', () => {
  it('shows distinct candidate IDs and each local field change without including fixed members', () => {
    expect(readerLabels(team.candidates).get('reader-1')).toBe('Drew · reader-1');
    expect(teamChanges(team.current, next)).toEqual({
      added: ['reader-2'],
      removed: ['reader-1'],
      addedTags: ['New'],
      removedTags: ['Finish'],
    });
    expect(teamProblem(team, next)).toBe('');
    expect(teamProblem(team, { ...next, members: ['reader-2'] })).toBeTruthy();
    expect(teamProblem(team, { ...next, members: ['reader-3', 'outsider'] })).toBeTruthy();
    expect(teamProblem(team, { ...next, tags: ['Local', 'local '] })).toBeTruthy();
    expect(teamProblem(team, { ...next, tags: ['North,East'] })).toBeTruthy();
    expect(
      teamProblem(team, { ...next, tags: Array.from({ length: 21 }, (_, i) => 'Tag ' + i) }),
    ).toBeTruthy();
  });
  it('matches the scoped signed preview including its exact roster and access impact', () => {
    expect(sameTeam(team, reviewed)).toBe(true);
    expect(matchesReview(team, next, reviewed)).toBe(true);
    expect(matchesReview(team, next, team)).toBe(false);
    expect(matchesReview(team, next, { ...reviewed, revision: '6' })).toBe(false);
    expect(matchesReview(team, next, { ...reviewed, site: 'South' })).toBe(false);
    expect(matchesReview(team, next, { ...reviewed, candidates: team.candidates.slice(1) })).toBe(
      false,
    );
    expect(matchesReview(team, next, { ...reviewed, protected: [] })).toBe(false);
    expect(matchesReview(team, next, { ...reviewed, current: next })).toBe(false);
    expect(
      matchesReview(team, next, { ...reviewed, preview: { ...reviewed.preview, added: 2 } }),
    ).toBe(false);
  });
  it('central review treats manager or nomination changes as meaningful on their own', () => {
    const north = { name: 'North', members: [], supervisors: ['lead'] };
    const prior = policyKey({ sites: [north] });
    expect(policyKey({ sites: [{ ...north, managers: ['lead'] }] })).not.toBe(prior);
    expect(policyKey({ sites: [{ ...north, eligible_readers: ['reader-1'] }] })).not.toBe(prior);
    expect(policyKey({ sites: [{ ...north, eligible_readers: [], managers: [] }] })).toBe(prior);
  });
});
