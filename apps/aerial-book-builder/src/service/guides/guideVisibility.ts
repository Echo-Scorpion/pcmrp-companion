import { isSystemPage } from '../workspacePages';
import { sections, type Guide } from './guide';
import type { GuideAccess } from './guideAccess';
import { guides, paths } from './library';

export function visibleGuides(systems: GuideAccess) {
  const granted = new Set<string>([...systems, ...(systems.duties ?? [])]);
  return guides.filter(
    ({ page, course, supervisor }) =>
      (!isSystemPage(page) || systems.includes(page)) &&
      (!supervisor || granted.has('supervise:' + page)) &&
      (!course?.needs || course.needs.every((need) => granted.has(need))),
  );
}

export type GuidePath = { title: string; lessons: Guide[] };

export function visiblePaths(byId: ReadonlyMap<string, Guide>): GuidePath[] {
  return paths.flatMap(({ title, ids }) => {
    const lessons = ids.map((id) => byId.get(id)).filter((guide) => guide !== undefined);
    if (!lessons.length) return [];

    // Mixed task paths can name unavailable systems. The generic course and
    // overview headings are safe even when only one lesson remains.
    if (
      lessons.length < ids.length &&
      lessons.some((guide) => guide.kind !== 'overview' && !guide.course)
    ) {
      title = [...new Set(lessons.map((guide) => sections[guide.page]))].join(' · ');
    }
    return [{ title, lessons }];
  });
}
