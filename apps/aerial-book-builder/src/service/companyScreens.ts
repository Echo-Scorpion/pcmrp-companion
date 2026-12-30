import { workflowLabels } from './workspacePages';
import { workflowScreen } from './workflowScreen';
import type { SystemId } from './companySystems';

// Importing a page must not start it. Call its data hooks only after the employee has opened it.
export const companyScreens = {
  dispatch: workflowScreen(() => import('./EmployeeWork'), workflowLabels['dispatch']),
  sales: workflowScreen(() => import('./SalesOrders'), workflowLabels['sales']),
  documents: workflowScreen(() => import('./ControlledDocuments'), workflowLabels['documents']),
  forms: workflowScreen(() => import('./DynamicForms'), workflowLabels['forms']),
  kanban: workflowScreen(() => import('./Kanban'), workflowLabels['kanban']),
  procedures: workflowScreen(() => import('./Procedures'), workflowLabels['procedures']),
  skills: workflowScreen(() => import('./SkillsMatrix'), workflowLabels['skills']),
  picking: workflowScreen(() => import('./PickLists'), workflowLabels['picking']),
  'lead-times': workflowScreen(() => import('./LeadTimes'), workflowLabels['lead-times']),
  planning: workflowScreen(() => import('./ProductionPlanning'), workflowLabels['planning']),
  'agent-api': workflowScreen(() => import('./AgentConnections'), workflowLabels['agent-api']),
} satisfies Record<SystemId, { preload: () => Promise<unknown> }>;
