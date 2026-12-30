import { UiFailure } from '../interfaceLanguage/issue';
import { narrationCues, type NarrationSegment } from './automaticSteps';

const invalid = () =>
  new UiFailure(
    'Use plain UTF-8 VTT or numbered SRT captions, up to 128 KiB. Check the times and remove formatting.',
  );

function milliseconds(time: string, vtt: boolean) {
  const match = /^(?:(\d{2,5}):)?([0-5]\d):([0-5]\d)([.,])(\d{3})$/.exec(time);
  if (!match || (vtt ? match[4] !== '.' : !match[1] || match[4] !== ',')) throw invalid();
  const seconds = (Number(match[1] ?? 0) * 60 + Number(match[2])) * 60 + Number(match[3]);
  return seconds * 1000 + Number(match[5]);
}

// Keep one interval per proposed step. Never silently flatten a multi-speaker
// overlap, discard a malformed cue, render caption markup, or send the file.
function parse(text: string, vtt: boolean): NarrationSegment[] {
  const blocks = text
    .replace(/\r\n?/g, '\n')
    .trimEnd()
    .split(/\n(?:[ \t]*\n)+/);
  if (vtt) {
    const header = blocks.shift() ?? '';
    if (!/^WEBVTT(?:[ \t].*)?$/.test(header) || header.includes('-->')) throw invalid();
  }
  const items: NarrationSegment[] = [];
  for (const block of blocks) {
    const lines = block.split('\n');
    if (vtt && /^NOTE(?:[ \t]|$)/.test(lines[0]) && !block.includes('-->')) continue;
    if (!vtt) {
      const sequence = lines.shift() ?? '';
      if (!/^\d+$/.test(sequence) || Number(sequence) !== items.length + 1) throw invalid();
    } else if (!lines[0].includes('-->')) lines.shift();
    const [start, arrow, end, ...settings] = (lines.shift() ?? '').trim().split(/[ \t]+/);
    if (
      arrow !== '-->' ||
      settings.some(
        (value) => !vtt || !/^(?:vertical|line|position|size|align|region):[^<>\s]+$/.test(value),
      )
    )
      throw invalid();
    let words = lines.join('\n').trim();
    if (!words || words.includes('-->') || /<(?:[A-Za-z/!?]|\d{2}:)/.test(words)) throw invalid();
    if (vtt)
      words = words
        .replaceAll('&lt;', '<')
        .replaceAll('&gt;', '>')
        .replaceAll('&nbsp;', ' ')
        .replaceAll('&amp;', '&');
    items.push({ startMs: milliseconds(start, vtt), endMs: milliseconds(end, vtt), text: words });
  }
  return items;
}

export async function readCaptions(
  file: File,
  durationMs: number,
  available: number,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  if (!/\.(srt|vtt)$/i.test(file.name) || !file.size || file.size > 128 * 1024) throw invalid();
  let words: string;
  try {
    words = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
  } catch {
    signal.throwIfAborted();
    throw invalid();
  }
  signal.throwIfAborted();
  const items = parse(words, /\.vtt$/i.test(file.name));
  narrationCues(items, durationMs, available);
  return items;
}
