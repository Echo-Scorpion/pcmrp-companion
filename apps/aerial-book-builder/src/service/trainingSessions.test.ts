import { expect, it } from 'vitest';
import type {
  SkillCoverage,
  SkillsGroup,
  SkillsSession,
  SkillsSessions,
} from './generated/types.gen';
import type { SkillsProfile } from './skillsClient';
import { canContinue } from './skillsGroupTools';
import { planPeople, removePerson, singlePerson } from './skillsMatrices/teamImport';
import { assignmentRoster, matchesPerson } from './skillsSessions/roster';
import {
  checkPlan,
  observations,
  remaining,
  sessionDetail,
  sessionPlan,
  subjectChoices,
  type Subject,
} from './skillsSessions/sessionPlan';

const person: SkillsProfile = {
  employee_id: '001',
  employee: 'Robin Lake',
  shift: 'Day',
  station: 'Line 1',
  account_sid: 'staff-account',
  active_access: true,
  archived: false,
  version: '2',
  details: { clock_number: '0007', department: 'Tool room', tags: ['Press', 'Assembly'] },
};
const sibling = { ...person, employee_id: '0010', details: { clock_number: '0008' } };
const guest = { ...person, account_sid: null, active_access: false };
const modes = [
  { targets_only: false, station_pass: false },
  { targets_only: false, station_pass: true },
  { targets_only: true, station_pass: false },
];
const profiles: [SkillsProfile[], string[]][] = [
  [[person], ['account', 'account', 'target']],
  [[guest], ['slipNeeded', 'slip', 'target']],
  [[{ ...person, active_access: false }], ['blocked', 'blocked', 'target']],
  [[{ ...guest, version: '0' }], ['unsaved', 'unsaved', 'unsaved']],
  ...[
    [],
    [{ ...person, archived: true }],
    [person, person],
    [guest, person],
    [person, { ...person, archived: true }],
  ].map((rows): [SkillsProfile[], string[]] => [rows, Array(3).fill('unavailable')]),
];

it('preserves every selected ID while readiness changes with the roster and assignment mode', () => {
  for (const [rows, statuses] of profiles) {
    for (const [mode, options] of modes.entries()) {
      for (const employees of [
        ['001', '0010'],
        ['0010', '001'],
        ['001', '0010', '001'],
      ]) {
        const expected = employees.map((id) => {
          if (id === '0010') return options.targets_only ? 'target' : 'account';
          return employees.length === 3 ? 'unavailable' : statuses[mode];
        });
        for (const people of [
          [...rows, sibling],
          [sibling, ...rows].reverse(),
          [sibling, ...rows],
        ]) {
          const roster = assignmentRoster(people, { ...options, employees });
          expect(roster.map(({ id }) => id)).toEqual(employees);
          expect(roster.map(({ status }) => status)).toEqual(expected);
          expect(roster.map(({ ready }) => ready)).toEqual(
            expected.map((s) => ['account', 'slip', 'target'].includes(s)),
          );
          for (const row of roster) {
            if (row.status === 'unavailable') expect(row.person).toBeUndefined();
            else expect(row.person?.employee_id).toBe(row.id);
          }
        }
      }
    }
  }
});

it('searching by any set of roster details is insensitive to term order and excludes sign-in IDs', () => {
  const terms = ['robin', 'day', 'line', '0007', 'room', 'assembly'];
  for (let mask = 0; mask < 1 << terms.length; mask++) {
    const words = terms.filter((_, i) => mask & (1 << i));
    const expected = mask & 0b111000 ? ['001'] : ['001', '0010'];
    for (const query of [words.join(' '), words.reverse().join('   ').toUpperCase()]) {
      expect(
        [person, sibling].filter((p) => matchesPerson(p, query)).map((p) => p.employee_id),
      ).toEqual(expected);
      expect(matchesPerson(person, query + ' staff-account')).toBe(false);
    }
  }
});

