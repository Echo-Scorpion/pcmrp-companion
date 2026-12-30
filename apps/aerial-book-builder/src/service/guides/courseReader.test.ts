import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import type { Guide } from './guide';
import { recording, timecode } from './recordings';
import { findGuides, indexGuides } from './guideSearch';
import { GuideProgress } from './progress';
import { chapterLinks, type CourseGuide } from './courseReader';
import { GuideVideo } from './GuideVideo';
import { GuideArticle } from './GuideArticle';
import { catalogFor } from './guideCatalog';

const clip = recording('find-part')!;
const course = {
  id: 'course-search-example',
  page: 'inventory',
  title: 'Find the right bracket',
  summary: 'Read the part number and compare both descriptions.',
  terms: 'part number bracket',
  steps: [
    ['Search by name', 'Enter bracket in Inventory.'],
    ['Check the material', 'Look at the finish on each result.'],
    ['Read the part number', 'Choose the number that matches your drawing.'],
  ],
  outcome: 'Only the matching part is open.',
  course: {
    chapters: [
      { title: 'Choose a finish', cue: 0 },
      { title: 'Compare the two sizes', cue: 3 },
    ],
    practice: 'Which bracket fits the long arm?',
    check: 'Look for the 30 inch arm on row two.',
  },
} satisfies CourseGuide;

afterEach(() => vi.unstubAllGlobals());

it('offers the original timestamps, transcript and resume action before loading media', () => {
  const html = renderToStaticMarkup(
    createElement(GuideVideo, {
      clip,
      guide: course,
      autoStart: false,
      position: 3,
      remember: () => {},
    }),
  );
  expect(html).toContain('aria-label="Course chapters"');
  expect(html).toContain('Compare the two sizes');
  expect(html).toContain('Resume at ' + timecode(clip.chapters[3].start));
  expect(html).toContain('Read video steps');
  expect(html).toContain(clip.chapters[3].text);
  expect(html).not.toContain('<video');
});

it('includes the exercise and answer with the written lesson if a course has no local recording', () => {
  const html = renderToStaticMarkup(
    createElement(GuideArticle, {
      reader: { current: null },
      guide: course,
      catalog: catalogFor([], null),
      watch: false,
      complete: false,
      review: false,
      temporary: true,
      back: () => {},
      dismiss: () => {},
      toggle: () => {},
      open: () => {},
      remember: () => {},
    }),
  );
  expect(html).toContain(course.course.practice);
  expect(html).toContain('<summary>Check your answer</summary>');
  expect(html).toContain(course.course.check);
  expect(html).toContain(course.steps[0][1]);
  expect(html).not.toContain('Watch tutorial');
});

it('maps zero-based course cues to their original times without shifting missing chapters', () => {
  expect(chapterLinks(course, clip)).toEqual([
    { title: 'Choose a finish', cue: 0, start: 0 },
    { title: 'Compare the two sizes', cue: 3, start: clip.chapters[3].start },
  ]);
  expect(chapterLinks({ ...course, id: 'short' }, clip)).toEqual([]);
  expect(
    chapterLinks(
      {
        ...course,
        course: {
          ...course.course,
          chapters: [
            { title: 'Unavailable', cue: 1000 },
            { title: 'Check', cue: 1 },
          ],
        },
      },
      clip,
    ),
  ).toEqual([{ title: 'Check', cue: 1, start: clip.chapters[1].start }]);
});

it('finds a chapter, a practice question, and an exact written heading even without video', () => {
  const index = indexGuides([course], { captions: false });
  expect(findGuides(index, 'Compare the two sizes')[0]?.matchedCue).toBe(3);
  expect(findGuides(index, 'long arm')[0]?.id).toBe(course.id);
  expect(findGuides(index, '30 inch arm')[0]?.id).toBe(course.id);
  expect(findGuides(index, 'Check the material')[0]?.matchedStep).toBe('Check the material');
  expect(findGuides(index, 'bracket')[0]?.matchedCue).toBeUndefined();
  expect(findGuides(indexGuides([]), 'Compare the two sizes')).toEqual([]);
});

function storePlaces() {
  const values = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  });
  return values;
}

it('resumes by cue in the same lesson revision and ignores inaccessible or invalid places', () => {
  const saved = storePlaces();
  const read = (lesson: Guide = course) => new GuideProgress('site/a', 'service', [lesson]);
  const reader = read();
  reader.remember(course.id, 3);
  expect(read().read().last).toBe(course.id);
  expect(read().read().positions.get(course.id)).toBe(3);
  expect(read().read().complete.size).toBe(0);
  expect(new GuideProgress('site/a', 'practice', [course]).read().last).toBeUndefined();
  expect(new GuideProgress('site/b', 'service', [course]).read().last).toBeUndefined();
  const denied = new GuideProgress('site/a', 'service', []);
  expect(denied.read().last).toBeUndefined();
  expect(denied.read().positions.size).toBe(0);
  denied.remember(course.id, 4);
  expect(read().read().positions.get(course.id)).toBe(3);
  const nextRevision = read({
    ...course,
    revision: { number: 2, step: 'Search by name', note: 'New filter' },
  });
  expect(nextRevision.read().positions.size).toBe(0);
  reader.remember(course.id, -1);
  expect(read().read().positions.get(course.id)).toBe(3);
  for (const key of saved.keys()) saved.set(key, 'not JSON');
  expect(read().read().positions.size).toBe(0);
  expect(read().read().last).toBeUndefined();
});

it('keeps each unfinished course separate and clears its place when marked complete', () => {
  storePlaces();
  const second = { ...course, id: 'course-second' };
  const reader = new GuideProgress('site/a', 'service', [course, second]);
  reader.remember(course.id, 2);
  reader.remember(second.id, 4);
  reader.remember(course.id);
  expect(reader.read().positions.get(course.id)).toBe(2);
  reader.mark(course.id, true);
  expect(reader.read().positions.has(course.id)).toBe(false);
  expect(reader.read().positions.get(second.id)).toBe(4);
  expect(reader.read().last).toBeUndefined();
  reader.mark(course.id, false);
  expect(reader.read().positions.has(course.id)).toBe(false);
});

it('can read, seek and mark with storage blocked without remembering on the next visit', () => {
  vi.stubGlobal('localStorage', {
    getItem() {
      throw new Error('blocked');
    },
    setItem() {
      throw new Error('blocked');
    },
  });
  for (const profile of [undefined, 'site/a']) {
    const reader = new GuideProgress(profile, 'service', [course]);
    reader.remember(course.id, 2);
    expect(reader.read()).toMatchObject({ last: course.id, temporary: true });
    expect(reader.read().positions.get(course.id)).toBe(2);
    expect(new GuideProgress(profile, 'service', [course]).read().last).toBeUndefined();
    reader.mark(course.id, true);
    expect(reader.read().last).toBeUndefined();
  }
});
