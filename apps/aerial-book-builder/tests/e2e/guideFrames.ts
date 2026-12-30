import { courses } from '../../src/service/guides/courses';
import { recording, type Recording, type RecordingId } from '../../src/service/guides/recordings';
import type { GuideCourse } from '../../src/service/guides/guide';

export const screen = { width: 1440, height: 900 };
export const fps = 5;
export type GuideRun = 'rehearse' | 'record';
export type Point = { x: number; y: number };
export type Target = Point & { width: number; height: number };

export function visibleTarget(bounds: Target, caption: string): Target {
  // Keep a stable eight-pixel inset for the outline and the viewport edge.
  const x = Math.max(8, bounds.x);
  const y = Math.max(8, bounds.y);
  const width = Math.min(screen.width - 8, bounds.x + bounds.width) - x;
  const height = Math.min(screen.height - 8, bounds.y + bounds.height) - y;
  if (!Object.values(bounds).every(Number.isFinite) || width < 6 || height < 6)
    throw new Error('Off-screen target for ' + caption);
  return { x, y, width, height };
}

// Keep the tip inside the control. Turn the arrow inward at the right and
// bottom edges so the full 23 by 29 pixel pointer and its outline remain visible.
export function pointerPath(box: Target, previous?: Point) {
  const x = Math.round(box.x + box.width * 0.7);
  const y = Math.round(box.y + box.height * 0.68);
  const pose = (x: number, y: number) => ({
    x,
    y,
    scaleX: x + 24 > screen.width ? -1 : 1,
    scaleY: y + 30 > screen.height ? -1 : 1,
  });
  const travel = previous
    ? [0.38, 0.84].map((t) =>
        pose(previous.x + (x - previous.x) * t, previous.y + (y - previous.y) * t),
      )
    : [];
  return { travel, target: pose(x, y) };
}

// The employee needs the arrow during movement and the press, then a
// completely clear hold. The same hold supplies the poster and every pause.
export function framePlan(box: Target, previous: Point | undefined, click: boolean) {
  const { travel, target } = pointerPath(box, previous);
  return {
    target,
    outline: {
      x: box.x - 2.5,
      y: box.y - 2.5,
      width: box.width + 5,
      height: box.height + 5,
      stroke: 4,
    },
    travel: travel.map((point) => ({ point, pulse: 0 })),
    rest: null,
    press: click ? [12, 23].map((pulse) => ({ point: target, pulse })) : [],
  };
}

type Shot<T> = { travel: T[]; rest: T; press: T[]; poster?: T };

// Rehearsal and recording consume the same ordered chapter and step events.
// Keep still frames by reference until the encoder has accepted the whole job.
export class GuideSequence<T> {
  private readonly clip: Recording;
  private readonly markers: GuideCourse['chapters'];
  private readonly run: GuideRun;
  private cue = 0;
  private nextChapter = 0;
  private frames: T[] = [];
  private poster?: T;
  private readonly posterCue: number;

  constructor(id: RecordingId, run: GuideRun) {
    this.clip = recording(id)!;
    this.markers = courses.find((item) => item.id === id)?.course.chapters ?? [];
    this.run = run;
    // Use the successful station lookup. The middle of this lesson teaches error recovery.
    this.posterCue =
      id === 'course-documents'
        ? this.clip.chapters.findIndex((step) => step.text.startsWith('Find PL-001.'))
        : id === 'export-excel'
          ? 1
          : Math.floor(this.clip.chapters.length / 2);
  }

  chapter(title: string) {
    const expected = this.markers[this.nextChapter];
    if (!expected || expected.title !== title || expected.cue !== this.cue) {
      throw new Error(
        this.clip.id +
          ' expected ' +
          (expected?.title ?? 'no further chapter') +
          ' at cue ' +
          expected?.cue +
          ', got ' +
          title +
          ' at cue ' +
          this.cue,
      );
    }
    this.nextChapter++;
  }

  get needsPoster() {
    return this.run === 'record' && this.cue === this.posterCue;
  }

  get current() {
    const marker = this.markers[this.nextChapter];
    if (marker && marker.cue === this.cue)
      throw new Error(
        this.clip.id + ' must start chapter ' + marker.title + ' before cue ' + this.cue,
      );
    const current = this.clip.chapters[this.cue];
    if (!current) throw new Error(this.clip.id + ' contains an action without a caption.');
    return current;
  }

  advance(shot?: Shot<T>) {
    const current = this.current;
    if (this.run === 'rehearse') {
      if (shot) throw new Error('Rehearsal must not render a frame.');
    } else {
      if (!shot) throw new Error('Missing frame for ' + current.text);
      const repeat = (current.end - current.start) * fps - shot.travel.length - shot.press.length;
      if (this.frames.length !== current.start * fps || !Number.isInteger(repeat) || repeat < 1)
        throw new Error('No readable hold at cue ' + this.cue + ' for ' + this.clip.id);
      if (this.needsPoster) this.poster = shot.poster ?? shot.rest;
      this.frames.push(...shot.travel, ...Array<T>(repeat).fill(shot.rest), ...shot.press);
    }
    this.cue++;
  }

  finish() {
    if (this.nextChapter !== this.markers.length || this.cue !== this.clip.chapters.length)
      throw new Error(
        this.clip.id +
          ' stopped after ' +
          this.cue +
          ' of ' +
          this.clip.chapters.length +
          ' steps.',
      );
    const expected = this.run === 'record' ? this.clip.duration * fps : 0;
    if (this.frames.length !== expected || (this.run === 'record' && this.poster === undefined))
      throw new Error('Incomplete video or poster for ' + this.clip.id);
    return { frames: this.frames, poster: this.poster };
  }
}
