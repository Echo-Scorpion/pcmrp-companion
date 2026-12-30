import { describe, expect, it } from 'vitest';
import { localMinute, nextCheck, reviewExplanation, type PartReview } from './planReview';

const part: PartReview = {
  part_number: 'SEAL',
  current: {
    part_number: 'SEAL',
    stock_unit: 'EA',
    sourcing: 'buy',
    orders: 9,
    shelf: 0,
    deficit: 0,
    eligible_stock: 0,
    open_purchases: 5,
    applied_stock: 0,
    applied_purchases: 5,
    gap: 4,
    after_need: 5,
    overdue: 0,
    unknown_date: 0,
    held: 0,
    first_order_need: '2026-10-20',
    first_open_receipt: '2026-10-23',
    demand_signature: 'c'.repeat(64),
    supply_signature: 'd'.repeat(64),
  },
  prior: null,
  links: [],
  link_count: 0,
  pending: [],
  change: {
    state: 'comparable',
    orders: -3,
    purchases: 5,
    stock: 0,
    shelf: 0,
    deficit: 0,
    remainder: 0,
  },
};

describe('Reviewed plan evidence', () => {
  it('shows applied changes only once and surfaces any unexplained movement', () => {
    expect(reviewExplanation(part)).toBe('3 EA less order demand · 5 EA more purchases applied');
    const overlap = { ...part, change: { ...part.change, remainder: -1 } };
    expect(reviewExplanation(overlap)).toContain('1 EA unexplained decrease');
  });
  it('does not attribute movements when the policy or unit changed', () => {
    const changed = (state: PartReview['change']['state']) =>
      reviewExplanation({
        ...part,
        change: { ...part.change, state },
      });
    expect(changed('unit_changed')).toContain('Stock units differ');
    expect(changed('policy_changed')).toContain('Policy or sourcing changed');
    expect(changed('policy_changed')).not.toContain('5 EA');
    expect(changed('missing_part')).toContain('Part missing');
  });
  it('stores an unambiguous future instant and displays noon in the local time zone', () => {
    const local = '2031-06-03T12:00';
    const when = nextCheck(local, 0)!;
    expect(when).toMatch(/Z$/);
    expect(localMinute(when)).toBe(local);
    expect(nextCheck(local, new Date(when).getTime())).toBeNull();
    expect(nextCheck('2031-02-29T12:00', 0)).toBeNull();
    expect(nextCheck('2031-06-03', 0)).toBeNull();
  });
});
