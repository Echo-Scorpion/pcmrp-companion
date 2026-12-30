const belowZero = { 'data-negative': true } as const;
const outstanding = { 'data-short': true } as const;

/** Apply the same cues to balances, requirements and their totals. Never round or recalculate. */
export function quantityAttributes(
  amount: number | null | undefined,
  kind: 'balance' | 'needed' = 'balance',
) {
  if (amount == null || amount === 0) return;
  if (amount < 0) return belowZero;
  if (kind === 'needed' && amount > 0) return outstanding;
}
