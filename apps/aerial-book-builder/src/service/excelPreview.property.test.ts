import { expect, it } from 'vitest';
import { previewPage, previewPageInput } from './excelPreview';

it('partitions every filtered preview into the same original row occurrences in order', () => {
  for (let size = 0; size <= 41; size++) {
    const original = Array.from({ length: size }, (_, i) => i);
    const choices = [
      undefined,
      ...Array.from({ length: 8 }, (_, mask) => original.filter((i) => mask & (1 << (i % 3)))),
    ];
    for (const indexes of choices) {
      const expected = indexes ?? original;
      // Build an independent sequence of ten-row chunks by sequential consumption.
      const remaining = expected.slice();
      const chunks: number[][] = [];
      do {
        chunks.push(remaining.splice(0, 10));
      } while (remaining.length);
      for (let request = -1; request <= chunks.length + 1; request++) {
        const { visible, count, page, last, first } = previewPage(size, indexes, request);
        expect(count).toBe(expected.length);
        expect(last).toBe(chunks.length - 1);
        const wanted = request < 0 ? 0 : request >= chunks.length ? chunks.length - 1 : request;
        expect(page).toBe(wanted);
        expect(visible).toEqual(chunks[wanted]);
        expect(first).toBe(chunks.slice(0, wanted).flat().length);
      }
    }
  }
});

it('accepts only available page numbers and keeps partial keyboard edits separate', () => {
  for (const pages of [1, 2, 9, 10, 11, 21, 100, 10000]) {
    const allowed = new Set(Array.from({ length: pages }, (_, i) => String(i + 1)));
    for (let n = -1; n <= pages + 1; n++) {
      const text = String(n);
      if (previewPageInput(text, pages - 1) !== (allowed.has(text) ? n - 1 : null))
        throw new Error('Incorrect page ' + text + ' of ' + pages);
    }
    for (const draft of ['', '-', '0', '1.5', 'NaN', 'Infinity'])
      expect(previewPageInput(draft, pages - 1)).toBeNull();
  }
  const typing = ['', '2', '21', '', '0', '9'];
  expect(typing.map((value) => previewPageInput(value, 20))).toEqual([null, 1, 20, null, null, 8]);
  expect(previewPage(100000, undefined, 9999).visible.at(-1)).toBe(99999);
});
