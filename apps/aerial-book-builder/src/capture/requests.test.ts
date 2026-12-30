import { describe, expect, it } from 'vitest';
import { openPhone, pairingTicket } from './requests';
import { prepareTransfer, resumeTransfer, validateTakes } from './transfer';
import type { SopPhoneView } from '../service/generated/types.gen';
import type { SopAttachment } from '../service/procedureMediaStudio/attachments';

const ticket = '5'.repeat(32);
const context = { actor_sid: 'training-owner', instance_id: 'test-only' };
const envelope = { contract: 'companion-v1', context } as const;
const info: SopPhoneView = {
  ...envelope,
  code: '7FE5',
  state: 'waiting',
  step: 2,
  spaces: 5,
  word_space: 1200,
  max_bytes: 24 * 1024 * 1024,
  language: 'en',
  remaining_seconds: 890,
  expires_at: '2026-12-28T15:00:00Z',
};
const signal = new AbortController().signal;
const words = { words: 'Align the stop.', title: '', files: [] };
const clip: SopAttachment = {
  file: new Blob([new Uint8Array(180001)], { type: 'video/webm' }),
  media: {
    mime: 'video/webm',
    size: 180001,
    sha256: '1'.repeat(64),
    duration_ms: 59000,
    role: 'show',
    alt: 'Align the stop',
  },
};

