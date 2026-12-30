import type { ProcedureSummary, ProceduresResponse, SopOrganize } from '../generated/types.gen';
import { UiFailure } from '../interfaceLanguage/issue';

export type TeamOrder = {
  snapshot?: string;
  codes: Map<string, string>;
  paths: Map<string, string>;
  originals: Map<string, string>;
  rank: Map<string, number>;
  at: Map<number, string>;
};
const outOfDate = () =>
  new UiFailure('The library changed while it was loading. Refresh and check the selection.');
export const canonicalPath = (value?: string | null) =>
  (value ?? '')
    .split('/')
    .map((piece) => piece.trim())
    .filter(Boolean)
    .join(' / ');
export const shownPath = (order: TeamOrder | undefined, source: string) =>
  order?.paths.get(source) ?? source;
export const parentPath = (path: string) => path.split(' / ').slice(0, -1).join(' / ');

export function appendOrder(
  current: TeamOrder | undefined,
  page: Pick<ProceduresResponse, 'directory_order' | 'folder_codes' | 'items'>,
  offset: number,
): TeamOrder | undefined {
  const data = page.directory_order;
  if (!data) {
    if (current) throw outOfDate();
    return;
  }
  const snapshot = data.snapshot ?? undefined;
  if (offset > 0 && (!current || current.snapshot !== snapshot)) throw outOfDate();
  if (snapshot !== undefined && !/^[0-9a-f]{64}$/.test(snapshot)) throw outOfDate();
  const order = current ?? {
    snapshot,
    codes: new Map(),
    paths: new Map(),
    originals: new Map(),
    rank: new Map(),
    at: new Map(),
  };
  const accept = (key: string) => {
    const rank = data.positions[key];
    if (
      !Number.isSafeInteger(rank) ||
      rank < 0 ||
      (order.rank.has(key) && order.rank.get(key) !== rank) ||
      (order.at.has(rank) && order.at.get(rank) !== key)
    )
      throw outOfDate();
    order.rank.set(key, rank);
    order.at.set(rank, key);
  };
  for (const [code, source] of Object.entries(page.folder_codes ?? {})) {
    const path = data.paths[code];
    if (
      !path ||
      canonicalPath(path) !== path ||
      (order.codes.has(source) && order.codes.get(source) !== code) ||
      (order.paths.has(source) && order.paths.get(source) !== path) ||
      (order.originals.has(path) && order.originals.get(path) !== source)
    )
      throw outOfDate();
    order.codes.set(source, code);
    order.paths.set(source, path);
    order.originals.set(path, source);
    // A promotion may have emptied an intermediate source folder. Its old
    // QR still resolves by source, but it does not need a visible position.
    if (Object.hasOwn(data.positions, code)) accept(code);
  }
  for (const item of page.items) {
    const original = canonicalPath(item.folder);
    if (original && !order.codes.has(original)) throw outOfDate();
    accept(item.procedure_id);
  }
  return order;
}

export type BranchItem = {
  key: string;
  title: string;
  group: 'folder' | 'instruction';
  parent: string;
  rank: number;
  folder?: string;
  promote?: boolean;
  content?: ProcedureSummary;
};

export function branch(
  rows: readonly ProcedureSummary[],
  order: TeamOrder,
  source: string,
  governed: boolean,
) {
  const location = shownPath(order, source);
  const folders: BranchItem[] = [],
    instructions: BranchItem[] = [];
  for (const [original, path] of order.paths) {
    if (parentPath(path) !== location) continue;
    const key = order.codes.get(original)!;
    const rank = order.rank.get(key);
    if (rank === undefined) continue;
    folders.push({
      key,
      title: path.split(' / ').at(-1)!,
      group: 'folder',
      parent: source,
      rank,
      folder: original,
      promote: !!source && (!governed || !!parentPath(location)),
    });
  }
  for (const row of rows) {
    if (canonicalPath(row.folder) !== source) continue;
    const key = row.procedure_id;
    instructions.push({
      key,
      title: row.title,
      group: 'instruction',
      parent: source,
      rank: order.rank.get(key)!,
      content: row,
    });
  }
  const compare = (a: BranchItem, b: BranchItem) => a.rank - b.rank;
  return { folders: folders.sort(compare), instructions: instructions.sort(compare) };
}

export function positionChange(
  order: TeamOrder,
  item: BranchItem,
  anchor?: BranchItem,
): Omit<SopOrganize, 'expected_context'> | undefined {
  const snapshot = order.snapshot;
  if (!snapshot || order.rank.get(item.key) !== item.rank) return;
  if (!anchor) return item.promote ? { item: item.key, action: 'promote', snapshot } : undefined;
  if (
    anchor.key === item.key ||
    anchor.group !== item.group ||
    item.parent !== anchor.parent ||
    order.rank.get(anchor.key) !== anchor.rank
  )
    return;
  return {
    item: item.key,
    anchor: anchor.key,
    action: item.rank < anchor.rank ? 'after' : 'before',
    snapshot,
  };
}
