import type { UiKey, UiText } from './index';

export type UiValues = Readonly<Record<string, string | number>>;

// Process only placeholders in the owned template, once. Record text can
// contain braces or replacement characters and always remains literal.
export function formatUi(template: string, values: UiValues) {
  return template.replace(/\{(\w+)\}/g, (token, name: string) =>
    Object.hasOwn(values, name) ? String(values[name]) : token,
  );
}

// Only opt-in, application-owned messages are language keys. Service text,
// filenames and records remain literal even if they match an interface label.
export class UiFailure extends Error {
  readonly label: UiKey;
  readonly values?: UiValues;
  constructor(label: UiKey, values?: UiValues) {
    super(values ? formatUi(label, values) : label);
    this.label = label;
    this.values = values;
  }
}

export function issueText(issue: string | Error, t: UiText) {
  if (typeof issue === 'string') return issue;
  if (!(issue instanceof UiFailure)) return issue.message;
  const template = t(issue.label);
  return issue.values ? formatUi(template, issue.values) : template;
}
