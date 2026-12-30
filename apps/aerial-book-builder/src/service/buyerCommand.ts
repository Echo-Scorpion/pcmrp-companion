import type { ServiceContext } from './generated/types.gen';

// Retain an uncertain command in this window across a lost connection or component remount.
// Only a digest of its contents is used as the key. Supplier prices are never stored here.
const pending = new Map<string, string>();
export async function retainedWrite<T>(
  kind: string,
  context: ServiceContext,
  body: object,
  write: (id: string) => Promise<T>,
  signal: AbortSignal,
) {
  const bytes = new TextEncoder().encode(JSON.stringify([kind, context, body]));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const key =
    'companion:quote-command:' +
    Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
  signal.throwIfAborted();
  let id = pending.get(key);
  try {
    id ??= sessionStorage.getItem(key) ?? undefined;
  } catch {
    /* Memory retains this attempt. */
  }
  id ??= crypto.randomUUID();
  pending.set(key, id);
  try {
    sessionStorage.setItem(key, id);
  } catch {
    /* Memory retains this attempt. */
  }
  const data = await write(id);
  pending.delete(key);
  try {
    sessionStorage.removeItem(key);
  } catch {
    /* No stored command. */
  }
  signal.throwIfAborted();
  return data;
}
