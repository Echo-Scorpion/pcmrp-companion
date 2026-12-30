import type {
  SkillCoverage,
  SkillsSession,
  SkillsSessions,
  SkillsGroup,
  SkillsSessionSave,
  SkillsSessionSubject,
} from '../generated/types.gen';
import type { ObservationSession } from '../SkillsObservation';

export type Plan = Omit<SkillsSessionSave, 'expected_context'>;
export type Subject = SkillsSessionSubject;
type Choice = { id: string; name: string; item?: Subject; count: number };

const normalize = (name: string) => name.trim().toLowerCase().replace(/\s+/g, ' ');
const unique = (items: string[]) => new Set(items).size === items.length;
const pair = (person: string, skill: string) => person + '/' + skill;

export function sameSubject(left: Subject, right?: Subject) {
  return (
    left.skill_id === right?.skill_id &&
    normalize(left.skill) === normalize(right.skill) &&
    (left.procedure_id ?? null) === (right.procedure_id ?? null) &&
    (left.procedure_revision ?? null) === (right.procedure_revision ?? null) &&
    left.manual?.code === right.manual?.code &&
    left.manual?.revision === right.manual?.revision &&
    left.manual?.sha256 === right.manual?.sha256
  );
}

function current(row: SkillCoverage): Subject | undefined {
  const { skill, skill_id, procedure_id, manual, archived } = row.target;
  if (
    archived ||
    row.gaps.includes('name_conflict') ||
    row.gaps.includes('unavailable') ||
    (procedure_id && (!row.current_revision || manual))
  )
    return;
  return {
    skill_id,
    skill,
    ...(procedure_id ? { procedure_id, procedure_revision: row.current_revision } : {}),
    ...(manual ? { manual } : {}),
  };
}

export function subjectChoices(rows: SkillCoverage[], members: string[]) {
  const people = new Set(members);
  const map = new Map<string, Choice>();
  const seen = new Set<string>();
  for (const row of rows) {
    const { employee_id, skill_id, skill, archived } = row.target;
    if (!people.has(employee_id) || archived) continue;
    const key = pair(employee_id, skill_id);
    const item = current(row);
    const option = map.get(skill_id) ?? { id: skill_id, name: skill, item, count: 0 };
    if (seen.has(key) || !item || !sameSubject(item, option.item)) option.item = undefined;
    else option.count++;
    map.set(skill_id, option);
    seen.add(key);
  }
  return Array.from(map.values());
}

export function sessionPlan(session: SkillsSession, group: SkillsGroup): Plan {
  const original = session.observations.find((row) => row.skill_id === session.skill_id)?.subject;
  return {
    session_id: session.session_id,
    expected_version: session.change?.version ?? '0',
    expected_count: session.observation_count ?? session.observations.length,
    group: { group_id: group.group_id, version: group.version },
    members: session.change?.members ?? session.group.members,
    subjects: session.change?.subjects ?? [original ?? { skill_id: session.skill_id!, skill: '' }],
    reason: '',
  };
}

export function checkPlan(
  plan: Plan,
  group: SkillsGroup,
  session: SkillsSession,
  choices: Choice[],
) {
  if (
    group.archived ||
    plan.group.group_id !== group.group_id ||
    group.group_id !== session.group.group_id ||
    plan.group.version !== group.version ||
    plan.session_id !== session.session_id ||
    plan.expected_count !== session.observation_count ||
    plan.expected_version !== (session.change?.version ?? '0')
  )
    return 'This session changed. Close this draft and review the latest observations.';
  if (!plan.members.length || plan.members.length > 100 || !unique(plan.members))
    return 'Choose 1 to 100 different attendees.';
  if (
    !plan.subjects.length ||
    plan.subjects.length > 30 ||
    !unique(plan.subjects.map((s) => s.skill_id)) ||
    plan.subjects.some((item) => !choices.some((choice) => sameSubject(item, choice.item)))
  )
    return 'Choose 1 to 30 different current activities. Remove changed items and select their latest versions.';
  if (!plan.reason.trim() || plan.reason.length > 1200)
    return 'Explain what changed before saving.';
  const previous = sessionPlan(session, group);
  if (
    (session.change?.group.version ?? session.group.version) === group.version &&
    plan.members.length === previous.members.length &&
    plan.members.every((id) => previous.members.includes(id)) &&
    plan.subjects.length === previous.subjects.length &&
    plan.subjects.every((item) => previous.subjects.some((prev) => sameSubject(item, prev)))
  )
    return 'Change the attendees or activities before saving.';
}

export function sessionDetail(data: SkillsSessions, groupId: string, sessionId: string) {
  const group = data.groups.find((g) => g.group_id === groupId);
  const session = data.sessions[0];
  if (
    !data.can_edit_sessions ||
    !group ||
    data.sessions.length !== 1 ||
    session?.session_id !== sessionId ||
    !session.skill_id ||
    session.group.group_id !== groupId ||
    session.assignments.length ||
    !session.observation_count ||
    !session.checked ||
    session.checked.length > session.observation_count ||
    session.observations.length > session.observation_count ||
    !unique(session.checked.map((row) => pair(row.employee_id, row.skill_id)))
  )
    return null;
  const members = session.change?.members ?? session.group.members;
  const skills = session.change?.subjects.map((item) => item.skill_id) ?? [session.skill_id];
  if (
    (session.change && session.change.group.group_id !== groupId) ||
    !unique(members) ||
    !unique(skills) ||
    session.checked.some(
      (row) => !members.includes(row.employee_id) || !skills.includes(row.skill_id),
    )
  )
    return null;
  return { group, session };
}

export function remaining(session: SkillsSession, subject: Subject) {
  const done = new Set(
    session.checked
      ?.filter((item) => item.skill_id === subject.skill_id)
      .map((item) => item.employee_id),
  );
  return (session.change?.members ?? session.group.members).filter((id) => !done.has(id));
}

export function observations(
  session: SkillsSession,
  group: SkillsGroup,
  subject: Subject,
  rows: SkillCoverage[],
) {
  const latest = session.change;
  if (
    !latest ||
    group.archived ||
    group.group_id !== latest.group.group_id ||
    group.version !== latest.group.version ||
    !latest.subjects.some((item) => sameSubject(subject, item))
  )
    return null;
  const open = remaining(session, subject);
  const targets = rows.filter(
    (row) =>
      row.target.skill_id === subject.skill_id && latest.members.includes(row.target.employee_id),
  );
  if (
    !targets.some((row) => open.includes(row.target.employee_id)) ||
    targets.some((row) => !sameSubject(subject, current(row)))
  )
    return null;
  const observation: ObservationSession = {
    id: session.session_id,
    skill: subject.skill_id,
    date: session.planned_on,
    recorded: latest.members.filter((id) => !open.includes(id)),
    version: latest.version,
  };
  return { group: { ...group, members: latest.members }, session: observation, targets };
}
