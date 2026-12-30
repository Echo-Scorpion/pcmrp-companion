import type { UiText } from '../interfaceLanguage';
import { UiFailure } from '../interfaceLanguage/issue';
import type {
  SkillCoverage,
  SkillsMatrices,
  SkillsMatrixRequirement,
  SkillTarget,
} from '../generated/types.gen';
import { checkedSkills, skillReasons } from '../skillCoverage';
import { addDays, expiring, meetsSkillLevel, plannedOn } from '../skillsTools';
import { sameSkill } from './matrixDraft';

export type MatrixCell = {
  requirement: SkillsMatrixRequirement;
  record?: SkillCoverage;
  create?: SkillTarget;
  label: string;
  qualified: boolean;
  soon: boolean;
};

const pair = (employee: string, skill: string) => JSON.stringify([employee, skill]);
const incomplete = 'Coverage is incomplete. Refresh the matrix before making a staffing decision.';

function fromRecord(
  record: SkillCoverage,
  requirement: SkillsMatrixRequirement,
  today: string,
  t: UiText,
): MatrixCell {
  const qualified =
    !record.target.archived && !!record.assessed_on && meetsSkillLevel(record, requirement.level);
  const soon = qualified && expiring(record, today);
  const reason = record.gaps.length ? skillReasons(record, t).join(' · ') : t('Below matrix level');
  return {
    record,
    requirement,
    qualified,
    soon,
    label: qualified ? (soon ? t('Expiring soon') : t('Qualified')) : reason,
  };
}

export function matrixCoverage(data: SkillsMatrices, t: UiText = (key) => key) {
  const { selected, today } = data;
  if (!selected || selected.definition.archived || selected.latest_version !== selected.version)
    return null;
  const { employees, skills } = selected.definition;
  const people = new Map(data.people.map((p) => [p.employee_id, p]));
  const choices = new Map(data.choices.map((s) => [s.skill_id, s]));
  const expected = new Map(skills.map((s) => [s.skill_id, s]));
  const selectedIds = new Set(employees);
  if (
    !employees.length ||
    !skills.length ||
    selectedIds.size !== employees.length ||
    expected.size !== skills.length ||
    people.size !== data.people.length ||
    choices.size !== data.choices.length ||
    data.next_offset !== null ||
    !/^\d{4}-\d{2}-\d{2}$/.test(today) ||
    addDays(today, 0) !== today ||
    skills.some(
      (s) =>
        !Number.isInteger(s.level) ||
        s.level < 1 ||
        s.level > 4 ||
        (s.minimum != null &&
          (!Number.isInteger(s.minimum) || s.minimum < 1 || s.minimum > employees.length)),
    )
  )
    throw new UiFailure(incomplete);
  const records = new Map<string, SkillCoverage>();
  for (const row of checkedSkills(data.targets).items) {
    const { employee_id: id, skill_id: key, archived } = row.target;
    const match = pair(id, key);
    if (
      records.has(match) ||
      !people.has(id) ||
      !selectedIds.has(id) ||
      !sameSkill(expected.get(key), row.target) ||
      !sameSkill(choices.get(key), row.target) ||
      (!archived &&
        ((row.level === null
          ? !row.gaps.includes('unassessed')
          : !Number.isInteger(row.level) ||
            row.level < 0 ||
            row.level > 4 ||
            !row.assessed_on ||
            row.assessed_on > today) ||
          (!!row.expires_on && row.expires_on < today && !row.gaps.includes('expired'))))
    )
      throw new UiFailure(incomplete);
    const planned = row.matrix_plans?.[selected.matrix_id];
    if (planned != null && (typeof planned !== 'string' || addDays(planned, 0) !== planned))
      throw new UiFailure(incomplete);
    records.set(match, planned === undefined ? row : { ...row, planned_on: planned });
  }
  let met = 0,
    planned = 0,
    expired = 0,
    overdue = 0,
    missing = 0,
    unavailable = 0,
    expiringCount = 0;
  const counts = skills.map(() => 0);
  const rows = employees.map((id) => {
    const person = people.get(id);
    const cells = skills.map((requirement, index): MatrixCell => {
      const { skill_id: key } = requirement;
      const empty = { requirement, qualified: false, soon: false };
      if (!person || !sameSkill(requirement, choices.get(key))) {
        unavailable++;
        return { ...empty, label: !person ? t('Person unavailable') : t('Review skill') };
      }
      const record = records.get(pair(id, key));
      if (!record) {
        missing++;
        const { employee_id, employee, station, shift } = person;
        const { skill_id, skill, level } = requirement;
        const link = choices.get(key);
        return {
          ...empty,
          label: t('Set target'),
          create: {
            employee_id,
            employee,
            station,
            shift,
            skill_id,
            skill,
            level,
            ...(link?.procedure_id ? { procedure_id: link.procedure_id } : {}),
            ...(link?.manual ? { manual: link.manual } : {}),
          },
        };
      }
      const cell = fromRecord(record, requirement, today, t);
      if (cell.qualified) {
        counts[index]++;
        met++;
      }
      if (cell.soon) expiringCount++;
      if (!record.target.archived && plannedOn(record)) {
        planned++;
        if (plannedOn(record)! < today) overdue++;
      }
      if (!record.target.archived && record.gaps.includes('expired')) expired++;
      return cell;
    });
    return { id, person, cells };
  });
  return {
    rows,
    counts,
    planned,
    expired,
    overdue,
    shortage: skills.reduce(
      (n, s, i) => n + Math.max(0, (s.minimum ?? employees.length) - counts[i]),
      0,
    ),
    met,
    total: employees.length * skills.length,
    missing,
    unavailable,
    expiring: expiringCount,
  };
}
