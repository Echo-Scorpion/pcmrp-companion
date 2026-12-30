import { createContext } from 'react';
import { sameContext } from '../lib/remoteProtocol';
import type { ServiceContext, UserAccessResponse, UserPermissions } from './generated/types.gen';

export const UserAccessContext = createContext<UserAccessResponse | null>(null);
export function isQualifiedAccount(value: string) {
  return /^[^\\]+\\[^\\]+$/u.test(value.trim());
}
type AuthenticatedView = { role: 'Administrator' | 'Operator'; context: ServiceContext };

export const requiresPurchasing = (key: keyof UserPermissions) =>
  key === 'prepare_purchases' || key === 'approve_purchases' || key === 'receive_purchases';

export function granted(permissions: UserPermissions, key: keyof UserPermissions) {
  return permissions[key] === true && (!requiresPurchasing(key) || permissions.purchasing === true);
}

export function hasPermission(
  view: AuthenticatedView | null | undefined,
  access: UserAccessResponse | null | undefined,
  permission: keyof UserPermissions,
) {
  if (!view) return false;
  if (view.role === 'Administrator') return true;
  return (
    !!access &&
    access.role === view.role &&
    sameContext(view.context, access.context) &&
    granted(access.permissions, permission)
  );
}

// Older services authenticate the actor but omit the new purchasing grants.
// Keep their existing quote screens available, never infer approval rights.
export function canViewPurchasing(
  view: AuthenticatedView | null | undefined,
  access: UserAccessResponse | null | undefined,
) {
  return (
    !!view &&
    !!access &&
    access.role === view.role &&
    sameContext(view.context, access.context) &&
    (view.role === 'Administrator' || access.permissions.purchasing !== false)
  );
}

export function canPreparePurchases(
  view: AuthenticatedView | null | undefined,
  access: UserAccessResponse | null | undefined,
) {
  // Prior services used one grant for both supplier reads and order preparation.
  return (
    canViewPurchasing(view, access) &&
    (view?.role === 'Administrator' || access?.permissions.prepare_purchases !== false)
  );
}

export const permissionLabels = {
  assign_part_types: 'Assign existing part types',
  manage_part_types: 'Add and remove part types and configure planning screens',
  manage_users: 'Manage users',
  submit_suggestions: 'Send suggestions',
  purchasing: 'View supplier prices, quotes and purchase orders',
  prepare_purchases: 'Prepare quotes and purchase orders',
  approve_purchases: 'Approve and issue purchase orders',
  receive_purchases: 'Receive and inspect purchase orders',
  edit_bom_drafts: 'Edit preliminary BOMs',
  release_boms: 'Approve BOM releases, apply engineering changes and manage retirements',
} as const satisfies Record<keyof UserPermissions, string>;

export function grantLabel(key: keyof UserPermissions, permissions: (keyof UserPermissions)[]) {
  return key === 'purchasing' && !permissions.includes('prepare_purchases')
    ? 'View supplier prices, request quotes and prepare purchase orders'
    : permissionLabels[key];
}
