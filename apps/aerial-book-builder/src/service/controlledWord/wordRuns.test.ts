import { describe, expect, it } from 'vitest';
import { editRuns, legalLine } from './wordRuns';

describe('Word manual revision', () => {
  it('preserves styling on the original sides of an edit and never splits a surrogate pair', () => {
    expect(editRuns(['Check', ' the plate.'], 'Check the plate & pins.')).toEqual([
      'Check',
      ' the plate & pins.',
    ]);
    expect(editRuns(['Inspect ', '4', ' pins'], 'Inspect 16 pins')).toEqual([
      'Inspect ',
      '16',
      ' pins',
    ]);
    expect(editRuns(['Check', ' 6 clips', '.'], 'Check the two clamp pins.')).toEqual([
      'Check',
      ' the two clamp pins',
      '.',
    ]);
    expect(editRuns(['A ', '🟢', ' seat'], 'A 🟡 seat')).toEqual(['A ', '🟡', ' seat']);
    expect(editRuns(['Start ', 'at the', ' front'], 'Start on the front')).toEqual([
      'Start ',
      'on the',
      ' front',
    ]);
    expect(editRuns(['', ''], '16')).toEqual(['16', '']);
    expect(editRuns(['A', 'B', 'C'], '')).toEqual(['', '', '']);
  });
  it('keeps pasted XML ordinary text and limits a single saved paragraph by code points', () => {
    expect(legalLine('Plate < 5 & > 2')).toBe(true);
    expect(legalLine('😀'.repeat(4096))).toBe(true);
    for (const value of [
      'a\u0000c',
      'a\u000bc',
      'aa\ncc',
      'x\r',
      'x\udc00',
      'a\ufffe',
      '€'.repeat(4097),
    ])
      expect(legalLine(value)).toBe(false);
  });
});
