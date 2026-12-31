import type { SystemAccess, SystemChange, SystemSetting } from './generated/types.gen';

export type Rule = Omit<SystemChange, 'expected_revision' | 'expected_context'>;
export type SystemId = Rule['system'];
export const systemCatalog = {
  dispatch: [
    'My Work',
    'Production',
    'Assign operations to employees and record time and progress. Printed Work Orders stay available.',
  ],
  picking: [
    'Pick Lists',
    'Production',
    'Stage, issue and return parts using the same list on screen and on paper.',
  ],
  kanban: [
    'Kanban',
    'Production',
    'Print bin cards and track refill requests. Scanning a card alone does not order stock.',
  ],
  procedures: [
    'Procedures',
    'Engineering',
    'Publish step-by-step work instructions and keep a record of checks.',
  ],
  skills: [
    'Skills',
    'Production',
    'Review training, qualifications and renewals. Only supervisors can review other employees.',
  ],
  planning: [
    'Planning',
    'Production',
    'Compare dates, material needs and work center capacity before changing a plan.',
  ],
  sales: ['Sales Orders', 'Sales', 'Review customer orders, commitments and scheduled deliveries.'],
  'lead-times': [
    'Lead Times',
    'Purchasing',
    'Compare first and final deliveries with actual build times. Purchasing permissions still apply.',
  ],
  documents: [
    'Documents',
    'Engineering',
    'Store approved revisions of drawings, checklists and work instructions.',
  ],
  forms: [
    'Dynamic Forms',
    'Engineering',
    'Create reusable forms and keep completed copies for each job and operation.',
  ],
  'agent-api': [
    'Agent connections',
    'Connections',
    'Authorize read-only lookups for named employees. Their normal data permissions still apply.',
  ],
} as const satisfies Record<SystemId, readonly [string, string, string]>;

export const systemIds = Object.keys(systemCatalog) as SystemId[];
export const modeLabel = { off: 'Off', pilot: 'Selected employees', everyone: 'Everyone' };

export function menuSystems(access?: SystemAccess | null) {
  return new Set(
    Array.isArray(access?.enabled) ? access.enabled.filter((id) => systemIds.includes(id)) : [],
  );
}

export function currentRule(system: SystemId, rows: SystemSetting[]): Rule {
  const saved = rows.find((row) => row.system === system);
  if (!saved) return { system, mode: 'off', members: [], supervisors: [] };
  return { system, mode: saved.mode, members: saved.members, supervisors: saved.supervisors };
}

export function changeAudience(rule: Rule, mode: Rule['mode']): Rule {
  if (rule.mode === mode) return rule;
  return {
    system: rule.system,
    mode,
    members: [],
    supervisors: mode === 'everyone' ? rule.supervisors : [],
  };
}

export function changeRoster(
  rule: Rule,
  sid: string,
  field: 'member' | 'supervisor',
  enabled: boolean,
): Rule {
  const toggle = (items: string[]) =>
    enabled ? [...new Set([...items, sid])] : items.filter((id) => id !== sid);
  if (field === 'member') {
    const members = toggle(rule.members);
    return { ...rule, members, supervisors: rule.supervisors.filter((id) => members.includes(id)) };
  }
  if (rule.mode === 'off' || (rule.mode === 'pilot' && !rule.members.includes(sid))) return rule;
  return { ...rule, supervisors: toggle(rule.supervisors) };
}

export function buildRule({ system, mode, members, supervisors }: Rule): Rule | null {
  if (
    (system === 'agent-api' && mode === 'everyone') ||
    (mode === 'pilot' && (!members.length || supervisors.some((sid) => !members.includes(sid)))) ||
    (mode !== 'pilot' && members.length > 0) ||
    (mode === 'off' && supervisors.length > 0)
  )
    return null;
  return { system, mode, members: [...members].sort(), supervisors: [...supervisors].sort() };
}
