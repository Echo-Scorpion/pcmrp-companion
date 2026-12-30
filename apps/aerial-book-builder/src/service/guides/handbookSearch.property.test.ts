import { expect, it } from 'vitest';
import { systemIds } from '../companySystems';
import type { UserAccessResponse } from '../generated/types.gen';
import { guideAccessFor } from './guideAccess';
import { catalogFor, type Shelf } from './guideCatalog';
import type { GuidePage } from './guide';
import { findGuides, indexGuides, near } from './guideSearch';
import { recording } from './recordings';
import { lookupWords } from './handbookSearch';
import { recoveryTopics } from './recovery';
import { searchShelf } from './searchShelf';

const admin: UserAccessResponse = {
  contract: 'companion-v1',
  context: { instance_id: 'test', actor_sid: 'reader' },
  role: 'Administrator',
  permissions: {
    assign_part_types: true,
    manage_part_types: true,
    manage_users: true,
    submit_suggestions: true,
    purchasing: true,
  },
  systems: { revision: '1', enabled: [...systemIds], supervised: [...systemIds] },
};
const catalog = catalogFor(guideAccessFor(admin), admin);
function search(query: string, shelf: Shelf = 'home', filter: GuidePage | '' = '') {
  return searchShelf(catalog, {
    shelf,
    query,
    filter,
    current: 'inventory',
    goal: '',
    complete: new Set(),
    review: new Set(),
  });
}

it('every visible warning, recovery action and step opens its own fix from global search', () => {
  // A pasted warning used to open a quote lesson instead of explaining access.
  expect(catalog.recoveryIndex.length).toBe(recoveryTopics.length);
  for (const topic of recoveryTopics) {
    const owner = catalog.byId.get(topic.guide)!;
    expect(
      owner.steps.filter(([step]) => step === topic.step),
      topic.key,
    ).toHaveLength(1);
    for (const heading of new Set([topic.issue, topic.step, topic.button])) {
      const query = '  ' + heading.toUpperCase().replaceAll(' ', '  ') + '? ';
      const result = search(query);
      expect(result.first?.recovery?.key, heading).toBe(topic.key);
      expect(result.items[0], heading).toBe(result.first);
      expect(
        result.items.filter((item) => item.id === topic.guide),
        heading,
      ).toHaveLength(1);
      expect(search(heading, 'all', owner.page).first?.recovery?.key, heading).toBe(topic.key);
      const other = owner.page === 'inventory' ? 'basics' : 'inventory';
      expect(search(heading, 'all', other).first?.recovery, heading).toBeUndefined();
    }
  }
}, 25_000);

it('recovery searches keep each reviewed symptom separate from its sibling steps', () => {
  const index = catalog.recoveryIndex;
  const reversed = [...index].reverse();
  for (const { guide } of index) {
    const symptom = guide.recovery!;
    for (const text of [symptom.issue, symptom.button, symptom.step]) {
      for (const ordered of [index, reversed]) {
        const [first] = findGuides(ordered, text, guide.page);
        expect(first.recovery?.key, text).toBe(symptom.key);
        expect(
          first.steps.map(([heading]) => heading),
          text,
        ).toEqual([symptom.step]);
      }
    }
  }
  for (const query of ['ECN lost reply', 'ECN froze', 'ECN release unconfirmed']) {
    const hits = findGuides(index, query).map((item) => item.recovery?.key);
    expect(hits, query).toContain('ecn-uncertain');
    expect(hits, query).not.toContain('ecn-conflict');
  }
});

it('global Enter follows every displayed lesson, example and course chapter after reformatting', () => {
  for (const guide of catalog.reading) {
    const query = guide.title.toLowerCase().replaceAll(' ', '   ') + '?';
    expect(search(query).first?.id, query).toBe(guide.id);
    for (const { title, cue } of guide.course?.chapters ?? []) {
      const result = search(title.toUpperCase(), 'courses');
      expect([result.first?.id, result.first?.matchedCue], title).toEqual([guide.id, cue]);
    }
  }
}, 25_000);

