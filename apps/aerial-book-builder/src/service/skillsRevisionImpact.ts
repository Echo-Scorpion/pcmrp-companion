import type { SkillsPriorAssignment, SkillsRevisionImpact } from './generated/types.gen';
import type {
  SkillsAssignment,
  SkillsEdition,
  SkillsPlan,
  SkillsPreview,
  SkillsSignature,
} from './skillsClient';

export type AffectedLearner = SkillsRevisionImpact & { assignment: SkillsAssignment };
export type Reassignment = {
  revision: string;
  previous: SkillsPriorAssignment[];
  due: string;
  session: string;
  note: string;
  signature: SkillsSignature;
};

const revision = (value: string) => /^[1-9]\d{0,18}$/.test(value);

export function affectedLearners(
  edition: SkillsEdition,
  assignments: SkillsAssignment[],
  impact?: SkillsRevisionImpact[] | null,
) {
  if (!Array.isArray(impact) || !Array.isArray(assignments) || !revision(edition.revision))
    return null;
  const records = new Map(assignments.map((row) => [row.code, row]));
  if (records.size !== assignments.length) return null;
  const people = new Set<string>();
  const rows: AffectedLearner[] = [];
  for (const value of impact) {
    const a = records.get(value.code);
    if (
      !a ||
      a.cancelled ||
      a.course_id !== edition.course.course_id ||
      !revision(a.revision) ||
      !revision(a.version) ||
      !/^[A-F0-9]{12}$/.test(a.code) ||
      BigInt(a.revision) > BigInt(edition.revision) ||
      people.has(a.employee_id) ||
      !Array.isArray(value.changes) ||
      !Array.isArray(value.problems) ||
      value.changes.some(
        (change) =>
          !a.skill_ids.includes(change.skill_id) ||
          !revision(change.required_since) ||
          !revision(change.previous_revision) ||
          !revision(change.current_revision) ||
          BigInt(change.previous_revision) >= BigInt(change.required_since) ||
          BigInt(change.current_revision) < BigInt(change.required_since),
      )
    )
      return null;
    people.add(a.employee_id);
    rows.push({ ...value, assignment: a });
  }
  return rows.sort(
    (a, b) =>
      Number(!!b.changes.length) - Number(!!a.changes.length) ||
      a.assignment.employee.localeCompare(b.assignment.employee),
  );
}

export function priorFor(row: AffectedLearner): SkillsPriorAssignment {
  const { employee_id, code, version } = row.assignment;
  return { employee_id, code, expected_version: version };
}

export function replacementPlan(
  edition: SkillsEdition,
  rows: AffectedLearner[],
  draft: Reassignment,
  today: string,
): SkillsPlan | undefined {
  const { previous, due, session, note, signature } = draft;
  if (
    draft.revision !== edition.revision ||
    edition.course.archived ||
    !previous.length ||
    previous.length > 100 ||
    new Set(previous.map((p) => p.employee_id)).size !== previous.length ||
    !note.trim() ||
    !signature.name.trim() ||
    (due && due < today) ||
    (session && (session < today || (due && session > due)))
  )
    return;
  for (const prior of previous) {
    const row = rows.find((r) => r.code === prior.code);
    if (
      !row ||
      row.problems.length ||
      row.assignment.archived ||
      row.assignment.cancelled ||
      row.assignment.revision === edition.revision ||
      row.assignment.employee_id !== prior.employee_id ||
      row.assignment.version !== prior.expected_version
    )
      return;
  }
  return {
    course_id: edition.course.course_id,
    revision: draft.revision,
    targets_only: false,
    employees: previous.map((p) => p.employee_id),
    due_on: due || null,
    planned_on: session || null,
    replacement: {
      previous,
      note: note.trim(),
      signature: { ...signature, name: signature.name.trim() },
    },
  };
}

export function reviewedTargets(edition: SkillsEdition, plan: SkillsPlan, preview: SkillsPreview) {
  if (
    !/^[a-f0-9]{64}$/.test(preview.preview) ||
    !Array.isArray(preview.problems) ||
    preview.problems.length ||
    !Array.isArray(preview.targets)
  )
    return false;
  const items = new Map(
    edition.course.sections.flatMap((s) => s.items.map((item) => [item.skill_id, item] as const)),
  );
  const remaining = new Set(
    plan.employees.flatMap((id) => Array.from(items.keys(), (key) => JSON.stringify([id, key]))),
  );
  for (const { target } of preview.targets) {
    const item = items.get(target.skill_id);
    if (
      !item ||
      !remaining.delete(JSON.stringify([target.employee_id, target.skill_id])) ||
      target.skill !== item.skill ||
      target.level !== item.level ||
      target.archived ||
      (target.procedure_id ?? null) !== item.procedure_id ||
      (target.due_on ?? null) !== plan.due_on
    )
      return false;
  }
  return !remaining.size;
}
