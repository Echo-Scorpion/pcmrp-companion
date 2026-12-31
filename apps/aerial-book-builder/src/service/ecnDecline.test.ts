import { describe, expect, it } from 'vitest';
import { confirmDecline, type DeclineTarget } from './ecnDecline';
import { confirmedPartRevision } from './partReviewState';
import type { BomCommandReceipt } from './generated/types.gen';

const id = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';
const hash = 'c'.repeat(64);
const targets: DeclineTarget[] = [
  { action: 'decline_part', part_number: 'MOUNT', proposal_id: id, expected_revision: 3 },
  {
    action: 'decline_bom',
    parent_part_number: 'MOUNT',
    source_revision: 'B',
    submission_id: id,
    source_fingerprint: hash,
    expected_revision: 3,
  },
  {
    action: 'decline_copy',
    proposal_id: id,
    expected_revision: 3,
    submission_id: other,
    content_hash: hash,
  },
];
describe('Decline confirmation', () => {
  for (const target of targets) {
    it('checks the exact decision and no delivery for ' + target.action, () => {
      const saved: BomCommandReceipt = {
        action: target.action,
        status: 'declined',
        parents: ['MOUNT'],
        revision: 3,
        proposal_id: id,
      };
      if (target.action === 'decline_copy') saved.parents.push('SUB');
      expect(() => confirmDecline(target, 'MOUNT', saved)).not.toThrow();
      const problems: Partial<BomCommandReceipt>[] = [
        { parents: ['OTHER'] },
        { proposal_id: other },
        { revision: 4 },
        { action: 'approve' },
        { status: 'submitted' },
        { operation_id: other },
        { queued_boms: ['MOUNT'] },
      ];
      if (target.action !== 'decline_copy') problems.push({ parents: ['MOUNT', 'OTHER'] });
      for (const change of problems)
        expect(() => confirmDecline(target, 'MOUNT', { ...saved, ...change })).toThrow(/refresh/i);
    });
  }
  it('allows a fresh part save to skip closed revisions with explicit confirmation', () => {
    const saved: BomCommandReceipt = {
      action: 'save_part',
      status: 'preliminary',
      parents: ['MOUNT'],
      revision: 6,
      declined_through: 5,
      proposal_id: other,
    };
    const expected = { action: 'save_part', revision: 2, id } as const;
    expect(confirmedPartRevision(saved, 'MOUNT', expected)).toEqual({ revision: 6, id: other });
    for (const through of [undefined, 1, 3, 6, 1.5])
      expect(() =>
        confirmedPartRevision({ ...saved, declined_through: through }, 'MOUNT', expected),
      ).toThrow();
    expect(() =>
      confirmedPartRevision({ ...saved, revision: 2, declined_through: 1 }, 'MOUNT', expected),
    ).toThrow();
  });
});
