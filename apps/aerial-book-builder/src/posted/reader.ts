import type { PublicGuide, ReadPostWritable } from '../service/generated/types.gen';

export type Entry = { token: string; view: 'steps' | 'folder' | 'pdf' };
export const noAccess = 'This guide is unavailable. Ask the supervisor for a current visitor code.';
export const changed = 'This guide changed. Open the latest approval before continuing.';
const disconnected =
  'Check your connection and try again. The guide cannot be verified while offline.';

export function destination(hash: string): Entry | null {
  const parts = /^#(steps|folder|pdf)=([A-F0-9]{32})$/.exec(hash);
  return parts ? { view: parts[1] as Entry['view'], token: parts[2] } : null;
}

function checked(value: PublicGuide, query: ReadPostWritable) {
  if (value?.status === 'password') return { status: 'password' } as PublicGuide;
  if (value?.status === 'busy') throw new Error('This guide is busy. Wait a minute and try again.');
  if (
    value?.status !== query.view ||
    !value.title ||
    (value.session && !/^[A-Za-z0-9_-]{43}$/.test(value.session))
  )
    throw new Error(noAccess);
  if (value.status === 'folder') {
    if (
      !Array.isArray(value.items) ||
      value.items.some(
        (item) =>
          !item.title || !/^[A-F0-9]{32}$/.test(item.token) || !/^[1-9]\d*$/.test(item.revision),
      )
    )
      throw new Error(noAccess);
    return value;
  }
  if (
    !value.procedure_id ||
    !/^[A-Z0-9._-]{1,31}$/.test(value.procedure_id) ||
    !value.revision ||
    !/^[1-9]\d*$/.test(value.revision) ||
    !value.language ||
    !value.languages?.includes(value.language) ||
    (query.revision && value.revision !== query.revision) ||
    (query.language && value.language !== query.language)
  )
    throw new Error(changed);
  if (
    value.status === 'steps' &&
    (!Array.isArray(value.steps) ||
      !value.steps.length ||
      value.steps.length > 40 ||
      value.steps.some(
        (s) =>
          !s?.title ||
          !s.instruction ||
          !s.expected ||
          s.link ||
          s.document_source ||
          (s.photo && !['image/png', 'image/jpeg'].includes(s.photo.mime)),
      ))
  )
    throw new Error(noAccess);
  if (
    value.status === 'pdf' &&
    (!value.printable ||
      value.mime !== 'application/pdf' ||
      !value.name ||
      !/^[A-Za-z0-9_.-]+\.pdf$/.test(value.name))
  )
    throw new Error(noAccess);
  if (value.status === 'media' && (!query.sha256 || query.sha256 !== value.sha256))
    throw new Error(changed);
  return value;
}

export async function fetchGuide(
  query: ReadPostWritable,
  signal: AbortSignal,
  send: typeof fetch = fetch,
): Promise<PublicGuide> {
  const response = await send('/posted/api/view', {
    method: 'POST',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
    cache: 'no-store',
    credentials: 'omit',
    headers: { 'Content-Type': 'application/json', 'X-PCMRP-Contract': 'companion-v1' },
    body: JSON.stringify(query),
    signal,
  }).catch(() => {
    throw new Error(disconnected);
  });
  if (
    response.status !== 200 ||
    response.redirected ||
    !response.headers.get('Content-Type')?.startsWith('application/json')
  )
    throw new Error(response.status === 404 ? noAccess : disconnected);
  if (Number(response.headers.get('Content-Length')) > 17 * 1024 * 1024) throw new Error(noAccess);
  const value = await response.json().catch(() => {
    throw new Error(noAccess);
  });
  signal.throwIfAborted();
  return checked(value, query);
}

export async function verifiedFile(value: PublicGuide, type: string, expected?: number) {
  if (
    !value.data ||
    value.mime !== type ||
    !['image/jpeg', 'image/png', 'video/webm', 'video/mp4', 'application/pdf'].includes(type) ||
    !value.sha256 ||
    !/^[a-f0-9]{64}$/.test(value.sha256)
  )
    throw new Error(noAccess);
  const bytes = Uint8Array.from(atob(value.data), (char) => char.charCodeAt(0));
  if (
    (expected !== undefined && expected !== bytes.length) ||
    !bytes.length ||
    bytes.length > 10 * 1024 * 1024
  )
    throw new Error(noAccess);
  const actual = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('');
  if (actual !== value.sha256) throw new Error(noAccess);
  return bytes;
}
