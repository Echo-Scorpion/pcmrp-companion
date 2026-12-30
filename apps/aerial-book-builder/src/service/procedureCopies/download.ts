import { sidecarCall } from '../../hooks/useSidecar';
import type { UiKey } from '../interfaceLanguage';
import { UiFailure } from '../interfaceLanguage/issue';

export const passwordHint =
  'Use 12 to 64 characters. Use English letters, numbers or symbols. Put spaces only between words.';

export function validPdfPassword(value: string) {
  return /^[ -~]{12,64}$/.test(value) && value.trim() === value;
}

type Result = { saved: boolean; changed?: boolean; protected?: boolean };

// This is deliberately outside the command ledger, generic service client and draft cache.
export async function downloadPdf(
  selection: Record<string, unknown>,
  password: string | undefined,
  problem: UiKey,
): Promise<Result> {
  const protect = password !== undefined;
  if (protect && !validPdfPassword(password)) throw new UiFailure(passwordHint);
  try {
    const result = await sidecarCall<Result>(
      'service.procedure.save-pdf',
      protect ? { ...selection, password } : selection,
    );
    if (
      typeof result?.saved !== 'boolean' ||
      (result.changed !== undefined && typeof result.changed !== 'boolean') ||
      (result.protected !== undefined && typeof result.protected !== 'boolean') ||
      (result.saved && (result.changed || (result.protected === true) !== protect))
    )
      throw new Error();
    return result;
  } catch {
    // Native or transport errors must never reach the page with request details.
    throw new UiFailure(
      protect
        ? 'Could not save the protected PDF. Refresh, check access and choose a new file name.'
        : problem,
    );
  }
}
