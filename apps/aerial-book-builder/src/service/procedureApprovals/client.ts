import { sameContext } from '../../lib/remoteProtocol';
import { downloadPdf } from '../procedureCopies/download';
import { sopApprovalPdfs } from '../generated/sdk.gen';
import type {
  SopApprovalPdfItem,
  SopApprovalPdfs,
  SopApprovalPdfsQuery,
  SopMedia,
} from '../generated/types.gen';
import type { UiKey } from '../interfaceLanguage';
import { UiFailure } from '../interfaceLanguage/issue';
import { leanRead, type LeanOwner } from '../leanClient';
import { decode, digest } from '../procedureMediaStudio/attachments';
import { languageCode } from '../procedureWork';

type Reference = Pick<SopApprovalPdfsQuery, 'procedure_id' | 'revision'>;
type Selected = { record: SopApprovalPdfs; item: SopApprovalPdfItem };
const read = leanRead<SopApprovalPdfsQuery, SopApprovalPdfs>(sopApprovalPdfs);
const maxFile = 8 * 1024 * 1024;
const hash = /^[a-f0-9]{64}$/;
const version = (v: string) =>
  typeof v === 'string' && /^[1-9]\d{0,18}$/.test(v) && BigInt(v) <= 9223372036854775807n;
const invalid = () =>
  new UiFailure('The approval PDF could not be verified. Refresh the record and try again.');

function permitted(owner: LeanOwner, signal: AbortSignal) {
  signal.throwIfAborted();
  if (owner.procedures && owner.supervise && owner.valid()) return;
  owner.lost();
  throw new UiFailure('Reopen Procedures to check your access.');
}

function checked(record: SopApprovalPdfs, key: Reference) {
  const { previous_revision: previous, next_revision: next, state, revision } = record;
  if (
    record.procedure_id !== key.procedure_id ||
    revision !== key.revision ||
    !version(revision) ||
    (previous !== null && (!version(previous) || BigInt(previous) >= BigInt(revision))) ||
    (next !== null && (!version(next) || BigInt(next) <= BigInt(revision))) ||
    !state ||
    typeof state.held !== 'boolean' ||
    state.archived !== (state.current === null) ||
    (state.current !== null &&
      (!version(state.current) || BigInt(state.current) < BigInt(revision))) ||
    !Number.isFinite(Date.parse(record.approved_at)) ||
    !Array.isArray(record.items)
  )
    throw invalid();
}

function match(a: SopApprovalPdfItem, b: SopApprovalPdfItem) {
  return (
    !!a &&
    a.language === b.language &&
    a.volume === b.volume &&
    a.pages === b.pages &&
    a.size === b.size &&
    a.sha256 === b.sha256 &&
    a.source_sha256 === b.source_sha256
  );
}

function verifyAttachments(owner: LeanOwner, record: SopApprovalPdfs) {
  if (record.attachments == null) return;
  if (!Array.isArray(record.attachments)) throw invalid();
  let last = 0;
  for (const row of record.attachments) {
    const source = row?.document_source;
    if (
      !row ||
      !Number.isInteger(row.step) ||
      row.step <= last ||
      row.step > 40 ||
      !Array.isArray(row.media) ||
      row.media.length > 7 ||
      !row.captions ||
      (!row.media.length && !source)
    )
      throw invalid();
    last = row.step;
    if (
      source &&
      (!owner.documents ||
        !version(source.revision) ||
        !hash.test(source.sha256) ||
        !/^[A-Z0-9][A-Z0-9_.-]{0,39}$/.test(source.code) ||
        !Number.isInteger(source.page) ||
        source.page < 1 ||
        source.page > 64 ||
        (source.manual && source.page !== 1))
    )
      throw invalid();
    for (const media of row.media) {
      if (
        !media ||
        !hash.test(media.sha256) ||
        !['image/jpeg', 'image/png', 'video/mp4', 'video/webm'].includes(media.mime) ||
        !['good', 'bad', 'show'].includes(media.role) ||
        typeof media.alt !== 'string' ||
        !Number.isInteger(media.size) ||
        media.size < 1 ||
        media.size > maxFile ||
        (media.mime.startsWith('video/')
          ? !media.duration_ms ||
            !Number.isInteger(media.duration_ms) ||
            media.duration_ms >= 60000 ||
            media.duration_ms < 1
          : media.duration_ms != null || media.size > 120000)
      )
        throw invalid();
    }
    for (const [language, captions] of Object.entries(row.captions)) {
      if (
        !languageCode.test(language) ||
        !Array.isArray(captions) ||
        captions.length !== row.media.length ||
        captions.some((text) => typeof text !== 'string')
      )
        throw invalid();
    }
  }
}

