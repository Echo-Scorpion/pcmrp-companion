import { expect, it } from 'vitest';
import { prepareCourse, type Course } from './course';
import { chapterLinks } from './courseReader';
import { courses } from './courses';
import { findGuides, indexGuides } from './guideSearch';
import { guides } from './library';
import { recording, recordingIds, timecode } from './recordings';
import { captionTimeline, captionTrack, cueAt, transcriptSteps } from './videoTimeline';

// Parse the emitted track independently of the player's timestamp formatter.
function readTrack(track: string) {
  const [header, ...rows] = track.trimEnd().split('\n\n');
  expect(header).toBe('WEBVTT');
  function seconds(timestamp: string) {
    if (!/^\d{2,}:[0-5]\d:[0-5]\d\.000$/.test(timestamp)) throw Error(timestamp);
    return timestamp.split(':').reduce((s, part) => s * 60 + Number(part), 0);
  }
  return rows.map((row) => {
    const [range, encoded, ...extra] = row.split('\n');
    if (extra.length || !encoded || /[<>]/.test(encoded)) throw Error(row);
    const [start, end] = range.split(' --> ').map(seconds);
    const text = encoded.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');
    return { start, end, text };
  });
}

it('round trips every caption and locates each five-fps frame at the displayed step', () => {
  for (const id of recordingIds) {
    const clip = recording(id)!;
    expect(readTrack(captionTrack(clip)), id).toEqual(clip.chapters);
    let frame = 0;
    for (const [cue, chapter] of clip.chapters.entries()) {
      const label = id + ' step ' + (cue + 1);
      const words = chapter.text.match(/\S+/gu)!.length;
      const hold = chapter.end - chapter.start;
      // Whole seconds, at most 13 words per five seconds, no extra padding.
      expect(Number.isInteger(hold) && hold >= 4, label).toBe(true);
      expect(hold * 13, label).toBeGreaterThanOrEqual(words * 5);
      if (hold > 4) expect((hold - 1) * 13, label).toBeLessThan(words * 5);
      expect(chapter.start * 5, label).toBe(frame);
      for (let n = 0; n < hold * 5; n++, frame++) {
        if (cueAt(clip, frame / 5) !== cue) throw Error(label + ' lost frame ' + frame);
      }
    }
    expect(frame, id).toBe(clip.duration * 5);
    expect(cueAt(clip, clip.duration)).toBe(clip.chapters.length - 1);
  }
});

it('keeps caption duration and WebVTT text stable across whitespace, literal symbols and hour boundaries', () => {
  const lines = Array.from({ length: 905 }, (_, n) => 'Part ' + n + ' <A> &amp; --> "B"');
  const plain = captionTimeline(lines);
  for (const space of ['  ', '\t', '\n\n', '\r\n', '\u00a0']) {
    const wrapped = lines.map((s) => space + s.replaceAll(' ', space) + space);
    expect(readTrack(captionTrack(captionTimeline(wrapped)))).toEqual(plain.chapters);
  }
  expect(captionTrack(plain)).toContain('00:59:56.000 --> 01:00:00.000');
  expect(captionTrack(plain)).toContain('01:00:00.000 --> 01:00:04.000');
  for (const bad of [[], [''], ['word', '\t\n'], ['a\0b']]) {
    expect(() => captionTimeline(bad)).toThrow();
  }
});

it('keeps each generated chapter jump on its first action when an earlier chapter grows', () => {
  function example(sizes: number[]) {
    const chapters: Course['chapters'] = sizes.map((size, chapter) => ({
      title: 'Chapter ' + chapter,
      detail: 'Check the result of this operation.',
      cues: ['Start ' + chapter, ...Array.from({ length: size - 1 }, (_, i) => 'Check ' + chapter + ' row ' + i)],
    }));
    const { guide, cues } = prepareCourse({
      id: 'course-book', page: 'books', title: 'Review a job', summary: 'Read the drawing',
      terms: 'job', outcome: 'Saved', practice: 'Choose a job', check: 'Check the number', chapters,
    });
    const clip = { id: guide.id, url: '', ...captionTimeline(cues) };
    return { clip, links: chapterLinks(guide, clip) };
  }
  for (const a of [1, 2, 4, 9]) {
    for (const b of [1, 2, 4, 9]) {
      for (const c of [1, 2, 4, 9]) {
        const sizes = [a, b, c];
        const before = example(sizes);
        for (let edited = 0; edited < sizes.length; edited++) {
          const after = example(sizes.map((size, i) => size + Number(i === edited)));
          expect(after.links).toHaveLength(sizes.length);
          for (const [i, link] of after.links.entries()) {
            const delta = Number(i > edited);
            expect(link.cue).toBe(before.links[i].cue + delta);
            expect(link.start).toBe(before.links[i].start + 4 * delta);
            expect(after.clip.chapters[link.cue].text).toBe('Start ' + i);
          }
        }
      }
    }
  }
});

it('finds every full caption at its own timestamp when searching that lesson in Help', () => {
  const misses: string[] = [];
  for (const guide of guides) {
    const index = indexGuides([guide]);
    const clip = recording(guide.id)!;
    for (const chapter of clip.chapters) {
      const [hit] = findGuides(index, chapter.text, guide.page);
      if (hit?.matchedChapter !== chapter) {
        misses.push(guide.id + ' ' + timecode(chapter.start) + ' ' + chapter.text);
      }
    }
  }
  expect(misses).toEqual([]);
});

it('resolves every published chapter title through Help and the player to the same cue', () => {
  const index = indexGuides(guides);
  for (const guide of courses) {
    const clip = recording(guide.id)!;
    const links = chapterLinks(guide, clip);
    expect(links).toHaveLength(guide.steps.length);
    for (const { cue, start, title } of links) {
      const [hit] = findGuides(index, title, guide.page);
      expect(hit?.id, title).toBe(guide.id);
      expect(hit.matchedCue, title).toBe(cue);
      expect(hit.matchedChapter, title).toBe(clip.chapters[cue]);
      expect(transcriptSteps(clip, links, title).map((row) => row.cue), title).toContain(cue);
      expect(clip.chapters[cue].start).toBe(start);
    }
  }
});

it('maps filtered row numbers and times to original steps including the last displayed second', () => {
  for (const id of recordingIds) {
    const clip = recording(id)!;
    for (const [cue, chapter] of clip.chapters.entries()) {
      const probes = ['  STEP   ' + (cue + 1), timecode(chapter.start), timecode(chapter.end - 1)];
      for (const input of probes) {
        const rows = transcriptSteps(clip, [], input);
        if (rows.length !== 1 || rows[0].cue !== cue || rows[0].text !== chapter.text) {
          throw Error(id + ' at ' + input);
        }
      }
    }
    expect(transcriptSteps(clip, [], timecode(clip.duration))[0].cue).toBe(clip.chapters.length - 1);
    for (const input of ['Step 0', 'Step ' + (clip.chapters.length + 1), timecode(clip.duration + 1)]) {
      expect(transcriptSteps(clip, [], input)).toEqual([]);
    }
  }
});
