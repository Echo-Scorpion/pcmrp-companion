import { expect, it } from 'vitest';
import type { ProcedureContent, SopMedia } from '../generated/types.gen';
import { newProcedure, newStep } from '../procedureWork';
import { checkCue, checkSource, milliseconds, planSequence, room, type Shot } from './sequence';

function attachment(type: SopMedia['mime'], size = 25, duration_ms?: number) {
  const media: SopMedia = {
    mime: type,
    size,
    role: 'show',
    alt: 'copy',
    sha256: 'a'.repeat(64),
    duration_ms,
  };
  return { file: new Blob([new Uint8Array(size)], { type }), media };
}
function frame(title = 'Face the label'): Shot {
  return { title, frame: 625, image: attachment('image/png') };
}
function clip(size = 45): Shot {
  return {
    ...frame('Read 12 mm'),
    range: { from: 250, to: 1000 },
    clip: attachment('video/webm', size, 750),
  };
}
function source(n = 1): ProcedureContent {
  return {
    ...newProcedure({}),
    steps: Array.from({ length: n }, newStep),
    translations: [
      { language: 'fr', title: 'Contrôle', steps: Array.from({ length: n }, newStep) },
    ],
  };
}

it('reuses only a final blank in every language and accounts for all 40 positions', async () => {
  const draft = source(39);
  expect(room(draft)).toEqual({ at: 38, available: 2 });
  const made = await planSequence(draft, [clip(), frame()], 2000);
  expect(made.at).toBe(38);
  expect(made.content.steps).toHaveLength(40);
  expect(made.content.steps[38]).toMatchObject({
    title: 'Read 12 mm',
    instruction: '',
    expected: '',
    warning: null,
  });
  expect(made.content.steps[38].media?.map((item) => item.alt)).toEqual([
    'Read 12 mm',
    'Read 12 mm',
  ]);
  expect(made.content.steps[38].planned_seconds).toBeUndefined();
  expect(made.content.translations![0].steps[38].captions).toEqual(['', '']);
  expect(made.content.translations![0].steps[39].captions).toEqual(['']);
  expect(made.items).toHaveLength(3);
  expect(made.bytes).toBe(95);
  expect(draft).toEqual(source(39));
  draft.translations![0].steps[38].warning = 'Ne pas toucher.';
  expect(room(draft)).toEqual({ at: 39, available: 1 });
  await expect(planSequence(draft, [frame(), clip()], 2000)).rejects.toThrow(/40/);
  const full = source(40);
  full.steps[39].check = { kind: 'pass' };
  expect(room(full).available).toBe(0);
  await expect(planSequence(full, [frame()], 2000)).rejects.toThrow(/40/);
  full.translations![0].steps.pop();
  await expect(planSequence(full, [frame()], 2000)).rejects.toThrow(/translation/i);
});

it('preserves prior steps, cover quotes, links and unfinished translations exactly', async () => {
  const draft = source();
  draft.paper = {
    cover: true,
    cover_notes: {
      language: 'en',
      sections: [
        { position: 1, heading: 'Purpose', text: '12 mm', quote: { step: 1, field: 'expected' } },
      ],
    },
  };
  Object.assign(draft.steps[0], {
    title: 'Existing',
    expected: '12 mm',
    link: { procedure_id: 'TEST', revision: '3' },
    expected_marks: [{ start: 0, text: '12 mm', style: 'italic' }],
    media: [attachment('image/jpeg', 42).media],
    warning: 'Turn off the machine.',
  });
  draft.translations![0].steps[0].captions = ['Mesure'];
  const copy = structuredClone(draft);
  const next = await planSequence(draft, [frame()], 3000);
  expect(next.at).toBe(1);
  expect(next.content.steps[0]).toEqual(copy.steps[0]);
  expect(next.content.translations![0].steps[0]).toEqual(copy.translations![0].steps[0]);
  expect(next.content.paper).toEqual(copy.paper);
  expect(next.bytes).toBe(67);
  expect(draft).toEqual(copy);
});

it('counts original media and precisely enforces the shared 24 MiB budget', async () => {
  const limit = 24 * 1024 * 1024;
  const draft = source();
  const media = attachment('video/webm', 10, 750).media;
  draft.steps[0].media = Array.from({ length: 3 }, () => ({ ...media, size: 8 * 1024 * 1024 }));
  draft.steps[0].media[0].size -= 70;
  expect((await planSequence(draft, [clip()], 2000)).bytes).toBe(limit);
  await expect(planSequence(draft, [clip(46)], 2000)).rejects.toThrow(/24/);
  await expect(planSequence(source(), [clip(8 * 1024 * 1024 + 1)], 2000)).rejects.toThrow(/8 MiB/);
  await expect(planSequence(source(), [{ ...clip(), clip: undefined }], 2000)).rejects.toThrow(
    /clip/i,
  );
  await expect(
    planSequence(source(), [{ ...frame(), image: attachment('image/png', 120001) }], 2000),
  ).rejects.toThrow(/image/i);
  const big = source(2);
  big.steps[0].instruction = 'x'.repeat(260001);
  await expect(planSequence(big, [frame()], 2000)).rejects.toThrow(/too much text/i);
});

it('counts inline photos only when the save step would transfer them separately', async () => {
  const draft = source(3);
  const photo = { mime: 'image/jpeg' as const, alt: 'Clip', data: btoa('a'.repeat(110_000)) };
  draft.steps[0].photo = photo;
  expect((await planSequence(draft, [frame()], 2000)).bytes).toBe(25);
  draft.steps[1].photo = photo;
  const next = await planSequence(draft, [frame()], 2000);
  expect(next.bytes).toBe(220025);
  expect(next.content.steps[0].photo).toEqual(photo);
  draft.steps[1].media = Array.from({ length: 6 }, () => attachment('image/png').media);
  await expect(planSequence(draft, [frame()], 2000)).rejects.toThrow(/six files/i);
});

it('validates millisecond selections and excludes the end frame without rounding bad input', () => {
  expect(milliseconds('0.625')).toBe(625);
  expect(milliseconds('1.25')).toBe(1250);
  for (const input of ['', '-1', 'Infinity', '1.2506', '1e2'])
    expect(milliseconds(input)).toBeNaN();
  expect(() =>
    checkCue({ ...frame(), frame: 59998, range: { from: 0, to: 59999 } }, 60001),
  ).not.toThrow();
  for (const bad of [
    { ...frame(), title: ' ' },
    { ...frame(), title: 'a\u202eb' },
    { ...frame(), title: 'a'.repeat(97) },
    { ...frame(), frame: 0.1 },
    { ...frame(), frame: 60001 },
    { ...frame(), frame: -1 },
    { ...clip(), range: { from: 0, to: 60000 } },
    { ...clip(), range: { from: 625, to: 625 } },
    { ...clip(), range: { from: 626, to: 999 } },
    { ...clip(), range: { from: 0, to: 625 } },
    { ...clip(), range: { from: 0, to: NaN } },
  ])
    expect(() => checkCue(bad, 60001)).toThrow();
  expect(() => checkSource({ size: 0, type: 'video/webm' })).toThrow();
  expect(() => checkSource({ size: 256 * 1024 * 1024 + 1, type: 'video/webm' })).toThrow(/256 MiB/);
  expect(() => checkSource({ size: 2048, type: 'text/plain' })).toThrow(/MP4/);
});
