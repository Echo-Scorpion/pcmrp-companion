import { UiFailure } from './interfaceLanguage/issue';
import type { LeanVersion } from './generated/types.gen';
import type { LeanOwner } from './leanClient';
import {
  kanban,
  type CardQuery,
  type CardPage,
  type KanbanAccess,
  type ReleasedCard,
} from './kanbanClient';
import { openPull, verifySelection } from './kanbanCards';
import { counter } from '../lib/remoteProtocol';
import { leanId } from './leanValues';

export const editLimit = 100;
export const printLimit = 50;
const changed = 'The matching cards changed. Refresh the list and select the cards again.';
const accessChanged =
  'Your access or the Kanban policy changed. Reopen Kanban and review the cards again.';

function live(owner: LeanOwner, signal: AbortSignal) {
  signal.throwIfAborted();
  if (!owner.supervise || !owner.valid()) throw new UiFailure(accessChanged);
}

function checkPage(page: CardPage, revision?: string) {
  if (
    !page.access?.policy ||
    !counter(page.access.revision, true) ||
    (revision != null && page.access.revision !== revision)
  )
    throw new UiFailure(accessChanged);
  return page.access;
}

// Large edits remain one version-checked write. Keep each read in the existing
// card lookup limit, and never combine results from different policies.
export async function loadSelection(
  owner: LeanOwner,
  { selection }: { selection: LeanVersion[] },
  signal: AbortSignal,
  read = kanban.cards,
) {
  live(owner, signal);
  if (
    !selection.length ||
    selection.length > editLimit ||
    new Set(selection.map((item) => item.key)).size !== selection.length ||
    selection.some((item) => !leanId.test(item.key) || !counter(item.version))
  )
    throw new UiFailure(changed);
  const items: ReleasedCard[] = [];
  let access: KanbanAccess | undefined;
  for (let i = 0; i < selection.length; i += printLimit) {
    const part = selection.slice(i, i + printLimit);
    const page = await read(
      owner,
      { card_ids: part.map((item) => item.key), show: 'all', summary_only: true },
      signal,
    );
    live(owner, signal);
    access = checkPage(page, access?.revision);
    if (page.next_offset !== null || (page.total != null && page.total !== part.length))
      throw new UiFailure(changed);
    items.push(...verifySelection(part, page.items));
  }
  if (!access) throw new UiFailure(accessChanged);
  return { items, access };
}

export async function matchingCards(
  owner: LeanOwner,
  query: Omit<CardQuery, 'expected_context'>,
  revision: string,
  signal: AbortSignal,
  read = kanban.cards,
) {
  const selected: LeanVersion[] = [];
  const seen = new Set<string>();
  let total: number | undefined;
  for (;;) {
    live(owner, signal);
    const page = await read(owner, { ...query, offset: seen.size, summary_only: true }, signal);
    live(owner, signal);
    checkPage(page, revision);
    if (
      page.total == null ||
      !Number.isSafeInteger(page.total) ||
      (total != null && page.total !== total)
    )
      throw new UiFailure(changed);
    total = page.total;
    if (total > editLimit)
      throw new UiFailure('Narrow the list to 100 cards or fewer, or select individual cards.');
    for (const { card, version } of page.items) {
      if (!leanId.test(card.card_id) || !counter(version) || seen.has(card.card_id))
        throw new UiFailure(changed);
      seen.add(card.card_id);
      if (!card.retired) selected.push({ key: card.card_id, version });
    }
    if (page.next_offset === null) {
      if (total !== seen.size) throw new UiFailure(changed);
      if (!selected.length) throw new UiFailure('No active cards match this list.');
      return selected;
    }
    if (!page.items.length || page.next_offset !== seen.size || seen.size >= total)
      throw new UiFailure(changed);
  }
}

export function protectedCard(row: ReleasedCard, owner: LeanOwner) {
  return openPull(row) || row.pending || (row.has_supplier && !owner.purchasing);
}

// A pending refill or approval can change without a new card version.
// Finish checking every group before sending the single atomic command.
export async function verifyReviewedCards(
  owner: LeanOwner,
  selection: LeanVersion[],
  reviewed: KanbanAccess,
  signal: AbortSignal,
  read = kanban.cards,
) {
  const current = await loadSelection(owner, { selection }, signal, read);
  if (
    !reviewed.policy ||
    typeof reviewed.policy.approval_required !== 'boolean' ||
    current.access.revision !== reviewed.revision ||
    current.access.policy?.approval_required !== reviewed.policy.approval_required
  )
    throw new UiFailure('Check the card versions and approval policy again before saving.');
  const blocked = current.items.find((row) => protectedCard(row, owner));
  if (blocked)
    throw new UiFailure(
      '{id} · The matching cards changed. Refresh the list and select the cards again.',
      { id: blocked.card.card_id },
    );
}
