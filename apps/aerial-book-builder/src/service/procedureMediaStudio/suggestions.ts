import { maxDuration } from '../../../../companion-capture/limits.mjs';

type Picture = Uint8ClampedArray;
type Sample = (ms: number, index: number, count: number) => Promise<Picture>;
const limit = 8;

export function canSuggest(duration: number) {
  return Number.isSafeInteger(duration) && duration >= 1200 && duration <= maxDuration;
}

// Compare the fraction of the picture that changed. Ignore alpha and minor codec noise.
function difference(a: Picture, b: Picture) {
  let changed = 0;
  for (let i = 0; i < a.length; i += 4) {
    const rgb =
      Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
    if (rgb >= 72) changed++;
  }
  return (changed * 4) / a.length;
}

export async function findStillTimes(
  duration: number,
  sample: Sample,
  signal: AbortSignal,
  compare?: (at: number, before: Picture, after: Picture) => void,
) {
  signal.throwIfAborted();
  if (!canSuggest(duration)) return [];
  const count = Math.min(180, Math.floor(duration / 200));
  const scenes: { at: number; picture: Picture }[] = [];
  let previous: Picture | undefined;
  let middle: { at: number; picture: Picture } | undefined;
  for (let i = 0; i < count; i++) {
    const at = Math.floor(((i + 0.5) * duration) / count);
    const picture = await sample(at, i, count);
    signal.throwIfAborted();
    // The picture must be steady on both sides, and distinct from earlier views.
    const candidate = middle;
    if (
      candidate &&
      previous &&
      difference(candidate.picture, previous) <= 0.06 &&
      difference(candidate.picture, picture) <= 0.06 &&
      scenes.every((scene) => difference(candidate.picture, scene.picture) >= 0.22)
    )
      scenes.push(candidate);
    previous = middle?.picture;
    middle = { at, picture };
  }
  if (scenes.length < 2) return [];
  // Spread the shortlist across all the distinct scenes, including the last one.
  const selected =
    scenes.length <= limit
      ? scenes
      : Array.from(
          { length: limit },
          (_, i) => scenes[Math.round((i * (scenes.length - 1)) / (limit - 1))],
        );
  for (let i = 1; i < selected.length; i++)
    compare?.(selected[i].at, selected[i - 1].picture, selected[i].picture);
  return selected.map(({ at }) => at);
}
