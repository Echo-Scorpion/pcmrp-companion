import { describe, expect, it } from 'vitest';
import {
  commentText,
  encodeCommentText,
  officialSlots,
  proposeComments,
  changedRoutingEdit,
  commentLineError,
  type NativeCommentSource,
} from './nativeBomComments';

const slots = Array<string>(20).fill('');
slots[3] = 'Keep leading gaps';
const source: NativeCommentSource = {
  state: 'available',
  fingerprint: 'd'.repeat(64),
  records: [slots],
};
describe('native parent routing comments', () => {
  it('distinguishes an empty file record from absent and ambiguous source data', () => {
    expect(officialSlots(source)).toEqual(slots);
    expect(officialSlots({ ...source, records: [] })).toEqual(Array(20).fill(''));
    expect(
      officialSlots({ ...source, state: 'ambiguous', records: [slots, slots] }),
    ).toBeUndefined();
    expect(officialSlots({ state: 'unavailable', fingerprint: null, records: [] })).toBeUndefined();
    expect(officialSlots(undefined)).toBeUndefined();
  });
  it('submits only a changed proposal and clears one explicitly when reverted', () => {
    const altered = slots.slice();
    altered[19] = '  End';
    const edit = proposeComments(source, altered)!;
    expect(edit).toEqual({ slots: altered, expected_fingerprint: 'd'.repeat(64) });
    expect(changedRoutingEdit(null, null)).toBeUndefined();
    expect(changedRoutingEdit(edit, proposeComments(source, [...altered]))).toBeUndefined();
    expect(changedRoutingEdit(edit, proposeComments(source, slots))).toBeNull();
    expect(changedRoutingEdit(null, edit)).toEqual(edit);
  });
  it('round-trips leading and interior blank native positions and line 20 through one textbox', () => {
    const rows = [...slots];
    rows[19] = '  Last line';
    const raw = commentText(rows);
    expect(raw.split('\n')).toHaveLength(20);
    expect(encodeCommentText(raw.replaceAll('\n', '\r\n')).slots).toEqual(rows);
    expect(commentText(Array(20).fill(''))).toBe('');
  });
  it('wraps long text at word boundaries and rejects overflow or invalid characters without truncating', () => {
    const first = 'x'.repeat(77);
    expect(encodeCommentText(first + ' next word').slots.slice(0, 2)).toEqual([first, 'next word']);
    expect(encodeCommentText('a'.repeat(79)).slots.slice(0, 2)).toEqual(['a'.repeat(78), 'a']);
    expect(encodeCommentText(Array(21).fill('line').join('\n')).error).toMatch(/20 lines/);
    expect(encodeCommentText('valid\n😀').error).toMatch(/Line 2/);
  });
  it('checks the VFP character encoding and field width before save', () => {
    expect(commentLineError('É'.repeat(78))).toBeUndefined();
    expect(commentLineError(' € ½ – Ÿ')).toBeUndefined();
    for (const invalid of ['x'.repeat(79), '↔', '😀', 'A\tB', 'A\nB', 'A\u007fB', 'A\u0081B'])
      expect(commentLineError(invalid)).toBeTruthy();
  });
});
