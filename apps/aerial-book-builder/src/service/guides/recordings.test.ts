import { expect, it } from 'vitest';
import { guides } from './library';
import { recording, recordingIds, timecode } from './recordings';

it('gives every written guide a matching full-window walkthrough', () => {
  expect([...recordingIds].sort()).toEqual(guides.map((g) => g.id).sort());
});

it('ties each clip to a guide and readable, consecutive chapters', () => {
  expect(recordingIds).toEqual(
    expect.arrayContaining([
      'export-excel',
      'navigation',
      'inline-component',
      'inline-bom',
      'quote-replies',
      'whole-quote',
      'quote-award',
      'po-draft',
      'po-approve',
      'po-receive',
      'po-inspect',
      'po-return',
      'supplier-credit',
      'po-correct',
      'buyer-report',
      'supplier-delivery',
      'box-labels',
      'multi-quote',
      'receiver-documents',
      'part-purchasing',
      'vault-files',
    ]),
  );
  expect(recordingIds.length).toBeGreaterThan(10);
  for (const id of recordingIds) {
    expect(
      guides.some((guide) => guide.id === id),
      id,
    ).toBe(true);
    const clip = recording(id)!;
    expect(clip.chapters.length).toBeGreaterThanOrEqual(3);
    expect(clip.chapters[0].start).toBe(0);
    for (const [i, chapter] of clip.chapters.entries()) {
      expect(chapter.end).toBe(clip.chapters[i + 1]?.start ?? clip.duration);
      expect(chapter.end - chapter.start).toBeGreaterThanOrEqual(3);
      expect(chapter.text.length).toBeLessThan(130);
    }
    expect(clip.url).toBe('/companion-guides/' + id + '.webm');
  }
});

it('keeps chapter times and media requests local to known guides', () => {
  expect(timecode(69)).toBe('1:09');
  expect(recording('constructor')).toBeUndefined();
  expect(recording('../')).toBeUndefined();
  expect(recording('https://elsewhere.test')).toBeUndefined();
});
