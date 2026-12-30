import { canonicalUuid, sameContext } from '../lib/remoteProtocol';
import { sidecarCall } from '../hooks/useSidecar';
import { readBomWorkspace } from './engineeringWorkspaceClient';
import type {
  DrawingBasis,
  DrawingCopiesResult,
  DrawingCopyReview,
  DrawingEdition,
  DrawingOriginal,
  DrawingReference,
  DrawingRelease,
  DrawingReviewResult,
  ServiceContext,
} from './generated/types.gen';

export type DrawingAuthority = { context: ServiceContext; onAccessLost: () => void };
export type DrawingSelection = DrawingReference & { context: ServiceContext };
export type CheckedCopy = DrawingCopyReview & { verified: boolean };
export type CopyCheck = Pick<
  DrawingCopiesResult,
  'resource_id' | 'generation_id' | 'observed_at' | 'checked_at'
> & {
  rows: CheckedCopy[];
};
const invalid = 'The drawing references could not be verified. Refresh and check again.';
const hash = /^[a-f0-9]{64}$/;
function label(value: unknown) {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.trim() === value &&
    !/[\p{Cc}]/u.test(value)
  );
}
function date(value: unknown) {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}
function reference(value: DrawingReference) {
  return (
    !!value &&
    canonicalUuid(value.resource_id) &&
    value.resource_id !== '00000000-0000-0000-0000-000000000000' &&
    hash.test(value.generation_id) &&
    hash.test(value.sha256) &&
    label(value.item_id) &&
    value.item_id.length <= 512 &&
    Number.isSafeInteger(value.byte_length) &&
    value.byte_length > 0 &&
    value.byte_length <= 64 * 1024 * 1024
  );
}
function original(value: DrawingOriginal) {
  return (
    reference(value) &&
    label(value.filename) &&
    !/[/\\]/.test(value.filename) &&
    Number.isSafeInteger(value.page_count) &&
    value.page_count > 0
  );
}
function edition(value: DrawingEdition) {
  return (
    !!value &&
    label(value.drawing_number) &&
    label(value.drawing_revision) &&
    label(value.part_number)
  );
}
function basis(value: DrawingBasis) {
  return (
    !!value &&
    typeof value.description === 'string' &&
    typeof value.source_revision === 'string' &&
    typeof value.serial_scope === 'string' &&
    (value.bom_revision === null || label(value.bom_revision)) &&
    (value.effective_date === null || date(value.effective_date))
  );
}

export function drawingReference({
  resource_id,
  generation_id,
  item_id,
  sha256,
  byte_length,
}: DrawingReference): DrawingReference {
  return { resource_id, generation_id, item_id, sha256, byte_length };
}

export function sameOriginal(a: DrawingReference, b: DrawingReference) {
  return (
    a.resource_id === b.resource_id &&
    a.item_id === b.item_id &&
    a.sha256 === b.sha256 &&
    a.byte_length === b.byte_length
  );
}

export function sameDrawing(a: DrawingReference, b: DrawingReference) {
  return a.generation_id === b.generation_id && sameOriginal(a, b);
}

export function sameRelease(a: DrawingRelease, b: DrawingRelease) {
  return (
    a.part_number === b.part_number &&
    a.drawing_number === b.drawing_number &&
    a.drawing_revision === b.drawing_revision &&
    a.approved_at === b.approved_at &&
    a.published_at === b.published_at &&
    sameDrawing(a.original, b.original)
  );
}

export function checkedReview(result: DrawingReviewResult, part: string, publishedOnly: boolean) {
  const { release, review_token, attention } = result;
  if (
    result.action !== 'drawing_review' ||
    result.part_number !== part ||
    (publishedOnly && (review_token !== null || result.basis !== null || attention !== null)) ||
    (result.basis !== null && !basis(result.basis)) ||
    (review_token !== null && (!hash.test(review_token) || !result.basis)) ||
    (attention !== null && !['recheck', 'withdrawn', 'future'].includes(attention)) ||
    (release !== null &&
      (!edition(release) ||
        release.part_number !== part ||
        !basis(release.basis) ||
        !original(release.original) ||
        !date(release.approved_at) ||
        (release.published_at !== null && !date(release.published_at)) ||
        (publishedOnly && !release.published_at) ||
        ![
          'explicit_exclusion',
          'purchased_raw_material',
          'custom_file',
          'part_match',
          'multiple_matches',
          'different_file',
          'not_matched',
        ].includes(release.print_basis)))
  )
    throw new Error(invalid);
  return result;
}

