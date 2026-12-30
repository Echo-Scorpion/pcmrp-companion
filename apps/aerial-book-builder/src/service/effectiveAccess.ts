import type { ServiceUser, UserPermissions } from './generated/types.gen';
import { granted } from './userAccess';

type Action = keyof UserPermissions | 'sign_in';
type Access = Pick<ServiceUser, 'role' | 'enabled' | 'permissions' | 'purchase_limit'>;

function describe(access: Access | null, key: Action, showLimits: boolean) {
  if (!access?.enabled) return 'No access';
  if (key === 'sign_in') return 'Allowed';
  if (access.role !== 'Administrator' && !granted(access.permissions, key)) return 'No access';
  if (key !== 'approve_purchases' || !showLimits) return 'Allowed';
  const limit = access.purchase_limit;
  return limit ? 'Up to ' + limit.amount + ' ' + limit.currency : 'No amount limit';
}

// Only the supported actions and the employee's proposed grants are needed.
// Never construct an authenticated session for the employee being edited.
export function previewAccess(
  current: Access | null,
  proposed: Access,
  permissions: (keyof UserPermissions)[],
  showLimits = false,
  validLimit = true,
) {
  const actions: Action[] = ['sign_in', ...permissions];
  return actions.map((key) => {
    const before = describe(current, key, showLimits);
    const invalid = key === 'approve_purchases' && !validLimit;
    const after = invalid ? 'Enter a valid limit' : describe(proposed, key, showLimits);
    const change = invalid
      ? 'Incomplete'
      : before === after
        ? 'Unchanged'
        : after === 'No access'
          ? 'Lost'
          : before === 'No access'
            ? 'Gained'
            : 'Changed';
    return { key, before, after, change };
  });
}
