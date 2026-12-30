import type { Guide } from './guide';

export type Tutorial = Guide & { captions: readonly string[] };

// Retain the literal IDs so a missing Playwright story is a type error.
export function captionsFor<T extends Tutorial>(lessons: readonly T[]) {
  return Object.fromEntries(lessons.map(({ id, captions }) => [id, captions])) as Record<
    T['id'],
    readonly string[]
  >;
}
