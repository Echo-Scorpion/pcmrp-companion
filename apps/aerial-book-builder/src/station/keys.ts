/** Only server-issued random strings can arrive here. Never accept an ordinary TR label. */
const key = /^[0-9A-F]{32}$/;
type Kind = 'LEARN' | 'DESK' | 'PERSONAL';

export function ticket(raw: string, kind: Kind): string | null {
  if (raw.length > 64 || /[^\t\r\n A-Za-z0-9/-]/.test(raw)) return null;
  const input = raw.trim().toUpperCase();
  const body = input.startsWith(kind + '/') ? input.slice(kind.length + 1) : input;
  const value = /^[A-F0-9]{4}(?:[ -][A-F0-9]{4}){7}$/.test(body) ? body.replace(/[ -]/g, '') : body;
  return key.test(value) ? value : null;
}

export function grouped(raw: string) {
  if (!key.test(raw)) throw new Error('Choose a new pass.');
  return raw.match(/.{4}/g)!.join('-');
}

export function readLink(value: string) {
  const match = /^#(lesson|desk|personal)=([A-F0-9]{32})$/.exec(value);
  if (!match) return null;
  if (match[1] === 'personal') return { personal: match[2] };
  return match[1] === 'lesson' ? { lesson: match[2] } : { desk: match[2] };
}

export function trainingAddress(origin: string | null | undefined, kind: Kind, token: string) {
  if (!origin || !key.test(token)) return null;
  try {
    const url = new URL(origin);
    if (url.protocol !== 'https:' || url.origin !== origin) return null;
    const fragment = { LEARN: 'lesson', DESK: 'desk', PERSONAL: 'personal' }[kind];
    return origin + '/training/#' + fragment + '=' + token;
  } catch {
    return null;
  }
}

export async function mark(value: string) {
  if (!key.test(value)) throw new Error('Choose a new pass.');
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('');
}

export function deadline(lastActivity: number, seconds: number) {
  return lastActivity + ([60, 120, 180, 300].includes(seconds) ? seconds : 120) * 1000;
}
