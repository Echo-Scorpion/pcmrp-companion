import type { BoardCell, PostedMatrix } from '../service/generated/types.gen';

export const unavailable =
  'This board is no longer available. Ask a supervisor for the current code.';
export const states = {
  current: 'Ready',
  unassigned: 'No target',
  unassessed: 'To check',
  below: 'In training',
  renew: 'Renew',
  review: 'Review',
} as const satisfies Record<BoardCell['state'], string>;
export function trainerLink(
  origin: string | null | undefined,
  token: string,
  member: number,
  subject: number,
) {
  if (
    !origin ||
    !/^[A-F0-9]{32}$/.test(token) ||
    !Number.isInteger(member) ||
    !Number.isInteger(subject) ||
    member < 0 ||
    subject < 0 ||
    member >= 100 ||
    subject >= 30
  )
    return null;
  try {
    const url = new URL(origin);
    if (url.protocol !== 'https:' || url.origin !== origin || origin === window.location.origin)
      return null;
    return origin + '/training/#witness=' + token + '.' + member + '.' + subject;
  } catch {
    return null;
  }
}

export async function readBoard(token: string, signal: AbortSignal, send = fetch) {
  if (!/^[A-F0-9]{32}$/.test(token)) throw new Error(unavailable);
  const response = await send('/posted/api/matrix', {
    method: 'POST',
    redirect: 'error',
    mode: 'same-origin',
    referrerPolicy: 'no-referrer',
    cache: 'no-store',
    credentials: 'omit',
    headers: { 'Content-Type': 'application/json', 'X-PCMRP-Contract': 'companion-v1' },
    body: JSON.stringify({ token }),
    signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
  });
  if (
    response.status !== 200 ||
    response.redirected ||
    !response.headers.get('Content-Type')?.startsWith('application/json') ||
    Number(response.headers.get('Content-Length')) > 512 * 1024
  )
    throw new Error(unavailable);
  const value = (await response.json()) as PostedMatrix;
  signal.throwIfAborted();
  const level = (n: number) => Number.isInteger(n) && n >= 0 && n <= 4;
  const valid =
    typeof value?.name === 'string' &&
    value.name &&
    Number.isFinite(Date.parse(value.checked_at)) &&
    value.levels?.length === 4 &&
    value.levels.every((v) => typeof v === 'string' && v.trim()) &&
    value.subjects?.length > 0 &&
    value.subjects.length <= 30 &&
    value.people?.length > 0 &&
    value.people.length <= 100 &&
    value.subjects.every(
      (s) =>
        s.name &&
        level(s.level) &&
        s.level > 0 &&
        (!s.minimum || (Number.isInteger(s.minimum) && s.minimum > 0 && s.minimum <= 100)),
    ) &&
    value.people.every(
      (p) =>
        typeof p.name === 'string' &&
        p.name &&
        Number.isInteger(p.index) &&
        p.index >= 0 &&
        p.index < 100 &&
        p.cells?.length === value.subjects.length &&
        p.cells.every(
          (c) =>
            Object.hasOwn(states, c.state) &&
            (c.state === 'unassigned' || c.state === 'unassessed'
              ? c.level === null
              : typeof c.level === 'number' && level(c.level)),
        ),
    ) &&
    new Set(value.people.map((p) => p.index)).size === value.people.length;
  if (!valid) throw new Error(unavailable);
  return value;
}
