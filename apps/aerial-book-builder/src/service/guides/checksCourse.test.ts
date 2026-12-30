import { expect, it } from 'vitest';
import type { UserAccessResponse } from '../generated/types.gen';
import { guideAccessFor } from './guideAccess';
import { findGuides, indexGuides } from './guideSearch';
import { visibleGuides } from './guideVisibility';

it('finds the missed Kamishibai check with Procedures alone and hides the course after supervisor access ends', () => {
  const person: UserAccessResponse = {
    contract: 'companion-v1',
    context: { actor_sid: 'supervisor', instance_id: 'training' },
    role: 'Operator',
    permissions: {
      assign_part_types: false,
      manage_part_types: false,
      manage_users: false,
      submit_suggestions: false,
    },
    systems: { revision: '1', enabled: ['procedures'], supervised: ['procedures'] },
  };
  const search = () =>
    findGuides(
      indexGuides(visibleGuides(guideAccessFor(person))),
      'missed Kamishibai check',
      'procedures',
    ).map((match) => match.id);
  expect(search()[0]).toBe('course-checks');
  person.systems = { revision: '2', enabled: ['procedures'], supervised: [] };
  expect(search()).not.toContain('course-checks');
  expect(visibleGuides(guideAccessFor(person)).map((guide) => guide.id)).toContain(
    'use-procedures',
  );
});
