// Keep the captions, the video player and the frame writer on the same clock.
export function captionTimeline(lines: readonly string[]) {
  let duration = 0;
  const chapters = lines.map((line) => {
    const text = line.trim().replace(/\s+/gu, ' ');
    if (!text || text.includes('\0')) throw new Error('A video step needs a readable caption.');
    const start = duration;
    duration += Math.max(4, Math.ceil(text.split(' ').length / 2.6));
    return { start, end: duration, text };
  });
  if (!chapters.length) throw new Error('A recording needs at least one step.');
  return { chapters, duration };
}

type Timeline = ReturnType<typeof captionTimeline>;

export function timecode(seconds: number) {
  return Math.floor(seconds / 60) + ':' + String(Math.floor(seconds % 60)).padStart(2, '0');
}

// A frame on a boundary belongs to the new step. Leave the last caption
// readable when the video ends.
export function cueAt(clip: Timeline, time: number) {
  const active = clip.chapters.findIndex((item) => time < item.end);
  return active === -1 ? clip.chapters.length - 1 : active;
}

export function captionTrack(clip: Timeline) {
  const stamp = (seconds: number) =>
    String(Math.floor(seconds / 3600)).padStart(2, '0') +
    ':' +
    timecode(seconds % 3600).padStart(5, '0') +
    '.000';
  const cues = clip.chapters.map(
    ({ start, end, text }) =>
      stamp(start) +
      ' --> ' +
      stamp(end) +
      '\n' +
      text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;'),
  );
  return 'WEBVTT\n\n' + cues.join('\n\n') + '\n';
}

const fold = (value: string) => value.trim().toLowerCase().replace(/\s+/gu, ' ');

export function transcriptSteps(
  clip: Timeline,
  links: readonly { cue: number; title: string }[],
  search: string,
) {
  const query = fold(search);
  const step = /^step\s+(\d+)$/.exec(query);
  const clock = /^(\d+):([0-5]\d)$/.exec(query);
  const seconds = clock && Number(clock[1]) * 60 + Number(clock[2]);
  const timedCue = seconds !== null && seconds <= clip.duration ? cueAt(clip, seconds) : -1;
  const titles = new Map(links.map(({ cue, title }) => [cue, title]));
  return clip.chapters.flatMap(({ start, text }, cue) => {
    const title = titles.get(cue);
    const matches = step
      ? cue + 1 === Number(step[1])
      : seconds !== null
        ? cue === timedCue
        : fold(text).includes(query) || (title && fold(title).includes(query));
    return matches ? [{ cue, start, text, title }] : [];
  });
}
