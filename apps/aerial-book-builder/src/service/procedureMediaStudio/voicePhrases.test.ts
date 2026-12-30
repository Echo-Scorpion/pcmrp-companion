import { describe, expect, it } from 'vitest';
import { speechWindows, fitVoiceDraft } from './voicePhrases';
import { narrationCues } from './automaticSteps';

describe('English video speech', () => {
  it('uses the original clock for audible phrases separated by a long pause', () => {
    const input = new Float32Array(9 * 16000);
    input.fill(0.05, 500 * 16, 1250 * 16);
    input.fill(0.08, 1480 * 16, 2500 * 16);
    input.fill(0.1, 4600 * 16, 5700 * 16);
    input.fill(0.08, 7100 * 16, 8290 * 16);
    const windows = speechWindows(input);
    expect(windows).toHaveLength(3);
    const [a, b, c] = windows;
    expect(a.startMs).toBeLessThanOrEqual(500);
    expect(a.endMs).toBeGreaterThanOrEqual(2500);
    expect(a.endMs).toBeLessThan(b.startMs);
    expect(b.startMs).toBeGreaterThan(4000);
    expect(b.endMs).toBeLessThan(c.startMs);
    expect(c.endMs).toBeGreaterThanOrEqual(8290);
    expect(c.endMs).toBeLessThanOrEqual(9000);
    for (const span of windows) {
      expect(span.samples).toHaveLength(16 * (span.endMs - span.startMs));
      expect(span.samples.buffer).toBe(input.buffer);
    }
  });
  it('ignores an empty clock, one sharp click and non-finite samples', () => {
    const samples = new Float32Array(16000);
    expect(speechWindows(samples)).toEqual([]);
    samples[4000] = 1;
    expect(speechWindows(samples)).toEqual([]);
    samples[2000] = Number.NaN;
    expect(() => speechWindows(samples)).toThrow();
  });
  it('never sends more than thirty seconds of uninterrupted speech and never invents a join', () => {
    const words = speechWindows(new Float32Array(59 * 16000).fill(0.2));
    expect(words[0].startMs).toBe(0);
    expect(words.at(-1)?.endMs).toBe(59000);
    expect(words.every((w) => w.samples.length <= 480000)).toBe(true);
    expect(words.reduce((n, w) => n + w.samples.length, 0)).toBe(59 * 16000);
  });
});

describe('bounded draft from a long narration', () => {
  const parts = Array.from({ length: 120 }, (_, i) => ({
    startMs: i * 10000,
    endMs: (i + 1) * 10000,
    text: 'Check part ' + i + '.',
  }));
  it('preserves every word and the last second of a 20 minute take within 40 editable steps', () => {
    const draft = fitVoiceDraft(parts, 1200000);
    expect(draft).toHaveLength(40);
    expect(draft[0].startMs).toBe(0);
    expect(draft.at(-1)?.endMs).toBe(1200000);
    expect(draft.map((d) => d.text).join('\n')).toEqual(parts.map((d) => d.text).join('\n'));
    expect(narrationCues(draft, 1200000, 40)).toHaveLength(40);
    expect(parts[0].text).toBe('Check part 0.');
  });
  it('uses the remaining room, respects long descriptions and fails before truncating', () => {
    const input = [700, 400, 400, 700].map((size, i) => ({ ...parts[i], text: 'A'.repeat(size) }));
    const result = fitVoiceDraft(input, 40000, 2);
    expect(result.map((e) => e.text.length)).toEqual([1101, 1101]);
    expect(() => fitVoiceDraft(input, 40000, 1)).toThrow();
    expect(() => fitVoiceDraft(input, 40000, 0)).toThrow();
    expect(() => fitVoiceDraft(input, 39999, 3)).toThrow();
  });
  it('still rejects invalid replies even on a grouping boundary', () => {
    const overlap = parts.slice();
    overlap[40] = { ...parts[40], startMs: parts[39].endMs - 1 };
    expect(() => fitVoiceDraft(overlap, 1200000)).toThrow();
    expect(() => fitVoiceDraft([{ ...parts[0], text: '\u202e' }], 1200000)).toThrow();
    const hidden = { ...parts[0], hidden: 'extra' };
    expect(() => fitVoiceDraft([hidden], 1200000)).toThrow();
  });
});
