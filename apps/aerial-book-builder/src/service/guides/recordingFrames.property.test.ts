import { expect, it } from 'vitest';
import {
  GuideSequence,
  framePlan,
  pointerPath,
  screen,
  visibleTarget,
} from '../../../tests/e2e/guideFrames';
import { courses } from './courses';
import { recording, recordingIds } from './recordings';

it('leaves the held price, date and spreadsheet cell readable on every poster, including clicks', () => {
  for (const bounds of [
    { x: 1242, y: 352, width: 140, height: 34 }, // Create draft PO, immediately over the total
    { x: 883, y: 511, width: 550, height: 40 }, // The selected inspection row
    { x: 314.5, y: 407.25, width: 66.75, height: 15.5 },
    { x: 2, y: 0, width: 14, height: 14 },
    { x: 1426, y: 886, width: 14, height: 14 },
  ]) {
    const box = visibleTarget(bounds, 'Review the quantity');
    for (const click of [false, true]) {
      for (const from of [undefined, { x: 8, y: 8 }]) {
        const { rest, travel, press, target, outline } = framePlan(box, from, click);
        expect(rest).toBeNull();
        expect(travel).toHaveLength(from ? 2 : 0);
        expect(press.map((p) => p.pulse)).toEqual(click ? [12, 23] : []);
        for (const p of press) expect(p.point).toEqual(target);
        // The outer white stroke clears the value and stays within five pixels
        // of each edge, even near neighboring text or the edge of a monitor.
        const half = outline.stroke / 2;
        for (const gap of [
          box.x - outline.x,
          box.y - outline.y,
          outline.x + outline.width - (box.x + box.width),
          outline.y + outline.height - (box.y + box.height),
        ]) {
          expect(gap - half).toBeGreaterThanOrEqual(0);
          expect(gap + half).toBeLessThanOrEqual(5);
        }
        expect(outline.x - half).toBeGreaterThanOrEqual(0);
        expect(outline.y - half).toBeGreaterThanOrEqual(0);
        expect(outline.x + outline.width + half).toBeLessThanOrEqual(screen.width);
        expect(outline.y + outline.height + half).toBeLessThanOrEqual(screen.height);
      }
    }
  }
});

it('uses exactly one compact cover without replacing a single video frame in any lesson', () => {
  for (const id of recordingIds) {
    const clip = recording(id)!;
    const markers = courses.find((item) => item.id === id)?.course.chapters ?? [];
    const expected =
      id === 'course-documents'
        ? clip.chapters.findIndex(
            (step) => step.text.includes('PL-001') && step.text.includes('Station 4'),
          )
        : id === 'export-excel'
          ? 1
          : Math.floor(clip.chapters.length / 2);
    const movie = new GuideSequence<number>(id, 'record');
    const covers: number[] = [];
    for (const [cue] of clip.chapters.entries()) {
      const marker = markers.find((item) => item.cue === cue);
      if (marker) movie.chapter(marker.title);
      if (movie.needsPoster) covers.push(cue);
      movie.advance({
        travel: [],
        press: [],
        rest: cue,
        poster: movie.needsPoster ? -1 - cue : undefined,
      });
    }
    const { frames, poster } = movie.finish();
    expect(covers, id).toEqual([expected]);
    expect(poster, id).toBe(-1 - expected);
    expect(frames, id).toHaveLength(5 * clip.duration);
    for (const [cue, { start, end }] of clip.chapters.entries()) {
      if (frames.slice(5 * start, 5 * end).some((frame) => frame !== cue))
        throw Error(id + ' used a cover in the video at ' + start);
    }
  }
});

it('keeps rehearsal and encoded steps synchronized for every available action and poster', () => {
  for (const id of recordingIds) {
    const clip = recording(id)!;
    const markers = courses.find((item) => item.id === id)?.course.chapters ?? [];
    for (const parity of [0, 1]) {
      const rehearsal = new GuideSequence<number>(id, 'rehearse');
      const movie = new GuideSequence<number>(id, 'record');
      for (const [cue, expected] of clip.chapters.entries()) {
        const marker = markers.find((item) => item.cue === cue);
        if (marker) {
          rehearsal.chapter(marker.title);
          movie.chapter(marker.title);
        }
        if (rehearsal.current !== expected || movie.current !== expected)
          throw Error(id + ' step ' + cue);
        rehearsal.advance();
        movie.advance({
          travel: cue ? [-1, -2] : [],
          rest: cue,
          press: cue % 2 === parity ? [-3, -4] : [],
        });
      }
      const { poster, frames } = movie.finish();
      expect(rehearsal.finish(), id).toEqual({ frames: [], poster: undefined });
      expect(frames, id).toHaveLength(5 * clip.duration);
      if (id === 'course-documents') {
        // The middle step deliberately shows a stale file. Feature the successful lookup.
        expect(clip.chapters[poster!].text).toMatch(/PL-001.*Station 4/);
      } else {
        expect(poster, id).toBe(id === 'export-excel' ? 1 : Math.floor(clip.chapters.length / 2));
      }
      for (const [cue, { start, end }] of clip.chapters.entries()) {
        // Check the final sequence by timestamp, independent of how many
        // duplicate stills the writer chose to append for this action.
        const block = frames.slice(5 * start, 5 * end);
        if (cue && (block.shift() !== -1 || block.shift() !== -2))
          throw Error(id + ' travel ' + cue);
        if (cue % 2 === parity && (block.pop() !== -4 || block.pop() !== -3))
          throw Error(id + ' press ' + cue);
        if (!block.length || block.some((frame) => frame !== cue)) throw Error(id + ' hold ' + cue);
      }
      expect(() => movie.advance()).toThrow(/without a caption/);
    }
  }
});

