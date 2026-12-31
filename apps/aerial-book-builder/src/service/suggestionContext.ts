import { type Workflow, workflowLabels } from './workspacePages';

import type { SettingsSection } from './ServiceSettings';

export const suggestionTasks = {
  find: 'Searching or browsing',
  edit: 'Creating or editing',
  check: 'Reviewing or approving',
  print: 'Printing or exporting',
  share: 'Saving or uploading',
  navigate: 'Moving between screens',
} as const;

const settingsAreas = {
  users: 'Users',
  types: 'Part types',
  printing: 'Printing',
  navigation: 'Navigation',
  suggestions: 'Suggestions',
  systems: 'Systems',
  tags: 'Tags',
  'document-types': 'Document types',
  workstations: 'Workstations',
  integrations: 'Integrations',
} as const;

export type SuggestionDetails = {
  previous?: Workflow;
  role?: 'Administrator' | 'Operator';
  section?: SettingsSection;
  work?: 'draft' | 'pending';
  task?: keyof typeof suggestionTasks;
};

/** Only fixed labels. Never read a route, a record, form contents, an account identifier or a screen image. */
export function suggestionContext(
  screen: Workflow,
  version?: string,
  comparison = false,
  { previous, role, section, work, task }: SuggestionDetails = {},
) {
  if (!Object.hasOwn(workflowLabels, screen)) return '';
  const area =
    screen === 'quotes' && comparison
      ? ', comparison'
      : screen === 'settings' && section && Object.hasOwn(settingsAreas, section)
        ? ', ' + settingsAreas[section]
        : '';
  return [
    workflowLabels[screen] + area,
    typeof version === 'string' && /^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(version)
      ? 'Companion ' + version
      : '',
    role === 'Operator' || role === 'Administrator' ? role : '',
    previous && previous !== screen && Object.hasOwn(workflowLabels, previous)
      ? 'From ' + workflowLabels[previous]
      : '',
    work === 'pending' ? 'Awaiting confirmation' : work === 'draft' ? 'Draft open' : '',
    task && Object.hasOwn(suggestionTasks, task) ? suggestionTasks[task] : '',
  ]
    .filter(Boolean)
    .join(' · ');
}

export function suggestionText(message: string, context: string) {
  const trimmed = message.trim();
  const text = context ? context + '\n\n' + trimmed : trimmed;
  const length = Array.from(text).length;
  return { text, length, valid: !!trimmed && length <= 4000 };
}
