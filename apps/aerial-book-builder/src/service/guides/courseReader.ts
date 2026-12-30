import type { Guide } from './guide';
import type { Recording } from './recordings';

// Extended courses share the same catalog, permissions and local caption timeline as short lessons.
export type CourseGuide = Guide & {
  course?: {
    chapters: readonly { title: string; cue: number }[];
    practice: string;
    check: string;
    needs?: readonly string[];
  };
};

export function courseFor(guide: CourseGuide) {
  return guide.id.startsWith('course-') ? guide.course : undefined;
}

export type ChapterLink = { title: string; cue: number; start: number };

export function chapterLinks(guide: CourseGuide, clip: Recording): ChapterLink[] {
  return (courseFor(guide)?.chapters ?? []).flatMap(({ title, cue }) => {
    const target = clip.chapters[cue];
    return target ? [{ title, cue, start: target.start }] : [];
  });
}
