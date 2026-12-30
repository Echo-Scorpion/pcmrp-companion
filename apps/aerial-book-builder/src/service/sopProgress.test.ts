import { expect, it } from 'vitest';
import type { ProcedureStep } from './generated/types.gen';
import { changeRun, startRun } from './procedureRun';
import { progressOf } from './sopProgress';

const step = {
  title: 'Fit',
  instruction: 'Read gauge',
  expected: 'Green',
  check: { kind: 'pass' },
} satisfies ProcedureStep;
const steps: ProcedureStep[] = [
  { ...step, critical: true, require_photo: true },
  { ...step, check: { kind: 'confirm' } },
];
const run = startRun({
  procedureId: 'FIT',
  revision: '4',
  job: 'J01',
  operation: 'Check',
  serial: '4',
});
const photo = { mime: 'image/png' as const, data: 'example', alt: 'Red gauge' };

it('requires the result photo for a failed critical check, then permits a signed early stop', () => {
  const failed = { ...run, answers: { 0: 'fail' } };
  expect(progressOf(steps, failed)).toMatchObject({
    missing: [0, 1],
    failed: true,
    incomplete: true,
  });
  const withPhoto = { ...failed, proof: { 0: photo } };
  expect(progressOf(steps, withPhoto)).toMatchObject({
    missing: [1],
    stopped: true,
    incomplete: false,
  });
  expect(progressOf(steps, { ...withPhoto, comments: { 1: 'Unfinished' } }).incomplete).toBe(true);
  expect(progressOf(steps, { ...withPhoto, answers: { 0: 'pass' } })).toMatchObject({
    missing: [1],
    stopped: false,
    incomplete: true,
  });
});
it('keeps the timer, comments and proof with the identified work', () => {
  const timed = { ...run, comments: { 0: 'Stop' }, proof: { 0: photo }, startId: 'T002' };
  for (const patch of [{ quantity: '3' }, { operatorName: 'Robin' }, { serial: '7' }]) {
    const next = changeRun(timed, patch);
    expect(next.proof).toEqual({});
    expect(next.comments).toEqual({});
    expect(next.startId).toBeUndefined();
  }
});
