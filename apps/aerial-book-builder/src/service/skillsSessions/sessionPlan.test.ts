import { expect, it } from 'vitest';
import type { SkillCoverage, SkillsSession, SkillsSessions } from '../generated/types.gen';
import { canContinue } from '../skillsGroupTools';
import {
  sessionPlan,
  checkPlan,
  subjectChoices,
  sessionDetail,
  remaining,
  observations,
} from './sessionPlan';

const group = {
  group_id: 'DAY',
  name: 'Day shift',
  version: '2',
  archived: false,
  members: ['A', 'B'],
};
const gauge = { skill_id: 'GAUGE', skill: 'Check gap' };
const clip = {
  skill_id: 'CLIP',
  skill: 'Read card',
  procedure_id: 'INS-10',
  procedure_revision: '3',
};
const manual = { code: 'DOC', revision: '2', sha256: 'a'.repeat(64) };
const session: SkillsSession = {
  session_id: 'S' + 'A'.repeat(24),
  planned_on: '2026-12-25',
  group,
  skill_id: 'GAUGE',
  assignments: [],
  observations: [],
  observation_count: 1,
  checked: [{ employee_id: 'A', skill_id: 'GAUGE', version: '2' }],
};
const sessionId = session.session_id;
const a: SkillCoverage = {
  target: { ...gauge, employee_id: 'A', employee: 'Alex', station: 'Bay', shift: 'Day', level: 3 },
  version: '2',
  gaps: [],
  level: 3,
  assessed_on: '2026-12-25',
  expires_on: null,
  current_revision: null,
  assessed_revision: null,
  reverify_since: null,
};
const b = { ...a, target: { ...a.target, employee_id: 'B', employee: 'Bailey' } };
const source = {
  ...a,
  target: { ...a.target, skill_id: 'CLIP', skill: 'Read card', procedure_id: 'INS-10' },
  current_revision: '3',
};
const current = {
  ...session,
  change: {
    version: '1',
    members: ['A', 'C'],
    subjects: [gauge, clip],
    recorded_at: '2026-12-25',
    recorded_by: 'SID',
    recorded_by_name: 'Test',
    group: { group_id: 'DAY', version: '2' },
    reason: 'Use the next station.',
  },
};

it('offers only unambiguous current subjects and keeps document and procedure editions separate', () => {
  const doc = { ...b, target: { ...b.target, skill_id: 'DOC', manual } };
  expect(subjectChoices([a, b, source, doc], ['A', 'B']).map((s) => s.item)).toEqual([
    gauge,
    clip,
    { skill_id: 'DOC', skill: 'Check gap', manual },
  ]);
  expect(subjectChoices([a, b, source], ['B'])).toMatchObject([{ item: gauge, count: 1 }]);
  expect(
    subjectChoices([a, { ...b, target: { ...b.target, skill: 'Different work' } }], ['A', 'B'])[0]
      .item,
  ).toBeUndefined();
  expect(subjectChoices([{ ...source, current_revision: null }], ['A'])[0].item).toBeUndefined();
  expect(subjectChoices([{ ...doc, gaps: ['unavailable'] }], ['B'])[0].item).toBeUndefined();
  expect(subjectChoices([a, a], ['A'])[0].item).toBeUndefined();
});

it('requires a reason, revisited evidence, current group and targets, without mutating the group roster', () => {
  const options = subjectChoices([a, source], ['A', 'C']);
  const draft = sessionPlan(session, group);
  expect(draft).toMatchObject({
    session_id: sessionId,
    expected_count: 1,
    expected_version: '0',
    members: ['A', 'B'],
    subjects: [{ skill_id: 'GAUGE' }],
  });
  const command = { ...draft, subjects: [gauge, clip], members: ['A', 'C'], reason: 'Add review.' };
  expect(checkPlan(command, group, session, options)).toBeUndefined();
  for (const change of [
    { reason: ' ' },
    { expected_count: 2 },
    { expected_version: '1' },
    { members: ['A', 'A'] },
    { subjects: [gauge, gauge] },
    { subjects: [{ ...clip, procedure_revision: '2' }] },
    { members: [] },
  ]) {
    expect(checkPlan({ ...command, ...change }, group, session, options)).toBeTruthy();
  }
  expect(checkPlan(command, { ...group, version: '3' }, session, options)).toBeTruthy();
  const same = { ...sessionPlan(current, group), reason: 'Again' };
  expect(checkPlan(same, group, current, options)).toBeTruthy();
  expect(group.members).toEqual(['A', 'B']);
});

it('takes the current attendee and subject together when recording, preserving prior grades', () => {
  expect(canContinue(group, current)).toBe(false);
  expect(remaining(current, gauge)).toEqual(['C']);
  expect(remaining(current, clip)).toEqual(['A', 'C']);
  expect(observations(current, group, clip, [source, b])).toMatchObject({
    session: { id: sessionId, skill: 'CLIP', recorded: [], version: '1' },
    group: { members: ['A', 'C'] },
    targets: [source],
  });
  expect(observations(current, { ...group, version: '3' }, clip, [source])).toBeNull();
  expect(observations(current, group, { ...clip, procedure_revision: '4' }, [source])).toBeNull();
  expect(observations(current, group, clip, [{ ...source, current_revision: '4' }])).toBeNull();
  expect(observations(current, { ...group, archived: true }, gauge, [a])).toBeNull();
});

it('rejects a partial, misrouted or out-of-date session response before rendering it', () => {
  const report = {
    can_edit_sessions: true,
    sessions: [current],
    groups: [group],
    targets: [a, source],
  } as SkillsSessions;
  expect(sessionDetail(report, 'DAY', sessionId)?.session).toEqual(current);
  for (const item of [
    { ...current, session_id: 'X' },
    { ...current, checked: undefined },
    { ...current, checked: [...current.checked!, ...current.checked!] },
    { ...current, observation_count: 0 },
  ]) {
    expect(sessionDetail({ ...report, sessions: [item] }, 'DAY', sessionId)).toBeNull();
  }
  expect(sessionDetail(report, 'NIGHT', sessionId)).toBeNull();
  expect(sessionDetail({ ...report, can_edit_sessions: false }, 'DAY', sessionId)).toBeNull();
});
