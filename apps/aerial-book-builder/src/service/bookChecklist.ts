import { checkBookAccess } from './bookBasis';
import { readServiceBookPdf } from './client';
import { validReportSelection, type ReportSelection } from './reportFiles';

// The service uses the same two-MiB chunks for all retained document originals.
const chunkSize = 2 * 1024 * 1024;

/** In-memory preview only. File retention and Print Submission stay with the desktop. */
export async function readBookPreview(
  selection: ReportSelection,
  signal: AbortSignal,
  onAccessLost: () => void,
) {
  signal.throwIfAborted();
  if (!validReportSelection(selection)) throw new Error('Invalid Book original.');
  const { job_id, context, artifact } = selection;
  const { artifact_id, sha256, byte_length } = artifact;
  const bytes = new Uint8Array(byte_length);
  const deadline = performance.now() + 120_000;
  for (let offset = 0; offset < byte_length; offset += chunkSize) {
    signal.throwIfAborted();
    if (performance.now() >= deadline) throw new Error('Book preview timed out.');
    const reply = await readServiceBookPdf({
      headers: { 'X-PCMRP-Contract': 'companion-v1' },
      body: { job_id, artifact_id, sha256, offset },
      signal,
    });
    signal.throwIfAborted();
    checkBookAccess(reply, context, onAccessLost);
    const { data } = reply;
    const size = Math.min(chunkSize, byte_length - offset);
    if (
      reply.response?.status !== 200 ||
      data?.contract !== 'companion-v1' ||
      data.job_id !== job_id ||
      data.artifact_id !== artifact_id ||
      data.sha256 !== sha256 ||
      data.byte_length !== byte_length ||
      data.offset !== offset ||
      data.next_offset !== (offset + size < byte_length ? offset + size : null) ||
      typeof data.data_base64 !== 'string' ||
      data.data_base64.length !== 4 * Math.ceil(size / 3)
    )
      throw new Error('The Book original could not be verified.');
    const chunk = atob(data.data_base64);
    if (chunk.length !== size) throw new Error('The Book original was incomplete.');
    for (let i = 0; i < size; i++) bytes[offset + i] = chunk.charCodeAt(i);
  }
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  signal.throwIfAborted();
  if (Array.from(hash, (byte) => byte.toString(16).padStart(2, '0')).join('') !== sha256)
    throw new Error('The Book original has changed.');
  return bytes;
}
