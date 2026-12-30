import { useCallback, useEffect, useState } from 'react';
import { courseFor } from './courseReader';
import type { Guide } from './guide';
import type { GuideMode } from './guideMode';
import { visibleGuides } from './guideVisibility';
import { recording } from './recordings';

const lastKey = '@last';
const videoKey = '@cue/';

/** Local reading progress only. No search text, work data, permissions or qualifications. */
export class GuideProgress {
  private readonly key?: string;
  private readonly legacy?: string;
  private readonly local = new Map<string, string>();
  private readonly lessons: Map<string, number>;
  private readonly courses: Map<string, number>;
  private blocked = false;

  constructor(
    profile?: string,
    mode: GuideMode = 'service',
    guides: readonly Guide[] = visibleGuides([]),
  ) {
    this.lessons = new Map(guides.map((g) => [g.id, g.revision?.number ?? 1]));
    this.courses = new Map(
      guides.filter(courseFor).map(({ id }) => [id, recording(id)?.chapters.length ?? Infinity]),
    );
    if (profile) {
      this.key = 'companion.guides.v2/' + mode + '/' + profile + '/';
      if (mode === 'service') this.legacy = 'companion.guides.v1/' + profile;
    }
  }

  private get(name: string) {
    if (this.local.has(name)) return this.local.get(name);
    if (this.key) {
      try {
        return localStorage.getItem(this.key + name) ?? undefined;
      } catch {
        this.blocked = true;
      }
    }
  }

  private set(name: string, value: string) {
    this.local.set(name, value);
    if (!this.key) return;
    try {
      // Separate keys keep two open windows from overwriting unrelated lessons.
      localStorage.setItem(this.key + name, value);
      this.local.delete(name);
    } catch {
      // Retain just this change in the current reader.
    }
  }

  private olderMarks(): readonly unknown[] {
    try {
      const saved: unknown = this.legacy && JSON.parse(localStorage.getItem(this.legacy) ?? '[]');
      if (Array.isArray(saved)) return saved;
    } catch {
      // Missing or malformed older data must not hide newer completions.
    }
    return [];
  }

  private completedRevision(id: string, legacy?: readonly unknown[]) {
    // An explicit zero wins over a completion in the previous reader.
    const raw = this.get(id);
    if (raw === undefined) return (legacy ?? this.olderMarks()).includes(id) ? 1 : 0;
    const value = Number(raw);
    return Number.isSafeInteger(value) && value > 0 && raw === String(value) ? value : 0;
  }

  private validCue(id: string, cue: number) {
    return Number.isSafeInteger(cue) && cue >= 0 && cue < (this.courses.get(id) ?? 0);
  }

  read() {
    const complete = new Set<string>();
    const review = new Set<string>();
    const positions = new Map<string, number>();
    const legacy = this.olderMarks();
    for (const [id, revision] of this.lessons) {
      const value = this.completedRevision(id, legacy);
      if (value) (value >= revision ? complete : review).add(id);
      if (!this.courses.has(id) || complete.has(id)) continue;
      const saved = this.get(videoKey + id);
      if (!saved) continue;
      const index = Number(saved.slice(saved.indexOf('/') + 1));
      if (saved === revision + '/' + index && index > 0 && this.validCue(id, index))
        positions.set(id, index);
    }
    const previous = this.get(lastKey);
    const last =
      previous && this.lessons.has(previous) && !complete.has(previous) ? previous : undefined;
    return {
      complete,
      review,
      positions,
      last,
      temporary: !this.key || this.blocked || this.local.size > 0,
    };
  }

  remember(id: string, cue?: number) {
    const revision = this.lessons.get(id);
    // Reviewing a finished lesson must not replace an unfinished task or
    // recreate the bookmark that Mark complete cleared.
    if (!revision || this.completedRevision(id) >= revision) return;
    if (cue !== undefined) {
      if (!this.validCue(id, cue)) return;
      this.set(videoKey + id, revision + '/' + cue);
    }
    if (this.get(lastKey) !== id) this.set(lastKey, id);
  }

  mark(id: string, done: boolean) {
    const revision = this.lessons.get(id);
    if (!revision) return;
    this.set(id, String(done ? revision : 0));
    if (done) {
      if (this.courses.has(id)) this.set(videoKey + id, '');
      if (this.get(lastKey) === id) this.set(lastKey, '');
    }
  }

  changed(key: string | null) {
    if (!this.key) return false;
    if (!key || key === this.legacy) return true;
    if (!key.startsWith(this.key)) return false;
    const name = key.slice(this.key.length);
    return (
      name === lastKey ||
      this.lessons.has(name) ||
      (name.startsWith(videoKey) && this.courses.has(name.slice(videoKey.length)))
    );
  }
}

export function useGuideProgress(
  profile: string | undefined,
  mode: GuideMode,
  guides: readonly Guide[],
) {
  const [reader] = useState(() => new GuideProgress(profile, mode, guides));
  const [state, setState] = useState(() => reader.read());
  useEffect(() => {
    function refresh({ key }: StorageEvent) {
      if (reader.changed(key)) setState(reader.read());
    }
    window.addEventListener('storage', refresh);
    return () => window.removeEventListener('storage', refresh);
  }, [reader]);

  function toggle(id: string) {
    reader.mark(id, !state.complete.has(id));
    setState(reader.read());
  }
  const remember = useCallback(
    (id: string, cue?: number) => {
      reader.remember(id, cue);
      setState(reader.read());
    },
    [reader],
  );
  return { ...state, toggle, remember };
}
