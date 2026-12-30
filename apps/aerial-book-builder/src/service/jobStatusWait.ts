import { pause } from '../pilot/lifecycle';

/**
 * Sleep without a timer when a session is up to date. A newly recorded job
 * (also from another window) wakes the existing reader for one early check.
 * A long job, an unavailable service and a lost acknowledgement still use
 * the normal cadence. This never starts a second reader or submits work.
 */
export async function waitForJobStatus(
  signal: AbortSignal,
  subscribe: (listener: () => void) => () => void,
  needsRead: () => boolean,
  online: () => boolean,
  retryMs: number,
) {
  if (signal.aborted) return;
  if (needsRead()) return pause(signal, online() ? 1000 : retryMs);
  // A local receipt can publish history and the completed selection together.
  // Recheck after both synchronous updates, before arming even a short timer.
  do {
    await new Promise<void>((resolve) => {
      const finish = () => {
        unsubscribe();
        signal.removeEventListener('abort', finish);
        resolve();
      };
      const unsubscribe = subscribe(() => {
        if (needsRead()) finish();
      });
      signal.addEventListener('abort', finish, { once: true });
    });
  } while (!signal.aborted && !needsRead());
  if (!signal.aborted) await pause(signal, online() ? 100 + Math.random() * 80 : retryMs);
}
