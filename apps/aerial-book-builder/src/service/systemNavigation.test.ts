import { describe, expect, it } from 'vitest';
import type { UserAccessResponse } from './generated/types.gen';
import { systemIds, systemCatalog } from './companySystems';
import { workflowLabels, partDestinationLabels, matchesPage, isSystemPage } from './workspacePages';
import { allowedShortcut, restoreShortcuts, systemAccessFor } from './workspaceShortcuts';

const operator: UserAccessResponse = {
  contract: 'companion-v1',
  context: { instance_id: 'one', actor_sid: 'Pat' },
  role: 'Operator',
  permissions: {
    assign_part_types: false,
    manage_part_types: false,
    manage_users: false,
    submit_suggestions: false,
    purchasing: false,
  },
};
const pilot: UserAccessResponse = {
  ...operator,
  systems: {
    revision: '2',
    enabled: ['dispatch', 'lead-times', 'kanban'],
    supervised: ['dispatch'],
  },
};

describe('company system menu access', () => {
  it('registers every optional page without extending legacy part destinations', () => {
    for (const key of systemIds) {
      expect(workflowLabels[key]).toBe(systemCatalog[key][0]);
      expect(isSystemPage(key)).toBe(true);
      expect(Object.hasOwn(partDestinationLabels, key)).toBe(false);
      expect(allowedShortcut({ page: key }, operator)).toBe(false);
    }
    expect(isSystemPage('work-orders')).toBe(false);
    expect(isSystemPage('constructor')).toBe(false);
    expect(allowedShortcut({ page: 'work-orders' }, operator)).toBe(true);
  });
  it('uses the same effective membership for both menu layouts, history and pins', () => {
    expect(systemAccessFor(undefined)).toEqual([]);
    expect(systemAccessFor(operator)).toEqual([]);
    expect(systemAccessFor(pilot)).toEqual(['dispatch', 'kanban']);
    const roles = { ...pilot, permissions: { ...pilot.permissions, purchasing: true } };
    expect(systemAccessFor(roles)).toEqual(['dispatch', 'kanban', 'lead-times']);
    const pins = restoreShortcuts(
      JSON.stringify([
        { page: 'dispatch' },
        { page: 'kanban' },
        { page: 'sales' },
        { page: 'lead-times' },
      ]),
    );
    expect(pins.filter((x) => allowedShortcut(x, pilot)).map((x) => x.page)).toEqual(
      systemAccessFor(pilot),
    );
    expect(pins.filter((x) => allowedShortcut(x, operator))).toEqual([]);
    expect(systemAccessFor({ ...operator, role: 'Administrator' })).toEqual([]);
    expect(
      systemAccessFor({
        ...roles,
        systems: { revision: '8', enabled: ['picking'], supervised: [] },
      }),
    ).toEqual(['picking']);
  });
  it('lets employees find the new pages using the work they do', () => {
    for (const [id, term] of [
      ['dispatch', 'clock & work'],
      ['procedures', 'SOP'],
      ['skills', 'training'],
      ['documents', 'drawing'],
      ['planning', 'schedule & capacity'],
      ['agent-api', 'MCP'],
      ['picking', 'pick & stage'],
      ['sales', 'customer'],
      ['lead-times', 'supplier'],
    ] as const)
      expect(matchesPage(id, term)).toBe(true);
  });
});
