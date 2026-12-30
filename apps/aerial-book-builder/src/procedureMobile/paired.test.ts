import { it, expect, vi } from 'vitest';
import { newProcedure } from '../service/procedureWork';
import { CHUNK, digest, encode } from '../service/procedureMediaStudio/attachments';
import { openRevision, pairedLocation } from './pairedSource';
import { readReview, prepareDraft, sendDraft } from './requests';
import { removeDraftStep } from './draft';

const context = {
  actor_sid: 'S-1-5-21-7-8-9-1234',
  instance_id: '11111111-1111-1111-1111-111111111111',
};
const reviewer = 'S-1-5-21-7-8-9-6';
const meta = { contract: 'companion-v1' as const, context };
const ticket = 'AB12'.repeat(8);
const pair = {
  ...meta,
  edit_revision: true as const,
  language: 'es',
  code: 'AB12',
  state: 'waiting' as const,
  expires_at: '2026-12-28T00:00:00Z',
  remaining_seconds: 890,
  max_bytes: 0,
  spaces: 1,
  word_space: 0,
  step: null,
};
const signal = new AbortController().signal;
const access = {
  ...meta,
  people: [{ sid: reviewer, name: 'Demo' }],
  sites: ['East'],
  route: {
    rules: ['Quality'],
    required: [reviewer],
    independent: true,
    authors: [context.actor_sid],
    unavailable: [],
  },
};
const file = new Blob([new Uint8Array(CHUNK + 7).fill(31)], { type: 'video/webm' });
const sha256 = await digest(file);
const video = {
  sha256,
  size: file.size,
  mime: 'video/webm' as const,
  role: 'show' as const,
  alt: 'Prior clip',
  duration_ms: 2100,
};
const step = {
  title: 'Alinear',
  instruction: 'Coloque el pasador.',
  expected: 'Marca visible.',
  media: [video],
};
const content = {
  ...newProcedure({}),
  procedure_id: 'WI-18',
  title: 'Verificar',
  station: 'North',
  tags: ['Line', 'Box'],
  folder: 'East / Bench / Four',
  revision_note: 'Initial',
  language: 'es',
  steps: [step, { ...step, title: 'Repetir' }],
};
const source = { ...meta, expected_revision: '7', expected_status: 'approved' as const };
const response = (value: unknown) => Response.json(value);
function reader(overrides: Record<string, unknown> = {}, badPiece: Record<string, unknown> = {}) {
  return vi.fn<typeof fetch>(async (url, init) => {
    expect(url).toBe('/capture/api/edit-source');
    expect(init).toMatchObject({
      method: 'POST',
      cache: 'no-store',
      credentials: 'same-origin',
      redirect: 'error',
      mode: 'same-origin',
    });
    expect(new Headers(init?.headers).has('X-PCMRP-Command-Id')).toBe(false);
    const body = JSON.parse(String(init?.body));
    expect(body).toMatchObject({ expected_context: context, ticket });
    if (!body.sha256) return response({ ...source, content, approvers: [reviewer], ...overrides });
    const start = body.part * CHUNK;
    const data = encode(new Uint8Array(await file.slice(start, start + CHUNK).arrayBuffer()));
    return response({
      ...source,
      piece: { sha256, part: body.part, size: file.size, data, ...badPiece },
    });
  });
}
it('keeps translations, reviewer flags and references aligned while removing a step', () => {
  const base = {
    ...content,
    translations: [
      {
        title: 'Original',
        language: 'en',
        auto_translate_on_save: true,
        steps: [step, { ...step, title: 'Next' }],
      },
    ],
  };
  const changed = removeDraftStep(base, 0);
  expect(changed.translations?.[0]).toMatchObject({
    language: 'en',
    auto_translate_on_save: true,
    steps: [{ title: 'Next' }],
  });
  const linked = {
    ...base,
    steps: [step, { ...step, link: { procedure_id: 'INS-10', revision: '1' } }],
  };
  expect(removeDraftStep(linked, 0)).toBe(linked);
});
it('loads one account-bound video once, preserves location and reviewers and only uploads changed files', async () => {
  const send = reader();
  const saved = await openRevision(ticket, pair, signal, () => {}, send);
  expect(send).toHaveBeenCalledTimes(3);
  expect(saved.content).toEqual(content);
  expect(saved.approvers).toEqual([reviewer]);
  expect(pairedLocation(content, access)).toEqual({
    site: 'East',
    folder: 'Bench / Four',
    tags: 'Line, Box',
  });
  expect(await digest(saved.files[sha256])).toEqual(sha256);
  const next = { ...content, title: 'Nuevo título', revision_note: 'Nuevo título' };
  const plan = await prepareDraft(access, next, saved.files, [reviewer], saved);
  expect(plan.pieces).toHaveLength(0);
  expect(JSON.parse(plan.body)).toEqual({
    expected_context: context,
    ticket,
    expected_revision: '7',
    expected_status: 'approved',
    expect_no_holds: true,
    approvers: [reviewer],
    content: next,
  });
  await expect(prepareDraft(access, next, saved.files, [], saved)).rejects.toMatchObject({
    code: 'review',
  });
  for (const fields of [
    { language: 'en' },
    { folder: 'West' },
    { signoffs: 2 as const },
    { procedure_id: 'WI-19' },
    { tags: ['Box'] },
  ]) {
    await expect(
      prepareDraft(access, { ...next, ...fields }, saved.files, [reviewer], saved),
    ).rejects.toMatchObject({ code: 'changed' });
  }
  const fresh = new Blob(['new clip'], { type: 'video/webm' });
  const key = await digest(fresh);
  const changed = {
    ...next,
    steps: [step, { ...step, media: [{ ...video, sha256: key, size: fresh.size }] }],
  };
  const updated = await prepareDraft(
    access,
    changed,
    { ...saved.files, [key]: fresh },
    [reviewer],
    saved,
  );
  expect(updated.pieces.map((p) => p.sha256)).toEqual([key]);
});
it('keeps a legacy photo beside six inherited assets without uploading them again', async () => {
  const photo = { mime: 'image/png' as const, alt: 'Before the clip', data: 'iVBORw0KGgo=' };
  const cards = (count: number) => ({
    ...content,
    steps: [{ ...step, photo, media: Array(count).fill(video) }],
  });
  const original = cards(6);
  const saved = await openRevision(ticket, pair, signal, () => {}, reader({ content: original }));
  const plan = await prepareDraft(
    access,
    { ...saved.content, revision_note: 'Another look' },
    saved.files,
    [reviewer],
    saved,
  );
  expect(plan.pieces).toHaveLength(0);
  expect(JSON.parse(plan.body).content.steps).toEqual(original.steps);
  await expect(
    openRevision(ticket, pair, signal, () => {}, reader({ content: cards(7) })),
  ).rejects.toThrow();
});
it('protects the original revision after a missed save response and reuses the same command', async () => {
  const opened = await openRevision(ticket, pair, signal, () => {}, reader());
  const plan = await prepareDraft(
    access,
    { ...content, revision_note: 'New wording' },
    opened.files,
    [reviewer],
    opened,
  );
  const sent: string[] = [];
  const run = vi.fn<typeof fetch>(async (url, init) => {
    const body = JSON.parse(String(init?.body));
    if (String(url).endsWith('/session')) return response(meta);
    expect(body.ticket).toEqual(ticket);
    if (String(url).endsWith('/draft-route')) return response(access);
    sent.push(new Headers(init?.headers).get('X-PCMRP-Command-Id') + '-' + init?.body);
    return response({
      ...meta,
      outcome: 'draft',
      reference: 'WI-18',
      revision: sent.length === 1 ? '1' : '8',
    });
  });
  await expect(sendDraft(plan, signal, () => {}, run)).rejects.toMatchObject({ code: 'retry' });
  await expect(sendDraft(plan, signal, () => {}, run)).resolves.toMatchObject({ revision: '8' });
  expect(run.mock.calls.map(([path]) => path)).toEqual(
    ['session', 'draft-route', 'save-draft', 'session', 'save-draft'].map(
      (p) => '/capture/api/' + p,
    ),
  );
  expect(sent[1]).toEqual(sent[0]);
});
it('rejects a different employee, malformed source, changed version, duplicate reviewers and damaged clips', async () => {
  for (const wrong of [
    { context: { ...context, actor_sid: reviewer } },
    { expected_revision: '0' },
    { expected_status: null },
    { content: { ...content, language: 'de' } },
    { approvers: [reviewer, reviewer] },
    { content: { ...content, steps: [] } },
  ]) {
    const run = reader(wrong);
    await expect(openRevision(ticket, pair, signal, () => {}, run)).rejects.toThrow();
    expect(run).toHaveBeenCalledTimes(1);
  }
  for (const wrong of [
    { part: 12 },
    { sha256: '1'.repeat(64) },
    { size: file.size + 1 },
    { data: 'AAA=' },
    { data: encode(new Uint8Array(CHUNK)) },
  ]) {
    await expect(
      openRevision(ticket, pair, signal, () => {}, reader({}, wrong)),
    ).rejects.toMatchObject({ code: 'media' });
  }
  const changed = reader();
  const serve = vi.fn<typeof fetch>(async (path, init) => {
    const raw = await changed(path, init);
    return changed.mock.calls.length > 1
      ? response({ ...(await raw.json()), expected_revision: '8' })
      : raw;
  });
  await expect(openRevision(ticket, pair, signal, () => {}, serve)).rejects.toMatchObject({
    code: 'changed',
  });
  const ordinary = reader();
  await expect(
    openRevision(ticket, { ...pair, edit_revision: undefined }, signal, () => {}, ordinary),
  ).rejects.toThrow();
  expect(ordinary).not.toHaveBeenCalled();
});
it('accepts protected author lists only for a paired route and omits tickets for a new SOP', async () => {
  const call = vi.fn<typeof fetch>(async () => response(access));
  await expect(readReview(content, signal, context, call)).rejects.toMatchObject({
    code: 'invalid',
  });
  await expect(readReview(content, signal, context, call, ticket)).resolves.toEqual(access);
  expect(JSON.parse(String(call.mock.calls[1][1]?.body))).not.toHaveProperty('ticket');
  expect(JSON.parse(String(call.mock.calls[3][1]?.body))).toMatchObject({ ticket });
});
