import { UiFailure } from '../interfaceLanguage/issue';
import { checkCue, type Cue } from './sequence';

export type NarrationSegment = { startMs: number; endMs: number; text: string };
type SourceMark = { from: number; to: number; frame: number };
export type SuggestedCue = Cue & { sourceMarks?: SourceMark[] };
type NarrationCue = SuggestedCue & Required<Pick<Cue, 'instruction' | 'timing'>>;
export type LocalNarrator = (
  file: File,
  options: { signal: AbortSignal; language: string; durationMs: number; available?: number },
) => Promise<readonly NarrationSegment[]>;

const badNarration = 'Use one to 40 ordered narration segments that fit this draft and recording.';
const badFrames = 'Choose two or more distinct frames that fit this draft and recording.';
function fits(count: number, available: number, duration: number) {
  return (
    Number.isSafeInteger(available) &&
    available > 0 &&
    available <= 40 &&
    count > 0 &&
    count <= available &&
    Number.isSafeInteger(duration) &&
    duration > 0
  );
}

export function narrationCues(
  segments: readonly NarrationSegment[],
  duration: number,
  available: number,
): NarrationCue[] {
  if (!Array.isArray(segments) || !fits(segments.length, available, duration))
    throw new UiFailure(badNarration);
  let previous = 0;
  const cues: NarrationCue[] = [];
  for (const item of segments) {
    if (
      !item ||
      typeof item !== 'object' ||
      Object.keys(item).length !== 3 ||
      !['startMs', 'endMs', 'text'].every((k) => Object.hasOwn(item, k))
    )
      throw new UiFailure(badNarration);
    const { startMs: from, endMs: to, text } = item;
    if (
      !Number.isSafeInteger(from) ||
      !Number.isSafeInteger(to) ||
      from < previous ||
      to <= from ||
      to > duration
    )
      throw new UiFailure(badNarration);
    if (
      typeof text !== 'string' ||
      !text.trim() ||
      text.length > 1200 ||
      /[\p{C}\p{Z}]/u.test(text.replace(/[ \n]/g, ''))
    )
      throw new UiFailure(
        'Use nonempty narration with up to 1,200 printable characters for each step.',
      );
    const instruction = text.trim();
    // A caption can wrap in the middle of a measurement or warning.
    const first = instruction.replace(/\n+/g, ' ').split(/(?<=[.!?])\s/u, 1)[0];
    // Only the editable heading is shortened. Keep every word in the body.
    const title =
      first.length <= 96
        ? first
        : first
            .slice(0, 94)
            .replace(/[\ud800-\udbff]$/, '')
            .trimEnd() + '…';
    const cue = {
      title,
      instruction,
      frame: from + Math.floor((to - from - 1) / 2),
      timing: { from, to },
    };
    checkCue(cue, duration);
    cues.push(cue);
    previous = to;
  }
  return cues;
}

export function hasMarkGap({ sourceMarks }: SuggestedCue) {
  return !!sourceMarks?.some((mark, i, all) => i > 0 && all[i - 1].to < mark.from);
}

export function markTimes(cue: SuggestedCue) {
  const marks = cue.sourceMarks ?? (cue.timing ? [cue.timing] : []);
  return marks
    .map(({ from, to }) => (from / 1000).toFixed(3) + '–' + (to / 1000).toFixed(3) + ' s')
    .join(' · ');
}

export function checkMarkedMedia(cue: SuggestedCue) {
  const { sourceMarks, frame, range } = cue;
  if (
    sourceMarks &&
    (!sourceMarks.some(({ from, to }) => from <= frame && frame < to) || (range && hasMarkGap(cue)))
  )
    throw new UiFailure('Keep the picture and any clip inside the marked step.');
}

// The author can correct the words after transcription. Rebuild headings from
// those words, keeping the reviewed frames and clip choices with their marks.
export function reviewedNarration(
  cues: readonly SuggestedCue[],
  duration: number,
  available: number,
) {
  const segments = cues.map(({ timing, instruction }) => {
    if (!timing) throw new UiFailure(badNarration);
    return { startMs: timing.from, endMs: timing.to, text: instruction ?? '' };
  });
  return narrationCues(segments, duration, available).map((cue, i) => {
    const { frame, range, sourceMarks } = cues[i];
    const ready = { ...cue, frame, ...(range && { range }), ...(sourceMarks && { sourceMarks }) };
    checkMarkedMedia(ready);
    checkCue(ready, duration);
    return ready;
  });
}

