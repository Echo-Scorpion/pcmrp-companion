import { expect, it, vi } from 'vitest';
import type { SopCaptureView, SopMedia, ProcedureContent } from '../generated/types.gen';
import { newProcedure, newStep } from '../procedureWork';
import { digest, encode } from '../procedureMediaStudio/attachments';
import { destination, planImport } from './destination';
import { readPacket, checkStatus, offer } from './read';

const signal = new AbortController().signal;
const pair_id = 'C' + 'D'.repeat(24);
const envelope = {
  contract: 'companion-v1' as const,
  context: { actor_sid: 'owner', instance_id: 'test' },
};
const request = { binding: 'reviewers and tags', revision: '1', status: 'approved' as const };
const revision = (fields: Partial<ProcedureContent> = {}) => ({
  ...newProcedure({}),
  procedure_id: 'INS-10',
  folder: 'North',
  ...fields,
});
const ready: SopCaptureView = {
  ...envelope,
  state: 'ready',
  pair_id,
  remaining_seconds: 890,
  expires_at: '2026-12-28T14:26:00Z',
};
const words = 'Check the blue mark.';
const bytes = new Uint8Array([1, 2, 3, 4]);
const file = new Blob([bytes], { type: 'image/jpeg' });
const media = async (): Promise<SopMedia> => ({
  mime: 'image/jpeg',
  alt: 'Shown',
  size: file.size,
  role: 'show',
  sha256: await digest(file),
});

it('pairs only a saved whole revision and never imports an edit as a capture packet', async () => {
  const draft = revision({ steps: Array.from({ length: 40 }, () => newStep()) });
  const scope = await destination(draft, request, null, true);
  expect(scope).toMatchObject({
    edit_revision: true,
    expected_revision: '1',
    expected_status: 'approved',
    step: null,
    spaces: 1,
    max_bytes: 0,
    word_space: 0,
  });
  await expect(destination(draft, request, 1, true)).rejects.toThrow();
  await expect(
    destination(draft, { ...request, revision: '0', status: null }, null, true),
  ).rejects.toThrow();
  await expect(planImport(draft, request, scope, [], {})).rejects.toThrow();
  const target = { scope, pair_id };
  expect(checkStatus(target, { ...ready, saved_revision: '2' }).saved_revision).toEqual('2');
  for (const view of [
    ready,
    { ...ready, saved_revision: '3' },
    { ...ready, saved_revision: '2', rows: [] },
    { ...ready, state: 'sending' as const },
  ]) {
    expect(() => checkStatus(target, view)).toThrow();
  }
});

it('binds the exact local draft, selected step, editorial metadata, folder, language and released source', async () => {
  const draft = revision({
    steps: [
      newStep(),
      {
        ...newStep(),
        instruction: 'Check',
        photo: { data: 'AQID', alt: 'Prior', mime: 'image/png' },
      },
    ],
  });
  const bound = await destination(draft, request, 1);
  expect(bound).toMatchObject({
    expected_revision: '1',
    expected_status: 'approved',
    step: 2,
    spaces: 5,
    word_space: 1194,
    language: 'en',
    folder: 'North',
  });
  expect(JSON.stringify(bound)).not.toContain('Check');
  for (const edit of [
    revision(),
    { ...draft, station: 'New station' },
    { ...draft, folder: 'South' },
  ]) {
    expect((await destination(edit, request, null)).draft_sha256).not.toEqual(bound.draft_sha256);
  }
  expect(
    (await destination(draft, { ...request, binding: 'other approval route' }, 1)).draft_sha256,
  ).not.toEqual(bound.draft_sha256);
  for (const id of ['', '../folder', 'two spaces']) {
    await expect(destination(revision({ procedure_id: id }), request, null)).rejects.toThrow();
  }
  await expect(destination(draft, request, 2)).rejects.toThrow();
});

it('keeps emphasis on exactly the original words for each phone append, punctuation and alphabet', async () => {
  for (const [lead, text, tail, words, join] of [
    ['', 'Stop', '.', 'Look left.', ' '],
    ['🔴 ', 'Párese', '\n', 'Revise el freno.', ''],
    ['注意', '停止', '', '再检查', ''],
    ['  ', 'Schutz', '', ', dann prüfen.', ''],
    ['🔷 ', 'تحذير', ' ', 'افحص', ''],
  ]) {
    for (const style of ['bold', 'italic', 'both'] as const) {
      const instruction = lead + text + tail;
      const marks = [{ start: Array.from(lead.trimStart()).length, text, style }];
      const original = {
        ...newStep(),
        instruction,
        instruction_marks: marks,
        warning: 'Isolate',
        critical: true,
        check: { kind: 'pass' as const },
      };
      const draft = revision({ steps: [newStep(), original] });
      const source = structuredClone(draft);
      const scope = await destination(draft, request, 1);
      const plan = await planImport(draft, request, scope, [{ words }], {});
      expect(plan.content.steps).toEqual([
        source.steps[0],
        { ...original, instruction: instruction + join + words },
      ]);
      expect(draft).toEqual(source);
    }
  }
});

