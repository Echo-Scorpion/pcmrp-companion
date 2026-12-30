import type { GuidePage } from './guide';
import { courseFor, type CourseGuide } from './courseReader';
import { near } from './guideSearch';
import type { GlossaryWord } from './glossary';
import { searchKey as clean } from './searchText';

export function glossaryQuery(query: string) {
  const raw = clean(query);
  const key = raw
    .replace(
      /^(?:(?:please )?(?:what (?:does|is|s|are)|whats|define|explain|meaning of|definition of|glossary|what do you mean by|what do) )?(?:an? |the )?/,
      '',
    )
    .replace(/ (?:mean|means|stand for|definition|meaning)(?: in companion)?$/, '')
    .trim();
  return { key, definition: raw !== key };
}

const aliases: Record<string, string[]> = {
  'Stock unit': ['EA', 'FT', 'eaches', 'UOM', 'unit of measure'],
  PO: ['purchase orders'],
  BOM: ['bill of material', 'bills of materials'],
  RFQ: ['request for quote', 'request for quotations'],
  'Part number': ['part no'],
  SOP: ['work instruction'],
  'Sales order': ['customer order'],
  'Work Order': ['work orders'],
};

// A linked example can mention vocabulary that the short lesson never uses.
// Show the reader only words in the lesson, with the right meaning for its page.
export function lessonWords(words: readonly GlossaryWord[], guide: CourseGuide) {
  const course = courseFor(guide);
  const text =
    ' ' +
    clean(
      [
        guide.title,
        guide.summary,
        guide.warning,
        ...guide.steps.flat(),
        guide.outcome,
        guide.tip,
        course?.practice,
        course?.check,
        ...(course?.chapters.map((chapter) => chapter.title) ?? []),
      ].join(' '),
    ) +
    ' ';
  return words.filter(
    ({ name, also, chapters }) =>
      (chapters.some((item) => item.page === guide.page || item.related?.includes(guide.id)) ||
        /^[A-Z]{2,}$/.test(name)) &&
      [name, also, ...(aliases[name] ?? [])].some((term) => text.includes(' ' + clean(term) + ' ')),
  );
}

function matchWord({ name, also, meaning, example }: GlossaryWord, key: string) {
  const names = [name, also, ...(aliases[name] ?? [])].map(clean);
  if (names.includes(key)) return 5;
  // Unknown initials such as "S P" are not part of "requirements planning".
  if (/^[a-z](?: [a-z])+$/.test(key)) return 0;
  if (key.length < 3) return names.some((text) => text.startsWith(key)) ? 2 : 0;
  if (names.some((text) => text.startsWith(key))) return 4;
  if (names.some((text) => text.includes(key) || near(text, key))) return 3;
  const content = clean(name + ' ' + also + ' ' + meaning + ' ' + example);
  return key.split(' ').every((term) => content.includes(term)) ? 1 : 0;
}

export function lookupWords(words: readonly GlossaryWord[], query: string, page: GuidePage | '') {
  const { key, definition } = glossaryQuery(query.slice(0, 160));
  const results = words
    .flatMap((word) => {
      const chapters = page ? word.chapters.filter((guide) => guide.page === page) : word.chapters;
      if (!chapters.length) return [];
      const score = key ? matchWord(word, key) : query.trim() ? 0 : 1;
      return score ? [{ word: { ...word, chapters }, score }] : [];
    })
    .sort((a, b) => b.score - a.score);
  const first = results[0];
  return {
    matches: results.map(({ word }) => word),
    // A request for a definition can lead to the worked example. Keep
    // ordinary task questions and short codes in the quick-answer list.
    answer:
      first && (first.score === 5 || (definition && first.score >= 3)) ? first.word : undefined,
  };
}
