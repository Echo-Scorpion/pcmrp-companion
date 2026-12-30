import type { SkillCoverage } from './generated/types.gen';
import type { LeanOwner } from './leanClient';
import type { SkillsAssignment, SkillsDetail, SkillsItem, SkillsResult } from './skillsClient';
import { pending } from './skillsTools';
import type { Destination } from './SkillsTraining';

// This is a local navigation hint. Only readLesson may open a signed assignment.
export type LessonRoute = Destination<'lesson'> & { initialSkill?: string };

export function targetLessons(rows: SkillsAssignment[], { target, gaps }: SkillCoverage) {
  if (target.archived || !gaps.length) return [];
  // Summaries include finished items too. More than one pending course can
  // contain this skill, so the earliest deadline alone cannot choose for us.
  return rows
    .filter(
      (row) =>
        pending(row) &&
        row.employee_id === target.employee_id &&
        row.skill_ids.includes(target.skill_id),
    )
    .map((row) => ({
      row,
      route: {
        view: 'lesson',
        code: row.code,
        review: false,
        initialSkill: target.skill_id,
      } satisfies LessonRoute,
    }));
}

type Entry = { item: SkillsItem; result: SkillsResult; unavailable: boolean };

export function lessonPlan(
  detail: Pick<SkillsDetail, 'course' | 'results' | 'assignment' | 'blocked'>,
  access: Pick<LeanOwner, 'procedures' | 'documents'>,
  review: boolean,
  chosen: string,
) {
  const { assignment, course, results, blocked } = detail;
  const bySkill = new Map(results.map((result) => [result.skill_id, result]));
  const sections: { title: string; entries: Entry[] }[] = [];
  // Match by the issued skill ID in teaching order. A partial or ambiguous
  // reply must never display another question under the requested heading.
  for (const section of course.sections) {
    const entries: Entry[] = [];
    for (const item of section.items) {
      const result = bySkill.get(item.skill_id);
      if (!result) return null;
      bySkill.delete(item.skill_id);
      const unavailable =
        !!blocked[item.skill_id] ||
        (!!item.procedure_id && !access.procedures) ||
        (!!item.manual && !access.documents);
      entries.push({ item, result, unavailable });
    }
    sections.push({ title: section.title, entries });
  }
  const entries = sections.flatMap((section) => section.entries);
  if (entries.length !== results.length || entries.length !== assignment.total) return null;
  const actionable = entries.filter(
    ({ result, unavailable }) =>
      !unavailable &&
      (review ? result.state === 'waiting' || result.state === 'locked' : result.state === 'open'),
  );
  const selected = chosen
    ? entries.find(({ item }) => item.skill_id === chosen)
    : (actionable[0] ?? entries.find(({ result }) => result.state !== 'done') ?? entries[0]);
  if (!selected) return null;
  const next =
    !review && pending(assignment) && !actionable.includes(selected) ? actionable[0] : undefined;
  const retryHint =
    !review &&
    pending(assignment) &&
    !selected.unavailable &&
    selected.item.check === 'quiz' &&
    selected.result.state === 'open' &&
    selected.result.attempts > 0 &&
    course.show_failures === false &&
    selected.result.score !== selected.item.questions.length;
  return { selected, next, sections, retryHint };
}

export type LessonPlan = NonNullable<ReturnType<typeof lessonPlan>>;
