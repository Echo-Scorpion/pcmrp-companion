import type { SopStaffManual } from '../../service/generated/types.gen';
import type { TrainingConnection } from '../requests';

export const pdfMime = 'application/pdf';
export const docxMime = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
export type Copy = { item: SopStaffManual; bytes: Uint8Array<ArrayBuffer> };
const id = /^[A-Z0-9][A-Z0-9._-]{0,30}$/;
const revision = /^[1-9][0-9]{0,18}$/;
const digest = /^[a-f0-9]{64}$/;

function verifiedHeader(row: SopStaffManual, key: string) {
  return (
    id.test(key) &&
    row?.procedure_id === key &&
    typeof row.revision === 'string' &&
    revision.test(row.revision) &&
    typeof row.document_revision === 'string' &&
    revision.test(row.document_revision) &&
    typeof row.can_export === 'boolean' &&
    typeof row.code === 'string' &&
    /^[A-Z0-9][A-Z0-9_.-]{0,39}$/.test(row.code) &&
    typeof row.title === 'string' &&
    row.title.trim().length > 0 &&
    typeof row.station === 'string' &&
    row.station.trim().length > 0 &&
    typeof row.file?.sha256 === 'string' &&
    digest.test(row.file.sha256) &&
    Number.isSafeInteger(row.file.byte_length) &&
    row.file.byte_length > 0 &&
    row.file.byte_length <= 8 * 1024 * 1024 &&
    [pdfMime, docxMime].includes(row.file.media_type)
  );
}

function same(row: SopStaffManual, original: SopStaffManual) {
  return (
    verifiedHeader(row, original.procedure_id) &&
    row.revision === original.revision &&
    row.code === original.code &&
    row.document_revision === original.document_revision &&
    row.title === original.title &&
    row.station === original.station &&
    row.can_export === original.can_export &&
    row.file.sha256 === original.file.sha256 &&
    row.file.byte_length === original.file.byte_length &&
    row.file.media_type === original.file.media_type
  );
}

export async function current(
  station: TrainingConnection,
  key: string,
  signal: AbortSignal,
  previous?: SopStaffManual,
) {
  if (!id.test(key)) throw Error();
  const header = await station.staffManual({ procedure_id: key }, signal);
  if (
    !verifiedHeader(header, key) ||
    header.data_base64 != null ||
    header.paragraphs != null ||
    (previous && !same(header, previous))
  )
    throw Error();
  return header;
}

export async function read(
  station: TrainingConnection,
  key: string,
  signal: AbortSignal,
): Promise<Copy> {
  const header = await current(station, key, signal);
  const item = await station.staffManual(
    { procedure_id: key, expected_revision: header.revision, expected_sha256: header.file.sha256 },
    signal,
  );
  if (
    !same(item, header) ||
    typeof item.data_base64 !== 'string' ||
    item.data_base64.length !== 4 * Math.ceil(header.file.byte_length / 3)
  )
    throw Error();
  const binary = atob(item.data_base64);
  if (binary.length !== header.file.byte_length) throw Error();
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  if (Array.from(hash, (b) => b.toString(16).padStart(2, '0')).join('') !== header.file.sha256)
    throw Error();
  if (item.file.media_type === pdfMime) {
    if (!binary.startsWith('%PDF-') || item.paragraphs != null) throw Error();
  } else if (
    !binary.startsWith('PK\x03\x04') ||
    (item.paragraphs != null &&
      (!Array.isArray(item.paragraphs) ||
        item.paragraphs.length > 4096 ||
        !item.paragraphs.every((p) => typeof p === 'string' && p.trim()) ||
        item.paragraphs.join('').length > 180000))
  )
    throw Error();
  await current(station, key, signal, header);
  signal.throwIfAborted();
  return { item: { ...item, data_base64: null }, bytes };
}

export function saveOriginal({ item, bytes }: Copy) {
  if (!item.can_export) return;
  const blob = new Blob([bytes], { type: item.file.media_type });
  const link = document.createElement('a');
  const href = URL.createObjectURL(blob);
  try {
    link.href = href;
    link.download =
      'Manual-' +
      item.code +
      '-r' +
      item.document_revision +
      (item.file.media_type === pdfMime ? '.pdf' : '.docx');
    link.click();
  } finally {
    setTimeout(() => URL.revokeObjectURL(href), 1000);
  }
}
