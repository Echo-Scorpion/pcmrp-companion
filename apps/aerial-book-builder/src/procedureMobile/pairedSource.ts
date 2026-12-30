import { pairingTicket } from '../capture/requests';
import { record } from '../lib/remoteProtocol';
import type {
  ProcedureContent,
  SopMobileSource,
  SopMobileSourceQuery,
  SopPhoneView,
  SopReviewers,
  SopMedia,
} from '../service/generated/types.gen';
import {
  CHUNK,
  decode,
  digest,
  encode,
  type SopFiles,
} from '../service/procedureMediaStudio/attachments';
import { inRange } from '../service/procedureMediaStudio/captureBounds';
import { siteRoot } from '../service/procedureSites/site';
import { contentIssue } from '../service/procedureWork';
import { MobileIssue, post } from './requests';

export type PairedSource = {
  ticket: string;
  expected_revision: string;
  expected_status: SopMobileSource['expected_status'];
  content: ProcedureContent;
  approvers: string[];
  files: SopFiles;
};

export function pairedLocation(content: ProcedureContent, access: SopReviewers) {
  const [first, ...parts] = (content.folder ?? '').split('/');
  const site = access.sites?.find((name) => siteRoot(name) === siteRoot(first)) ?? '';
  if (access.sites && !site) throw new MobileIssue('access');
  return {
    site,
    folder: access.sites ? parts.map((name) => name.trim()).join(' / ') : (content.folder ?? ''),
    tags: content.tags?.join(', ') ?? '',
  };
}

function attachments(content: ProcedureContent) {
  const files = new Map<string, SopMedia>();
  let total = 0;
  for (const step of content.steps) {
    const items = step.media ?? [];
    // Older revisions can hold a separate inline photo plus six stored files.
    if (!Array.isArray(items) || items.length > 6) throw new MobileIssue('media');
    for (const media of items) {
      const { mime, sha256, size, duration_ms } = media;
      const known = files.get(sha256);
      const photo = mime === 'image/png' || mime === 'image/jpeg';
      total += size;
      if (
        !/^[a-f0-9]{64}$/.test(sha256) ||
        !inRange(size, 1, photo ? 120000 : 8388608) ||
        (photo
          ? duration_ms != null
          : !['video/webm', 'video/mp4'].includes(mime) || !inRange(duration_ms ?? 0, 1, 59999)) ||
        total > 24 * 1024 * 1024 ||
        (known && (known.size !== size || known.mime !== mime || known.duration_ms !== duration_ms))
      )
        throw new MobileIssue('media');
      files.set(sha256, media);
    }
  }
  return files;
}

export async function openRevision(
  ticket: string,
  pair: SopPhoneView,
  signal: AbortSignal,
  progress: (at: number, count: number) => void,
  send: typeof fetch = fetch,
): Promise<PairedSource> {
  if (
    !pair.edit_revision ||
    pair.state !== 'waiting' ||
    pair.step !== null ||
    !pairingTicket('#pair=' + ticket)
  )
    throw new MobileIssue('access');
  const query: SopMobileSourceQuery = { expected_context: pair.context, ticket };
  async function read(body: SopMobileSourceQuery) {
    return (await post(
      'edit-source',
      JSON.stringify(body),
      signal,
      send,
      pair.context,
    )) as unknown as SopMobileSource;
  }
  const first = await read(query);
  const { content, approvers = [], expected_revision, expected_status } = first;
  if (
    !content ||
    !record(content) ||
    first.piece ||
    !expected_status ||
    !['draft', 'reviewing', 'approved', 'returned'].includes(expected_status) ||
    typeof expected_revision !== 'string' ||
    !/^[1-9][0-9]{0,18}$/.test(expected_revision) ||
    content.language !== pair.language ||
    !Array.isArray(content.steps) ||
    !Array.isArray(approvers) ||
    approvers.some((sid) => typeof sid !== 'string' || !sid.trim()) ||
    new Set(approvers).size !== approvers.length ||
    (approvers.length && approvers.length !== (content.signoffs ?? 1))
  )
    throw new MobileIssue('invalid');
  try {
    if (contentIssue(content)) throw new MobileIssue('invalid');
  } catch {
    throw new MobileIssue('invalid');
  }
  const files: SopFiles = {};
  const used = attachments(content);
  const count = Array.from(used.values()).reduce((n, file) => n + Math.ceil(file.size / CHUNK), 0);
  let at = 0;
  for (const [sha256, media] of used) {
    const pieces: BlobPart[] = [];
    for (let part = 0; part * CHUNK < media.size; part++) {
      signal.throwIfAborted();
      progress(++at, count);
      const chunk = await read({ ...query, sha256, part });
      if (
        chunk.expected_revision !== expected_revision ||
        chunk.expected_status !== expected_status
      )
        throw new MobileIssue('changed');
      const { piece } = chunk;
      if (
        chunk.content ||
        !piece ||
        piece.part !== part ||
        piece.sha256 !== sha256 ||
        piece.size !== media.size ||
        typeof piece.data !== 'string' ||
        piece.data.length > 240000
      )
        throw new MobileIssue('media');
      try {
        const bytes = decode(piece.data);
        if (
          bytes.length !== Math.min(CHUNK, media.size - part * CHUNK) ||
          encode(bytes) !== piece.data
        )
          throw new MobileIssue('media');
        pieces.push(bytes);
      } catch {
        throw new MobileIssue('media');
      }
    }
    const file = new Blob(pieces, { type: media.mime });
    if (file.size !== media.size || (await digest(file)) !== sha256) throw new MobileIssue('media');
    signal.throwIfAborted();
    files[sha256] = file;
  }
  return { ticket, expected_revision, expected_status, content, approvers, files };
}
