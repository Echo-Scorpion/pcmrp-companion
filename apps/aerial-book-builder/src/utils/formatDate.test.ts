import { describe, expect, it } from 'vitest';
import { formatDate } from './formatDate';

describe('formatDate', () => {
  it('returns placeholder for empty values', () => {
    expect(formatDate(null)).toBe('--');
    expect(formatDate(undefined)).toBe('--');
    expect(formatDate('')).toBe('--');
  });

  it('formats an ISO date for US locale output', () => {
    expect(formatDate('2026-02-15T12:00:00.000Z')).toBe('Feb 15, 2026');
  });

  it('keeps date-only ship dates on the same calendar day', () => {
    expect(formatDate('2026-03-06')).toBe('Mar 6, 2026');
  });
});
