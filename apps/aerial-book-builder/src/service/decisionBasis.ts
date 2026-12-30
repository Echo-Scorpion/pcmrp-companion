import type { LibrarySelection, LibraryStatusResponse } from './generated/types.gen';
import type { SupplierTerms } from './purchasingSupplierLookup';

type SupplierEvidence = Pick<SupplierTerms, 'partno' | 'captured_at' | 'stale' | 'status'>;
export type SupplierCapture = SupplierEvidence | null;

export function supplierCapture(part: string, terms: SupplierEvidence | null): SupplierCapture {
  if (
    !terms ||
    terms.partno !== part.trim().toUpperCase() ||
    typeof terms.captured_at !== 'string' ||
    !Number.isFinite(Date.parse(terms.captured_at)) ||
    typeof terms.stale !== 'boolean' ||
    (terms.status !== 'available' && terms.status !== 'no_match')
  )
    return null;
  // Catalog evidence never needs addresses, prices or supplier identities.
  const { partno, captured_at, stale, status } = terms;
  return { partno, captured_at, stale, status };
}

export function catalogBasis(records: SupplierCapture[]) {
  let oldest: string | null = null;
  let current = 0,
    stale = 0,
    missing = 0,
    unlisted = 0;
  for (const term of records) {
    if (!term) {
      missing++;
      continue;
    }
    if (!oldest || Date.parse(term.captured_at) < Date.parse(oldest)) oldest = term.captured_at;
    if (term.stale) stale++;
    else if (term.status === 'no_match') unlisted++;
    else current++;
  }
  return { oldest, current, stale, missing, unlisted };
}

type DrawingCheck = {
  published: LibraryStatusResponse | null;
  state: 'idle' | 'reading' | 'failed';
};
export const initialDrawingCheck: DrawingCheck = { published: null, state: 'idle' };

// Leaving the page cannot turn stale evidence back into a successful check.
export function drawingCheck(
  previous: DrawingCheck,
  event: 'reading' | 'failed' | 'denied' | 'leave' | LibraryStatusResponse,
): DrawingCheck {
  if (typeof event === 'object') return { state: 'idle', published: event };
  if (event === 'denied') return { state: 'failed', published: null };
  if (event === 'leave')
    return previous.state === 'reading' ? { ...previous, state: 'failed' } : previous;
  return { ...previous, state: event };
}

type LibraryEvidence = Pick<
  LibraryStatusResponse,
  'configured' | 'generation_id' | 'resource_id' | 'observed_at'
>;
export function drawingBasis(
  reviewed: LibrarySelection | null | undefined,
  published: LibraryEvidence | null,
) {
  if (reviewed === null) return 'absent';
  if (
    !reviewed ||
    !published?.configured ||
    !published.generation_id ||
    !published.resource_id ||
    !published.observed_at ||
    !Number.isFinite(Date.parse(published.observed_at))
  )
    return 'unknown';
  return reviewed.resource_id === published.resource_id &&
    reviewed.generation_id === published.generation_id
    ? 'matched'
    : 'changed';
}
