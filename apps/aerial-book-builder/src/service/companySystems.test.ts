import { describe, expect, it } from 'vitest';
import {
  buildRule,
  changeAudience,
  changeRoster,
  currentRule,
  menuSystems,
} from './companySystems';

const owner = 'S-1-5-21-1-2-3-401';
const pat = 'S-1-5-21-1-2-3-402';
const display = {
  revision: '2',
  enabled: ['dispatch', 'picking'],
  supervised: ['dispatch'],
} as const;

describe('optional company workflows', () => {
  it('keeps the ordinary menus when an older service or a disconnected session supplies no grants', () => {
    expect([...menuSystems(undefined)]).toEqual([]);
    expect([...menuSystems(null)]).toEqual([]);
    expect([
      ...menuSystems({ ...display, enabled: [...display.enabled], supervised: ['dispatch'] }),
    ]).toEqual(['dispatch', 'picking']);
  });

  it('keeps named pilots independent and never promotes someone on selection', () => {
    const original = currentRule('dispatch', []);
    expect(original).toMatchObject({ mode: 'off', members: [], supervisors: [] });
    const pilot = changeAudience(original, 'pilot');
    expect(buildRule(pilot)).toBeNull();
    const employee = changeRoster(pilot, pat, 'member', true);
    expect(buildRule(employee)?.members).toEqual([pat]);
    expect(employee.supervisors).toEqual([]);
    const lead = changeRoster(employee, pat, 'supervisor', true);
    expect(lead.supervisors).toEqual([pat]);
    expect(changeRoster(lead, pat, 'member', false).supervisors).toEqual([]);
    expect(buildRule(changeAudience(lead, 'off'))).toEqual(original);
    expect(original.members).toEqual([]);
  });

  it('requires named access for agents and strips previous company-wide privileges on narrowing', () => {
    expect(buildRule({ ...currentRule('agent-api', []), mode: 'everyone' })).toBeNull();
    const all = changeAudience(currentRule('planning', []), 'everyone');
    const lead = changeRoster(all, owner, 'supervisor', true);
    expect(buildRule(lead)).toEqual({
      system: 'planning',
      mode: 'everyone',
      members: [],
      supervisors: [owner],
    });
    expect(changeAudience(lead, 'pilot').supervisors).toEqual([]);
    expect(
      buildRule({ ...changeAudience(lead, 'pilot'), members: [pat], supervisors: [owner] }),
    ).toBeNull();
  });

  it('drops receipt metadata and compares sorted identities, keeping changes easy to review', () => {
    const rule = currentRule('planning', [
      {
        system: 'planning',
        revision: '2',
        changed_by: owner,
        changed_at: '2026-12-22T10:00:00Z',
        mode: 'pilot',
        members: [pat, owner],
        supervisors: [owner],
      },
    ]);
    expect(buildRule(rule)).toEqual({
      system: 'planning',
      mode: 'pilot',
      members: [owner, pat],
      supervisors: [owner],
    });
  });
});