it('round trips quoted roster rows without changing leading zeros or the existing selection', () => {
  const team = { employees: ['OLD'] };
  for (const size of [1, 2, 49, 50, 98, 99, 100, 101]) {
    const entries = Array.from({ length: size }, (_, n) => ({
      employee_id: String(n).padStart(4, '0'),
      employee: 'Lake, "Robin" ' + n,
      station: 'Bay, 4',
      shift: 'Day',
    }));
    for (const header of ['', 'Employee ID,Name,Station,Shift\r\n']) {
      const lines = entries.map(singlePerson);
      const input = header + lines.join('\r\n');
      if (size > 99) {
        expect(() => planPeople(input, team, [])).toThrow();
        continue;
      }
      const { change, entries: received } = planPeople(input, team, []);
      expect(received.map((e) => e.record)).toEqual(entries);
      expect(change.employees).toEqual(['OLD', ...entries.map((p) => p.employee_id)]);
      expect(change.new_people).toEqual(entries);
      expect(team).toEqual({ employees: ['OLD'] });
      expect(() => planPeople(input, change, [])).toThrow();
      expect(() => planPeople(input, team, [], new Set([entries.at(-1)!.employee_id]))).toThrow();
      const without = entries.reduce((draft, p) => removePerson(draft, p.employee_id), change);
      expect(without.employees).toEqual(team.employees);
      expect(without.new_people).toBeUndefined();
    }
  }
});

const group: SkillsGroup = {
  group_id: 'DAY',
  name: 'Day crew',
  version: '5',
  archived: false,
  members: ['001', 'EXIT'],
};
const members = ['002', '001', '0010'];
const subjects: Subject[] = [
  { skill_id: 'GAP', skill: 'Read gap', procedure_id: 'SOP', procedure_revision: '10' },
  { skill_id: 'CARD', skill: 'Read job card' },
];
const pairs = members.flatMap((employee_id) =>
  subjects.map(({ skill_id }) => ({ employee_id, skill_id, version: '3' })),
);
function target(employee_id: string, subject: Subject): SkillCoverage {
  const { procedure_revision, ...item } = subject;
  return {
    target: { ...item, employee_id, employee: 'River', station: 'Line 1', shift: 'Day', level: 2 },
    gaps: ['unassessed'],
    version: '2',
    level: null,
    assessed_on: null,
    expires_on: null,
    assessed_revision: null,
    current_revision: procedure_revision ?? null,
    reverify_since: null,
  };
}
const targets = [...members, 'EXIT'].flatMap((id) =>
  subjects.map((subject) => target(id, subject)),
);
function corrected(mask: number): SkillsSession {
  const checked = pairs.filter((_, i) => mask & (1 << i));
  return {
    session_id: 'S' + 'A'.repeat(24),
    planned_on: '2026-12-16',
    group,
    skill_id: 'GAP',
    assignments: [],
    observations: [],
    checked,
    observation_count: checked.length + 1,
    change: {
      group: { group_id: group.group_id, version: group.version },
      members,
      subjects,
      reason: 'Correct the class list.',
      version: '3',
      recorded_at: '2026-12-17T10:00:00Z',
      recorded_by: 'Test',
      recorded_by_name: null,
    },
  };
}
function report(session: SkillsSession): SkillsSessions {
  return {
    context: {
      actor_sid: 'S-1-5-21-1-2-3-1001',
      instance_id: '11111111-1111-4111-8111-111111111111',
    },
    contract: 'companion-v1',
    today: '2026-12-17',
    groups: [group],
    can_edit_sessions: true,
    targets,
    sessions: [session],
    next_offset: null,
  };
}

