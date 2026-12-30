import { readCapacityOccupied } from './readCapacity';
import type { UiKey } from './interfaceLanguage';

const connection =
  'Could not reach Companion. Check your connection and refresh Inventory. If it is still offline, report OP-CONNECT.';
const denied =
  'Access was refused. Ask a Companion administrator to review your access in Settings, then reopen Companion. Reference OP-ACCESS.';
const signInGuidance =
  'Check your username and password. An expired temporary password can be reset in Settings.';
const unknown =
  'Companion could not confirm this request. Give support the running version, time and reference OP-UNKNOWN.';

export function inventoryProblem(status?: number, error?: unknown) {
  if (status === 401)
    return 'Sign in to Companion again to renew your session. Reference OP-SIGNIN.';
  if (status === 403) return denied;
  if (status === 426)
    return 'Check the running version in Companion updates. Ask support to confirm compatibility. Reference OP-VERSION.';
  if (readCapacityOccupied(error, status))
    return 'Companion is busy. Wait for the next Inventory check. Reference OP-BUSY.';
  if (status === 503)
    return 'The service is unavailable. Check your connection and refresh Inventory. If this continues, report OP-SERVICE.';
  if (error === 'Pilot service request failed; no automatic retry') return connection;
  return unknown;
}

// Accept only exact account messages, including the short form of the native 401.
// A Windows or transport exception must never become operator-visible text.
export function accountProblem(error: unknown): UiKey {
  const message = error instanceof Error ? error.message : error;
  switch (message) {
    case 'Check your username and password.':
    case signInGuidance:
      return signInGuidance;
    case 'Too many attempts. Wait five minutes and try again.':
    case 'Check the account details. Choose a different password of 15 to 128 characters.':
    case 'Another sign-in is in progress. Try again in a moment.':
    case 'Companion is still busy signing people in. Please try again.':
    case 'Company sign-in is unavailable. Check your connection and try again.':
    case 'Could not verify the company sign-in. Please start again.':
    case 'Company sign-in cancelled.':
    case 'Company sign-in expired. Please try again.':
    case 'Your company account needs access to Companion. Ask your administrator.':
    case 'Sign in with your company account and complete the second verification step.':
      return message;
    case 'This account does not currently have access. Ask your Companion administrator to check it in Settings.':
      return denied;
    case 'Could not reach the Companion service. Check your office connection and try again.':
      return 'Check your connection before signing in again. If the service is still unreachable, report OP-CONNECT.';
    case 'This service does not offer employee sign-in.':
      return 'Ask your administrator to confirm which sign-in method this service supports. Reference OP-SIGNIN.';
    case 'Windows could not access the saved Companion sign-in.':
      return 'Ask support to check your Windows profile on this computer. Reference OP-PROFILE.';
    default:
      return unknown;
  }
}
