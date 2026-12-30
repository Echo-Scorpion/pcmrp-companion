import { it, expect } from 'vitest';
import { generatedIndividual, context } from './individualTestFixtures';
import { packetFixture } from './workOrderPacketTestFixtures';
import { packetReference, parsePacketReference, readPacketInspection } from './workOrderPacket';

const now = Date.parse('2026-12-24T12:00:00Z');
const job = generatedIndividual();
job.pdf!.packets[0].qty = 8;
const lookup = { job_id: job.job_id, packet_number: 1 };
const sample = () => packetFixture(job, 1, now);
const read = (packet_status: unknown) =>
  readPacketInspection({ ...job, packet_status }, context, lookup, now);

it('resolves only a complete printed reference to a generated document and a one-based packet', () => {
  const code = 'WO-33333333-33333333-33333333-33333333-001';
  expect(packetReference(job.job_id, 1)).toBe(code);
  expect(parsePacketReference(code.toLowerCase())).toEqual(lookup);
  expect(parsePacketReference(' WO ' + job.job_id + ' 001 ')).toEqual(lookup);
  for (const invalid of [
    'WO-33333333-001',
    code + '3',
    code.replace('001', '000'),
    code.replace('001', '501'),
    code.replaceAll('3', '0'),
    code + '?',
    job.job_id,
  ]) {
    expect(parsePacketReference(invalid)).toBeNull();
  }
});

it('reads the route, job actuals and traced material even when the paper quantity differs', () => {
  const packet = read(sample());
  expect(packet.packet.quantity).toBe(8);
  expect(packet.components[0].packet_required).toBe('16');
  expect(packet.release?.target).toBe('8');
  expect(packet.progress?.remaining_good).toBe('3');
  expect(packet.materials?.lines[0].outstanding).toBe('5');
});

it('treats an unconnected provider and an explicit preparation only as different outcomes', () => {
  const empty = {
    ...sample(),
    state: 'preparation_only',
    release: null,
    progress: null,
    materials: null,
  };
  expect(read(empty).state).toBe('preparation_only');
  expect(read({ ...empty, state: 'unconnected', observed_at: null, valid_until: null }).state).toBe(
    'unconnected',
  );
  expect(() => read({ ...empty, progress: sample().progress })).toThrow();
  expect(() => read({ ...empty, state: 'verified' })).toThrow();
});

it('preserves release review states and separates posted scrap from returns', () => {
  const status = sample();
  const release = status.release!;
  for (const state of ['awaiting_approval', 'correction_review', 'approved', 'paused', 'blocked']) {
    expect(read({ ...status, release: { ...release, state }, progress: null }).release?.state).toBe(
      state,
    );
  }
  expect(() => read({ ...status, release: { ...release, state: 'correction_review' } })).toThrow();
  const line = status.materials!.lines[0];
  line.movements.push({
    ...line.movements[1],
    movement_id: 'SCRAP-7',
    kind: 'scrap',
    quantity: '2',
  });
  line.scrapped = '2';
  line.outstanding = '7';
  expect(read(status).materials?.lines[0].returned).toBe('1');
  line.scrapped = '1';
  expect(() => read(status)).toThrow();
  line.scrapped = '6';
  line.movements[2].quantity = '6';
  line.outstanding = '11';
  expect(() => read(status)).toThrow();
});

it('rejects mismatched original, release, operation, target math, expiration and private fields', () => {
  const packet = sample();
  for (const change of [
    { reference: 'OTHER' },
    { valid_until: new Date(now).toISOString() },
    { observed_at: new Date(now + 1000).toISOString() },
    { packet: { ...packet.packet, artifact_sha256: '0'.repeat(64) } },
    { packet: { ...packet.packet, instance_id: 'OTHER' } },
    { packet: { ...packet.packet, quantity: 3 } },
    { packet: { ...packet.packet, revision: '' } },
    { release: { ...packet.release, revision: 'R2' } },
    { release: { ...packet.release, operations: [] } },
    { progress: { ...packet.progress, operation_id: 'OTHER' } },
    { progress: { ...packet.progress, remaining_good: '2' } },
    { progress: { ...packet.progress, employee_name: 'Private' } },
    { progress: { ...packet.progress, good: '-1' } },
  ])
    expect(() => read({ ...packet, ...change })).toThrow();
  expect(() =>
    readPacketInspection(
      { ...job, packet_status: packet },
      context,
      { ...lookup, packet_number: 2 },
      now,
    ),
  ).toThrow();
});

it('requires a reopened packet to match the selected original even if both incoming receipts agree', () => {
  const selected = structuredClone(job);
  selected.pdf!.packets[0].artifact.sha256 = '0'.repeat(64);
  expect(() =>
    readPacketInspection({ ...job, packet_status: sample() }, context, lookup, now, selected),
  ).toThrow();
  expect(
    readPacketInspection({ ...job, packet_status: sample() }, context, lookup, now, job),
  ).toEqual(sample());
});

it('rejects balances without the original linked movement evidence or matching totals', () => {
  const status = sample();
  const materials = status.materials!;
  const line = materials.lines[0];
  const [issue, back] = line.movements;
  for (const change of [
    { uom: 'BOX' },
    { uom: '' },
    { outstanding: '4' },
    { issued: '1' },
    { returned: '0' },
    { component_number: 2 },
    { movements: [issue, issue] },
    { movements: [issue, { ...back, original_issue_id: 'OTHER' }] },
    { movements: [{ ...issue, kind: 'transfer' }, back] },
    { movements: [issue, { ...back, quantity: '7' }] },
    { movements: [{ ...issue, staff: 'Private' }, back] },
    { movements: [issue, { ...back, posted_at: new Date(now).toISOString() }] },
  ])
    expect(() =>
      read({ ...status, materials: { ...materials, lines: [{ ...line, ...change }] } }),
    ).toThrow();
});
