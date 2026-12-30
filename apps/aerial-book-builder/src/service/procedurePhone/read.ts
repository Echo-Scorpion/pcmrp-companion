import type {
  SopCaptureView,
  SopCaptureQuery,
  SopCaptureScope,
  SopMedia,
} from '../generated/types.gen';
import { UiFailure } from '../interfaceLanguage/issue';
import { CHUNK, decode, digest, encode, type SopFiles } from '../procedureMediaStudio/attachments';
import { checkRows, inRange } from '../procedureMediaStudio/captureBounds';

type Read = (
  query: Omit<SopCaptureQuery, 'expected_context'>,
  signal: AbortSignal,
) => Promise<SopCaptureView>;
export type Target = { scope: SopCaptureScope; pair_id: string };
const missing = 'This phone link is unavailable. Reopen the draft or make a new code.';
const incomplete = 'The transfer is incomplete. Check your phone and try again.';

export function offer(view: SopCaptureView) {
  if (view.state === 'unavailable') return null;
  const { pair_id, ticket_sha256, qr } = view;
  if (
    view.state !== 'offer' ||
    !ticket_sha256 ||
    !/^[a-f0-9]{64}$/.test(ticket_sha256) ||
    pair_id !== 'C' + ticket_sha256.slice(0, 24).toUpperCase() ||
    !Array.isArray(qr) ||
    !inRange(qr.length, 21, 57) ||
    qr.length % 4 !== 1 ||
    qr.some((row) => row.length !== qr.length || !/^[01]+$/.test(row))
  )
    throw new UiFailure(missing);
  return { pair_id, ticket_sha256, qr };
}
function active(target: Target, view: SopCaptureView) {
  if (
    view.pair_id !== target.pair_id ||
    !inRange(view.remaining_seconds ?? 0, 1, 900) ||
    !view.expires_at ||
    !Number.isFinite(Date.parse(view.expires_at))
  )
    throw new UiFailure(missing);
}
export function checkStatus(target: Target, view: SopCaptureView) {
  active(target, view);
  if (target.scope.edit_revision) {
    if (
      view.rows ||
      view.piece ||
      !(
        (view.state === 'waiting' && !view.saved_revision) ||
        (view.state === 'ready' &&
          view.saved_revision === String(BigInt(target.scope.expected_revision) + 1n))
      )
    )
      throw new UiFailure(incomplete);
    return view;
  }
  if (
    view.saved_revision ||
    !['ready', 'waiting', 'sending'].includes(view.state) ||
    view.piece ||
    (view.state === 'ready' ? !view.rows || checkRows(target.scope, view.rows) : !!view.rows)
  )
    throw new UiFailure(incomplete);
  return view;
}

export async function readPacket(
  target: Target,
  status: SopCaptureView,
  read: Read,
  signal: AbortSignal,
  progress: (current: number, total: number) => void,
) {
  signal.throwIfAborted();
  const { rows, expires_at } = checkStatus(target, status);
  if (!rows) throw new UiFailure(incomplete);
  const unique = new Map<string, SopMedia>();
  for (const row of rows) for (const media of row.media ?? []) unique.set(media.sha256, media);
  const total = Array.from(unique.values()).reduce(
    (sum, item) => sum + Math.ceil(item.size / CHUNK),
    0,
  );
  const files: SopFiles = {};
  let index = 0;
  for (const [sha256, media] of unique) {
    const parts: BlobPart[] = [];
    for (let part = 0; part * CHUNK < media.size; part++) {
      signal.throwIfAborted();
      progress(++index, total);
      const reply = await read({ ...target, sha256, part }, signal);
      signal.throwIfAborted();
      active(target, reply);
      const { piece } = reply;
      if (
        reply.state !== 'ready' ||
        reply.expires_at !== expires_at ||
        !piece ||
        piece.part !== part ||
        piece.sha256 !== sha256 ||
        piece.size !== media.size ||
        !piece.data ||
        piece.data.length > 240_000
      )
        throw new UiFailure(incomplete);
      try {
        const bytes = decode(piece.data);
        if (
          bytes.length !== Math.min(CHUNK, media.size - part * CHUNK) ||
          encode(bytes) !== piece.data
        )
          throw new UiFailure(incomplete);
        parts.push(bytes);
      } catch {
        throw new UiFailure(incomplete);
      }
    }
    const file = new Blob(parts, { type: media.mime });
    if (file.size !== media.size || (await digest(file)) !== sha256)
      throw new UiFailure(incomplete);
    signal.throwIfAborted();
    files[sha256] = file;
  }
  return files;
}
