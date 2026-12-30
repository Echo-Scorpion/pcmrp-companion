import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { newProcedure, newStep } from '../procedureWork';
import { FilePicker } from '../SopMedia';
import { addFiles, photoAttachment, stageInstruction, type SopAttachment } from '../sopFiles';
import { planGallery, replaceStaged } from './gallery';
import { room } from './sequence';
import { thumbnailOptions } from './thumbnail';

function asset(alt: string, video = false): SopAttachment {
  const mime = video ? 'video/mp4' : 'image/jpeg';
  const file = new Blob([alt], { type: mime });
  return {
    file,
    media: {
      sha256: alt[0].repeat(64),
      mime,
      alt,
      role: 'show',
      size: file.size,
      duration_ms: video ? 912 : null,
    },
  };
}
const still = asset('align');
const clip = asset('bend', true);
const items = [still, clip];

it('keeps the selected cover when a later bad example reuses the photo and is edited', async () => {
  // An unrelated first photo makes a silent fallback to automatic selection observable.
  const overview = asset('a workstation');
  const chosen = asset('b clamp seated');
  const otherUse: SopAttachment = {
    file: chosen.file,
    media: { ...chosen.media, alt: 'Point out the gap', role: 'bad' },
  };
  const edited = asset('c marking');
  const originals = [overview, chosen, otherUse];
  const { content } = await planGallery(newProcedure({}), originals);
  const selected = chosen.media.sha256;
  const draft = { ...content, thumbnail_sha256: selected };
  expect((await thumbnailOptions(draft.steps, selected)).active?.sha256).toBe(selected);

  const next = await replaceStaged(
    draft,
    addFiles({}, originals),
    { step: 2, index: 0, sha256: selected },
    edited,
  );

  expect(next.content.steps[1].media).toEqual([chosen.media]);
  expect(next.content.steps[2].media).toEqual([
    { ...edited.media, alt: otherUse.media.alt, role: otherUse.media.role },
  ]);
  expect(next.files[selected]).toBe(chosen.file);
  expect(next.files[edited.media.sha256]).toBe(edited.file);
  const cover = await thumbnailOptions(next.content.steps, next.content.thumbnail_sha256);
  expect(cover.active?.sha256).toBe(selected);
  expect(cover.reverted).toBe(false);
  expect(next.content.thumbnail_sha256).toBe(selected);
});

function translated() {
  return {
    ...newProcedure({}),
    translations: [{ language: 'fr', title: 'Insérer', steps: [newStep()] }],
  };
}

it('follows the edited cover only after the last eligible placement changes', async () => {
  const old = asset('before');
  const edited = asset('changed');
  const original = old.media.sha256;
  const other = asset('after');
  for (const role of ['bad', 'good', 'show'] as const) {
    const repeated = { file: old.file, media: { ...old.media, role } };
    const inputs = [other, old, repeated];
    const { content } = await planGallery(newProcedure({}), inputs);
    const result = await replaceStaged(
      { ...content, thumbnail_sha256: original },
      addFiles({}, inputs),
      { step: 1, index: 0, sha256: original },
      edited,
    );
    const expected = role === 'bad' ? edited.media.sha256 : original;
    expect(result.content.thumbnail_sha256, role).toBe(expected);
    expect((await thumbnailOptions(result.content.steps, expected)).active?.sha256).toBe(expected);
    expect(result.content.steps[2].media).toEqual([repeated.media]);
    expect(result.files[original]).toBe(old.file);
  }
});

it('preserves a selected inline photo when another attachment shares its image', async () => {
  const photo = { mime: 'image/png' as const, alt: 'Clamps', data: 'AQID' };
  const attachment = await photoAttachment(photo);
  const key = attachment.media.sha256;
  const draft = {
    ...newProcedure({}),
    thumbnail_sha256: key,
    steps: [
      { ...newStep(), photo },
      { ...newStep(), media: [attachment.media] },
    ],
  };
  const next = await replaceStaged(
    draft,
    addFiles({}, [attachment]),
    { step: 1, index: 0, sha256: key },
    asset('derivative'),
  );
  expect(next.content.thumbnail_sha256).toBe(key);
  expect((await thumbnailOptions(next.content.steps, key)).active?.photo).toEqual(photo);
  expect(next.content.steps[0].photo).toEqual(photo);
});

it('replaces just one local copy, retaining source and translated descriptions, role and cover choice', async () => {
  const { content } = await planGallery(translated(), items, 0);
  const draft = { ...content, thumbnail_sha256: still.media.sha256 };
  draft.steps[0].media![0].role = 'good';
  draft.translations![0].steps[0].captions = ['aligner', 'plier'];
  const local = addFiles({}, items);
  const edited = asset('cover');
  const next = await replaceStaged(
    draft,
    local,
    { step: 0, index: 0, sha256: still.media.sha256 },
    edited,
  );
  expect(next.content.steps[0].media).toEqual([
    { ...edited.media, alt: 'align', role: 'good' },
    clip.media,
  ]);
  expect(next.content.translations).toEqual(draft.translations);
  expect(next.content.thumbnail_sha256).toBe(edited.media.sha256);
  expect(next.files).toEqual(addFiles({}, [edited, clip]));
  expect(local[still.media.sha256]).toBe(still.file);
  expect(draft.steps[0].media![0].sha256).toBe(still.media.sha256);
});

