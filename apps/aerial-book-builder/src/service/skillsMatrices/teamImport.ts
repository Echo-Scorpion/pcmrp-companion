import { UiFailure } from '../interfaceLanguage/issue';
import type { SkillsMatrixEntry, SkillsMatrixPerson } from '../generated/types.gen';
import { parsePeople } from '../skillsTools';

type Team = { employees: string[]; new_people?: SkillsMatrixEntry[] };
const normalize = (text: string) => text.trim().replace(/\s+/g, ' ').toLowerCase();

export function singlePerson(entry: SkillsMatrixEntry) {
  return [entry.employee_id, entry.employee, entry.station, entry.shift]
    .map((value) => '"' + value.replaceAll('"', '""') + '"')
    .join(',');
}

function matches(row: SkillsMatrixEntry, current: SkillsMatrixPerson) {
  const details = row.details;
  return (
    normalize(row.employee) === normalize(current.employee) &&
    normalize(row.station) === normalize(current.station) &&
    normalize(row.shift) === normalize(current.shift) &&
    (!details?.clock_number || details.clock_number === current.details?.clock_number) &&
    (!details?.department ||
      normalize(details.department) === normalize(current.details?.department ?? '')) &&
    (!details?.tags?.length ||
      JSON.stringify(details.tags.map(normalize).sort()) ===
        JSON.stringify((current.details?.tags ?? []).map(normalize).sort()))
  );
}

export function planPeople(
  text: string,
  team: Team,
  current: SkillsMatrixPerson[],
  unavailable = new Set<string>(),
) {
  const chosen = new Set(team.employees);
  const people = new Map(current.map((p) => [p.employee_id, p]));
  const creating = [...(team.new_people ?? [])];
  const entries = parsePeople(text, new Set(creating.map((p) => p.employee_id))).map((row) => {
    const { employee_id, employee, station, shift, details } = row;
    const prior = people.get(employee_id);
    if (unavailable.has(employee_id) || (prior && !matches(row, prior)))
      throw new UiFailure(
        '{id} · Check the existing name, station and shift in People. Restore archived records there.',
        { id: employee_id },
      );
    const record = { employee_id, employee, station, shift, ...(details ? { details } : {}) };
    if (!prior) creating.push(record);
    const already = chosen.has(employee_id);
    chosen.add(employee_id);
    return { record: prior ?? record, already, existing: !!prior };
  });
  if (chosen.size > 100)
    throw new UiFailure('Choose up to 100 people including those already selected.');
  if (entries.every((row) => row.already))
    throw new UiFailure('Everyone in this list is already selected.');
  const change = { employees: [...chosen], ...(creating.length ? { new_people: creating } : {}) };
  return { entries, change };
}

export function removePerson(team: Team, id: string): Team {
  const remaining = team.new_people?.filter((p) => p.employee_id !== id);
  return {
    employees: team.employees.filter((key) => key !== id),
    new_people: remaining?.length ? remaining : undefined,
  };
}
