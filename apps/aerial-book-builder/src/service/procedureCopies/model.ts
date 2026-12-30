import type { SopCopyItem } from '../generated/types.gen';

export type Stamp = { copyId: string; location: string };
export type Progress = { pages: number; seen: ReadonlySet<number> };
export const blank: Progress = { pages: 0, seen: new Set() };

export function seen(progress: Progress, page: number, total: number): Progress {
  if (
    !Number.isInteger(total) ||
    total > 64 ||
    total < 1 ||
    page > total ||
    page < 1 ||
    !Number.isInteger(page)
  )
    return blank;
  if (total === progress.pages && progress.seen.has(page)) return progress;
  const pages = new Set(total === progress.pages ? progress.seen : []);
  pages.add(page);
  return { pages: total, seen: pages };
}

export const complete = (progress: Progress) =>
  progress.pages > 0 && progress.seen.size === progress.pages;

type State = Pick<SopCopyItem, 'status' | 'held' | 'replace' | 'revision' | 'current'>;
export function copyState(item: State) {
  const retired = item.status === 'withdrawn';
  const blocked = item.held || item.replace || item.revision !== item.current;
  return {
    archived: retired || blocked,
    place: !blocked && item.status === 'issued',
    withdraw: !retired,
    label: retired
      ? 'Withdrawn'
      : item.held
        ? 'On hold'
        : blocked
          ? 'Replace'
          : item.status === 'issued'
            ? 'Awaiting placement'
            : 'In use',
  } as const;
}

export function stampFor(location: string): Stamp {
  return {
    copyId: 'P' + crypto.randomUUID().replaceAll('-', '').slice(0, 24).toUpperCase(),
    location: location.trim(),
  };
}
