import { afterEach, expect, it, vi } from 'vitest';
import { guides } from './library';
import { GuideProgress } from './progress';
import { recording } from './recordings';

const course = guides.find((guide) => guide.course)!;
const lesson = guides.find((guide) => guide.id === 'find-part')!;
const clip = recording(course.id)!;
const { id } = course;
const revision = course.revision?.number ?? 1;
const site = 'test/reader';
const prefix = 'companion.guides.v2/service/' + site + '/';

afterEach(() => vi.unstubAllGlobals());

function memory(block = false) {
  const values = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem(key: string, value: string) {
      if (block) throw new Error('no space');
      values.set(key, value);
    },
  });
  return values;
}

it('reading or replaying a finished course preserves the last unfinished task and cleared position', () => {
  const actions = ['task', 'course', 'seek', 'restart', 'finish', 'clear'] as const;
  let traces: (typeof actions)[number][][] = [[]];
  for (let depth = 0; depth < 4; depth++)
    traces = traces.flatMap((prefix) => actions.map((action) => [...prefix, action]));

  const storage = memory();
  for (const profile of [site, undefined]) {
    const open = () => new GuideProgress(profile, 'service', [course, lesson]);
    for (const trace of traces) {
      storage.clear();
      const reader = open();
      let done = false;
      let last: string | undefined;
      let position: number | undefined;
      // A reader has a single continue link. Completing its target retires
      // the link. Replaying a finished course is never unfinished work.
      for (const action of trace) {
        if (action === 'finish' || action === 'clear') {
          done = action === 'finish';
          reader.mark(id, done);
          if (done) {
            position = undefined;
            if (last === id) last = undefined;
          }
        } else if (action === 'task') {
          reader.remember(lesson.id);
          last = lesson.id;
        } else {
          const cue = action === 'seek' ? 1 : action === 'restart' ? 0 : undefined;
          reader.remember(id, cue);
          if (!done) {
            last = id;
            if (action !== 'course') position = action === 'seek' ? 1 : undefined;
          }
        }
        const state = (profile ? open() : reader).read();
        expect(
          [state.last, state.positions.get(id), state.complete.has(id), state.temporary],
          trace.join(' → '),
        ).toEqual([last, position, done, !profile]);
      }
      if (!profile) expect(storage.size).toBe(0);
    }
  }
}, 15_000);

it('only canonical cue numbers in the same revision and playable range can resume', () => {
  const storage = memory();
  const open = () => new GuideProgress(site, 'service', [course, lesson]);
  const key = prefix + '@cue/' + id;
  const end = clip.chapters.length;
  for (let index = 0; index < end; index++) {
    open().remember(id, index);
    expect(open().read().positions.get(id)).toBe(index || undefined);
  }
  open().remember(lesson.id);
  const previous = [...storage];
  for (const invalid of [-1, 0.5, end, end + 1, NaN, Infinity, Number.MAX_SAFE_INTEGER]) {
    open().remember(id, invalid);
    expect([...storage], String(invalid)).toEqual(previous);
  }
  for (const version of [String(revision), String(revision + 1), '0' + revision, '']) {
    for (const raw of ['1', '01', '1e0', '1.0', '1/2', '1 ', '+1', '-1', '0x1', '', String(end)]) {
      const saved = version + '/' + raw;
      storage.set(key, saved);
      expect(open().read().positions.get(id), saved).toBe(
        saved === revision + '/1' ? 1 : undefined,
      );
    }
  }
});

it('profile, workspace and revision boundaries survive interleaved readers and denied writes', () => {
  const revised = {
    ...lesson,
    revision: { number: 2, note: 'Changed the task', step: lesson.steps[0][0] },
  };
  const profiles = [site, site + '2', 'test/second'];
  const modes = ['service', 'preview', 'practice'] as const;
  for (const blocked of [false, true]) {
    const values = memory(blocked);
    values.set('companion.guides.v1/' + site, JSON.stringify([lesson.id]));
    const readers = profiles.flatMap((profile) =>
      modes.map((mode) => {
        const open = () => new GuideProgress(profile, mode, [revised, course]);
        return { profile, mode, open, reader: open() };
      }),
    );
    for (const [index, { profile, mode, open, reader }] of readers.entries()) {
      const legacy = profile === site && mode === 'service';
      expect(reader.read().review.has(lesson.id)).toBe(legacy);
      reader.mark(lesson.id, true);
      reader.remember(id, index + 1);
      expect(reader.read().complete.has(lesson.id)).toBe(true);
      expect(reader.read().positions.get(id)).toBe(index + 1);
      expect(reader.read().temporary).toBe(blocked);
      const reopened = open().read();
      expect(reopened.complete.has(lesson.id)).toBe(!blocked);
      expect(reopened.review.has(lesson.id)).toBe(blocked && legacy);
      expect(reopened.positions.get(id)).toBe(blocked ? undefined : index + 1);
      for (const [other, entry] of readers.entries()) {
        const state = entry.reader.read();
        expect(state.complete.has(lesson.id)).toBe(other <= index);
        expect(state.positions.get(id)).toBe(other <= index ? other + 1 : undefined);
      }
      const denied = new GuideProgress(profile, mode, []);
      const before = [...values];
      denied.remember(id, 0);
      denied.mark(lesson.id, false);
      expect([...values]).toEqual(before);
      expect(denied.read().last).toBeUndefined();
    }
    for (const { reader } of readers) {
      reader.mark(lesson.id, false);
      const state = reader.read();
      expect(state.complete.size + state.review.size).toBe(0);
    }
  }
});
