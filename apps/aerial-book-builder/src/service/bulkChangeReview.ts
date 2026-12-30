import type { BomCommandReceipt } from './generated/types.gen';

export function checkedBulkReceipt(
  receipt: BomCommandReceipt,
  parents: string[],
  existing?: { action: 'apply' | 'reverse'; id: string },
) {
  const id = receipt.proposal_id;
  const expected = new Set(parents);
  const state = !existing ? 'staged' : existing.action === 'apply' ? 'applied' : 'reversed';
  if (
    !id?.trim() ||
    (existing && id !== existing.id) ||
    receipt.action !== (existing?.action ?? 'stage') ||
    receipt.status !== state ||
    !parents.length ||
    expected.size !== parents.length ||
    receipt.parents.length !== parents.length ||
    !receipt.parents.every((number) => expected.delete(number))
  ) {
    throw new Error(
      'The service could not confirm this change set for the selected BOMs. Check Review change sets before trying again.',
    );
  }
  return id;
}

export function replacementLabels(
  rows: ReadonlyArray<{ part_number: string; item_number: string; reference: string }>,
) {
  const counts = new Map<string, number>();
  const labels = rows.map((row) => {
    const label = row.part_number + ' item ' + (row.item_number.trim() || 'unassigned');
    counts.set(label, (counts.get(label) ?? 0) + 1);
    return label;
  });
  return labels.map((label, index) => {
    const row = rows[index];
    if (row.item_number.trim() && counts.get(label) === 1) return label;
    return label + ' · row ' + (index + 1) + (row.reference ? ' · ' + row.reference : '');
  });
}