export async function reviewDrawing(
  owner: DrawingAuthority,
  part: string,
  signal: AbortSignal,
  publishedOnly = true,
) {
  const result = await readBomWorkspace(
    owner,
    { action: 'drawing_review', part_number: part, published_only: publishedOnly },
    signal,
  );
  signal.throwIfAborted();
  return checkedReview(result, part, publishedOnly);
}

function checkedRow(row: DrawingCopyReview, saved: DrawingReference) {
  if (
    !row ||
    !reference(row.saved) ||
    !sameDrawing(row.saved, saved) ||
    (row.filename !== null && (!label(row.filename) || /[/\\]/.test(row.filename))) ||
    (row.current !== null &&
      (!original(row.current) || row.current.resource_id !== saved.resource_id)) ||
    (row.edition !== null && !edition(row.edition)) ||
    (row.replacement !== null &&
      (!edition(row.replacement) ||
        !row.edition ||
        row.edition.part_number !== row.replacement.part_number ||
        row.edition.drawing_number !== row.replacement.drawing_number))
  )
    throw new Error(invalid);
  switch (row.outcome) {
    case 'unchanged':
      if (
        !row.current ||
        !sameOriginal(row.current, saved) ||
        row.edition?.drawing_revision !== row.replacement?.drawing_revision
      )
        throw new Error(invalid);
      break;
    case 'changed':
      if (
        !row.current ||
        row.edition ||
        row.replacement ||
        row.current.item_id !== saved.item_id ||
        sameOriginal(row.current, saved)
      )
        throw new Error(invalid);
      break;
    case 'superseded':
      if (!row.current || !row.edition || !row.replacement) throw new Error(invalid);
      break;
    case 'unverified':
    case 'missing':
    case 'no_release':
    case 'ambiguous':
      if (row.current || row.replacement) throw new Error(invalid);
      break;
    default:
      throw new Error(invalid);
  }
  return row;
}

export async function checkCopies(
  owner: DrawingAuthority,
  library: Pick<DrawingReference, 'generation_id' | 'resource_id'>,
  signal: AbortSignal,
  previous?: DrawingReference[],
): Promise<CopyCheck> {
  const { context } = owner;
  const { resource_id, generation_id } = library;
  try {
    let references = previous;
    if (!references) {
      const result = await sidecarCall<{ context: ServiceContext; copies: DrawingSelection[] }>(
        'service.drawing.copies',
        context,
      );
      signal.throwIfAborted();
      if (
        !sameContext(context, result.context) ||
        !Array.isArray(result.copies) ||
        result.copies.length > 64 ||
        result.copies.some(
          (ref) =>
            !reference(ref) ||
            !sameContext(ref.context, context) ||
            ref.resource_id !== resource_id,
        )
      )
        throw new Error(invalid);
      references = result.copies.map(drawingReference);
      if (new Set(references.map((ref) => JSON.stringify(ref))).size !== references.length)
        throw new Error(invalid);
    }
    const rows: CheckedCopy[] = [];
    let checked_at = '';
    let observed_at = '';
    for (let offset = 0; offset < references.length; offset += 8) {
      const copies = references.slice(offset, offset + 8).map(drawingReference);
      const result = await readBomWorkspace(
        owner,
        { action: 'drawing_copies', resource_id, generation_id, copies },
        signal,
      );
      signal.throwIfAborted();
      if (
        result.generation_id !== generation_id ||
        result.resource_id !== resource_id ||
        !date(result.checked_at) ||
        !date(result.observed_at) ||
        !Array.isArray(result.rows) ||
        result.rows.length !== copies.length
      )
        throw new Error(invalid);
      for (const [index, saved] of copies.entries()) {
        const row = checkedRow(result.rows[index], saved);
        let verified = false;
        try {
          const status = await sidecarCall<{ available: boolean }>('service.drawing.status', {
            context,
            ...saved,
          });
          verified = status.available === true;
        } catch (error) {
          if (String(error) === 'Shared drawing access unavailable') throw error;
        }
        signal.throwIfAborted();
        rows.push({ ...row, verified });
      }
      checked_at = result.checked_at;
      observed_at = result.observed_at;
    }
    return { resource_id, generation_id, checked_at, observed_at, rows };
  } catch (error) {
    signal.throwIfAborted();
    if (String(error) === 'Shared drawing access unavailable') owner.onAccessLost();
    throw new Error(invalid);
  }
}
