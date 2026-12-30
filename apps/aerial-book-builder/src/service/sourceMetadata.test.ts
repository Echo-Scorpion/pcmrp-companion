import { expect, it } from 'vitest';
import { validSourceCheck } from './sourceMetadata';

function success(checked: string | null) {
  return {
    outcome: 'unchanged' as const,
    checked_at: checked,
    last_success_at: checked,
    overdue: false,
  };
}

it.each(['2024-02-29T01:02:03Z', '2026-11-16T09:30:00.1Z', '2026-11-16T09:30:00.1234567Z'])(
  'accepts a service UTC check at %s',
  (checked) => {
    expect(validSourceCheck(success(checked))).toBe(true);
  },
);

it.each([
  null,
  '2026-11-16',
  '2026-11-16T09:30:00',
  '2026-11-16T09:30:00+00:00',
  '2026-11-16T09:30:00.12345678Z',
  '2026-11-16T24:00:00Z',
  '2026-02-29T09:30:00Z',
  '0000-01-01T00:00:00Z',
])('rejects a success outside the source check UTC contract (%s)', (checked) => {
  expect(validSourceCheck(success(checked))).toBe(false);
});

it('checks both timestamps without requiring a previous success for a failed check', () => {
  const failed = { ...success('2026-11-16T09:30:00Z'), outcome: 'failed' as const };
  expect(validSourceCheck({ ...failed, last_success_at: null })).toBe(true);
  expect(validSourceCheck({ ...failed, last_success_at: '2026-11-16' })).toBe(false);
  expect(validSourceCheck({ ...failed, checked_at: '2026-11-16' })).toBe(false);
});
