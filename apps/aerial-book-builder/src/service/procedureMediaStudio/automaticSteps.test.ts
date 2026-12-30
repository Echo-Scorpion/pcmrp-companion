import { describe, expect, it } from 'vitest';
import {
  changedArea,
  narrationCues,
  regroupNarration,
  reviewedNarration,
  sceneCues,
} from './automaticSteps';
import { areaMask } from './areaMask';

describe('automatic written step drafts', () => {
  it('rounds redactions outward and rejects incomplete or reversed edges', () => {
    expect(areaMask(101, 51, ['10', '10', '90', '90'])).toEqual({
      tool: 'Redact',
      text: '',
      start: { x: 10, y: 5 },
      end: { x: 91, y: 46 },
    });
    for (const edges of [
      ['', '0', '100', '100'],
      ['0', '100', '100', '50'],
      ['0', '0', '101', '100'],
      ['0', '0', '0', '10'],
    ]) {
      expect(areaMask(101, 51, edges)).toBeUndefined();
    }
  });
  const item = { startMs: 100, endMs: 600, text: 'Press the blue button.' };
  it('groups corrected words for review without rewriting quantities, warnings or a selected clip', () => {
    const original = narrationCues(
      [
        { ...item, text: 'Fit 21 washers.' },
        { startMs: 650, endMs: 1400, text: 'Do not exceed 2.5 mm.' },
        { startMs: 1600, endMs: 2300, text: 'Inspect the seal.' },
      ],
      2300,
      3,
    );
    original[0].instruction = 'Fit 12 washers.';
    original[2].range = { from: 1600, to: 2300 };
    const fewer = regroupNarration(original, 'fewer', 2300, 3);
    expect(fewer).toEqual([
      {
        title: 'Fit 12 washers.',
        instruction: 'Fit 12 washers.\nDo not exceed 2.5 mm.',
        timing: { from: 100, to: 1400 },
        frame: 349,
        sourceMarks: [
          { from: 100, to: 600, frame: 349 },
          { from: 650, to: 1400, frame: 1024 },
        ],
      },
      {
        title: 'Inspect the seal.',
        instruction: 'Inspect the seal.',
        timing: { from: 1600, to: 2300 },
        frame: 1949,
        range: { from: 1600, to: 2300 },
      },
    ]);
    expect(original.map((cue) => cue.instruction)).toEqual([
      'Fit 12 washers.',
      'Do not exceed 2.5 mm.',
      'Inspect the seal.',
    ]);
  });
  it('separates sentences within the mark, keeps soft wraps intact and stops at draft capacity', () => {
    const cues = narrationCues(
      [
        { startMs: 10, endMs: 1510, text: 'Do not\nexceed 2.5 mm. Check the seal.' },
        { startMs: 1800, endMs: 2600, text: 'Fit the pin. Lock the guard.' },
      ],
      3000,
      3,
    );
    cues[1].range = cues[1].timing;
    const more = regroupNarration(cues, 'more', 3000, 3);
    expect(more.map((cue) => cue.instruction)).toEqual([
      'Do not\nexceed 2.5 mm.',
      'Check the seal.',
      'Fit the pin. Lock the guard.',
    ]);
    expect(more[0].title).toBe('Do not exceed 2.5 mm.');
    expect(more[0].timing?.from).toBe(10);
    expect(more[0].timing?.to).toBe(more[1].timing?.from);
    expect(more[1].timing?.to).toBe(1510);
    for (const cue of more) {
      expect(cue.frame).toBeGreaterThanOrEqual(cue.timing!.from);
      expect(cue.frame).toBeLessThan(cue.timing!.to);
    }
    expect(more[2]).toEqual(cues[1]);
    expect(regroupNarration(cues, 'more', 3000, 2)).toEqual(cues);
  });
  it('leaves indivisible words, one-millisecond marks and overlong combinations alone', () => {
    for (const text of ['Do not\nremove the guard.', 'Wait for 0.005 mm.', 'Use part No. 4.']) {
      const cues = narrationCues([{ ...item, text }], 1000, 3);
      expect(regroupNarration(cues, 'more', 1000, 3)).toEqual(cues);
    }
    const brief = narrationCues([{ ...item, endMs: 101, text: 'Hold. Release.' }], 1000, 2);
    expect(regroupNarration(brief, 'more', 1000, 2)).toEqual(brief);
    const long = narrationCues(
      [item, { startMs: 700, endMs: 900, text: 'A'.repeat(1200) }],
      1000,
      2,
    );
    expect(regroupNarration(long, 'fewer', 1000, 2)).toEqual(long);
    long[1].instruction = ' ';
    expect(() => regroupNarration(long, 'fewer', 1000, 2)).toThrow();
  });
  it('keeps a reviewed still when repeated joins put the midpoint in a gap', () => {
    const cues = narrationCues(
      [
        item,
        { startMs: 3600, endMs: 4000, text: 'Verify the lights.' },
        { startMs: 4100, endMs: 4300, text: 'Keep the cover on.' },
      ],
      4300,
      3,
    );
    cues[2].range = cues[2].timing;
    const fewer = regroupNarration(cues, 'fewer', 4300, 3);
    expect(fewer[0].frame).toBe(349);
    expect(fewer[0].timing).toEqual({ from: 100, to: 4000 });
    fewer[1].range = undefined;
    const one = regroupNarration(fewer, 'fewer', 4300, 3);
    expect(one[0].frame).toBe(349);
    expect(one[0].timing).toEqual({ from: 100, to: 4300 });
  });
  it('keeps removed intervals out of clips and pictures after correcting joined words', () => {
    const original = narrationCues(
      [
        { startMs: 0, endMs: 1000, text: 'Open lid.' },
        { startMs: 9000, endMs: 10000, text: 'Shut lid.' },
      ],
      10000,
      2,
    );
    const [merged] = regroupNarration(original, 'fewer', 10000, 2);
    const edited = { ...merged, instruction: 'Open cap.\nShut lid.' };
    expect(() => reviewedNarration([{ ...edited, range: edited.timing }], 10000, 2)).toThrow();
    const restored = regroupNarration([edited], 'more', 10000, 2);
    expect(restored).toEqual([
      { ...original[0], title: 'Open cap.', instruction: 'Open cap.' },
      original[1],
    ]);
  });
  it('uses real views across the recording, discarding changed-area claims for a different pair', () => {
    const scenes = [{ at: 200 }, { at: 900, area: 0 }, { at: 1600, area: 8 }];
    const fewer = sceneCues(scenes, 2500, 2, 'en', 2);
    expect(fewer.map((cue) => cue.frame)).toEqual([200, 1600]);
    expect(fewer.map((cue) => cue.timing)).toEqual([
      { from: 0, to: 900 },
      { from: 900, to: 2500 },
    ]);
    expect(fewer[1].instruction).toContain('whole view');
    expect(sceneCues(scenes, 2500, 3, 'en', 3)[2].instruction).toContain('lower right');
    for (const n of [1, 1.5, 3, 4]) expect(() => sceneCues(scenes, 2500, 2, 'en', n)).toThrow();
  });
  it('takes only the reviewed timestamped narration, including the complete original sentence', () => {
    const parts = [
      item,
      { startMs: 600, endMs: 2000, text: 'Check the screen.\nLeave the window open.' },
    ];
    const cues = narrationCues(parts, 2000, 2);
    expect(cues.map((x) => x.instruction)).toEqual(parts.map((x) => x.text));
    expect(cues[0]).toEqual({
      title: item.text,
      instruction: item.text,
      frame: 349,
      timing: { from: 100, to: 600 },
    });
    expect(cues[1].title).toBe('Check the screen.');
    expect(parts[0].text).toBe('Press the blue button.');
  });
  it('rejects malformed or overlapping narration atomically, without clipping to fit', () => {
    for (const invalid of [
      [],
      [item, item],
      [{ ...item, startMs: -1 }],
      [{ ...item, endMs: 100 }],
      [{ ...item, startMs: 101.5 }],
      [{ ...item, endMs: 2001 }],
      [{ ...item, text: ' ' }],
      [{ ...item, text: 'a\u0000b' }],
      [{ ...item, text: 'X'.repeat(1201) }],
      [{ ...item, text: 'A', path: 'private' }],
    ]) {
      expect(() => narrationCues(invalid, 2000, 10)).toThrow();
    }
    expect(() => narrationCues([item], 2000, 0)).toThrow();
    expect(() => narrationCues([item], 2000, 41)).toThrow();
  });
  it('anchors the review to the changed area without claiming to know a click or stored value', () => {
    const start = new Uint8ClampedArray(32 * 18 * 4);
    const next = start.slice();
    for (let y = 12; y < 18; y++) for (let x = 22; x < 32; x++) next[(y * 32 + x) * 4] = 230;
    const area = changedArea(start, next);
    expect(area).toBe(8);
    expect(changedArea(start, new Uint8ClampedArray(start.length).fill(255))).toBeUndefined();
    const scenes = [{ at: 200 }, { at: 1600, area }];
    const drafts = sceneCues(scenes, 2500, 2, 'en');
    expect(drafts[0].timing).toEqual({ from: 0, to: 900 });
    expect(drafts[1].timing).toEqual({ from: 900, to: 2500 });
    expect(drafts[1].frame).toBe(1600);
    expect(drafts[1].instruction).toContain('lower right');
    expect(drafts[1].instruction).not.toMatch(/click|submit|save/i);
    expect(sceneCues(scenes, 2500, 2, 'es-MX')[1].instruction).toContain('inferior derecha');
    for (const args of [[], [{ at: 200 }], [{ at: 200 }, { at: 100 }]])
      expect(() => sceneCues(args, 2500, 2, 'en')).toThrow();
    expect(() => sceneCues(scenes, 2500, 2, 'fr')).toThrow();
    expect(() => sceneCues(scenes, 2500, 1, 'en')).toThrow();
  });
});
