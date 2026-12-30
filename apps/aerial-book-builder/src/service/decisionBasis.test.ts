import { expect, it } from 'vitest';
import { catalogBasis, drawingBasis, drawingCheck, supplierCapture } from './decisionBasis';

const captured = '2026-12-16T09:15:00Z';
const recent = '2026-12-17T12:00:00Z';
const term = {
  partno: 'BRACKET',
  captured_at: captured,
  stale: false,
  status: 'available' as const,
};

it('shows the oldest supplier catalog capture separately from missing and stale evidence', () => {
  const checked = supplierCapture('BRACKET', term);
  const other = supplierCapture('PLATE', { ...term, partno: 'PLATE', captured_at: recent });
  expect(catalogBasis([other, checked])).toMatchObject({ oldest: captured, current: 2, stale: 0 });
  const result = catalogBasis([
    checked,
    supplierCapture('BRACKET', { ...term, stale: true }),
    supplierCapture('PIN', null),
  ]);
  expect(result).toEqual({ current: 1, stale: 1, missing: 1, unlisted: 0, oldest: captured });
  expect(catalogBasis([supplierCapture('BRACKET', { ...term, status: 'no_match' })])).toMatchObject(
    { unlisted: 1, current: 0 },
  );
});

it('never certifies a mismatched part or a missing timestamp as checked', () => {
  expect(supplierCapture('WRONG', term)).toBeNull();
  expect(supplierCapture('BRACKET', { ...term, captured_at: 'invalid' })).toBeNull();
});

const reference = {
  resource_id: '00000000-0000-4000-8000-000000000003',
  generation_id: 'a'.repeat(64),
};
const status = { ...reference, configured: true, observed_at: recent };
it('keeps failed drawing checks failed after switching pages and treats an interrupted recheck as unavailable', () => {
  const matched = drawingCheck(
    { state: 'idle', published: null },
    {
      ...status,
      contract: 'companion-v1',
      context: { instance_id: reference.resource_id, actor_sid: 'S-1-5-21-1-2-3-1000' },
    },
  );
  expect(drawingBasis(reference, matched.published)).toBe('matched');
  const reading = drawingCheck(matched, 'reading');
  const failed = drawingCheck(reading, 'failed');
  expect(drawingCheck(failed, 'leave')).toEqual({ state: 'failed', published: matched.published });
  expect(drawingCheck(reading, 'leave')).toEqual(failed);
  expect(drawingCheck(failed, 'denied').published).toBeNull();
  expect(drawingCheck(failed, matched.published!)).toEqual(matched);
});

it('compares the reviewed Book to both identities of the published drawing set', () => {
  expect(drawingBasis(reference, status)).toBe('matched');
  expect(drawingBasis(reference, { ...status, generation_id: 'b'.repeat(64) })).toBe('changed');
  expect(
    drawingBasis(reference, { ...status, resource_id: '00000000-0000-4000-8000-000000000001' }),
  ).toBe('changed');
  expect(drawingBasis(reference, null)).toBe('unknown');
  expect(drawingBasis(undefined, status)).toBe('unknown');
  expect(drawingBasis(null, status)).toBe('absent');
  expect(drawingBasis(reference, { ...status, observed_at: null })).toBe('unknown');
});
