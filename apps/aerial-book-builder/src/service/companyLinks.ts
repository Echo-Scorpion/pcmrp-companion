import { createContext } from 'react';
import type { SystemId } from './companySystems';
import type { ControlledSystem, WorkSelection } from './controlledClient';
import type { ControlledScope, DispatchSource } from './generated/types.gen';
import type { InventorySession } from './inventorySession';
import type { ProcedureLink } from './leanHooks';
import type { CourseReview, SkillReview } from './skillsClient';
import type { Workflow } from './workspacePages';

// Only the identity travels. The destination loads its own authorized view each time.
export type CompanyTarget =
  | { page: 'dispatch'; initialJobId: string; initialOperation?: number }
  | { page: 'picking'; jobId: string }
  | ({ page: 'procedures' } & ProcedureLink)
  | { page: 'skills'; lessonCode: string }
  | { page: 'skills'; employeeId: string }
  | { page: 'skills'; skillReview: SkillReview }
  | { page: 'skills'; courseReview: CourseReview }
  | { page: 'kanban'; partNumber: string }
  | { page: 'lead-times'; initialSearch: string }
  | { page: ControlledSystem; target: ControlledScope; initialSelection?: WorkSelection };

export type CompanyLink = { from?: SystemId; target: CompanyTarget };
export const CompanyNavigation = createContext<{
  session: InventorySession;
  enabled: readonly SystemId[];
  current: Workflow;
  open: (target: CompanyTarget, origin?: CompanyTarget) => void;
} | null>(null);

export function canFollow(link: CompanyLink, enabled: readonly SystemId[]) {
  return (!link.from || enabled.includes(link.from)) && enabled.includes(link.target.page);
}
export function destinationProps(page: SystemId, link?: CompanyTarget) {
  if (!link || page !== link.page) return {};
  const { page: _destination, ...props } = link;
  return props;
}

type Source = Pick<DispatchSource, 'part_number' | 'revision'> & {
  demand: Pick<DispatchSource['demand'], 'serial' | 'sales_order'>;
};
export function assignmentScope(
  job: string,
  source: Source,
  operation: number,
  name: string,
): ControlledScope {
  const { serial, sales_order } = source.demand;
  // Job and step number are immutable together. Never cut an operation name
  // to make it fit a form key. The complete label stays on the traveler.
  const description = operation + ' · ' + name.trim();
  return {
    part: source.part_number,
    job,
    operation: description.length <= 120 ? description : 'Operation ' + operation,
    ...(source.revision?.trim() ? { bom_revision: source.revision } : {}),
    ...(serial ? { serial } : {}),
    ...(sales_order ? { order_number: sales_order } : {}),
  };
}
