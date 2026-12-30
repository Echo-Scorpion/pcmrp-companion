import { expect, it } from 'vitest';
import type { SopTextMark } from '../generated/types.gen';
import { addList, editMarks, markedParts, toggleMark, validMarks } from './format';

function mark(start: number, text: string, style: SopTextMark['style'] = 'bold'): SopTextMark {
  return { start, text, style };
}

it('keeps the exact wording with mixed emphasis across emoji, lines and trimmed input', () => {
  const text = '  🔧 Set\n12 mm only. ';
  const bold = toggleMark(text, [], text.indexOf('Set'), text.indexOf(' only'), 'bold');
  expect(bold).toEqual([mark(2, 'Set\n12 mm')]);
  const both = toggleMark(text, bold, text.indexOf('12'), text.indexOf('.'), 'italic');
  expect(both).toEqual([mark(2, 'Set\n'), mark(6, '12 mm', 'both'), mark(11, ' only', 'italic')]);
  expect(
    markedParts(text, both)
      .map((part) => part.text)
      .join(''),
  ).toBe(text);
  expect(toggleMark(text, both, text.indexOf('12'), text.indexOf('.'), 'italic')).toEqual(bold);
  expect(toggleMark(text, both, 0, 0, 'clear')).toEqual([]);
  expect(toggleMark(text, bold, text.indexOf('12'), text.indexOf(' only'), 'clear')).toEqual([
    mark(2, 'Set\n'),
  ]);
  expect(validMarks('🔧 Set\r\n12 mm only.', both)).toBe(true);
});

it('whole-field toggles handle surrounding spaces and never split a Unicode character', () => {
  const text = '  🔧 Gauges ';
  const all = toggleMark(text, [], 0, text.length, 'bold');
  expect(toggleMark(text, all, 0, text.length, 'bold')).toEqual([]);
  expect(toggleMark(text, [], 2, 3, 'italic')).toEqual([mark(0, '🔧', 'italic')]);
  expect(toggleMark(text, [], 3, 4, 'bold')).toEqual([mark(0, '🔧')]);
});

it('uses the post-edit caret to keep untouched ranges, including repeated values', () => {
  const old = '12 mm or 12 mm';
  const marks = [mark(0, '12 mm'), mark(9, '12 mm', 'italic')];
  expect(editMarks(old, '12 mm', marks, 0)).toEqual([mark(0, '12 mm', 'italic')]);
  expect(editMarks(old, '12 mm', marks, 5)).toEqual([mark(0, '12 mm')]);
  expect(editMarks(old, '13 mm or 12 mm', marks, 2)).toEqual([mark(9, '12 mm', 'italic')]);
  expect(editMarks(old, '🔧 ' + old, marks, 3)).toEqual([
    mark(2, '12 mm'),
    mark(11, '12 mm', 'italic'),
  ]);
  expect(editMarks('  ' + old, old + ' ', marks, 15)).toEqual(marks);
  expect(editMarks(old, 'New wording', marks, 11)).toEqual([]);
});

it('adds plain list prefixes without parsing numbers, deleting blank lines or losing emphasis', () => {
  const text = 'Intro\n1. 12 mm\n\n3.5 N·m\nDone';
  const start = text.indexOf('12');
  const end = text.indexOf('Done');
  const original = [mark(9, '12 mm'), mark(16, '3.5 N·m', 'italic')];
  const result = addList(text, original, start, end, 'number');
  expect(result.value).toBe('Intro\n1. 1. 12 mm\n\n2. 3.5 N·m\nDone');
  expect(result.marks).toEqual([mark(12, '12 mm'), mark(22, '3.5 N·m', 'italic')]);
  const bullets = addList('Use\nGauge', [mark(0, 'Use\nGauge')], 0, 9, 'bullet');
  expect(bullets.value).toBe('• Use\n• Gauge');
  expect(bullets.marks).toEqual([mark(2, 'Use\n'), mark(8, 'Gauge')]);
  expect(addList('One\nTwo', [], 6, 6, 'bullet').value).toBe('One\n• Two');
  expect(() => addList('A'.repeat(1200), [], 0, 1, 'number')).toThrow(/1,200/);
  expect(() => addList('', [], 0, 0, 'bullet')).toThrow(/text/);
  expect(() => addList('  ', [], 0, 2, 'number')).toThrow(/text/);
});

it('rejects stale or excessive selections and renders only the unaltered original', () => {
  const value = '12 mm';
  for (const invalid of [
    [mark(0, '19 mm')],
    [mark(0, '12'), mark(1, '2 mm')],
    [mark(0, '12', 'link' as 'bold')],
    [mark(0, '12', ['bold'] as unknown as 'bold')],
    [mark(2, ' ')],
    [mark(-1, '1')],
  ]) {
    expect(validMarks(value, invalid)).toBe(false);
    expect(markedParts(value, invalid)).toEqual([{ text: value }]);
    expect(toggleMark(value, invalid, 0, 0, 'clear')).toEqual([]);
  }
  const many = Array.from({ length: 40 }, (_, n) => mark(n * 2, 'x'));
  expect(() => toggleMark('x '.repeat(41), many, 80, 81, 'italic')).toThrow(/40/);
  expect(() => toggleMark(value, [], 1, 1, 'bold')).toThrow(/Select/);
});
