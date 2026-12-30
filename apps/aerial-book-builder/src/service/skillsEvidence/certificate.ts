import type { UiText } from '../interfaceLanguage';
import { formatUi, UiFailure } from '../interfaceLanguage/issue';
import type { CertificateFile, LeanPhoto } from '../generated/types.gen';
import type { LeanOwner } from '../leanClient';
import { training } from '../skillsClient';
import { digest } from '../sopFiles';

const chunk = 180 * 1024;
const limit = 8 * 1024 * 1024;
const mismatch = 'The file does not match this training record. Reopen the record and try again.';
type Target = { employee_id: string; skill_id: string; expected_version: string };
export type EvidenceLink = { employee_id: string; skill_id: string; version: string };
export type Selection = { file: CertificateFile; original: Blob; upload_id: string };

function check(owner: LeanOwner, signal: AbortSignal) {
  signal.throwIfAborted();
  if (!owner.supervise || !owner.valid())
    throw new UiFailure('Reopen Skills and check your supervisor access.');
}

export function encoded(bytes: Uint8Array) {
  let raw = '';
  for (let i = 0; i < bytes.length; i += 16384)
    raw += String.fromCharCode(...bytes.subarray(i, i + 16384));
  return btoa(raw);
}

function matches(bytes: Uint8Array, kind: string): kind is CertificateFile['media_type'] {
  const headers: Record<string, number[]> = {
    'application/pdf': [37, 80, 68, 70, 45],
    'image/jpeg': [255, 216, 255],
    'image/png': [137, 80, 78, 71, 13, 10, 26, 10],
  };
  return Object.hasOwn(headers, kind) && headers[kind].every((v, i) => v === bytes[i]);
}

export async function inspectCertificate(original: Blob): Promise<Selection> {
  if (!original.size || original.size > limit)
    throw new UiFailure('Choose a non-empty certificate up to 8 MB.');
  const header = new Uint8Array(await original.slice(0, 8).arrayBuffer());
  const kind = original.type;
  if (!matches(header, kind))
    throw new UiFailure('Choose a PDF, PNG or JPEG that matches its file type.');
  return {
    upload_id: crypto.randomUUID(),
    original,
    file: { media_type: kind, byte_length: original.size, sha256: await digest(original) },
  };
}

export async function uploadCertificate(
  owner: LeanOwner,
  key: Target,
  selected: Selection,
  signal: AbortSignal,
  progress?: (text: string) => void,
  t: UiText = (key) => key,
  assessmentVersion?: string,
) {
  const { file, upload_id, original } = selected;
  check(owner, signal);
  if (
    original.size !== file.byte_length ||
    original.size > limit ||
    original.type !== file.media_type ||
    (await digest(original)) !== file.sha256
  )
    throw new UiFailure(mismatch);
  for (let offset = 0; offset < file.byte_length; offset += chunk) {
    const bytes = new Uint8Array(await original.slice(offset, offset + chunk).arrayBuffer());
    check(owner, signal);
    progress?.(
      formatUi(t('Checking certificate · part {part} of {total}'), {
        part: offset / chunk + 1,
        total: Math.ceil(file.byte_length / chunk),
      }),
    );
    const receipt = await training.upload(
      owner,
      {
        ...key,
        file,
        upload_id,
        offset,
        data_base64: encoded(bytes),
        ...(assessmentVersion && offset + bytes.length === file.byte_length
          ? { assessment_version: assessmentVersion }
          : {}),
      },
      signal,
    );
    check(owner, signal);
    if (
      receipt.reference !== upload_id ||
      receipt.outcome !== 'saved' ||
      receipt.revision !== String(offset + bytes.length)
    )
      throw new UiFailure('Check the last certificate upload before recording the assessment.');
  }
}

export async function downloadCertificate(
  owner: LeanOwner,
  key: EvidenceLink,
  file: CertificateFile,
  signal: AbortSignal,
) {
  check(owner, signal);
  if (
    !Number.isInteger(file.byte_length) ||
    file.byte_length < 1 ||
    file.byte_length > limit ||
    !/^[a-f0-9]{64}$/.test(file.sha256)
  )
    throw new UiFailure(mismatch);
  const bytes = new Uint8Array(file.byte_length);
  for (let offset = 0; offset < file.byte_length; offset += chunk) {
    check(owner, signal);
    const part = await training.file(owner, { ...key, offset }, signal);
    check(owner, signal);
    if (
      !part.data_base64 ||
      part.data_base64.length > (chunk * 4) / 3 ||
      part.photo ||
      part.offset !== offset ||
      part.employee_id !== key.employee_id ||
      part.skill_id !== key.skill_id ||
      part.version !== key.version ||
      part.file?.media_type !== file.media_type ||
      part.file.byte_length !== file.byte_length ||
      part.file.sha256 !== file.sha256
    )
      throw new UiFailure(mismatch);
    const raw = atob(part.data_base64);
    if (raw.length !== Math.min(chunk, file.byte_length - offset)) throw new UiFailure(mismatch);
    for (let i = 0; i < raw.length; i++) bytes[offset + i] = raw.charCodeAt(i);
  }
  const original = new Blob([bytes], { type: file.media_type });
  if (!matches(bytes, file.media_type) || (await digest(original)) !== file.sha256)
    throw new UiFailure(mismatch);
  check(owner, signal);
  return original;
}

export async function readPortrait(
  owner: LeanOwner,
  employee_id: string,
  version: string,
  signal: AbortSignal,
): Promise<LeanPhoto> {
  check(owner, signal);
  const value = await training.file(owner, { employee_id, version }, signal);
  check(owner, signal);
  if (
    value.employee_id !== employee_id ||
    value.version !== version ||
    value.skill_id !== null ||
    !value.photo ||
    value.file ||
    value.data_base64 ||
    value.photo.data.length > 160000 ||
    !['image/png', 'image/jpeg'].includes(value.photo.mime)
  )
    throw new UiFailure(mismatch);
  return value.photo;
}

export function download(blob: Blob, name: string) {
  const link = document.createElement('a');
  const url = URL.createObjectURL(blob);
  link.href = url;
  link.download = name;
  document.body.append(link);
  try {
    link.click();
  } finally {
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
