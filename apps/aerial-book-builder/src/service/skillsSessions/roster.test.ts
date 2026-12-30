import { describe, expect, it } from 'vitest';
import type { SkillsProfile } from '../skillsClient';
import { assignmentRoster, matchesPerson, profileDetails } from './roster';

const first: SkillsProfile = {
  employee: 'Morgan Diaz',
  employee_id: 'E-10',
  station: 'Line 1',
  shift: 'Day',
  version: '3',
  account_sid: 'staff',
  active_access: true,
  archived: false,
  details: { clock_number: '00121', department: 'Assembly', tags: ['Welding'] },
};
const second = {
  ...first,
  employee_id: 'E-25',
  details: { clock_number: '00123', department: 'Quality' },
  account_sid: null,
  active_access: false,
};
const roster = [first, second];
const plan = { employees: ['E-25', 'E-10'], targets_only: false };

describe('training attendance and assignment identity', () => {
  it('finds the right namesake by clock, department, team tag, station or ID without matching a staff login', () => {
    const search = (text: string) =>
      roster.filter((p) => matchesPerson(p, text)).map((p) => p.employee_id);
    expect(search(' Morgan  Diaz ')).toEqual(['E-10', 'E-25']);
    for (const term of ['00123', 'quality', ' e-25 ', 'Morgan 00123', 'Diaz Quality'])
      expect(search(term)).toEqual(['E-25']);
    expect(search('DAY welding')).toEqual(['E-10']);
    expect(search('Line 1')).toHaveLength(2);
    expect(search('staff')).toEqual([]);
    expect(profileDetails(first, 'Clock')).toBe('Clock 00121 · Assembly · Welding');
    expect(profileDetails({ ...first, details: null }, 'Clock')).toBe('');
  });

  it('flags each omitted or unavailable person without trimming a saved roster', () => {
    const rows = assignmentRoster([...roster, { ...first, employee_id: 'E-30', archived: true }], {
      ...plan,
      employees: ['E-30', 'E-25', 'E-99', 'E-10'],
    });
    expect(rows.map((r) => r.id)).toEqual(['E-30', 'E-25', 'E-99', 'E-10']);
    expect(rows.map((r) => r.status)).toEqual([
      'unavailable',
      'slipNeeded',
      'unavailable',
      'account',
    ]);
    expect(rows.map((r) => r.ready)).toEqual([false, false, false, true]);
    expect(rows[0].person).toBeUndefined();
    expect(assignmentRoster(roster, { ...plan, targets_only: true }).every((r) => r.ready)).toBe(
      true,
    );
  });

  it('allows a slip for a record-only person, keeps disabled accounts and ambiguous IDs blocked', () => {
    const slips = { ...plan, station_pass: true };
    expect(assignmentRoster(roster, slips).map((r) => r.status)).toEqual(['slip', 'account']);
    expect(assignmentRoster([second, { ...first, active_access: false }], slips)[1].ready).toBe(
      false,
    );
    expect(assignmentRoster([...roster, first], slips)[1].ready).toBe(false);
    expect(
      assignmentRoster(roster, { ...plan, employees: ['E-10', 'E-10'] }).every((r) => !r.ready),
    ).toBe(true);
    expect(
      assignmentRoster([second, { ...first, version: '0' }], { ...plan, targets_only: true })[1]
        .ready,
    ).toBe(false);
  });
});
