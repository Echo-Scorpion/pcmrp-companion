import type { UiText } from './interfaceLanguage';
import { formatUi } from './interfaceLanguage/issue';
import { millionths, validQuantity } from './dispatchFormat';
import type { Card, Signal } from './kanbanClient';

export const stockAmount = /^(0|[1-9][0-9]{0,8})(\.[0-9]{1,3})?$/;
export type Progress = {
  requested: string;
  placed: string;
  remaining: string;
  unit: string;
  partial: boolean;
};

function decimal(amount: bigint) {
  const digits = amount.toString().padStart(7, '0');
  const fraction = digits.slice(-6).replace(/0+$/, '');
  return digits.slice(0, -6) + (fraction ? '.' + fraction : '');
}

export function refillProgress(card: Card, refill: Signal | null): Progress | null {
  if (!refill || !stockAmount.test(card.refill) || !card.stock_unit) return null;
  const target = millionths(card.refill);
  if (target === 0n) return null;
  const active = refill.state === 'requested' || refill.state === 'reordered';
  const {
    requested_quantity: requested,
    placed_total: placed,
    remaining_quantity: remaining,
    stock_unit: unit,
    placed_quantity: delta,
  } = refill;
  // Older open requests had no placement action until the whole bin was full.
  if ([requested, placed, remaining, unit, delta].every((value) => value == null))
    return active
      ? {
          requested: card.refill,
          placed: '0',
          remaining: card.refill,
          unit: card.stock_unit,
          partial: false,
        }
      : null;
  if (
    !requested ||
    !placed ||
    !remaining ||
    unit !== card.stock_unit ||
    ![requested, placed, remaining].every(
      (value) => typeof value === 'string' && stockAmount.test(value),
    )
  )
    return null;
  const total = millionths(placed);
  const balance = millionths(remaining);
  if (
    millionths(requested) !== target ||
    total + balance !== target ||
    (refill.state === 'refilled') !== (balance === 0n)
  )
    return null;
  if (
    delta != null &&
    (typeof delta !== 'string' ||
      !stockAmount.test(delta) ||
      !millionths(delta) ||
      millionths(delta) > total ||
      refill.state === 'cancelled' ||
      refill.supply_updated)
  )
    return null;
  if (refill.state === 'refilled' && delta == null) return null;
  return { requested, placed, remaining, unit, partial: active && total > 0n };
}

export function placementPreview(progress: Progress, input: string, t: UiText = (key) => key) {
  const quantity = input.trim();
  if (!stockAmount.test(quantity) || !millionths(quantity))
    return {
      ok: false as const,
      message: t('Enter a positive quantity with up to 3 decimal places.'),
    };
  const remaining = millionths(progress.remaining) - millionths(quantity);
  if (remaining < 0n)
    return {
      ok: false as const,
      message: formatUi(t('Only {remaining} {unit} still needed. Check the count.'), {
        remaining: progress.remaining,
        unit: progress.unit,
      }),
    };
  return { ok: true as const, quantity, remaining: decimal(remaining) };
}

/** A PO line can have six decimals. It is already net of its receipts. */
export function orderGap(remaining: string, open: string) {
  if (!stockAmount.test(remaining) || !validQuantity(open)) return null;
  const difference = millionths(remaining) - millionths(open);
  return difference > 0n ? decimal(difference) : '0';
}