// A wrapped line, decimal point or comma isn't evidence of another action.
// Use only explicit sentence breaks, keeping the punctuation with the words.
function sentenceBreak(text: string) {
  const endings = /[.!?][ \n]+(?=[\p{Lu}\p{Lo}])|[。！？؟।][ \n]*(?=\p{L})/gu;
  let best = 0;
  for (const match of text.matchAll(endings)) {
    const at = match.index! + 1;
    const first = text.slice(0, at);
    if (
      !/\p{L}/u.test(first) ||
      /(?:^|\s)(?:\p{L}|No|Ref|Fig|Rev|Dr|Mr|Mrs|Ms|e\.g|i\.e)\.$/iu.test(first)
    )
      continue;
    if (!best || Math.abs(at - text.length / 2) < Math.abs(best - text.length / 2)) best = at;
  }
  return best;
}

// Keep the original times and pictures independently of the editable words.
// A join can span a long pause or an explicitly discarded suggestion.
function fromMarks(marks: SourceMark[], text: string, duration: number, available: number) {
  const [cue] = narrationCues(
    [{ startMs: marks[0].from, endMs: marks[marks.length - 1].to, text }],
    duration,
    available,
  );
  cue.frame = marks[0].frame;
  if (marks.length > 1) cue.sourceMarks = marks;
  return cue;
}

// Change one boundary per click. A selected clip must never grow to include
// an unselected interval, disappear, or migrate to a different step.
export function regroupNarration(
  cues: readonly SuggestedCue[],
  direction: 'fewer' | 'more',
  duration: number,
  available: number,
): SuggestedCue[] {
  const ready = reviewedNarration(cues, duration, available);
  if (direction === 'fewer') {
    let pair = -1;
    let shortest = Infinity;
    for (let i = 0; i + 1 < ready.length; i++) {
      const a = ready[i],
        b = ready[i + 1];
      if (a.range || b.range || a.instruction.length + 1 + b.instruction.length > 1200) continue;
      const span = b.timing.to - a.timing.from;
      if (span < shortest) {
        shortest = span;
        pair = i;
      }
    }
    if (pair < 0) return ready;
    const a = ready[pair],
      b = ready[pair + 1];
    const combined = fromMarks(
      [
        ...(a.sourceMarks ?? [{ ...a.timing, frame: a.frame }]),
        ...(b.sourceMarks ?? [{ ...b.timing, frame: b.frame }]),
      ],
      a.instruction + '\n' + b.instruction,
      duration,
      available,
    );
    ready.splice(pair, 2, combined);
    return ready;
  }
  if (ready.length >= available) return ready;
  let longest = 1;
  let split = -1;
  let boundary = 0;
  for (const [i, cue] of ready.entries()) {
    const span = cue.timing.to - cue.timing.from;
    if (cue.range || span <= longest) continue;
    const at = sentenceBreak(cue.instruction);
    if (at) {
      split = i;
      longest = span;
      boundary = at;
    }
  }
  if (split < 0) return ready;
  const { instruction: text, sourceMarks } = ready[split];
  if (sourceMarks) {
    // Prefer an actual source boundary after corrections invalidate undo.
    const cut = Math.max(
      1,
      Math.min(sourceMarks.length - 1, Math.round(sourceMarks.length * (boundary / text.length))),
    );
    ready.splice(
      split,
      1,
      fromMarks(sourceMarks.slice(0, cut), text.slice(0, boundary), duration, available),
      fromMarks(sourceMarks.slice(cut), text.slice(boundary), duration, available),
    );
    return ready;
  }
  const { from, to } = ready[split].timing;
  // No word timestamps are available. Suggest a proportional cut, leaving at
  // least one whole millisecond on either side for the author to review.
  const cut =
    from + Math.max(1, Math.min(longest - 1, Math.round(longest * (boundary / text.length))));
  const parts = narrationCues(
    [
      { startMs: from, endMs: cut, text: text.slice(0, boundary) },
      { startMs: cut, endMs: to, text: text.slice(boundary) },
    ],
    duration,
    available,
  );
  ready.splice(split, 1, ...parts);
  return ready;
}

