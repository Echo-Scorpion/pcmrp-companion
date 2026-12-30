import { describe, expect, it } from 'vitest';
import type { RecordAssessment, SkillsWitnessView } from '../generated/types.gen';
import { prepareOffer, readStatus, signedLink, signRecord } from './witness';

const context = {
  actor_sid: 'S-1-5-21-1-2-3-1001',
  instance_id: '11111111-1111-4111-8111-111111111111',
};
const record: RecordAssessment = {
  expected_context: context,
  employee_id: 'E-18',
  skill_id: 'GAUGE',
  expected_version: '1',
  assessment: { kind: 'observed', assessed_on: '2026-12-20', evidence: 'Test', level: 3 },
};
const pair_id = 'C' + 'A'.repeat(24);
const offer: SkillsWitnessView = {
  contract: 'companion-v1',
  context,
  state: 'offer',
  ticket_sha256: 'a'.repeat(64),
  pair_id,
  qr: Array(25).fill('0'.repeat(25)),
};
const link = () => prepareOffer(offer, record, 1000);
const ready: SkillsWitnessView = {
  contract: 'companion-v1',
  context,
  state: 'ready',
  pair_id,
  remaining_seconds: 200,
  operator: 'Val',
  trainer: 'Corey',
};

describe('A phone belongs to one reviewed assessment', () => {
  it('preserves the shortest deadline and never accepts stale or substituted names for any grade', () => {
    for (let level = 0; level <= 4; level++) {
      const draft = { ...record, assessment: { ...record.assessment, level } };
      const link = prepareOffer(offer, draft, 1000);
      for (const seconds of [1, 5, 60, 420, 899, 900]) {
        const signed = readStatus(link, { ...ready, remaining_seconds: seconds }, 1000);
        const refreshed = readStatus(signed, { ...ready, remaining_seconds: 900 }, 1010);
        expect(signedLink(refreshed, draft, 1000 + seconds * 1000 - 1)).toBe(pair_id);
        expect(signedLink(refreshed, draft, 1000 + seconds * 1000)).toBeUndefined();
        for (let next = 0; next <= 4; next++)
          expect(
            !!signedLink(
              refreshed,
              { ...draft, assessment: { ...draft.assessment, level: next } },
              1100,
            ),
          ).toBe(next === level);
        expect(() => readStatus(signed, { ...ready, trainer: 'Changed' }, 1050)).toThrow();
        expect(() => readStatus(signed, { ...ready, operator: 'Changed' }, 1050)).toThrow();
      }
    }
  });
  it('checks both context identifiers on every offer and refresh', () => {
    for (const other of [
      { ...context, actor_sid: context.actor_sid + '9' },
      { ...context, instance_id: context.instance_id.replace(/1$/, '2') },
    ]) {
      expect(() => prepareOffer({ ...offer, context: other }, record, 1000)).toThrow();
      expect(() => readStatus(link(), { ...ready, context: other }, 2000)).toThrow();
    }
  });
  it('requires an intact, unexpired QR and the offered pair', () => {
    for (const bad of [
      { state: 'waiting' as const },
      { ticket_sha256: 'b'.repeat(64) },
      { qr: ['0'] },
      { qr: Array(25).fill('1'.repeat(24) + 'x') },
      { trainer: 'Wrong' },
    ])
      expect(() => prepareOffer({ ...offer, ...bad }, record, 1000)).toThrow();
    for (const bad of [
      { pair_id: 'C' + 'B'.repeat(24) },
      { operator: '' },
      { state: 'waiting' as const },
      { remaining_seconds: 0 },
      { remaining_seconds: 901 },
      { remaining_seconds: 1.2 },
      { qr: offer.qr },
    ]) {
      expect(() => readStatus(link(), { ...ready, ...bad }, 2000)).toThrow();
    }
  });
  it('never submits or restores a pending, changed, missing or expired signature', () => {
    const posted = link();
    expect(signedLink(posted, record, 2000)).toBeUndefined();
    const signed = readStatus(posted, ready, 2000);
    expect(signedLink(signed, record, 2001)).toBe(pair_id);
    expect(signed.qr).toBeUndefined();
    expect(signedLink(signed, record, 202000)).toBeUndefined();
    for (const changed of [
      { employee_id: 'E-19' },
      { skill_id: 'OTHER' },
      { assessment: { ...record.assessment, level: 4 } },
      { expected_version: '2' },
      { assessment: { ...record.assessment, evidence: 'Changed' } },
      { expected_context: { ...context, actor_sid: 'S-1-5-21-1-2-3-1009' } },
    ]) {
      expect(signedLink(signed, { ...record, ...changed }, 2001)).toBeUndefined();
    }
    expect(signedLink(undefined, record, 1000)).toBeUndefined();
  });
  it('sends one mark source, excludes the nested context on the final desktop request and preserves a session', () => {
    const group = {
      ...record,
      employee_version: '2',
      session_id: 'S' + 'B'.repeat(24),
      group: { group_id: 'TEST', version: '1' },
      observed: true as const,
    };
    const pair = { trainer: { name: 'Corey' }, operator: { name: 'Val' } };
    const final = signRecord(group, pair, pair_id);
    expect(final.session_id).toBe(group.session_id);
    expect(final).not.toHaveProperty('expected_context');
    expect(final).toMatchObject({ witness_pair_id: pair_id });
    expect(final.assessment).not.toHaveProperty('signatures');
    expect(signRecord(record, pair).assessment.signatures).toEqual(pair);
    expect(signRecord(record, undefined)).not.toHaveProperty('witness_pair_id');
  });
});
