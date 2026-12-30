import { expect, it } from 'vitest';
import type { SkillCoverage, SkillsGroup, SkillsSession } from './generated/types.gen';
import { canContinue, groupCoverage } from './skillsGroupTools';

const group: SkillsGroup = {
  group_id: 'BENCH',
  version: '1',
  name: 'Bench crew',
  members: ['A', 'B', 'C', 'D', 'E'],
  archived: false,
};

function row(id: string, changes: Partial<SkillCoverage> = {}): SkillCoverage {
  return {
    version: '1',
    level: 3,
    assessed_on: '2026-12-21',
    expires_on: null,
    assessed_revision: null,
    current_revision: null,
    reverify_since: null,
    gaps: [],
    target: {
      employee_id: id,
      employee: id,
      station: 'Bench',
      shift: 'Day',
      skill_id: 'GAUGE',
      skill: 'Check spacing',
      level: 3,
    },
    ...changes,
  };
}

it('counts an earned current level once and excludes unrelated, planned, expired and below-target work', () => {
  const [gauge] = groupCoverage(group, [
    row('A'),
    row('A'),
    row('OTHER'),
    row('B', { level: null, assessed_on: null, planned_on: '2026-12-28' }),
    row('C', { level: 2, gaps: ['below_target'] }),
    row('D', { gaps: ['expired'] }),
    row('E', { gaps: ['reverify'] }),
  ]);
  expect(gauge.qualified).toBe(1);
  expect(gauge.rows.map((r) => r.target.employee_id)).toEqual(group.members);
});

it('keeps older observation sessions read-only after a group edit, archive or replacement', () => {
  const session: SkillsSession = {
    group,
    session_id: 'S' + 'A'.repeat(24),
    planned_on: '2026-12-25',
    skill_id: 'GAUGE',
    assignments: [],
    observations: [],
  };
  expect(canContinue(group, session)).toBe(true);
  expect(canContinue({ ...group, version: '2' }, session)).toBe(false);
  expect(canContinue({ ...group, archived: true }, session)).toBe(false);
  expect(canContinue({ ...group, group_id: 'OTHER' }, session)).toBe(false);
  expect(canContinue(group, { ...session, skill_id: null })).toBe(false);
});
