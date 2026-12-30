import { describe, expect, it, vi } from 'vitest';
import { newProcedure } from '../service/procedureWork';
import { digest } from '../service/procedureMediaStudio/attachments';
import { readReview, prepareDraft, sendDraft, type Plan } from './requests';

const context = {
  instance_id: '11111111-1111-1111-1111-111111111111',
  actor_sid: 'S-1-5-21-7-8-9-1234',
};
const reviewer = 'S-1-5-21-7-8-9-6';
const access = {
  contract: 'companion-v1' as const,
  context,
  people: [{ sid: reviewer, name: 'Demo reviewer' }],
  sites: ['Assembly'],
};
const response = (body: unknown, status = 200) => Response.json(body, { status });
const signal = new AbortController().signal;
const draft = {
  ...newProcedure({}),
  procedure_id: 'WI-18',
  folder: 'Assembly',
  title: 'Check lamp',
  station: 'North',
  revision_note: 'First draft',
  steps: [
    {
      title: 'Observe',
      instruction: 'Look at the lamp.',
      expected: 'Green',
      warning: 'Keep clear',
    },
  ],
};
const receipt = {
  context,
  contract: 'companion-v1',
  outcome: 'draft',
  reference: 'WI-18',
  revision: '1',
};
const success = async () => response(access);
const done = async () => response(receipt);
const route = async () => response(access);
const fail = async () => {
  throw new Error('unavailable');
};