it('only appends words to the selected source, retaining safety, checks, existing formatting and translations', async () => {
  const m = await media();
  const original = {
    ...newStep(),
    instruction: 'Stop.',
    instruction_marks: [{ start: 0, text: 'Stop', style: 'bold' as const }],
    warning: 'Wear a shield',
    critical: true,
    check: { kind: 'pass' as const },
    media: [m],
  };
  const draft = revision({
    steps: [newStep(), original],
    translations: [
      {
        title: 'Pieza',
        language: 'es',
        steps: [newStep(), { ...newStep(), captions: ['Vista previa'] }],
      },
    ],
  });
  const scope = await destination(draft, request, 1);
  const rows = [{ words, media: [{ ...m, alt: 'Gauge' }] }];
  const plan = await planImport(draft, request, scope, rows, { [m.sha256]: file });
  expect(plan.at).toBe(1);
  expect(plan.content.steps[1]).toMatchObject({
    ...original,
    instruction: 'Stop. ' + words,
    media: [m, ...rows[0].media],
  });
  expect(plan.content.steps[0]).toEqual(draft.steps[0]);
  expect(plan.content.translations![0].steps[1].captions).toEqual(['Vista previa', '']);
  expect(draft.steps[1].instruction).toBe('Stop.');
  await expect(
    planImport({ ...draft, title: 'Changed' }, request, scope, rows, { [m.sha256]: file }),
  ).rejects.toThrow();
  await expect(
    planImport(draft, { ...request, revision: '2' }, scope, rows, { [m.sha256]: file }),
  ).rejects.toThrow();
  await expect(planImport(draft, request, scope, rows, {})).rejects.toThrow();
  await expect(
    planImport(draft, request, scope, [{ words: 'a'.repeat(1199) }], {}),
  ).rejects.toThrow();
});

it('retains each phone group in order, fills only a completely blank position and rejects overflow atomically', async () => {
  const m = await media();
  const draft = revision({ steps: [{ ...newStep(), instruction: 'Keep me.' }, newStep()] });
  const scope = await destination(draft, request, null);
  const rows = [
    { title: 'Collect', media: [m, m] },
    { title: 'Read', words },
  ];
  const files = { [m.sha256]: file };
  const plan = await planImport(draft, request, scope, rows, files);
  expect(plan.at).toBe(1);
  expect(plan.content.steps.map((step) => step.title)).toEqual(['', 'Collect', 'Read']);
  expect(plan.content.steps[1].media).toEqual([m, m]);
  expect(plan.content.steps[2].instruction).toBe(words);
  expect(draft.steps).toHaveLength(2);
  const full = revision({
    steps: Array.from({ length: 40 }, () => ({ ...newStep(), title: 'Do not replace' })),
  });
  await expect(destination(full, request, null)).rejects.toThrow();
  await expect(planImport(draft, request, scope, [{ words }], {})).rejects.toThrow();
});

it('accepts a private QR only with its matching digest and verifies every status and piece', async () => {
  const available: SopCaptureView = {
    ...envelope,
    state: 'offer',
    pair_id,
    ticket_sha256: 'd'.repeat(64),
    qr: Array(21).fill('1'.repeat(21)),
  };
  expect(offer(available)?.pair_id).toBe(pair_id);
  expect(offer({ ...envelope, state: 'unavailable' })).toBeNull();
  for (const item of [
    { ...available, pair_id: 'bogus' },
    { ...available, qr: ['11'] },
    { ...available, ticket_sha256: 'e'.repeat(64) },
  ]) {
    expect(() => offer(item)).toThrow();
  }
  const m = await media();
  const target = { pair_id, scope: await destination(revision(), request, 0) };
  const rows = [{ words, media: [m, m] }];
  const status = { ...ready, rows };
  for (const bad of [
    { pair_id: 'wrong' },
    { remaining_seconds: 0 },
    { remaining_seconds: 902 },
    { rows: [] },
    { expires_at: '' },
  ]) {
    expect(() => checkStatus(target, { ...status, ...bad })).toThrow();
  }
  const piece = { sha256: m.sha256, size: m.size, part: 0, data: encode(bytes) };
  const read = vi.fn(async () => ({ ...ready, piece }));
  const packet = await readPacket(target, status, read, signal, () => {});
  expect(read).toHaveBeenCalledTimes(1);
  expect(await digest(packet[m.sha256])).toBe(m.sha256);
  for (const bad of [
    { ...ready, pair_id: 'wrong', piece },
    { ...ready, piece: { ...piece, part: 1 } },
    { ...ready, piece: { ...piece, data: 'AQIDBAA=' } },
    { ...ready, piece: { ...piece, data: 'AQIDBQ==' } },
  ]) {
    await expect(
      readPacket(
        target,
        status,
        async () => bad,
        signal,
        () => {},
      ),
    ).rejects.toThrow();
  }
  await expect(readPacket(target, status, read, AbortSignal.abort(), () => {})).rejects.toThrow();
});
