import type { AgentConnect, UserAccessResponse } from './generated/types.gen';
export type AgentScope = AgentConnect['scopes'][number];

export const tools = [
  [
    'find_inventory',
    'Find inventory',
    'Part numbers, descriptions, part types and stock on hand.',
    '{"query":"PIN"}',
  ],
  [
    'part_details',
    'View part details',
    'Availability, lead time and its source for one part.',
    '{"part_number":"PIN-3"}',
  ],
  [
    'explain_demand',
    'Explain demand',
    'Demand references, need dates, allocated supply and net need.',
    '{"part_number":"PIN-3"}',
  ],
  [
    'work_order_components',
    'View Work Order components',
    'Direct components and quantities for one assembly. Private assignments stay hidden.',
    '{"part_number":"FRAME-3"}',
  ],
  [
    'find_procedures',
    'Find approved procedures',
    'Matching approved titles, stations and revisions. Requires Procedures output access.',
    '{"query":"Gauge"}',
  ],
  [
    'procedure_steps',
    'Read approved steps',
    'Instructions, checks and warnings for one approved revision. No files or evidence.',
    '{"procedure_id":"GAUGE","revision":"2","start_step":1}',
  ],
  [
    'skills_coverage',
    'Check skills coverage',
    'Skill targets, current qualifications and gaps. Supervisors only. No names or evidence.',
    '{"skill_id":"CLAMP"}',
  ],
  [
    'kanban_card',
    'View a released Kanban card',
    'One part, bin, stock unit, refill amount and label status. Supplier terms stay private.',
    '{"card_id":"BIN-4"}',
  ],
] as const satisfies readonly (readonly [AgentScope, string, string, string])[];

export function permittedTool(access: UserAccessResponse, scope: AgentScope): boolean {
  const systems = access.systems;
  switch (scope) {
    case 'find_procedures':
    case 'procedure_steps':
      return !!systems?.enabled.includes('procedures');
    case 'skills_coverage':
      return !!systems?.enabled.includes('skills') && systems.supervised.includes('skills');
    case 'kanban_card':
      return !!systems?.enabled.includes('kanban');
    case 'find_inventory':
    case 'part_details':
    case 'explain_demand':
    case 'work_order_components':
      return true;
    default:
      return false;
  }
}
export function permittedSelection(access: UserAccessResponse, scopes: readonly AgentScope[]) {
  return !!access.systems?.enabled.includes('agent-api') &&
    scopes.length >= 1 && scopes.length <= 4 &&
    new Set(scopes).size === scopes.length &&
    scopes.every((scope) => permittedTool(access,scope));
}

export const shopScopes: ReadonlySet<AgentScope> = new Set([
  'find_procedures',
  'procedure_steps',
  'skills_coverage',
  'kanban_card',
]);