// A 32 x 18 downsample is already used by the still finder. Keep only a
// coarse region when changes concentrate in one ninth of the picture.
export function changedArea(before: Uint8ClampedArray, after: Uint8ClampedArray) {
  if (before.length !== 32 * 18 * 4 || after.length !== before.length) return;
  const counts = Array<number>(9).fill(0);
  let total = 0;
  for (let i = 0; i < before.length; i += 4) {
    if (
      Math.abs(before[i] - after[i]) +
        Math.abs(before[i + 1] - after[i + 1]) +
        Math.abs(before[i + 2] - after[i + 2]) <
      72
    )
      continue;
    const x = (i / 4) % 32,
      y = Math.floor(i / (4 * 32));
    counts[Math.floor(y / 6) * 3 + Math.floor((x * 3) / 32)]++;
    total++;
  }
  const most = Math.max(...counts);
  const second = [...counts].sort((a, b) => b - a)[1];
  if (total >= 10 && most >= total * 0.27 && most >= second * 1.25) return counts.indexOf(most);
}

const en = [
  'upper left',
  'top center',
  'upper right',
  'middle left',
  'center',
  'middle right',
  'lower left',
  'bottom center',
  'lower right',
];
const es = [
  'esquina superior izquierda',
  'parte superior central',
  'esquina superior derecha',
  'parte central izquierda',
  'parte central',
  'parte central derecha',
  'esquina inferior izquierda',
  'parte inferior central',
  'esquina inferior derecha',
];
export type Scene = { at: number; area?: number };
export function sceneCues(
  items: readonly Scene[],
  duration: number,
  available: number,
  language: string,
  count = items.length,
): Cue[] {
  const source = language.toLowerCase().split('-')[0];
  if (source !== 'en' && source !== 'es')
    throw new UiFailure('Screen change prompts are available for English and Spanish procedures.');
  const spanish = source === 'es';
  if (
    !Number.isSafeInteger(count) ||
    count < 2 ||
    count > items.length ||
    !fits(count, available, duration)
  )
    throw new UiFailure(badFrames);
  for (let i = 0; i < items.length; i++) {
    const { at, area } = items[i];
    if (
      !Number.isSafeInteger(at) ||
      at < 0 ||
      at >= duration ||
      (i > 0 && at <= items[i - 1].at) ||
      (area !== undefined && (!Number.isInteger(area) || area < 0 || area > 8))
    )
      throw new UiFailure(badFrames);
  }
  // Compare the first and final views even at minimum detail. A region is
  // evidence only for the exact pair of neighbours the scanner compared.
  const indices = Array.from({ length: count }, (_, i) =>
    Math.round((i * (items.length - 1)) / (count - 1)),
  );
  const selected = indices.map<Scene>((index, i) =>
    i && index !== indices[i - 1] + 1 ? { at: items[index].at } : items[index],
  );
  const starts = selected.map(({ at }, i) =>
    i === 0 ? 0 : Math.ceil((selected[i - 1].at + at) / 2),
  );
  return selected.map(({ at, area }, i) => {
    const where =
      area === undefined ? (spanish ? 'vista completa' : 'whole view') : (spanish ? es : en)[area];
    const title =
      i === 0
        ? spanish
          ? 'Comprobar la vista inicial'
          : 'Check the starting view'
        : (spanish ? 'Comprobar cambio' : 'Check change') + ' ' + i + ' · ' + where;
    const instruction =
      i === 0
        ? spanish
          ? 'Compare la vista inicial con esta imagen. Compruebe que esté listo para empezar.'
          : 'Compare your starting view with this picture. Check that you are ready to begin.'
        : spanish
          ? 'Compare la ' +
            where +
            ' con la imagen anterior. Compruebe el cambio antes de continuar.'
          : 'Compare the ' +
            where +
            ' with the previous picture. Confirm the change before continuing.';
    const cue = {
      title,
      instruction,
      frame: at,
      timing: { from: starts[i], to: starts[i + 1] ?? duration },
    };
    checkCue(cue, duration);
    return cue;
  });
}
