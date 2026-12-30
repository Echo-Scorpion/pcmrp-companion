import { expect, it } from 'vitest';
import { guideAccessFor } from './guideAccess';
import { findGuides, indexGuides } from './guideSearch';
import { visibleGuides } from './guideVisibility';

it('lets a Skills supervisor jump to coaching and renewal with only Skills enabled', () => {
  const access = guideAccessFor({
    contract: 'companion-v1',
    context: { actor_sid: 'coach', instance_id: 'practice' },
    role: 'Operator',
    permissions: {
      assign_part_types: false,
      manage_part_types: false,
      manage_users: false,
      submit_suggestions: false,
    },
    systems: { revision: '1', enabled: ['skills'], supervised: ['skills'] },
  });
  const index = indexGuides(visibleGuides(access));
  const coaching = findGuides(index, 'Allow one more try')[0];
  const renewal = findGuides(index, 'Schedule a renewal')[0];
  expect(coaching?.id).toBe('course-training');
  expect(coaching?.matchedChapter?.start).toBeGreaterThan(0);
  expect(renewal?.id).toBe('course-training');
  expect(renewal?.matchedChapter?.start).toBeGreaterThan(coaching.matchedChapter!.start);
});
