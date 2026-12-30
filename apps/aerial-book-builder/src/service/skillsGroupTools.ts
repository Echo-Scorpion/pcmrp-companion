import type { SkillCoverage, SkillsGroup, SkillsSession } from './generated/types.gen';

export function groupCoverage(group: SkillsGroup, targets: SkillCoverage[]) {
  const members = new Set(group.members);
  const skills = new Map<string, Map<string, SkillCoverage>>();
  for (const row of targets) {
    const { employee_id, skill_id, archived } = row.target;
    if (!members.has(employee_id) || archived) continue;
    const entries = skills.get(skill_id) ?? new Map<string, SkillCoverage>();
    entries.set(employee_id, row);
    skills.set(skill_id, entries);
  }
  return [...skills].map(([id, entries]) => {
    const rows = [...entries.values()];
    const qualified = rows.filter(
      (row) =>
        row.assessed_on && row.level !== null && row.level >= row.target.level && !row.gaps.length,
    ).length;
    return { id, name: rows[0].target.skill, rows, qualified };
  });
}

export function canContinue(group: SkillsGroup, session: SkillsSession) {
  return (
    !group.archived &&
    !session.change &&
    session.skill_id !== null &&
    group.group_id === session.group.group_id &&
    group.version === session.group.version &&
    session.observations.length < session.group.members.length
  );
}
