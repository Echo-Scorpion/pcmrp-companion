import type {
  ProcedureSummary,
  SkillsMatrices,
  SkillsMatrixRequirement,
  SkillCoverage,
  SkillTarget,
} from '../generated/types.gen';

type Summary = Pick<
  ProcedureSummary,
  'title' | 'procedure_id' | 'revision' | 'status' | 'tags' | 'station'
>;
type Choice = SkillsMatrices['choices'][number];
type Candidate = { row: Summary; requirement?: SkillsMatrixRequirement; selected: boolean };

export function approvedChoices(
  rows: Summary[],
  choices: Choice[],
  selected: SkillsMatrixRequirement[],
): Candidate[] {
  const byId = new Map(choices.map((item) => [item.skill_id, item]));
  const aliases = new Map<string, Choice[]>();
  for (const item of choices) {
    if (item.procedure_id)
      aliases.set(item.procedure_id, [...(aliases.get(item.procedure_id) ?? []), item]);
  }
  return rows
    .filter((row) => row.status === 'approved')
    .map((row) => {
      const id = row.procedure_id;
      const matches = aliases.get(id) ?? [];
      const match = matches.length === 1 ? matches[0] : undefined;
      const linked =
        match ||
        (!matches.length && !byId.has(id) ? { skill_id: id, skill: row.title } : undefined);
      const existing = selected.some(
        (item) => item.procedure_id === id || item.skill_id === linked?.skill_id,
      );
      const requirement =
        linked && !existing
          ? { skill_id: linked.skill_id, skill: linked.skill, procedure_id: id, level: 3 }
          : undefined;
      return { row, requirement, selected: existing };
    });
}

export function filterChoices(rows: Candidate[], tag: string, text: string) {
  const query = text.trim().toLowerCase();
  return rows.filter(
    ({ row }) =>
      (!tag || row.tags?.some((label) => label.toLowerCase() === tag.toLowerCase())) &&
      [row.title, row.procedure_id, row.station, ...(row.tags ?? [])]
        .join(' ')
        .toLowerCase()
        .includes(query),
  );
}

export function selectedRequirements(rows: Candidate[], keys: string[]) {
  const selected = new Set(keys);
  return rows.flatMap(({ row, requirement }) =>
    requirement && selected.has(row.procedure_id) ? [requirement] : [],
  );
}

type Subject = {
  target: Pick<SkillTarget, 'procedure_id' | 'archived'>;
  current_revision: SkillCoverage['current_revision'];
};
export function commonProcedure(rows: Subject[]) {
  const id = rows[0]?.target.procedure_id;
  return id &&
    rows.every(
      ({ target, current_revision }) =>
        !target.archived &&
        target.procedure_id === id &&
        current_revision &&
        current_revision === rows[0].current_revision,
    )
    ? id
    : undefined;
}
