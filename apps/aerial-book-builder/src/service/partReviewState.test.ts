import { describe, expect, it } from 'vitest';
import type { AffectedQuantity, BomCommandReceipt, PartMasterFields } from './generated/types.gen';
import { onCurrentMaster } from './partMasterChanges';
import { confirmedPartRevision, quantityReview } from './partReviewState';

const prior = '11111111-1111-4111-8111-111111111111';
const next = '22222222-2222-4222-8222-222222222222';

describe('Engineering part decisions', () => {
  it('confirms only the next save and the exact submitted proposal', () => {
    const saved = { action: 'save_part', revision: 3, id: prior } as const;
    const submitted = { action: 'submit_part', revision: 4, id: next } as const;
    for (const expected of [saved, submitted]) {
      const receipt: BomCommandReceipt = {
        action: expected.action,
        revision: 4,
        proposal_id: next,
        parents: ['CAB'],
        status: expected === saved ? 'preliminary' : 'submitted',
      };
      expect(confirmedPartRevision(receipt, 'CAB', expected)).toEqual({ revision: 4, id: next });
      const changes: Partial<BomCommandReceipt>[] = [
        { parents: [] },
        { parents: ['CAB', 'CAB'] },
        { parents: ['OTHER'] },
        { status: 'approved' },
        { action: 'approve_part' },
        { revision: null },
        { revision: 3 },
        { revision: 5 },
        { proposal_id: null },
        { proposal_id: 'bad' },
        { proposal_id: prior },
      ];
      for (const change of changes) {
        expect(
          () => confirmedPartRevision({ ...receipt, ...change }, 'CAB', expected),
          JSON.stringify(change),
        ).toThrow();
      }
    }
  });

  it('requires every affected quantity once and a reason before submission', () => {
    const ids = ['a', 'b', 'c'];
    for (let gaps = 0; gaps < 8; gaps++) {
      const impacts: AffectedQuantity[] = ids.map((id, index) => ({
        id,
        kind: 'balance',
        label: 'Stores',
        quantity: '1',
        unit: 'EA',
        unresolved: gaps & (1 << index) ? 'Needs source' : '',
      }));
      for (const first of [...ids, 'other']) {
        for (const second of [...ids, 'other']) {
          for (const third of [...ids, 'other']) {
            for (const resolution of ['  ', 'Reviewed']) {
              const confirmed = [first, second, third];
              const result = quantityReview({ impacts }, { digest: 'abc', confirmed, resolution });
              const complete =
                [...confirmed].sort().join('') === 'abc' && gaps === 0 && resolution === 'Reviewed';
              expect(result.resolved, JSON.stringify({ confirmed, gaps, resolution })).toBe(
                complete,
              );
            }
          }
        }
      }
    }
  });

  it('carries forward only fields not superseded by a newer part master', () => {
    const original: Required<PartMasterFields> = {
      description: 'Seal',
      part_kind: 'P',
      unit: 'EA',
      location: 'B1',
      part_type: 'Stock',
    };
    const proposal: Required<PartMasterFields> = {
      description: 'Seal B',
      part_kind: 'A',
      unit: 'BOX',
      location: 'B2',
      part_type: 'Kit',
    };
    const master: Required<PartMasterFields> = {
      description: 'Seal C',
      part_kind: 'A',
      unit: 'PK',
      location: 'B3',
      part_type: 'Purchased',
    };
    const keys = Object.keys(original) as (keyof PartMasterFields)[];
    for (let code = 0; code < 4 ** keys.length; code++) {
      const current = { ...original };
      const proposed = { ...original };
      const expected = { ...original };
      for (const [index, key] of keys.entries()) {
        const state = (code >> (2 * index)) & 3;
        if (state & 1) {
          Object.assign(proposed, { [key]: proposal[key] });
          Object.assign(expected, { [key]: proposal[key] });
        }
        if (state & 2) {
          Object.assign(current, { [key]: master[key] });
          Object.assign(expected, { [key]: master[key] });
        }
      }
      expect(
        onCurrentMaster(Object.freeze(original), Object.freeze(proposed), Object.freeze(current)),
      ).toEqual(expected);
    }
    expect(
      onCurrentMaster({ description: 'Seal' }, proposal, { description: 'Seal', location: '' }),
    ).toEqual(proposal);
  });
});
