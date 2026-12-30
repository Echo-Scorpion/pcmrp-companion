import { sidecarCall } from '../hooks/useSidecar';
import { record } from '../lib/remoteProtocol';

export type UpdateWindow = { current: boolean; mode: 'service' | 'practice'; token: string };
const token = (value: unknown): value is string =>
  typeof value === 'string' && /^(?!0{16}$)[a-f0-9]{16}$/.test(value);

export async function readOpenWindows(): Promise<UpdateWindow[] | null> {
  try {
    const result = await sidecarCall<unknown>('service.desktop.update-windows', {});
    if (!Array.isArray(result) || !result.length || result.length > 32) return null;
    const windows: UpdateWindow[] = [];
    const seen = new Set<string>();
    for (const item of result) {
      if (
        !record(item) ||
        Object.keys(item).sort().join() !== 'current,mode,token' ||
        typeof item.current !== 'boolean' ||
        (item.mode !== 'service' && item.mode !== 'practice') ||
        !token(item.token) ||
        seen.has(item.token)
      )
        return null;
      seen.add(item.token);
      windows.push({ current: item.current, mode: item.mode, token: item.token });
    }
    return windows.filter((item) => item.current).length === 1 ? windows : null;
  } catch {
    return null;
  }
}

export async function returnToWindow(entry: UpdateWindow) {
  if (entry.current || !token(entry.token)) return false;
  try {
    return (
      (await sidecarCall<unknown>('service.desktop.focus-update-window', {
        token: entry.token,
      })) === true
    );
  } catch {
    return false;
  }
}