it('keeps other uses and rejects a changed, unaligned, missing or oversized replacement', async () => {
  const { content } = await planGallery(translated(), [clip, clip], 0);
  const local = addFiles({}, [clip]);
  const target = { step: 0, index: 1, sha256: clip.media.sha256 };
  const copy = await replaceStaged(content, local, target, still);
  expect(copy.files[clip.media.sha256]).toBe(clip.file);
  expect(copy.content.steps[0].media![0]).toEqual(clip.media);
  expect(copy.content.steps[0].media![1]).toMatchObject({
    sha256: still.media.sha256,
    alt: 'bend',
  });
  await expect(replaceStaged(content, {}, target, still)).rejects.toThrow();
  await expect(
    replaceStaged(content, local, { ...target, sha256: still.media.sha256 }, still),
  ).rejects.toThrow();
  const oversized = {
    ...content,
    steps: [
      {
        ...content.steps[0],
        media: [
          clip.media,
          clip.media,
          ...Array(3).fill({ ...still.media, size: 8 * 1024 * 1024 }),
        ],
      },
    ],
  };
  await expect(replaceStaged(oversized, local, target, still)).rejects.toThrow(/24 MB/);
  content.translations![0].steps = [];
  await expect(replaceStaged(content, local, target, still)).rejects.toThrow(/translations/i);
});

it('offers mixed gallery selection for one step and for automatically creating separate steps', () => {
  for (const batch of [true, false]) {
    const html = renderToStaticMarkup(
      createElement(FilePicker, { limit: 3, reading: vi.fn(), attach: vi.fn(), batch }),
    );
    expect(html).toContain('multiple=""');
    expect(html).toContain('image/jpeg,image/png,video/mp4,video/webm');
    expect(html).toContain(batch ? 'One step per file' : 'this step');
    expect(html).toMatch(/camera roll/i);
  }
});

it('adds mixed media in picker order to just the active step, retaining prior captions', async () => {
  const source = translated();
  const first = await planGallery(source, [still], 0);
  const draft = first.content;
  draft.translations![0].steps[0].captions = ['aligner'];
  const result = await planGallery(draft, [clip, asset('check')], 0);
  expect(result.at).toBe(0);
  expect(result.content.steps).toHaveLength(1);
  expect(result.content.steps[0].media?.map((m) => m.alt)).toEqual(['align', 'bend', 'check']);
  expect(result.content.translations![0].steps[0].captions).toEqual(['aligner', '', '']);
  expect(source).toEqual(translated());
  expect(draft.steps[0].media).toHaveLength(1);
});

it('uses all 40 positions and preserves translations and transfer order when adding separate steps', async () => {
  const draft = translated();
  draft.steps = Array.from({ length: 39 }, newStep);
  draft.translations[0].steps = Array.from({ length: 39 }, newStep);
  draft.steps[37].expected = 'Gap closed';
  expect(room(draft).available).toBe(2);
  const { content, at } = await planGallery(draft, items);
  expect(at).toBe(38);
  expect(content.steps).toHaveLength(40);
  expect(content.steps[37].expected).toBe('Gap closed');
  expect(content.steps.slice(-2).map((s) => s.title)).toEqual(['align', 'bend']);
  expect(content.translations![0].steps.slice(-2).map((s) => s.captions)).toEqual([[''], ['']]);
  const staged = await stageInstruction(content, addFiles({}, items));
  expect(staged.media.map((m) => m.sha256)).toEqual(items.map((item) => item.media.sha256));
  expect(staged.files[clip.media.sha256]).toBe(clip.file);
  draft.translations[0].steps[38].warning = 'Danger';
  await expect(planGallery(draft, items)).rejects.toThrow(/40/);
  expect(draft.translations[0].steps[38].warning).toBe('Danger');
});

it('rejects a whole selection before mutating an oversized or changed draft', async () => {
  const draft = translated();
  draft.steps[0].photo = { data: 'AQID', mime: 'image/jpeg', alt: 'Old photo' };
  await expect(planGallery(draft, Array(6).fill(still), 0)).rejects.toThrow(/six/i);
  await expect(planGallery(draft, items, 1)).rejects.toThrow(/step/i);
  expect(draft.steps[0].media).toBeUndefined();
  draft.steps[0].media = Array(3).fill({ ...clip.media, size: 8 * 1024 * 1024 });
  for (const at of [0, undefined]) {
    await expect(planGallery(draft, items, at)).rejects.toThrow(/24 MB/);
  }
  expect(draft.steps).toHaveLength(1);
  expect(draft.steps[0].media).toHaveLength(3);
  draft.translations[0].steps.pop();
  await expect(planGallery(draft, items, 0)).rejects.toThrow(/translation/i);
});
