import { uiText } from '../interfaceLanguage';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { newProcedure, newStep } from '../procedureWork';
import { SopPictureList } from '../SopFinder';
import { compareContent } from '../procedureComparison/comparison';
import { photoAttachment, stageInstruction } from '../sopFiles';
import { thumbnailOptions } from './thumbnail';
import type { ProcedureStep, ProcedureSummary, SopMedia } from '../generated/types.gen';

const first = { mime: 'image/png' as const, alt: 'Left', data: 'AQID' };
const image: SopMedia = {
  sha256: 'c'.repeat(64),
  size: 4,
  mime: 'image/jpeg',
  alt: 'Blue line',
  role: 'good',
};
const rejected: SopMedia = { ...image, sha256: 'b'.repeat(64), role: 'bad' };
const video: SopMedia = {
  ...image,
  sha256: 'a'.repeat(64),
  role: 'show',
  mime: 'video/mp4',
  duration_ms: 1500,
};
const steps: ProcedureStep[] = [
  { ...newStep(), photo: first },
  { ...newStep(), media: [video, rejected, image] },
];

it('matches the first eligible photo, allows a later selection, and follows reorder and removal', async () => {
  const automatic = await thumbnailOptions(steps);
  expect(automatic.active?.label).toContain('Left');
  expect(automatic.choices).toHaveLength(2);
  const selected = await thumbnailOptions(steps, image.sha256);
  expect(selected.active?.label).toContain('Step 2');
  expect(selected.active?.media).toBe(image);
  const localized = await thumbnailOptions(steps, image.sha256, uiText('es'));
  expect(localized.active?.label).toBe('Paso 2 · Foto 3 · Blue line');
  expect(localized.active?.media).toBe(image);
  const moved = await thumbnailOptions([...steps].reverse(), image.sha256);
  expect(moved.active?.label).toContain('Step 1');
  expect(moved.active?.media).toBe(image);
  for (const invalid of [rejected.sha256, video.sha256, 'd'.repeat(64)]) {
    const cleared = await thumbnailOptions(steps, invalid);
    expect(cleared.reverted).toBe(true);
    expect(cleared.active?.photo).toBe(first);
  }
  const missing = await thumbnailOptions(
    [
      { ...steps[0], photo_role: 'bad' },
      { ...newStep(), media: [video, rejected] },
    ],
    image.sha256,
  );
  expect(missing.active).toBeUndefined();
  expect(missing.reverted).toBe(true);
});

it('keeps the same catalog image when Save moves an inline photo into a separate transfer', async () => {
  const photo = { ...first, data: btoa('x'.repeat(100000)) };
  const key = (await photoAttachment(photo)).media.sha256;
  const draft = {
    ...newProcedure({}),
    steps: [steps[1], { ...newStep(), photo }, { ...newStep(), photo }],
    thumbnail_sha256: key,
  };
  const old = await thumbnailOptions(draft.steps, key);
  expect(old.active?.photo).toBe(photo);
  expect(old.choices).toHaveLength(2);
  const staged = await stageInstruction(draft, {});
  expect(staged.content.thumbnail_sha256).toBe(key);
  expect(staged.files[key].size).toBe(100000);
  const next = await thumbnailOptions(staged.content.steps, key);
  expect(next.active?.media?.sha256).toBe(key);
  expect(next.active?.label).toBe(old.active?.label);
  expect(next.reverted).toBe(false);
});

it('identifies changed catalog pictures in revision review without displaying raw digests', () => {
  const draft = { ...newProcedure({}), steps };
  const comparison = compareContent(draft, { ...draft, thumbnail_sha256: image.sha256 });
  expect(comparison.details).toEqual([
    { field: 'Catalog picture', before: 'Automatic', after: expect.stringContaining('Blue line') },
  ]);
  expect(JSON.stringify(comparison.details)).not.toContain(image.sha256);
});

it('uses the authorized catalog thumbnail even if there is no local step file', () => {
  const item: ProcedureSummary = {
    approvals: 1,
    signoffs: 1,
    operation: null,
    part_number: null,
    requires_reverification: false,
    revision_note: 'Approved sample',
    procedure_id: 'Q1',
    title: 'Check',
    thumbnail: first,
    languages: ['en'],
    station: 'Bench',
    revision: '1',
    status: 'approved',
    changed_at: '2026-12-25T00:00:00Z',
  };
  const html = renderToStaticMarkup(
    createElement(SopPictureList, { items: [item], open: vi.fn() }),
  );
  expect(html).toContain('alt="Left"');
  expect(html).toContain('data:image/png;base64,AQID');
});