export async function approval(owner: LeanOwner, key: Reference, signal: AbortSignal) {
  permitted(owner, signal);
  const record = await read(owner, { ...key, include_attachments: true }, signal);
  permitted(owner, signal);
  checked(record, key);
  if (record.data != null || record.media_data != null) throw invalid();
  verifyAttachments(owner, record);
  const volumes = new Map<string, number>();
  for (const item of record.items) {
    if (
      !item ||
      !languageCode.test(item.language) ||
      item.volume !== (volumes.get(item.language) ?? 0) + 1 ||
      !Number.isInteger(item.pages) ||
      item.pages < 1 ||
      item.pages > 64 ||
      !Number.isInteger(item.size) ||
      item.size < 1 ||
      item.size > maxFile ||
      !hash.test(item.sha256) ||
      !hash.test(item.source_sha256) ||
      item.source_sha256 !== record.items[0].source_sha256
    )
      throw invalid();
    volumes.set(item.language, item.volume);
  }
  return record;
}

function sameApproval(record: SopApprovalPdfs, file: SopApprovalPdfs) {
  const { state } = record;
  checked(file, record);
  if (
    file.state.current !== state.current ||
    file.state.archived !== state.archived ||
    file.state.held !== state.held ||
    file.approved_at !== record.approved_at
  ) {
    throw new UiFailure('This approval changed. Refresh the record to check its status.');
  }
}

export function sameListing(record: SopApprovalPdfs, fresh: SopApprovalPdfs) {
  sameApproval(record, fresh);
  if (
    record.items.length !== fresh.items.length ||
    !record.items.every((item, i) => match(fresh.items[i], item))
  )
    throw invalid();
}

export async function previewMedia(
  owner: LeanOwner,
  { record, media }: { record: SopApprovalPdfs; media: SopMedia },
  signal: AbortSignal,
) {
  permitted(owner, signal);
  if (
    !record.attachments?.some((row) =>
      row.media.some(
        (item) =>
          item.sha256 === media.sha256 && item.mime === media.mime && item.size === media.size,
      ),
    )
  )
    throw invalid();
  const { procedure_id, revision } = record;
  const file = await read(owner, { procedure_id, revision, media_sha256: media.sha256 }, signal);
  permitted(owner, signal);
  sameListing(record, file);
  const data = file.media_data;
  if (
    file.data != null ||
    file.attachments != null ||
    typeof data !== 'string' ||
    data.length !== Math.ceil(media.size / 3) * 4
  )
    throw invalid();
  try {
    const result = new Blob([decode(data)], { type: media.mime });
    if (result.size !== media.size || (await digest(result)) !== media.sha256) throw invalid();
    permitted(owner, signal);
    return result;
  } catch {
    signal.throwIfAborted();
    throw new UiFailure('The file does not match this revision. Refresh before continuing.');
  }
}

export async function preview(owner: LeanOwner, { record, item }: Selected, signal: AbortSignal) {
  permitted(owner, signal);
  if (!record.items.some((row) => match(row, item))) throw invalid();
  const { procedure_id, revision } = record;
  const { language, volume } = item;
  const file = await read(owner, { procedure_id, revision, file: { language, volume } }, signal);
  permitted(owner, signal);
  sameApproval(record, file);
  const data = file.data;
  if (
    file.media_data != null ||
    file.attachments != null ||
    file.items.length !== 1 ||
    !match(file.items[0], item) ||
    typeof data !== 'string' ||
    data.length !== Math.ceil(item.size / 3) * 4 ||
    !data.startsWith('JVBERi')
  )
    throw invalid();
  try {
    const bytes = decode(data);
    if (
      bytes.length !== item.size ||
      !new TextDecoder().decode(bytes.subarray(-64)).trimEnd().endsWith('%%EOF') ||
      (await digest(new Blob([bytes]))) !== item.sha256
    )
      throw invalid();
  } catch {
    throw invalid();
  }
  permitted(owner, signal);
  return data;
}

export async function saveApproval(
  owner: LeanOwner,
  record: SopApprovalPdfs,
  item: SopApprovalPdfItem,
  signal: AbortSignal,
  password?: string,
): Promise<UiKey> {
  permitted(owner, signal);
  if (!sameContext(owner.context, record.context)) {
    owner.lost();
    throw invalid();
  }
  if (!record.items.some((row) => match(row, item))) throw invalid();
  // Native code rechecks the listing before the picker and reads the exact file after it.
  const result = await downloadPdf(
    {
      expected_context: owner.context,
      expected_state: record.state,
      procedure_id: record.procedure_id,
      revision: record.revision,
      approval: item,
    },
    password,
    'The approval PDF could not be saved. Refresh and choose a new file name.',
  );
  permitted(owner, signal);
  if (result.changed)
    throw new UiFailure('This approval changed. Refresh the record to check its status.');
  if (!result.saved) return 'Save cancelled.';
  return result.protected
    ? 'Protected copy saved. Keep it off the shop floor.'
    : 'Audit PDF saved. Keep it off the shop floor.';
}