function service(reply?: (action: string, body: Record<string, unknown>) => Response | undefined) {
  const calls: Array<{ action: string; body: Record<string, unknown>; id: string | null }> = [];
  const fetcher: typeof fetch = async (url, init) => {
    expect(init).toMatchObject({
      method: 'POST',
      cache: 'no-store',
      redirect: 'error',
      credentials: 'same-origin',
      mode: 'same-origin',
      referrerPolicy: 'same-origin',
    });
    const headers = new Headers(init?.headers);
    expect(headers.get('X-PCMRP-Contract')).toBe('companion-v1');
    expect(headers.get('Content-Type')).toBe('application/json');
    const id = headers.get('X-PCMRP-Command-Id');
    const action = String(url).replace(/^\/capture\/api\//, '');
    const body = JSON.parse(String(init?.body));
    calls.push({ action, body, id });
    return (
      reply?.(action, body) ??
      Response.json(
        action === 'session'
          ? envelope
          : action === 'check'
            ? info
            : {
                ...envelope,
                outcome: 'saved',
                reference: body.transfer_id,
                revision: String(body.sequence),
              },
      )
    );
  };
  return { fetcher, calls };
}

describe('Phone capture credentials and recovery', () => {
  it('keeps edit tickets separate from capture and refuses a changed scope after backgrounding', async () => {
    const edit = {
      ...info,
      step: null,
      spaces: 1,
      max_bytes: 0,
      word_space: 0,
      edit_revision: true,
    };
    let changed = false;
    const { fetcher, calls } = service((action) =>
      action === 'check'
        ? Response.json(changed ? { ...edit, edit_revision: undefined } : edit)
        : undefined,
    );
    const client = await openPhone(ticket, signal, fetcher);
    expect(client.view.edit_revision).toBe(true);
    await expect(
      client.send(
        { transfer_id: 'T1', sequence: 1, rows: [{ words: 'Do not import' }] },
        'id',
        signal,
      ),
    ).rejects.toMatchObject({ locked: true });
    expect(calls.some((row) => row.action === 'send')).toBe(false);
    changed = true;
    await expect(client.refresh(signal)).rejects.toMatchObject({ locked: true });
    for (const bad of [
      { ...info, edit_revision: true },
      { ...info, saved_revision: '3' },
      { ...edit, state: 'ready' },
      { ...edit, state: 'sending' },
    ]) {
      const { fetcher } = service((action) =>
        action === 'check' ? Response.json(bad) : undefined,
      );
      await expect(openPhone(ticket, signal, fetcher)).rejects.toMatchObject({ locked: true });
    }
  });
  it('takes one clean QR fragment and never puts it in a request URL', async () => {
    expect(pairingTicket('#pair=' + ticket)).toBe(ticket);
    for (const bad of [
      '',
      '#pair=x',
      '#pair=' + ticket + '&next=https://bad.test',
      '#PAIR=' + ticket,
      '?pair=' + ticket,
      '#pair=' + ticket + '\n',
    ])
      expect(pairingTicket(bad)).toBeNull();
    const { calls, fetcher } = service();
    const { view } = await openPhone(ticket, signal, fetcher);
    expect(view.code).toBe(info.code);
    expect(calls).toEqual([
      { action: 'session', id: null, body: {} },
      { action: 'check', id: null, body: { ticket, expected_context: context } },
    ]);
  });
  it.each([401, 403, 404, 409, 410])(
    'drops material rather than retrying a rejected pairing (%i)',
    async (status) => {
      const { fetcher } = service((action) =>
        action === 'check' ? new Response(null, { status }) : undefined,
      );
      await expect(openPhone(ticket, signal, fetcher)).rejects.toMatchObject({ locked: true });
    },
  );
  it('stops after a device account change or expired code', async () => {
    for (const patch of [
      { context: { ...context, actor_sid: 'unrelated' } },
      { remaining_seconds: 0 },
      { remaining_seconds: 901 },
      { step: 41 },
      { spaces: 7 },
      { word_space: 1201 },
      { language: '../' },
      { code: 'no' },
    ]) {
      const { fetcher } = service((action) =>
        action === 'check' ? Response.json({ ...info, ...patch }) : undefined,
      );
      await expect(openPhone(ticket, signal, fetcher)).rejects.toMatchObject({ locked: true });
    }
  });
  it('retries only the unconfirmed piece with the identical ID, and commits captions last', async () => {
    let lost = true;
    const { calls, fetcher } = service((action, body) => {
      if (action === 'send' && body.sequence === 2 && lost) {
        lost = false;
        return Response.json({ ...envelope, reference: 'wrong', revision: '2', outcome: 'saved' });
      }
    });
    const client = await openPhone(ticket, signal, fetcher);
    const plan = prepareTransfer(info, [{ ...words, files: [clip, clip] }]);
    await expect(resumeTransfer(client, plan, signal, () => {})).rejects.toMatchObject({
      locked: false,
    });
    expect(calls.filter((x) => x.action === 'send')).toHaveLength(2);
    await resumeTransfer(client, plan, signal, () => {});
    const commands = calls.filter((x) => x.action === 'send');
    expect(commands.map((x) => x.body.sequence)).toEqual([1, 2, 2, 3]);
    expect(commands[1]).toEqual(commands[2]);
    expect(new Set(commands.map((x) => x.id)).size).toBe(3);
    expect(commands.every((x) => !!x.id && x.body.ticket === ticket)).toBe(true);
    expect(commands.map((x) => x.body.piece && Object.keys(x.body.piece))).toEqual([
      expect.arrayContaining(['size', 'data', 'part', 'sha256']),
      expect.any(Array),
      expect.any(Array),
      undefined,
    ]);
    expect(commands[3].body.rows).toEqual([
      { words: words.words, media: [clip.media, clip.media] },
    ]);
  });
  it('keeps a failed or mismatched receipt from advancing a transfer', async () => {
    const { fetcher } = service((action) =>
      action === 'send'
        ? Response.json({ ...envelope, context: { ...context, instance_id: 'moved' } })
        : undefined,
    );
    const client = await openPhone(ticket, signal, fetcher);
    const plan = prepareTransfer(info, [words]);
    await expect(resumeTransfer(client, plan, signal, () => {})).rejects.toMatchObject({
      locked: true,
    });
    expect(plan.next).toBe(0);
  });
  it('preserves the prepared payload after edits and never sends the original filename', async () => {
    const original = {
      ...words,
      files: [{ ...clip, file: new Blob([clip.file], { type: clip.file.type }) }],
    };
    const plan = prepareTransfer(info, [original]);
    original.words = 'Edited after send';
    const { calls, fetcher } = service();
    await resumeTransfer(await openPhone(ticket, signal, fetcher), plan, signal, () => {});
    expect(calls.at(-1)?.body.rows).toEqual([{ words: words.words, media: [clip.media] }]);
  });
});

describe('Phone capture limits', () => {
  it('allows grouped mixed takes and guides the author toward missing descriptions', () => {
    const scope = { ...info, step: null, spaces: 2 };
    const shot = { ...words, title: 'Position', files: [clip] };
    expect(validateTakes(scope, [shot, { ...shot, files: [] }])).toBeNull();
    expect(validateTakes(scope, [words])).toBe('title');
    expect(validateTakes(scope, [{ ...shot, words: ' ', files: [] }])).toBe('empty');
    expect(
      validateTakes(scope, [
        { ...shot, files: [{ ...clip, media: { ...clip.media, alt: '  ' } }] },
      ]),
    ).toBe('caption');
    expect(validateTakes(scope, [{ ...shot, words: 'x'.repeat(1201) }])).toBe('words');
    expect(validateTakes({ ...scope, word_space: 2 }, [{ ...shot, words: '😀8' }])).toBe('words');
    expect(validateTakes({ ...scope, word_space: 0 }, [{ ...shot, words: '' }])).toBeNull();
    expect(validateTakes(scope, [{ ...shot, title: 'A\nB' }])).toBe('title');
    expect(validateTakes(scope, [shot, shot, shot])).toBe('limit');
    expect(validateTakes(scope, [{ ...shot, files: Array(7).fill(clip) }])).toBe('limit');
    expect(validateTakes({ ...scope, max_bytes: 180000 }, [shot])).toBe('limit');
    expect(validateTakes({ ...info, spaces: 0 }, [words])).toBeNull();
    expect(validateTakes({ ...info, spaces: 0 }, [{ ...words, files: [clip] }])).toBe('limit');
    expect(validateTakes(info, [words, words])).toBe('limit');
    expect(
      validateTakes(info, [
        { ...words, files: [{ ...clip, media: { ...clip.media, duration_ms: 60000 } }] },
      ]),
    ).toBe('file');
  });
});