it('an earlier chapter containing the requested title cannot steal its exact video jump', () => {
  // Vary a single earlier title. Captions may be disabled, but the chapter
  // links still correspond to the recording's original zero-based cues.
  for (const guide of catalog.courses) {
    const course = guide.course!;
    const first = course.chapters[0];
    const clip = recording(guide.id)!;
    for (const target of course.chapters.slice(1)) {
      const changed = {
        ...guide,
        course: {
          ...course,
          chapters: [
            { ...first, title: 'Before you ' + target.title },
            ...course.chapters.slice(1),
          ],
        },
      };
      for (const captions of [false, true]) {
        const index = indexGuides([changed], { captions });
        const [hit] = findGuides(index, target.title);
        expect(hit?.matchedCue, target.title).toBe(target.cue);
        expect(hit?.matchedChapter?.start, target.title).toBe(clip.chapters[target.cue].start);
      }
    }
  }
}, 15_000);

it('unanswered punctuation and filler never turn Enter into a random guide', () => {
  for (const shelf of ['home', 'all', 'manual', 'courses', 'recovery', 'glossary'] as const) {
    for (const query of ['?', '---', ' / ? ', '…', '💬']) {
      const result = search(query, shelf);
      expect(result.empty, shelf + query).toBe(true);
      expect(result.first, shelf + query).toBeUndefined();
    }
    expect(search('  ', shelf).empty, shelf).toBe(false);
  }
  for (const question of ['what is a', 'how do I', 'Can I?', 'please']) {
    expect(search(question).first, question).toBeUndefined();
  }
  expect(search('').first).toBeUndefined();
});

it('shop abbreviations survive generated punctuation and spacing without changing their definition', () => {
  const names = {
    BOM: 'BOM',
    PO: 'PO',
    SO: 'Sales order',
    WO: 'Work Order',
    RFQ: 'RFQ',
    UOM: 'Stock unit',
    MRP: 'MRP',
    WIP: 'WIP',
    SOP: 'SOP',
    ECN: 'ECN',
    EA: 'Stock unit',
    FT: 'Stock unit',
  };
  for (const [code, expected] of Object.entries(names)) {
    for (const separator of [' ', '  ', '.', '/', '-', ' . ']) {
      for (const spelling of [code, code.toLowerCase()]) {
        const token = [...spelling].join(separator);
        for (const query of [token, 'What does ' + token + ' mean?', 'Define ' + token + '.']) {
          const match = lookupWords(catalog.words, query, '');
          expect(match.answer?.name, query).toBe(expected);
          expect(match.matches[0]?.name, query).toBe(expected);
        }
      }
    }
  }
  for (const nonsense of ['P Q', 'B O N', 'S P', 'BOM 37', 'PO 10']) {
    expect(lookupWords(catalog.words, 'Define ' + nonsense, '').answer, nonsense).toBeUndefined();
  }
});

it('serial-free design searches remain distinct from requests for a particular serial', () => {
  for (const subject of ['BOM', 'B.O.M.', 'B O M', 'bill of materials', 'copy']) {
    for (const phrase of [
      'no serial',
      'no-serial',
      'without  a  serial',
      'not linked to a serial number',
    ]) {
      const query = subject + ' ' + phrase;
      expect(search(query).first?.id, query).toBe('duplicate-bom');
    }
  }
  for (const gap of [' ', '  ', '   ']) {
    for (const [query, expected] of [
      ['Which drawing goes with this serial number?', 'drawings'],
      ['I want to replace the Spanish decals for just one serial', 'copy-branch'],
    ] as const) {
      expect(search(query.replaceAll(' ', gap)).first?.id, query).toBe(expected);
    }
  }
});

it('the spelling tolerance matches the complete one-edit neighborhood of bounded words', () => {
  // Enumerate edits forwards instead of reusing the production mismatch algorithm.
  const alphabet = ['a', 'b'];
  let level = [''];
  const words = [...level];
  for (let length = 1; length <= 6; length++) {
    level = level.flatMap((prefix) => alphabet.map((letter) => prefix + letter));
    words.push(...level);
  }
  for (const word of words) {
    const edits = new Set([word]);
    for (let i = 0; i <= word.length; i++) {
      const before = word.slice(0, i);
      const after = word.slice(i + 1);
      edits.add(before + after);
      for (const letter of alphabet) {
        edits.add(before + letter + after);
        edits.add(before + letter + word.slice(i));
      }
      if (i + 1 < word.length) edits.add(before + word[i + 1] + word[i] + word.slice(i + 2));
    }
    const expected = words.filter((b) => word.length >= 4 && b.length >= 4 && edits.has(b));
    expect(
      words.filter((other) => near(word, other)),
      word,
    ).toEqual(expected);
  }
});
