import { UiFailure } from '../interfaceLanguage/issue';
import type { SopTextMark, StepText } from '../generated/types.gen';

type Style = SopTextMark['style'];
type Part = { text: string; style?: Style };
const bits = { bold: 1, italic: 2, both: 3 };
const styles = [undefined, 'bold', 'italic', 'both'] as const;
const normalize = (value: string) => value.replace(/\r\n?/g, '\n');
const limit = 40;

// Stored positions count Unicode code points after the service trims the value.
// Browser selections use UTF-16 offsets in the untrimmed textarea instead.
function ranges(value: string, marks: SopTextMark[]) {
  if (!Array.isArray(marks) || marks.length > limit) return;
  const source = Array.from(value.trim());
  const leading = value.length - value.trimStart().length;
  const result: { start: number; end: number; style: Style }[] = [];
  let previous = 0;
  for (const mark of marks) {
    if (
      !mark ||
      !Number.isInteger(mark.start) ||
      mark.start < previous ||
      typeof mark.text !== 'string' ||
      !mark.text.trim() ||
      typeof mark.style !== 'string' ||
      !Object.hasOwn(bits, mark.style)
    )
      return;
    previous = mark.start + Array.from(mark.text).length;
    if (source.slice(mark.start, previous).join('') !== mark.text) return;
    const start = leading + source.slice(0, mark.start).join('').length;
    result.push({ start, end: start + mark.text.length, style: mark.style });
  }
  return result;
}

export function validMarks(value: string, marks: SopTextMark[] = []) {
  return (Array.isArray(marks) && !marks.length) || !!ranges(normalize(value), marks);
}

export function formattingProblem(step: StepText) {
  if (!validMarks(step.instruction, step.instruction_marks))
    return 'Clear or update the instruction formatting.' as const;
  if (!validMarks(step.expected, step.expected_marks))
    return 'Clear or update the expected result formatting.' as const;
  if (step.fields?.some((f) => !validMarks(f.text, f.marks)))
    return 'Clear or update the detail formatting.' as const;
}

export function markedParts(value: string, marks: SopTextMark[] = []): Part[] {
  const source = normalize(value);
  const spans = ranges(source, marks);
  if (!spans?.length) return [{ text: value }];
  const parts: Part[] = [];
  let cursor = 0;
  for (const { start, end, style } of spans) {
    if (cursor < start) parts.push({ text: source.slice(cursor, start) });
    parts.push({ text: source.slice(start, end), style });
    cursor = end;
  }
  if (cursor < source.length) parts.push({ text: source.slice(cursor) });
  return parts;
}

function flags(value: string, marks: SopTextMark[]) {
  const spans = ranges(value, marks);
  if (!spans) throw new UiFailure('Clear the outdated formatting before selecting text again.');
  const result = new Array<number>(value.length).fill(0);
  for (const span of spans) result.fill(bits[span.style], span.start, span.end);
  return result;
}

function pack(value: string, flags: number[]) {
  const marks: SopTextMark[] = [];
  const leading = value.length - value.trimStart().length;
  const last = value.trimEnd().length;
  for (let i = leading; i < last; ) {
    const first = i++;
    while (i < last && flags[i] === flags[first]) i++;
    const style = styles[flags[first]];
    if (!style) continue;
    const text = value.slice(first, i);
    if (!text.trim()) continue;
    marks.push({ start: Array.from(value.slice(leading, first)).length, text, style });
    if (marks.length > limit) throw new UiFailure('Use up to 40 emphasis ranges per field.');
  }
  return marks;
}

export function toggleMark(
  value: string,
  marks: SopTextMark[],
  start: number,
  end: number,
  action: 'bold' | 'italic' | 'clear',
) {
  const source = normalize(value);
  if (action === 'clear' && (start === end || !validMarks(source, marks))) return [];
  if (!source.slice(start, end).trim()) throw new UiFailure('Select the text to format first.');
  // Some selection APIs can land between the two UTF-16 halves of a code point.
  if (start && (source.codePointAt(start - 1) ?? 0) > 0xffff) start--;
  if (end && (source.codePointAt(end - 1) ?? 0) > 0xffff) end++;
  const mask = flags(source, marks);
  const bit = action === 'clear' ? 0 : bits[action];
  const remove = mask.slice(start, end).every((n, i) => !source[start + i].trim() || n & bit);
  for (let i = start; i < end; i++) {
    mask[i] = !bit ? 0 : remove ? mask[i] & ~bit : mask[i] | bit;
  }
  return pack(source, mask);
}

export function editMarks(before: string, after: string, marks: SopTextMark[], caret: number) {
  if (!marks.length) return [];
  const old = normalize(before);
  const spans = ranges(old, marks);
  if (!spans) return [];
  if (old.trim() === after.trim()) return marks;
  // The caret anchors the unchanged tail even when identical quantities occur twice.
  const shift = after.length - old.length;
  const oldEnd = caret - shift;
  if (oldEnd < 0 || old.slice(oldEnd) !== after.slice(caret)) return [];
  let prefix = 0;
  while (prefix < Math.min(caret, oldEnd) && old[prefix] === after[prefix]) prefix++;
  const mask = new Array<number>(after.length).fill(0);
  for (const span of spans) {
    // Drop an edited selection. Never guess which replacement words to emphasize.
    if (span.end <= prefix) mask.fill(bits[span.style], span.start, span.end);
    else if (span.start >= oldEnd)
      mask.fill(bits[span.style], span.start + shift, span.end + shift);
  }
  return pack(after, mask);
}

export function addList(
  value: string,
  marks: SopTextMark[],
  start: number,
  end: number,
  kind: 'bullet' | 'number',
) {
  const source = normalize(value);
  const mask = flags(source, marks);
  const first = source.slice(0, start).lastIndexOf('\n') + 1;
  const last = Math.max(start, end - 1);
  let result = source.slice(0, first);
  const next = mask.slice(0, first);
  let item = 0;
  for (let at = first; at <= last; ) {
    const newline = source.indexOf('\n', at);
    const stop = newline < 0 ? source.length : newline + 1;
    const line = source.slice(at, stop);
    // Prefix only. A line might already begin with a safety limit or part number.
    if (line.trim()) {
      const prefix = kind === 'bullet' ? '• ' : ++item + '. ';
      result += prefix;
      next.push(...new Array<number>(prefix.length).fill(0));
    }
    result += line;
    next.push(...mask.slice(at, stop));
    if (stop > last || newline < 0) {
      result += source.slice(stop);
      next.push(...mask.slice(stop));
      break;
    }
    at = stop;
  }
  if (result.length === source.length)
    throw new UiFailure('Enter text before adding list markers.');
  if (result.length > 1200) throw new UiFailure('Shorten the list to fit 1,200 characters.');
  const added = result.length - source.length;
  return {
    value: result,
    marks: pack(result, next),
    start: start === end ? start + added : first,
    end: end + added,
  };
}