it('keeps the exact complement of checked attendee and subject pairs across every corrected roster state', () => {
  for (let mask = 0; mask < 1 << pairs.length; mask++) {
    const session = corrected(mask);
    const saved = structuredClone(session);
    expect(sessionDetail(report(session), group.group_id, session.session_id)?.session).toBe(
      session,
    );
    expect(canContinue(group, session)).toBe(false);
    for (const [j, subject] of subjects.entries()) {
      const outstanding = members.filter((_, i) => !(mask & (1 << (2 * i + j))));
      expect(remaining(session, subject)).toEqual(outstanding);
      const work = observations(session, group, subject, [...targets].reverse());
      if (!outstanding.length) {
        expect(work).toBeNull();
        continue;
      }
      expect(work?.session.recorded).toEqual(members.filter((id) => !outstanding.includes(id)));
      expect(work?.session).toMatchObject({
        id: session.session_id,
        version: '3',
        skill: subject.skill_id,
      });
      expect(work?.group.members).toEqual(members);
      expect(work?.targets.map((r) => r.target.employee_id)).toEqual([...members].reverse());
      expect(observations(session, { ...group, version: '6' }, subject, targets)).toBeNull();
      expect(
        observations(
          session,
          group,
          subject,
          targets.filter((r) => !outstanding.includes(r.target.employee_id)),
        ),
      ).toBeNull();
      // Adding one check removes exactly one item for exactly one person.
      for (const id of outstanding) {
        const bit = members.indexOf(id) * 2 + j;
        const updated = corrected(mask | (1 << bit));
        expect(remaining(updated, subject)).toEqual(outstanding.filter((p) => p !== id));
        const other = subjects[1 - j];
        expect(remaining(updated, other)).toEqual(remaining(session, other));
      }
    }
    expect(session).toEqual(saved);
  }
});

it('rejects stale counts repeated IDs or changed sources at roster preview boundaries', () => {
  const session = corrected(3);
  const previous = sessionPlan(session, group);
  const options = subjectChoices(targets, members);
  const draft = { ...previous, members: members.slice(1), reason: 'Correct attendance' };
  expect(checkPlan(draft, group, session, options)).toBeUndefined();
  for (const length of [0, 1, 2, 99, 100, 101]) {
    const ids = Array.from({ length }, (_, i) => String(i));
    const adjusted = { ...draft, members: ids };
    const choices = subjectChoices(
      ids.flatMap((id) => subjects.map((s) => target(id, s))),
      ids,
    );
    expect(!checkPlan(adjusted, group, session, choices)).toBe(length >= 1 && length <= 100);
    if (length > 1)
      expect(
        checkPlan({ ...adjusted, members: [...ids.slice(1), ids[1]] }, group, session, choices),
      ).toBeTruthy();
  }
  for (const size of [0, 1, 2, 29, 30, 31]) {
    const activities = Array.from({ length: size }, (_, i) => ({
      skill_id: 'S' + i,
      skill: 'Task ' + i,
    }));
    const choices = subjectChoices(
      activities.map((s) => target('001', s)),
      draft.members,
    );
    expect(!checkPlan({ ...draft, subjects: activities }, group, session, choices)).toBe(
      size >= 1 && size <= 30,
    );
    if (size > 1)
      expect(
        checkPlan({ ...draft, subjects: [activities[0], activities[0]] }, group, session, choices),
      ).toBeTruthy();
  }
  for (const revision of ['1', '9', '11', '20']) {
    const rows = targets.map((row) =>
      row.target.employee_id === '001' && row.target.skill_id === 'GAP'
        ? { ...row, current_revision: revision }
        : row,
    );
    expect(checkPlan(draft, group, session, subjectChoices(rows, draft.members))).toBeTruthy();
    expect(observations(session, group, subjects[0], rows)).toBeNull();
  }
  for (const delta of [-1, 1]) {
    expect(
      checkPlan(
        { ...draft, expected_count: draft.expected_count + delta },
        group,
        session,
        options,
      ),
    ).toBeTruthy();
    expect(
      checkPlan(
        { ...draft, expected_version: String(Number(draft.expected_version) + delta) },
        group,
        session,
        options,
      ),
    ).toBeTruthy();
  }
  expect(
    checkPlan(
      {
        ...previous,
        reason: 'Only reorder',
        members: [...members].reverse(),
        subjects: [...subjects].reverse(),
      },
      group,
      session,
      options,
    ),
  ).toBeTruthy();
  expect(sessionPlan(session, group)).toEqual(previous);
});
