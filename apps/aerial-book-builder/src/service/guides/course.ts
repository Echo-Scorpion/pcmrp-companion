import type { Guide, GuideCourse } from './guide';
import type { GuideRequirement } from './guideAccess';

export type Course = Omit<Guide, 'kind' | 'steps' | 'course' | 'id'> & {
  id: `course-${string}`;
  needs?: readonly GuideRequirement[];
  practice: string;
  check: string;
  chapters: readonly {
    title: string;
    detail: string;
    cues: readonly [string, ...string[]];
  }[];
};

// Keep each written step and its filmed actions together. Editing the cues in
// one chapter automatically moves every later marker and transcript time.
export function prepareCourse<Id extends Course['id']>({
  chapters,
  practice,
  check,
  needs,
  ...lesson
}: Course & { id: Id }) {
  const cues: string[] = [];
  const markers = chapters.map(({ title, cues: lines }) => {
    const cue = cues.length;
    cues.push(...lines);
    return { title, cue };
  });
  const course: GuideCourse = { chapters: markers, practice, check, needs };
  const guide: Guide & { id: Id; course: GuideCourse } = {
    ...lesson,
    course,
    steps: chapters.map(({ title, detail }) => [title, detail]),
  };
  return { guide, cues };
}
