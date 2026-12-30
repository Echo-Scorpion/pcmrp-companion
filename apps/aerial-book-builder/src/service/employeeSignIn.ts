import { pause } from '../pilot/lifecycle';

/** One sign-in may use several explicitly refused attempts within its deadline. */
export async function signInWithBusyRetry(
  once: () => Promise<{ status: string }>,
  signal: AbortSignal,
  waiting: (value: boolean) => void,
) {
  const deadline = performance.now() + 20_000;
  // Each native call owns an eight-second request deadline, including the HTTP response.
  const lastStart = deadline - 8000;
  // A whole shift can arrive together. Give the two busy slots a chance
  // to finish, then spread the next attempts without doubling each wait.
  let baseDelay = 500;
  for (let attempt = 1; attempt <= 10; attempt++) {
    signal.throwIfAborted();
    if (attempt > 1 && performance.now() > lastStart) break;
    const reply = await once();
    if (reply.status !== 'sign_in_busy') return reply;
    const delay = baseDelay * (0.5 + Math.random());
    if (attempt === 10 || performance.now() + delay > lastStart) break;
    waiting(true);
    try {
      await pause(signal, delay);
      signal.throwIfAborted();
    } finally {
      waiting(false);
    }
    baseDelay = Math.min(2500, baseDelay + 250);
  }
  throw new Error('Companion is still busy signing people in. Please try again.');
}
