import type { UiKey } from '../interfaceLanguage';

type Requirements = {
  name?: string;
  username?: string;
  temporaryLength?: number;
  windows?: boolean;
  selection?: boolean;
  validLimit?: boolean;
  email?: 'allowed' | 'invalid' | 'domain';
};

/** Return only instructions. Never put an entered value or a credential in a status message. */
export function employeeRequirements(input: Requirements) {
  const reasons: UiKey[] = [];
  if (input.email === 'invalid') reasons.push('Enter a valid work email address.');
  if (input.email === 'domain') reasons.push('Use a work email from one of the listed domains.');
  if (input.name !== undefined && !input.name.trim()) reasons.push('Enter the employee name.');
  if (input.username !== undefined) {
    if (!input.username.trim()) reasons.push('Enter a Companion username.');
    else if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(input.username.trim()))
      reasons.push(
        'Start the username with a letter or number. Use A–Z, 0–9, periods, hyphens or underscores.',
      );
  }
  if (input.temporaryLength !== undefined && input.temporaryLength < 15)
    reasons.push(
      'Enter at least 15 characters for the temporary password or choose Generate password.',
    );
  if (input.windows === false)
    reasons.push(
      'Choose a Windows account or enter the full domain and username separated by a backslash.',
    );
  if (input.selection === false)
    reasons.push('Select at least one available procedure tag for this site or clear the site.');
  if (input.validLimit === false)
    reasons.push(
      'Enter a positive amount with up to two decimal places and a three-letter currency code.',
    );
  return reasons;
}
