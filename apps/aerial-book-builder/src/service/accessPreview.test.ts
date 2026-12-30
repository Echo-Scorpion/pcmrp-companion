import { describe, expect, it } from 'vitest';
import { previewAccess } from './effectiveAccess';
import type { UserPermissions } from './generated/types.gen';

const grants: UserPermissions = {
  manage_users: true,
  manage_part_types: false,
  assign_part_types: false,
  submit_suggestions: false,
  purchasing: true,
  prepare_purchases: false,
  receive_purchases: true,
  approve_purchases: false,
};
const receiver = { enabled: true, permissions: grants, role: 'Operator' as const };

describe('Effective access before Save', () => {
  it('removing visibility revokes receiving even with a retained child grant', () => {
    const result = previewAccess(
      receiver,
      {
        ...receiver,
        permissions: { ...grants, purchasing: false },
      },
      ['purchasing', 'receive_purchases', 'prepare_purchases', 'approve_purchases', 'manage_users'],
    );
    expect(result.filter((row) => row.change === 'Lost').map((row) => row.key)).toEqual([
      'purchasing',
      'receive_purchases',
    ]);
    expect(result.find((row) => row.key === 'manage_users')?.after).toBe('Allowed');
    expect(result.find((row) => row.key === 'prepare_purchases')?.after).toBe('No access');
  });
  it('disabling the employee takes precedence over every grant', () => {
    const rows = previewAccess(receiver, { ...receiver, enabled: false }, [
      'manage_users',
      'receive_purchases',
    ]);
    expect(rows.map((row) => row.change)).toEqual(['Lost', 'Lost', 'Lost']);
    expect(rows.every((row) => row.after === 'No access')).toBe(true);
  });
});
