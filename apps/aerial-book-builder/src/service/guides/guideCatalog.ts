import type { SystemId } from '../companySystems';
import type { UserAccessResponse } from '../generated/types.gen';
import { isSystemPage } from '../workspacePages';
import { courseFor } from './courseReader';
import { glossaryFor } from './glossary';
import { indexGuides, type GuideMatch } from './guideSearch';
import { sections, type GuidePage } from './guide';
import { visibleGuides, visiblePaths } from './guideVisibility';
import { goals, handbookFor, type Goal } from './handbook';
import { guides as allGuides } from './library';
import { recoveryTopics } from './recovery';

const lessons = indexGuides(allGuides);
// Index just the reported symptom and its reviewed action. A different step in
// the same lesson may concern an entirely different problem.
const recoveries = indexGuides(
  recoveryTopics.map((recovery): GuideMatch => {
    const guide = allGuides.find((item) => item.id === recovery.guide)!;
    return {
      id: guide.id,
      page: guide.page,
      title: recovery.issue,
      summary: recovery.step,
      terms: recovery.button,
      steps: guide.steps.filter(([title]) => title === recovery.step),
      outcome: '',
      recovery,
    };
  }),
  { captions: false },
);

// GuideDialog remounts this reader whenever the identity, mode or grants change.
export function catalogFor(systems: readonly SystemId[], access: UserAccessResponse | null) {
  const guides = visibleGuides(systems);
  const byId = new Map(guides.map((guide) => [guide.id, guide]));
  const paths = visiblePaths(byId);
  const manual = handbookFor(byId, access).filter(
    ({ page, chapter }) =>
      !chapter.supervisor || (isSystemPage(page) && access?.systems?.supervised.includes(page)),
  );
  const chapters = new Map(manual.map((item) => [item.id, item]));
  for (const item of manual) byId.set(item.id, item);
  const pages = (Object.keys(sections) as GuidePage[]).filter((page) =>
    guides.some((guide) => guide.page === page),
  );
  const jobs = (Object.keys(goals) as Goal[]).filter((job) =>
    manual.some(({ chapter }) => chapter.goal === job),
  );
  return {
    guides,
    pages,
    jobs,
    byId,
    paths,
    manual,
    chapters,
    words: glossaryFor(manual),
    courses: guides.filter(courseFor),
    index: lessons.filter(({ guide }) => byId.has(guide.id)),
    manualIndex: indexGuides(manual, { captions: false }),
    recoveryIndex: recoveries.filter(({ guide }) => byId.has(guide.id)),
    reading: [...guides, ...manual],
  };
}

export type GuideCatalog = ReturnType<typeof catalogFor>;
export type Shelf =
  | 'home'
  | 'manual'
  | 'glossary'
  | 'courses'
  | 'all'
  | 'overviews'
  | 'videos'
  | 'recovery'
  | 'review'
  | 'complete';