describe('Staff draft', () => {
  it('checks the Windows account first and sends only scope to a same-origin preview', async () => {
    const send = vi.fn<typeof fetch>(success);
    expect(await readReview(draft, signal, context, send)).toMatchObject(access);
    expect(send.mock.calls.map(([path]) => path)).toEqual([
      '/capture/api/session',
      '/capture/api/draft-route',
    ]);
    const args = send.mock.calls[1][1]!;
    expect(args).toMatchObject({
      method: 'POST',
      mode: 'same-origin',
      credentials: 'same-origin',
      cache: 'no-store',
      redirect: 'error',
    });
    expect((args.headers as Headers).has('X-PCMRP-Command-Id')).toBe(false);
    expect(JSON.parse(String(args.body))).toEqual({
      expected_context: context,
      scope: { procedure_id: 'WI-18', folder: 'Assembly', signoffs: 1, tags: [] },
    });
  });
  it('refuses to display names on changed accounts or malformed scopes', async () => {
    const send = vi.fn<typeof fetch>(async () =>
      response({ ...access, context: { ...context, actor_sid: reviewer } }),
    );
    await expect(readReview(undefined, signal, context, send)).rejects.toMatchObject({
      code: 'access',
    });
    expect(send).toHaveBeenCalledTimes(1);
    for (const change of [
      { people: null },
      { copy_preview: {} },
      { route: { independent: true, required: [], rules: [], authors: [reviewer] } },
    ]) {
      const invalid = vi
        .fn<typeof fetch>(async () => response({ ...access, ...change }))
        .mockImplementationOnce(success);
      await expect(readReview(draft, signal, context, invalid)).rejects.toMatchObject({
        code: 'invalid',
      });
    }
  });
  it('rechecks the review route before sending any content and preserves one exact command after a lost response', async () => {
    const plan = await prepareDraft(access, draft, {}, [reviewer]);
    const announce = vi.fn();
    const changed = vi
      .fn<typeof fetch>(async () => response({ ...access, people: [] }))
      .mockImplementationOnce(success);
    await expect(sendDraft(plan, signal, announce, changed)).rejects.toMatchObject({
      code: 'changed',
    });
    expect(changed).toHaveBeenCalledTimes(2);
    const send = vi
      .fn<typeof fetch>(done)
      .mockImplementationOnce(success)
      .mockImplementationOnce(route)
      .mockImplementationOnce(fail);
    await expect(sendDraft(plan, signal, announce, send)).rejects.toMatchObject({ code: 'retry' });
    expect(plan.attempted).toBe(true);
    send.mockImplementationOnce(success);
    expect(await sendDraft(plan, signal, announce, send)).toMatchObject(receipt);
    expect(send.mock.calls.map(([path]) => path)).toEqual([
      '/capture/api/session',
      '/capture/api/draft-route',
      '/capture/api/save-draft',
      '/capture/api/session',
      '/capture/api/save-draft',
    ]);
    const first = send.mock.calls[2][1]!,
      last = send.mock.calls.at(-1)![1]!;
    expect(first.body).toBe(last.body);
    const getId = (init: RequestInit) => (init.headers as Headers).get('X-PCMRP-Command-Id');
    expect(getId(first)).toBeTruthy();
    expect(getId(first)).toBe(getId(last));
    expect(JSON.parse(String(first.body))).toMatchObject({
      expected_context: context,
      expected_revision: '0',
      expected_status: null,
      approvers: [reviewer],
      content: draft,
    });
  });
  it('requires a matching draft receipt and preserves the original command when uncertain', async () => {
    for (const invalid of [
      { outcome: 'approved' },
      { reference: 'OTHER' },
      { revision: '2' },
      { card_results: [] },
    ]) {
      const plan: Plan = await prepareDraft(access, draft, {}, []);
      const send = vi
        .fn<typeof fetch>(async () => response({ ...receipt, ...invalid }))
        .mockImplementationOnce(success)
        .mockImplementationOnce(route);
      await expect(sendDraft(plan, signal, () => {}, send)).rejects.toMatchObject({
        code: 'retry',
      });
      expect(plan.attempted).toBe(true);
    }
  });
  it('sends only referenced bytes, refuses missing or modified files and stops on a mismatched piece', async () => {
    const file = new Blob([new Uint8Array(180002)], { type: 'video/webm' });
    const sha256 = await digest(file);
    const media = {
      mime: 'video/webm' as const,
      size: file.size,
      sha256,
      alt: 'Visible lamp',
      role: 'show' as const,
      duration_ms: 2200,
    };
    const work = { ...draft, steps: [{ ...draft.steps[0], media: [media] }] };
    await expect(prepareDraft(access, work, {}, [])).rejects.toMatchObject({ code: 'media' });
    const altered = new Blob([new Uint8Array(file.size).fill(2)], { type: file.type });
    await expect(prepareDraft(access, work, { [sha256]: altered }, [])).rejects.toMatchObject({
      code: 'media',
    });
    const plan = await prepareDraft(access, work, { [sha256]: file, extra: altered }, []);
    const piece = async () => response({ ...receipt, outcome: 'saved', reference: sha256 });
    const send = vi
      .fn<typeof fetch>(piece)
      .mockImplementationOnce(success)
      .mockImplementationOnce(route);
    await expect(sendDraft(plan, signal, () => {}, send)).rejects.toMatchObject({ code: 'media' });
    expect(send.mock.calls.slice(2).map(([path]) => path)).toEqual([
      '/capture/api/draft-media',
      '/capture/api/draft-media',
    ]);
    expect(plan.attempted).toBe(false);
    expect(JSON.parse(String(send.mock.calls[2][1]!.body))).toMatchObject({
      purpose: 'instruction',
      sha256,
      part: 0,
    });
    expect(JSON.parse(String(send.mock.calls[3][1]!.body))).toMatchObject({
      purpose: 'instruction',
      sha256,
      part: 1,
    });
    const retry = vi
      .fn<typeof fetch>(done)
      .mockImplementationOnce(success)
      .mockImplementationOnce(route)
      .mockImplementationOnce(piece)
      .mockImplementationOnce(async () =>
        response({ ...receipt, outcome: 'saved', reference: sha256, revision: '2' }),
      );
    await expect(sendDraft(plan, signal, () => {}, retry)).resolves.toMatchObject(receipt);
    expect(
      retry.mock.calls.map(([path]) => path).filter((p) => p === '/capture/api/save-draft'),
    ).toHaveLength(1);
  });
  it('does not save after cancellation or cross-site failure', async () => {
    const controller = new AbortController();
    const plan = await prepareDraft(access, draft, {}, []);
    const send = vi
      .fn<typeof fetch>(async () => {
        controller.abort();
        return response(access);
      })
      .mockImplementationOnce(success);
    await expect(sendDraft(plan, controller.signal, () => {}, send)).rejects.toThrow();
    expect(send).toHaveBeenCalledTimes(2);
    const denied = vi
      .fn<typeof fetch>(async () => response({ error: 'lean_missing' }, 409))
      .mockImplementationOnce(success);
    await expect(sendDraft(plan, signal, () => {}, denied)).rejects.toMatchObject({
      code: 'changed',
    });
    expect(plan.attempted).toBe(false);
  });
  it('blocks incomplete and duplicate assignments and changed signing rules', async () => {
    const route = {
      required: [reviewer],
      unavailable: [],
      independent: true,
      rules: ['Custodian'],
    };
    await expect(prepareDraft({ ...access, route }, draft, {}, [])).rejects.toMatchObject({
      code: 'review',
    });
    await expect(
      prepareDraft(access, { ...draft, signoffs: 2 }, {}, [reviewer, reviewer]),
    ).rejects.toMatchObject({ code: 'review' });
    await expect(prepareDraft(access, { ...draft, steps: [] }, {}, [])).rejects.toMatchObject({
      code: 'invalid',
    });
  });
});
