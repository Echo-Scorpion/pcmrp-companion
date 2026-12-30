import { counter } from '../lib/remoteProtocol';
import type { LeanReceipt, LeanVersion } from './generated/types.gen';

type Reply = Pick<LeanReceipt, 'reference' | 'revision' | 'outcome' | 'card_results'>;

export function matchesDraft(
  receipt: Reply,
  body: { content: { procedure_id: string }; expected_revision: string },
) {
  return (
    receipt.outcome === 'draft' &&
    receipt.reference === body.content.procedure_id &&
    counter(body.expected_revision, true) &&
    counter(receipt.revision) &&
    BigInt(receipt.revision) === BigInt(body.expected_revision) + 1n &&
    receipt.card_results === undefined
  );
}

export function matchesCardBatch(
  receipt: Reply,
  { cards, expected_review }: { cards: LeanVersion[]; expected_review?: boolean | null },
) {
  const pending = receipt.outcome === 'kanban_submitted';
  if (
    (!pending && receipt.outcome !== 'saved') ||
    (expected_review != null && expected_review !== pending) ||
    !cards.length ||
    cards.length > 100 ||
    new Set(cards.map(({ key }) => key)).size !== cards.length
  )
    return false;
  const single = cards.length === 1;
  if (single) {
    if (
      receipt.reference !== cards[0].key ||
      !counter(receipt.revision) ||
      !counter(cards[0].version) ||
      (!pending && BigInt(receipt.revision) !== BigInt(cards[0].version) + 1n)
    )
      return false;
  } else if (receipt.reference !== String(cards.length) || receipt.revision !== '0') return false;

  // Only requests created before per-card confirmation may recover an aggregate.
  const results = receipt.card_results;
  if (results === undefined) return expected_review == null;
  if (!Array.isArray(results) || results.length !== cards.length) return false;
  const submissions = new Set<string>();
  return cards.every(({ key, version }, i) => {
    const entry = results[i];
    if (entry?.key !== key || entry.previous !== version || !counter(version)) return false;
    if (single && receipt.revision !== (pending ? entry.submission : entry.version)) return false;
    if (!pending)
      return (
        entry.submission == null &&
        counter(entry.version) &&
        BigInt(entry.version) === BigInt(version) + 1n
      );
    if (entry.version != null || !counter(entry.submission) || submissions.has(entry.submission))
      return false;
    submissions.add(entry.submission);
    return true;
  });
}
