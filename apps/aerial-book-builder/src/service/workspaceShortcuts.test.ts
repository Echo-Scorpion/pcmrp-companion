import { uiText } from './interfaceLanguage';
import { describe, it, expect } from 'vitest';
import {
  shortcutKey,
  allowedShortcut,
  systemAccessFor,
  restoreShortcuts,
  toggleShortcut,
  displayShortcut,
  type Shortcut,
} from './workspaceShortcuts';
import type { UserAccessResponse } from './generated/types.gen';

const employee: UserAccessResponse = {
  contract: 'companion-v1',
  context: { instance_id: 'one', actor_sid: 'Pat' },
  role: 'Operator',
  permissions: {
    assign_part_types: false,
    manage_part_types: false,
    manage_users: false,
    submit_suggestions: false,
    purchasing: true,
    approve_purchases: false,
    receive_purchases: true,
  },
};
describe('shortcuts belong to an enrolled person, never a borrowed machine', () => {
  it('accepts known pages, named planning filters and queues without retaining record contents', () => {
    const filters: Shortcut = { page: 'shortages', types: ['WELD', 'CNC PLASMA'] };
    const raw = JSON.stringify([
      filters,
      filters,
      { page: 'work-orders', description: 'private form contents' },
      { page: 'unknown' },
      { page: 'purchase-orders', queue: 'receiving' },
      { page: 'work-orders', queue: 'approval' },
      { page: 'books', types: ['FAB'] },
      { page: 'mrp', types: [''] },
      { page: 'inventory' },
    ]);
    expect(restoreShortcuts(raw)).toEqual([
      { page: 'shortages', types: ['CNC PLASMA', 'WELD'] },
      { page: 'purchase-orders', queue: 'receiving' },
      { page: 'inventory' },
    ]);
    expect(restoreShortcuts('bad input')).toEqual([]);
    expect(restoreShortcuts('{"page":"books"}')).toEqual([]);
    expect(displayShortcut({ page: 'purchase-orders', queue: 'receiving' })).toBe('Check delivery');
    expect(displayShortcut(filters)).toContain('CNC PLASMA');
    const t = uiText('es');
    expect(displayShortcut({ page: 'shortages', types: ['Save', 'ABC-02'] }, t)).toBe(
      'Faltantes · Save, ABC-02',
    );
    expect(displayShortcut({ page: 'purchase-orders', queue: 'receiving' }, t)).toBe(
      'Comprobar entrega',
    );
  });
  it('isolates profile, mode, revoked access and supervisors', () => {
    expect(shortcutKey('one/Pat', 'practice')).not.toBe(shortcutKey('one/Pat', 'service'));
    expect(shortcutKey('one/Pat', 'practice')).not.toBe(shortcutKey('one/Mark', 'practice'));
    expect(allowedShortcut({ page: 'purchase-orders', queue: 'receiving' }, employee)).toBe(true);
    expect(allowedShortcut({ page: 'purchase-orders', queue: 'approval' }, employee)).toBe(false);
    expect(allowedShortcut({ page: 'purchase-orders', queue: 'receiving' }, null)).toBe(false);
    expect(
      allowedShortcut(
        { page: 'quotes' },
        { ...employee, permissions: { ...employee.permissions, purchasing: false } },
      ),
    ).toBe(false);
    expect(allowedShortcut({ page: 'ecns', queue: 'ecn_send' }, employee)).toBe(false);
  });
  it('keeps personal training when supervision is withdrawn and removes it on access loss', () => {
    const enabled: UserAccessResponse = {
      ...employee,
      systems: {
        revision: '1',
        enabled: ['skills', 'dispatch', 'lead-times'],
        supervised: ['skills'],
      },
    };
    expect(systemAccessFor(employee)).toEqual([]);
    expect(systemAccessFor(enabled)).toEqual(['dispatch', 'skills', 'lead-times']);
    const operator: UserAccessResponse = {
      ...enabled,
      permissions: { ...employee.permissions, purchasing: false },
      systems: { revision: '2', enabled: ['skills', 'dispatch', 'lead-times'], supervised: [] },
    };
    expect(systemAccessFor(operator)).toEqual(['dispatch', 'skills']);
    expect(allowedShortcut({ page: 'skills' }, operator)).toBe(true);
    expect(allowedShortcut({ page: 'skills' }, employee)).toBe(false);
    expect(allowedShortcut({ page: 'planning' }, operator)).toBe(false);
    expect(allowedShortcut({ page: 'skills' }, enabled)).toBe(true);
  });
  it('adds, removes and caps personal shortcuts without evicting a previous choice', () => {
    const original: Shortcut[] = [{ page: 'inventory' }];
    const set = toggleShortcut(original, { page: 'mrp', types: ['Z', 'A'] });
    expect(toggleShortcut(set, { page: 'mrp', types: ['A', 'Z'] })).toEqual(original);
    const six: Shortcut[] = [
      ...original,
      { page: 'books' },
      { page: 'reports' },
      { page: 'mrp' },
      { page: 'parts' },
      { page: 'settings' },
    ];
    expect(toggleShortcut(six, { page: 'shortages' })).toEqual(six);
    expect(original).toEqual([{ page: 'inventory' }]);
  });
});
