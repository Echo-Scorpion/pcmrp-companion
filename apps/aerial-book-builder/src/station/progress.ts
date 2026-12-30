import type { LeanPhoto, SkillsItem, StationLesson } from '../service/generated/types.gen';
import type { SkillsSignature } from '../service/skillsClient';
import type { Answer, Keys } from './requests';

export type Evidence = {
  answers: number[];
  signature: SkillsSignature;
  photo?: LeanPhoto;
  note: string;
  confirmed: boolean;
  read: boolean;
  reviewed?: boolean;
};
export const blank = (): Evidence => ({
  answers: [],
  signature: { name: '', ink: [] },
  note: '',
  confirmed: false,
  read: false,
});
export function learningPlan(lesson: StationLesson) {
  const items = lesson.course.sections.flatMap((s) => s.items);
  const results = new Map(lesson.results.map((result) => [result.skill_id, result]));
  const open = items.filter((item) => {
    const state = results.get(item.skill_id);
    return (
      state &&
      (state.state ?? 'open') === 'open' &&
      state.remaining > 0 &&
      !lesson.blocked[item.skill_id]
    );
  });
  const done = items.filter((item) => results.get(item.skill_id)?.state === 'done').length;
  return { items, results, open, total: items.length, done };
}

export function guardRefresh(old: StationLesson, fresh: StationLesson) {
  const a = old.assignment,
    b = fresh.assignment;
  return (
    Boolean(b.station_pass) === Boolean(a.station_pass) &&
    !b.cancelled &&
    !b.archived &&
    b.version === a.version &&
    b.code === a.code &&
    b.employee_id === a.employee_id &&
    b.course_id === a.course_id &&
    b.revision === a.revision &&
    JSON.stringify(old.blocked) === JSON.stringify(fresh.blocked)
  );
}

export function answerFor(
  lesson: StationLesson,
  item: SkillsItem,
  values: Evidence,
  keys: Keys,
): Answer {
  const { course, assignment } = lesson;
  const { open, results } = learningPlan(lesson);
  const result = results.get(item.skill_id);
  if (!open.includes(item))
    throw new Error('This activity is no longer open. Ask your trainer for help.');
  if (!values.read && item.procedure_id) throw new Error('Read the linked instruction first.');
  if (result?.review_required && (!values.reviewed || !result.attempts))
    throw new Error('Review the lesson again before retrying.');
  const questions = item.questions ?? [];
  if (
    questions.length !== values.answers.length ||
    questions.some((q, i) => {
      const index = values.answers[i];
      return !Number.isInteger(index) || index < 0 || index >= q.choices.length;
    })
  )
    throw new Error('Choose one answer for every question.');
  if (course.require_signature !== false && !values.signature.name.trim())
    throw new Error('Sign with your own name.');
  if (course.require_photo && !values.photo)
    throw new Error(
      course.trainee_photo
        ? 'Add a photo of yourself or ask your trainer for another option.'
        : 'Add a photo of your work.',
    );
  if (!values.confirmed) throw new Error('Confirm you completed the activity before sending.');
  const name = values.signature.name.trim();
  return {
    ...keys,
    code: assignment.code,
    skill_id: item.skill_id,
    expected_version: assignment.version,
    confirmed: true,
    ...(result?.review_required ? { reviewed_attempt: result.attempts } : {}),
    answers: [...values.answers],
    ...(course.require_signature !== false && name
      ? { signature: { ...values.signature, name } }
      : {}),
    ...(course.require_photo && values.photo ? { photo: values.photo } : {}),
    ...(values.note.trim() ? { note: values.note.trim() } : {}),
  };
}

export function submissionResult(lesson: StationLesson, id: string, outcome: string) {
  const plan = learningPlan(lesson);
  return outcome === 'assessed' &&
    plan.done + 1 === plan.total &&
    plan.open.some((i) => i.skill_id === id)
    ? 'finished'
    : 'refresh';
}
