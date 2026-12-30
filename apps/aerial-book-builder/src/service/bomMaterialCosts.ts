import Big from 'big.js';
import type { MaterialCost, MaterialEstimate, PackEstimate } from './generated/types.gen';

export type Choices = Record<string, string>;
export const choiceKey = (part: string, side: 'before' | 'after') => JSON.stringify([part, side]);
export const offerIdentity = (offer: PackEstimate) =>
  JSON.stringify([offer.request_id, offer.supplier_id, offer.revision]);
export const selectedOffer = (position: MaterialCost, key: string, choices: Choices) =>
  position.offers.length === 1
    ? position.offers[0]
    : position.offers.find((o) => offerIdentity(o) === choices[key]);

export function materialCostTotals(review: MaterialEstimate, choices: Choices) {
  if (!review.prices_visible)
    return { issue: 'Purchasing access is required to view supplier prices.' };
  if (review.warnings.length)
    return { issue: 'Review the structural warnings before relying on a total.' };
  const sum = { before: Big(0), after: Big(0) };
  let currency = '';
  for (const row of review.rows) {
    for (const side of ['before', 'after'] as const) {
      const position = row[side];
      if (!position.quantity) continue;
      const offer = selectedOffer(position, choiceKey(row.part_number, side), choices);
      if (!offer)
        return {
          issue: position.offers.length
            ? 'Choose a quote for each scenario with competing offers.'
            : 'A comparable price is missing. The estimate is incomplete.',
        };
      if (currency && offer.currency !== currency)
        return { issue: 'Selected offers use different currencies. There is no combined total.' };
      currency = offer.currency;
      sum[side] = sum[side].plus(offer.total);
    }
  }
  if (!currency) return { issue: 'No new purchase is required for the displayed changes.' };
  return {
    currency,
    before: sum.before.toFixed(),
    after: sum.after.toFixed(),
    delta: sum.after.minus(sum.before).toFixed(),
  };
}