it('refuses moved or skipped chapters before consuming the next action even when totals match', () => {
  for (const guide of courses) {
    const sequence = new GuideSequence<number>(guide.id, 'rehearse');
    const markers = guide.course.chapters;
    for (const [cue] of recording(guide.id)!.chapters.entries()) {
      const marker = markers.find((item) => item.cue === cue);
      if (marker) {
        expect(() => sequence.finish()).toThrow(/stopped/);
        expect(() => sequence.advance()).toThrow(/must start chapter/);
        expect(() => sequence.chapter(marker.title + '?')).toThrow(/expected/);
        sequence.chapter(marker.title);
        expect(() => sequence.chapter(marker.title)).toThrow(/expected/);
      }
      const next = markers.find((item) => item.cue === cue + 1);
      if (next) expect(() => sequence.chapter(next.title)).toThrow(/expected/);
      sequence.advance();
    }
    expect(sequence.finish().frames).toHaveLength(0);
  }
  const sequence = new GuideSequence<number>('welcome', 'record');
  expect(() => sequence.advance()).toThrow(/Missing frame/);
  const first = sequence.current;
  expect(() =>
    sequence.advance({
      travel: Array<number>(first.end * 5).fill(1),
      rest: 2,
      press: [],
    }),
  ).toThrow(/readable hold/);
  expect(sequence.current).toBe(first);
  expect(() => sequence.finish()).toThrow(/stopped/);
  expect(() =>
    new GuideSequence<number>('welcome', 'rehearse').advance({
      travel: [],
      rest: 1,
      press: [],
    }),
  ).toThrow(/must not render/);
});

it('fits the full pointer and outline at viewport edges and rejects slivers in either dimension', () => {
  expect(screen).toEqual({ width: 1440, height: 900 });
  // Count actual usable pixel columns and rows instead of repeating the clipping formula.
  function axis(limit: number) {
    return [
      -18,
      0,
      7,
      8,
      9,
      150,
      limit - 40,
      limit - 15,
      limit - 14,
      limit - 13,
      limit - 1,
      limit,
    ].flatMap((origin) =>
      [5, 6, 20, 42].map((size) => ({
        origin,
        size,
        pixels: Array.from({ length: size }, (_, i) => origin + i).filter(
          (p) => p >= 8 && p < limit - 8,
        ),
      })),
    );
  }
  for (const a of axis(screen.width)) {
    for (const b of axis(screen.height)) {
      const bounds = { x: a.origin, y: b.origin, width: a.size, height: b.size };
      if (a.pixels.length < 6 || b.pixels.length < 6) {
        expect(() => visibleTarget(bounds, 'Select the row')).toThrow(/Off-screen/);
        continue;
      }
      const box = visibleTarget(bounds, 'Select the row');
      expect(box).toEqual({
        x: a.pixels[0],
        y: b.pixels[0],
        width: a.pixels.length,
        height: b.pixels.length,
      });
      for (const from of [undefined, { x: 9, y: 9 }, { x: 1431, y: 891 }]) {
        const { target, travel } = pointerPath(box, from);
        expect(a.pixels).toContain(target.x);
        expect(b.pixels).toContain(target.y);
        expect(travel).toHaveLength(from ? 2 : 0);
        for (const point of [...travel, target]) {
          for (const [dx, dy] of [
            [0, 0],
            [3, 25],
            [9, 19],
            [14, 29],
            [19, 26],
            [14, 16],
            [23, 16],
          ]) {
            const x = point.x + point.scaleX * dx;
            const y = point.y + point.scaleY * dy;
            if (x < 1 || x > screen.width - 1 || y < 1 || y > screen.height - 1) {
              throw Error('Cropped pointer for ' + JSON.stringify(bounds));
            }
          }
        }
      }
    }
  }
  for (const invalid of [NaN, Infinity, -Infinity]) {
    for (const field of ['x', 'y', 'width', 'height']) {
      expect(() =>
        visibleTarget({ x: 10, y: 10, width: 20, height: 20, [field]: invalid }, 'Save'),
      ).toThrow();
    }
  }
});
