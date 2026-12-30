import { describe, expect, it, vi } from 'vitest';
import { readCaptions } from './captions';

const first = { startMs: 120, endMs: 1234, text: 'Fit TB-30 at 0.095.\nKeep pin in place.' };
const second = { startMs: 1234, endMs: 2500, text: 'Check 2 < 3 & 4 > 2.' };
const srt =
  '1\n00:00:00,120 --> 00:00:01,234\n' +
  first.text +
  '\n\n' +
  '2\n00:00:01,234 --> 00:00:02,500\n' +
  second.text +
  '\n';
const vtt =
  'WEBVTT Practice run\n\nNOTE mark A\n\nfirst\n00:00.120 --> 00:01.234 align:start position:0%\n' +
  first.text +
  '\n\n00:00:01.234 --> 00:00:02.500\nCheck 2 &lt; 3 &amp; 4 &gt; 2.\n';
function parse(
  body: string | Uint8Array<ArrayBuffer>,
  name = 'work.srt',
  duration = 2500,
  available = 2,
) {
  const file = new File([body], name);
  return readCaptions(file, duration, available, new AbortController().signal);
}

describe('local caption sidecars for an imported video', () => {
  it('retains every line and timestamp in SRT or WebVTT and excludes cue identifiers and comments', async () => {
    await expect(parse(srt)).resolves.toEqual([first, second]);
    await expect(parse('\ufeff' + vtt.replaceAll('\n', '\r\n'), 'demo.VTT')).resolves.toEqual([
      first,
      second,
    ]);
    await expect(parse(srt.replace('Fit', 'Mida ángulos antes de montar'))).resolves.toMatchObject([
      { text: 'Mida ángulos antes de montar TB-30 at 0.095.\nKeep pin in place.' },
      second,
    ]);
  });

  it('refuses to discard a step when cues overlap or exceed available time or space', async () => {
    for (const bad of [
      srt.replace('01,234 -->', '01,233 -->'),
      srt.replace('01,234 -->', '02,500 -->'),
      srt.replace('00,120', '60,120'),
      srt.replace('00,120', '00.12'),
      srt.replace('00,120', '00.120'),
      srt.replace('2\n00', '1\n00'),
      srt.replace('2\n00', '3\n00'),
      srt.replace(first.text, ''),
      srt.replace(first.text, '😸'.repeat(601)),
      srt.replace(first.text, 'gap\u0000mark'),
      srt.replace(first.text, '<b>Keep 5 mm</b>'),
      srt.replace('\n\n2', '\n2'),
      ' ',
    ])
      await expect(parse(bad)).rejects.toThrow();
    await expect(parse(srt, 'name.srt', 2499)).rejects.toThrow();
    await expect(parse(srt, 'name.srt', 2500, 1)).rejects.toThrow();
    await expect(
      parse(vtt.replace('NOTE mark A', 'NOTE mark A --> B'), 'notes.vtt'),
    ).rejects.toThrow();
    await expect(parse(vtt.replace('WEBVTT', 'test'), 'notes.vtt')).rejects.toThrow();
    await expect(parse(vtt, 'wrong.srt')).rejects.toThrow();
    await expect(parse(srt, 'wrong.vtt')).rejects.toThrow();
  });

  it('skips oversized or unrelated files before reading and refuses bad bytes or cancellation', async () => {
    const read = vi.fn();
    const stop = new AbortController();
    for (const input of [
      { name: 'demo.srt', size: 131073 },
      { name: 'demo.srt.html', size: 64 },
    ]) {
      await expect(
        readCaptions({ ...input, arrayBuffer: read } as unknown as File, 2500, 2, stop.signal),
      ).rejects.toThrow();
    }
    expect(read).not.toHaveBeenCalled();
    await expect(parse(new Uint8Array([0xff, 0xff]))).rejects.toThrow();
    const pending = readCaptions(new File([srt], 'demo.srt'), 2500, 2, stop.signal);
    stop.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });
});
