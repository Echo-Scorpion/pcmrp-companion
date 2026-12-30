import { record } from '../lib/remoteProtocol';
import type { OriginalPdf } from './generated/types.gen';

export const documentIdentity = /^(?!0{32}$)[0-9a-f]{32}$/;
export const documentDigest = /^[0-9a-f]{64}$/;

/** The shared, closed identity of a retained original; no filesystem authority. */
export function validDocumentOriginal(value: unknown): value is OriginalPdf {
  return (
    record(value) &&
    Object.keys(value).sort().join() ===
      'artifact_id,byte_length,page_count,page_sizes,sha256,version' &&
    value.version === 1 &&
    typeof value.artifact_id === 'string' &&
    documentIdentity.test(value.artifact_id) &&
    typeof value.sha256 === 'string' &&
    documentDigest.test(value.sha256) &&
    typeof value.byte_length === 'number' &&
    Number.isSafeInteger(value.byte_length) &&
    value.byte_length >= 1 &&
    value.byte_length <= 64 * 1024 * 1024 &&
    typeof value.page_count === 'number' &&
    Number.isSafeInteger(value.page_count) &&
    value.page_count >= 1 &&
    value.page_count <= 2000 &&
    Array.isArray(value.page_sizes) &&
    value.page_sizes.length === value.page_count &&
    value.page_sizes.every(
      (size) =>
        Array.isArray(size) &&
        size.length === 2 &&
        size.every((n) => typeof n === 'number' && Number.isFinite(n) && n > 0),
    )
  );
}
