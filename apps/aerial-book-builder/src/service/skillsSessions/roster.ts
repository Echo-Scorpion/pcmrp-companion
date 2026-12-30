import type { SkillsPlan, SkillsProfile } from '../skillsClient';
type Person = Pick<SkillsProfile, 'employee' | 'employee_id' | 'station' | 'shift' | 'details'>;
type Options = Pick<SkillsPlan, 'targets_only' | 'station_pass'>;

export function matchesPerson(person: Person, query: string) {
  const text = [
    person.employee,
    person.employee_id,
    person.station,
    person.shift,
    person.details?.clock_number,
    person.details?.department,
    ...(person.details?.tags ?? []),
  ]
    .join(' ')
    .toLowerCase();
  return query
    .toLowerCase()
    .trim()
    .split(/\s+/)
    .every((term) => text.includes(term));
}

export function profileDetails({ details }: Person, clock: string) {
  return [
    details?.clock_number && clock + ' ' + details.clock_number,
    details?.department,
    ...(details?.tags ?? []),
  ]
    .filter(Boolean)
    .join(' · ');
}

type Status = 'unavailable' | 'unsaved' | 'target' | 'account' | 'blocked' | 'slip' | 'slipNeeded';
function readiness(person: SkillsProfile | undefined, plan: Options): Status {
  if (!person || person.archived) return 'unavailable';
  if (person.version === '0') return 'unsaved';
  if (plan.targets_only) return 'target';
  if (person.active_access) return 'account';
  if (person.account_sid) return 'blocked';
  return plan.station_pass ? 'slip' : 'slipNeeded';
}

export function readyToAssign(person: SkillsProfile | undefined, plan: Options) {
  const status = readiness(person, plan);
  return status === 'account' || status === 'slip' || status === 'target';
}

// Never silently remove an unavailable member from the saved selection.
export function assignmentRoster(people: SkillsProfile[], plan: Options & { employees: string[] }) {
  const byId = new Map<string, SkillsProfile | undefined>();
  for (const p of people)
    byId.set(p.employee_id, byId.has(p.employee_id) || p.archived ? undefined : p);
  const seen = new Set<string>();
  for (const id of plan.employees) {
    if (seen.has(id)) byId.delete(id);
    seen.add(id);
  }
  return plan.employees.map((id) => {
    const person = byId.get(id);
    return {
      id,
      person,
      status: readiness(person, plan),
      ready: readyToAssign(person, plan),
    } as const;
  });
}
