import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { signInWithBusyRetry } from './employeeSignIn';

const busy = { status: 'sign_in_busy' };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
  vi.spyOn(Math, 'random').mockReturnValue(0.5);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it.each(['signed_in', 'password_change_required'])('stops after a confirmed %s', async (status) => {
  const once = vi.fn().mockResolvedValueOnce(busy).mockResolvedValueOnce({ status });
  const waiting = vi.fn();
  const result = signInWithBusyRetry(once, new AbortController().signal, waiting);
  await vi.advanceTimersByTimeAsync(499);
  expect(once).toHaveBeenCalledTimes(1);
  expect(waiting).toHaveBeenCalledWith(true);
  await vi.advanceTimersByTimeAsync(1);
  await expect(result).resolves.toEqual({ status });
  await vi.runAllTimersAsync();
  expect(once).toHaveBeenCalledTimes(2);
  expect(waiting).toHaveBeenLastCalledWith(false);
});

it.each([
  'bad password',
  'rate limited',
  'generic 503',
  'timeout after server committed',
  'interrupted transport',
  'invalid reply',
])('never retries a native %s failure', async (message) => {
  const once = vi.fn().mockRejectedValue(new Error(message));
  await expect(signInWithBusyRetry(once, new AbortController().signal, vi.fn())).rejects.toThrow(
    message,
  );
  await vi.runAllTimersAsync();
  expect(once).toHaveBeenCalledTimes(1);
});

it('releases a cancelled wait without submitting the password again', async () => {
  const signal = new AbortController();
  const once = vi.fn().mockResolvedValue(busy);
  const waiting = vi.fn();
  const result = signInWithBusyRetry(once, signal.signal, waiting);
  const stopped = expect(result).rejects.toMatchObject({ name: 'AbortError' });
  await vi.advanceTimersByTimeAsync(20);
  signal.abort();
  await stopped;
  await vi.runAllTimersAsync();
  expect(once).toHaveBeenCalledTimes(1);
  expect(waiting.mock.calls).toEqual([[true], [false]]);
});

it('limits the fastest permitted retries to ten attempts', async () => {
  vi.mocked(Math.random).mockReturnValue(0);
  const once = vi.fn().mockResolvedValue(busy);
  const stopped = expect(
    signInWithBusyRetry(once, new AbortController().signal, vi.fn()),
  ).rejects.toThrow('still busy');
  await vi.runAllTimersAsync();
  await stopped;
  expect(once).toHaveBeenCalledTimes(10);
});

it('reserves eight seconds before dispatch so a slow refusal cannot extend the twenty-second budget', async () => {
  const once = vi.fn(async () => {
    await new Promise((resolve) => setTimeout(resolve, 7900));
    return busy;
  });
  const stopped = expect(
    signInWithBusyRetry(once, new AbortController().signal, vi.fn()),
  ).rejects.toThrow('still busy');
  await vi.runAllTimersAsync();
  await stopped;
  expect(once).toHaveBeenCalledTimes(2);
  expect(performance.now()).toBeLessThanOrEqual(20_000);
});

it('spaces explicitly refused sign-ins without repeatedly doubling at a shift change', async () => {
  const starts: number[] = [];
  const start = performance.now();
  const once = vi.fn(async () => {
    starts.push(performance.now() - start);
    return starts.length === 6 ? { status: 'signed_in' } : busy;
  });
  const result = signInWithBusyRetry(once, new AbortController().signal, vi.fn());
  await vi.runAllTimersAsync();
  await expect(result).resolves.toEqual({ status: 'signed_in' });
  expect(starts).toEqual([0, 500, 1250, 2250, 3500, 5000]);
});
