import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import type { DeliverySupport, PurchasePostingReadiness } from './generated/types.gen';
import { reviewPosting } from './purchaseReadiness';
import { postingCheck } from './purchasePosting';
import { PostingChecks } from './PostingReadiness';

const actions = [
  'issue_po',
  'amend_po',
  'cancel_po',
  'receive_po',
  'accept_receipt',
  'reject_receipt',
  'correct_receipt',
] as const;
const approvalActions = 0b0000111;
const receiverActions = 0b1111000;
const needsCurrentSource = 0b0000011;
const base = '2026-12-12T12:00:00';
const now = Date.parse(base + 'Z');
const grants = (bits: number) => ({ approve: !!(bits & 1), receive: !!(bits & 2) });

function evidence(mask = 127, rights = 3, source = base + 'Z', observed = base + 'Z') {
  const delivery: DeliverySupport = {
    available: mask > 0,
    operations: actions.filter((_, index) => mask & (1 << index)),
  };
  const posting_readiness: PurchasePostingReadiness = {
    destination: mask ? 'practice' : 'approval_only',
    checked_at: observed,
    ...grants(rights),
    source_check: {
      outcome: 'published',
      checked_at: source,
      last_success_at: source,
      overdue: false,
    },
  };
  return { delivery, posting_readiness };
}

it('requires an ordered source timeline even inside one millisecond', () => {
  // Source observations can carry seven fractional digits. Keep integer 100 ns ticks
  // as the ordering oracle without parsing through the JavaScript millisecond clock.
  const instants = [
    ['', 0], ['.0', 0], ['.0000001', 1], ['.000001', 10], ['.0002', 2000],
    ['.0002000', 2000], ['.0009999', 9999], ['.001', 10000],
  ] as const;
  for (const [left, earlier] of instants) {
    for (const [right, later] of instants) {
      const source = base + left + 'Z';
      const check = base + right + 'Z';
      const success = evidence(127, 3, source, check);
      expect(reviewPosting(success, grants(3), now) !== null).toBe(earlier <= later);
      const failure = evidence(127, 3, source, base + '.002Z');
      failure.posting_readiness.source_check.outcome = 'failed';
      failure.posting_readiness.source_check.checked_at = check;
      expect(reviewPosting(failure, grants(3), now) !== null).toBe(earlier <= later);
    }
  }
});

it('shows only confirmed practice options and explains how to check an uncertain posting', () => {
  const render = (value: Parameters<typeof PostingChecks>[0]['value']) =>
    renderToStaticMarkup(createElement(PostingChecks, { value, helpId: 'check-help' }));
  for (const state of [undefined, 'expired', 'failed', 'unverified'] as const) {
    const panel = render(state);
    expect(panel).toContain('aria-label="Posting checks"');
    expect(panel).toContain('tabindex="0"');
    expect(panel).toContain('id="check-help"');
    expect(panel).toContain('It sends no orders or receipts.');
    expect(panel).toContain('Check pc/MRP');
    expect(panel).toContain('Do not post it again.');
    expect(panel).not.toContain('<table');
    expect(panel).not.toContain('Practice only');
    expect(panel.includes('role="alert"')).toBe(!!state);
  }
  for (const mask of [0, 1, 7, 8, 120, 127]) {
    for (const role of [0, 1, 2, 3]) {
      const reply = evidence(mask);
      reply.posting_readiness.source_check.overdue = true;
      const review = reviewPosting(reply, grants(role), now);
      if (!review) throw new Error('Expected current connection evidence.');
      const panel = render(review);
      expect(panel.match(/scope="row"/g)).toHaveLength(7);
      expect(panel).not.toContain('<button');
      expect(panel.includes('This connection cannot send')).toBe(!mask);
      const ready = reply.delivery.operations.filter((action) => {
        if (action === 'issue_po' || action === 'amend_po') return false;
        return action === 'cancel_po' ? grants(role).approve : grants(role).receive;
      }).length;
      expect(panel.match(/Practice only/g) ?? []).toHaveLength(ready);
      if (mask) expect(panel).toContain(ready + ' of 7 actions available in practice.');
      expect(panel.includes('current Inventory source check')).toBe(!!(mask & needsCurrentSource));
      expect(panel.includes('review restricted access')).toBe(
        (!!(mask & approvalActions) && !(role & 1)) || (!!(mask & receiverActions) && !(role & 2)),
      );
    }
  }
});

it('intersects every admitted action set with both grants and source freshness', () => {
  for (let mask = 0; mask < 128; mask++) {
    for (let service = 0; service < 4; service++) {
      for (let desktop = 0; desktop < 4; desktop++) {
        const shared = service & desktop;
        const roleMask = ((shared & 1) ? approvalActions : 0) | ((shared & 2) ? receiverActions : 0);
        for (const old of [false, true]) {
          const reply = evidence(mask, service);
          reply.posting_readiness.source_check.overdue = old;
          const review = reviewPosting(reply, grants(desktop), now);
          expect(review?.rows).toHaveLength(7);
          const active = review?.rows.filter((row) => row.practice).map((row) => row.operation);
          const expected = mask & roleMask & (old ? ~needsCurrentSource : 127);
          expect(active).toEqual(actions.filter((_, i) => expected & (1 << i)));
        }
      }
    }
  }
});

it('keeps verification on the original connection and with the employee who has the right role', () => {
  for (let mask = 0; mask < 128; mask++) {
    const { delivery } = evidence(mask);
    for (let local = 0; local < 4; local++) {
      const access = grants(local);
      for (const [i, operation] of actions.entries()) {
        const check = postingCheck(operation, delivery, access);
        expect(check.allowed).toBe(i < 3 ? access.approve : access.receive);
        expect(check.available).toBe(!!(mask & (1 << i)));
        if (!check.allowed) expect(check.instruction).toContain(i < 3 ? 'approver' : 'receiver');
        else expect(check.instruction).toContain(check.available ? 'without sending' : 'original connection');
      }
    }
  }
});
