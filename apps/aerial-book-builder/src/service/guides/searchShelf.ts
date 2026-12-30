import { courseFor } from './courseReader';
import type { GuidePage } from './guide';
import type { GuideCatalog, Shelf } from './guideCatalog';
import { findGuides, type GuideMatch } from './guideSearch';
import type { Goal } from './handbook';
import { lookupWords } from './handbookSearch';
import { recording } from './recordings';
import { searchKey } from './searchText';

type Filters = {
  shelf: Shelf;
  query: string;
  current: GuidePage;
  filter: GuidePage | '';
  goal: Goal | '';
  complete: Set<string>;
  review: Set<string>;
};

export function searchShelf(
  catalog: GuideCatalog,
  { query, current, filter, shelf, goal, complete, review }: Filters,
) {
  const browsing = !query.trim() && !filter;
  const home = shelf === 'home' && browsing;
  const grouped = home || (shelf === 'all' && browsing);
  const global = (shelf === 'home' || shelf === 'all') && !!query.trim();
  const page = (guide: GuideMatch) => !filter || guide.page === filter;
  const key = global ? searchKey(query.slice(0, 160)) : '';
  const fixes = key
    ? catalog.recoveryIndex.filter(
        ({ guide, recoveryKeys }) => page(guide) && recoveryKeys?.has(key),
      )
    : [];
  const fix = fixes.length === 1 ? fixes[0].guide : undefined;
  const lessons = findGuides(catalog.index, query, current).filter(page);
  const videos = lessons.filter((guide) => recording(guide.id));
  const manuals =
    global || shelf === 'manual' || shelf === 'complete'
      ? findGuides(catalog.manualIndex, query, current)
          .filter(page)
          .filter((item) => !goal || catalog.chapters.get(item.id)?.chapter.goal === goal)
      : [];
  const { matches, answer } =
    global || shelf === 'glossary'
      ? lookupWords(catalog.words, query, filter)
      : { matches: [], answer: undefined };
  function pick(): GuideMatch[] {
    switch (shelf) {
      case 'recovery':
        return findGuides(catalog.recoveryIndex, query, current).filter(page);
      case 'complete':
        return [...lessons, ...manuals].filter((guide) => complete.has(guide.id));
      case 'review':
        return lessons.filter((guide) => review.has(guide.id));
      case 'videos':
        return videos;
      case 'overviews':
        return lessons.filter((guide) => guide.kind === 'overview');
      case 'courses':
        return lessons.filter(courseFor);
      case 'manual':
        return manuals;
      case 'glossary':
        return [];
      default:
        return fix ? [fix, ...lessons.filter((item) => item.id !== fix.id)] : lessons;
    }
  }
  const items = pick();
  const definition = global ? answer : undefined;
  const examples = global ? manuals : [];
  const preferExample =
    examples.length > 0 &&
    (!items.length ||
      searchKey(examples[0].title) === key ||
      (!fix && /\b(?:handbook|example|first day|new here|first shift)\b/.test(key)));
  const first: GuideMatch | undefined = home
    ? undefined
    : (definition?.chapters[0] ??
      (shelf === 'glossary'
        ? matches[0]?.chapters[0]
        : grouped
          ? catalog.guides.find((guide) => guide.page === current)
          : preferExample
            ? examples[0]
            : items[0]));
  const count = shelf === 'glossary' ? matches.length : items.length;
  return {
    home,
    grouped,
    items,
    examples,
    definition,
    preferExample,
    first,
    count,
    matches,
    empty: !count && !definition && !examples.length,
    videoCount: videos.length,
    courseCount: lessons.filter(courseFor).length,
    unfiltered: browsing && !goal,
  };
}
