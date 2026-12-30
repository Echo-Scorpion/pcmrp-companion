import { expect, test } from 'vitest';
import { operationKey, operationLabel } from './bomOperationIdentity';

test('same-name steps are separate on screen and on the printed traveler', () => {
  const step = {
    name: 'Inspection',
    work_center: 'Bench A',
    routing_fingerprint: 'd'.repeat(64),
    routing_revision: 'SHOP-B',
    operation_id: 2,
    job_id: 'WO-0123456789ABCDEF',
    build_on: '2026-12-24',
  };
  const named = { operation: step.name };
  const first = { ...named, routing: step };
  const second = { ...named, routing: { ...step, operation_id: 3, work_center: 'Bench B' } };
  const sameStation = { ...named, routing: { ...step, operation_id: 4 } };
  const otherJob = { ...named, routing: { ...step, job_id: 'WO-FEDCBA9876543210' } };
  const rows = [first, second, sameStation, otherJob, named];
  expect(new Set(rows.map(operationKey)).size).toBe(5);
  expect(new Set(rows.map(operationLabel)).size).toBe(5);
  expect(operationLabel(second)).toBe(
    'Inspection · #3 · Bench B · WO-0123456789ABCDEF · Route SHOP-B · 2026-12-24',
  );
  expect(operationKey({ operation: ' INSPECTION ' })).toBe(operationKey(named));
  expect(operationKey({ operation: operationKey(first) })).not.toBe(operationKey(first));
});
