import type { SystemId } from '../companySystems';
import type { UserAccessResponse, UserPermissions } from '../generated/types.gen';
import { hasPermission, permissionLabels } from '../userAccess';
import { systemAccessFor } from '../workspaceShortcuts';

type Duty = keyof UserPermissions | `supervise:${SystemId}`;
export type GuideRequirement = SystemId | Duty;

// Keep the menu's ordered page list intact for the library. A plain list (for
// example, when signed out) carries no authority for a restricted course.
export type GuideAccess = readonly SystemId[] & { readonly duties?: readonly Duty[] };

export function guideAccessFor(access?: UserAccessResponse | null) {
  const systems = systemAccessFor(access);
  const duties: Duty[] = [];
  for (const system of systems) {
    if (access?.systems?.supervised.includes(system)) duties.push(`supervise:${system}`);
  }
  for (const key of Object.keys(permissionLabels) as (keyof UserPermissions)[]) {
    if (hasPermission(access, access, key)) duties.push(key);
  }
  return Object.assign(systems, { duties });
}
