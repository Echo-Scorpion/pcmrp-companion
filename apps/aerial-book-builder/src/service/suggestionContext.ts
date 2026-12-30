import { type Workflow, workflowLabels } from './workspacePages';

/** Never derive feedback context from content, navigation history or a URL. */
export function suggestionContext(screen: Workflow, version?: string, comparison = false) {
  if (!Object.hasOwn(workflowLabels, screen)) return '';
  const area = screen === 'quotes' && comparison ? ', comparison' : '';
  const build =
    version && /^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(version) ? ' · Companion ' + version : '';
  return workflowLabels[screen] + area + build;
}

export function suggestionText(message: string, context: string) {
  const trimmed = message.trim();
  const text = context ? context + '\n\n' + trimmed : trimmed;
  const length = Array.from(text).length;
  return { text, length, valid: !!trimmed && length <= 4000 };
}
