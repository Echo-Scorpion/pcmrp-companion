import { afterEach, expect, it, vi } from 'vitest';
import { writeReview } from './planningClient';
import type { ReviewCommand } from './planReview';

const { post } = vi.hoisted(() => ({ post: vi.fn() }));
vi.mock('./generated/client.gen', () => ({ client: { post } }));

const context = { instance_id: 'training', actor_sid: 'operator-one' };
const owner = { context, onAccessLost: vi.fn() };
const review: ReviewCommand = {
  action: 'review',
  expected_revision: null,
  stamp: {
    generation_id: 'a'.repeat(64),
    policy_revision: '12',
    policy_version: 'policy',
    snapshot_id: 'sealed-plan',
    as_of_date: '2026-12-24',
  },
};
const response = {
  response: { status: 200 },
  data: { contract: 'companion-v1', context, revision: '14' },
};
const submit = (command: ReviewCommand = review) =>
  writeReview(owner, command, new AbortController().signal);
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it('reuses an uncertain operator command across retries and clears it on a confirmed response', async () => {
  const cache = new Map<string, string>();
  vi.stubGlobal('sessionStorage', {
    getItem: (key: string) => cache.get(key),
    setItem: (key: string, value: string) => cache.set(key, value),
    removeItem: (key: string) => cache.delete(key),
  });
  post.mockResolvedValueOnce({ response: { status: 503 } }).mockResolvedValue(response);
  await expect(submit()).rejects.toThrow();
  expect(post.mock.calls[0][0].body).toEqual({ ...review, expected_context: context });
  const id = post.mock.calls[0][0].headers['X-PCMRP-Command-Id'];
  expect(id).toMatch(/^[0-9a-f-]{36}$/);
  expect([...cache.values()]).toEqual([id]);
  expect([...cache.keys()].join('')).not.toContain('sealed-plan');
  await expect(submit({ ...review, expected_revision: '11' })).resolves.toBe('14');
  expect(post.mock.calls[1][0].headers['X-PCMRP-Command-Id']).not.toBe(id);
  await expect(submit()).resolves.toBe('14');
  expect(post.mock.calls[2][0].headers['X-PCMRP-Command-Id']).toBe(id);
  expect(cache.size).toBe(0);
  await submit();
  expect(post.mock.calls[3][0].headers['X-PCMRP-Command-Id']).not.toBe(id);
});

it('rejects a plan write response from a different operator', async () => {
  post.mockResolvedValueOnce({
    ...response,
    data: { ...response.data, context: { ...context, actor_sid: 'other' } },
  });
  await expect(submit()).rejects.toThrow('Access changed');
  expect(owner.onAccessLost).toHaveBeenCalledOnce();
});
