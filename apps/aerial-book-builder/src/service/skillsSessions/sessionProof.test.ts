import { expect, it } from 'vitest';
import type { SkillsObservedResult, TrainingEvent } from '../generated/types.gen';
import { sessionProof } from './sessionProof';

const row: SkillsObservedResult = {
  employee_id: 'A',
  employee: 'Marley',
  skill_id: 'LIFT',
  version: '2',
  recorded_at: '2026-12-20T18:30:00Z',
  recorded_by: 'SUP',
  recorded_by_name: 'Jamie',
  trainer: 'Jamie',
  evidence: 'Checked the empty pallet.',
  level: 2,
  has_photo: true,
  expires_on: null,
};
const proof: TrainingEvent = {
  version: '2',
  recorded_by: row.recorded_by,
  recorded_at: row.recorded_at,
  target: {
    employee_id: 'A',
    employee: row.employee,
    skill_id: 'LIFT',
    skill: 'Lift',
    station: 'Line',
    shift: 'Day',
    level: 2,
  },
  has_signatures: true,
  assessment: {
    kind: 'observed',
    assessed_on: '2026-12-20',
    trainer: 'Jamie',
    evidence: row.evidence,
    level: 2,
    original: { mime: 'image/png', alt: 'Pallet', data: 'AA==' },
    signatures: { trainer: { name: 'Jamie' }, operator: { name: 'Marley' } },
  },
};

it('matches only one authorized observation for that exact employee, activity and version', () => {
  expect(sessionProof(row, 'LIFT', [proof], null)).toBe(proof.assessment);
  expect(sessionProof(row, 'LIFT', [proof], 20)).toBeNull();
  expect(sessionProof(row, 'LIFT', [], null)).toBeNull();
  expect(sessionProof(row, 'LIFT', [proof, proof], null)).toBeNull();
  for (const wrong of [
    { employee_id: 'B' },
    { recorded_by: 'someone' },
    { skill_id: 'CRANE' },
    { version: '3' },
    { trainer: 'other' },
    { level: 1 },
    { evidence: 'different' },
  ]) {
    expect(sessionProof({ ...row, ...wrong }, 'LIFT', [proof], null)).toBeNull();
  }
  expect(sessionProof(row, 'DRILL', [proof], null)).toBeNull();
});

it('keeps hidden photos and signatures unavailable and handles observations with no optional evidence', () => {
  const without = {
    ...proof,
    assessment: { ...proof.assessment!, original: null, signatures: null },
  };
  expect(sessionProof(row, 'LIFT', [without], null)).toBeNull();
  const noPhoto = { ...row, has_photo: false };
  expect(sessionProof(noPhoto, 'LIFT', [without], null)).toBeNull();
  expect(sessionProof(noPhoto, 'LIFT', [{ ...without, has_signatures: false }], null)).toBe(
    without.assessment,
  );
});
