import { expect, it } from 'vitest';
import type { DeliverySupport, PurchasePostingReadiness } from './generated/types.gen';
import { reviewPosting } from './purchaseReadiness';

const at = '2026-12-15T16:30:00.123456Z';
const now = Date.parse(at);
const grants = { approve: true, receive: true };
const enabled: DeliverySupport = {
  available: true,
  operations: ['issue_po', 'amend_po', 'cancel_po', 'receive_po', 'accept_receipt'],
};
const disabled: DeliverySupport = { available: false, operations: [] };
const source = {
  outcome: 'unchanged' as const,
  checked_at: at,
  last_success_at: at,
  overdue: false,
};
const practice: PurchasePostingReadiness = {
  destination: 'practice',
  ...grants,
  checked_at: at,
  source_check: source,
};

function review(
  check: Partial<PurchasePostingReadiness> = {},
  access = grants,
  delivery = enabled,
  time = now,
) {
  return reviewPosting({ delivery, posting_readiness: { ...practice, ...check } }, access, time);
}

it('does not infer a destination from an older list, a role or delivery support alone', () => {
  expect(reviewPosting({ delivery: enabled }, grants, now)).toBeNull();
  expect(reviewPosting({ delivery: disabled, posting_readiness: null }, grants, now)).toBeNull();
  expect(review({ destination: 'unverified' })).toBeNull();
  expect(review({}, grants, disabled)).toBeNull();
  expect(review({ destination: 'approval_only' })).toBeNull();
  const approval = review({ destination: 'approval_only' }, grants, disabled);
  expect(approval?.destination).toBe('approval_only');
  expect(approval?.rows).toHaveLength(7);
  expect(approval?.rows.some((row) => row.practice)).toBe(false);
});

it('rejects malformed or conflicting service evidence without trusting truthy values', () => {
  for (const bad of [
    { destination: 'production' },
    { approve: 'false' },
    { receive: undefined },
    { checked_at: '2026-02-30T10:00:00Z' },
    { checked_at: '2026-12-15T16:30:00' },
    { source_check: null },
    { source_check: { ...source, outcome: 'ready' } },
    { source_check: { ...source, overdue: 0 } },
    { source_check: { ...source, last_success_at: null } },
    { source_check: { ...source, checked_at: '2026-12-15T16:28:00Z' } },
    { source_check: { ...source, outcome: 'unverified' } },
  ]) {
    expect(review(bad as Partial<PurchasePostingReadiness>)).toBeNull();
  }
  for (const bad of [
    { available: false, operations: ['issue_po'] },
    { available: true, operations: [] },
    { available: true, operations: ['issue_po', 'issue_po'] },
    { available: true, operations: ['unknown'] },
    { available: true, operations: 'issue_po' },
    { available: 'true', operations: ['issue_po'] },
    {},
  ]) {
    expect(review({}, grants, bad as DeliverySupport)).toBeNull();
  }
});

it('requires the matching service and desktop grant plus a specific practice admission', () => {
  const receivers = ['receive_po', 'accept_receipt'];
  const approvers = ['issue_po', 'amend_po', 'cancel_po'];
  const actions = (service = grants, local = grants) =>
    review(service, local)
      ?.rows.filter((row) => row.practice)
      .map((row) => row.operation);
  expect(actions()).toEqual([...approvers, ...receivers]);
  for (const access of [
    { ...grants, approve: false },
    { ...grants, receive: false },
  ]) {
    expect(actions(access)).toEqual(access.approve ? approvers : receivers);
    expect(actions(grants, access)).toEqual(actions(access));
  }
  const onlyReturn = review({}, grants, { available: true, operations: ['reject_receipt'] });
  expect(onlyReturn?.rows.find((row) => row.practice)?.operation).toBe('reject_receipt');
  expect(onlyReturn?.rows.find((row) => row.operation === 'correct_receipt')?.admitted).toBe(false);
});

it('limits the source check to new issue and amendment, even after a failed refresh', () => {
  const old = '2026-12-15T15:29:00Z';
  for (const check of [
    { ...source, overdue: true },
    { ...source, checked_at: old, last_success_at: old },
    { ...source, outcome: 'failed', last_success_at: null },
    { ...source, outcome: 'unverified', checked_at: null, last_success_at: null },
  ] as const) {
    const rows = review({ source_check: check })?.rows;
    expect(rows?.filter((row) => row.practice).map((row) => row.operation)).toEqual([
      'cancel_po',
      'receive_po',
      'accept_receipt',
    ]);
  }
  const fresh = review({ source_check: { ...source, outcome: 'published' } });
  expect(fresh?.rows[0].practice).toBe(true);
});

it('tolerates a small clock skew without renewing an old observation', () => {
  expect(review({}, grants, enabled, now - 1)?.remainingMs).toBe(60_000);
  expect(review({}, grants, enabled, now - 5_001)).toBeNull();
  expect(review({}, grants, enabled, now + 59_000)?.expiresAt).toBe(now + 60_000);
  expect(review({}, grants, enabled, now + 60_000)).toBeNull();
  expect(review({}, grants, enabled, NaN)).toBeNull();
});

it('counts time in transit against the minute and the current source even if the clock stalls', () => {
  const data = { delivery: enabled, posting_readiness: practice };
  expect(reviewPosting(data, grants, now, 59_981)?.remainingMs).toBe(19);
  expect(reviewPosting(data, grants, now, 60_000)).toBeNull();
  expect(reviewPosting(data, grants, now, -1)).toBeNull();
  expect(reviewPosting(data, grants, now, NaN)).toBeNull();
  const near = '2026-12-15T15:30:10.123Z';
  const source_check = { ...source, checked_at: near, last_success_at: near };
  const aged = { ...data, posting_readiness: { ...practice, source_check } };
  expect(reviewPosting(aged, grants, now, 10_001)?.source).toBe('overdue');
});

it('ages out source-dependent rows while the connection check is still current', () => {
  const earlier = '2026-12-15T15:30:10.1234567Z';
  const check = { source_check: { ...source, checked_at: earlier, last_success_at: earlier } };
  expect(review(check)?.nextChange).toBe(now + 10_001);
  const after = review(check, grants, enabled, now + 10_001);
  expect(after?.source).toBe('overdue');
  expect(after?.rows.filter((row) => row.needsSource).map((row) => row.operation)).toEqual([
    'issue_po',
    'amend_po',
  ]);
  expect(after?.rows.find((row) => row.operation === 'cancel_po')?.practice).toBe(true);
});
