import { describe, expect, it } from 'vitest';
import { parseJobTimestamp } from './jobTime';

describe('job timestamps', () => {
  it('interprets SQLite CURRENT_TIMESTAMP as UTC before displaying local time', () => {
    const job = parseJobTimestamp('2026-09-08 20:23:15');
    expect(job.toISOString()).toBe('2026-09-08T20:23:15.000Z');
    expect(job.toLocaleTimeString('en-US', { timeZone: 'America/Chicago' })).toBe('3:23:15 PM');
  });

  it('preserves explicit PostgreSQL and ISO offsets', () => {
    expect(parseJobTimestamp('2026-09-08T15:23:15-05:00').toISOString()).toBe(
      '2026-09-08T20:23:15.000Z',
    );
    expect(parseJobTimestamp('2026-09-08T20:23:15Z').toISOString()).toBe(
      '2026-09-08T20:23:15.000Z',
    );
  });

  it('preserves fractional seconds and rejects invalid values', () => {
    expect(parseJobTimestamp('2026-09-08 20:23:15.123').toISOString()).toBe(
      '2026-09-08T20:23:15.123Z',
    );
    expect(Number.isNaN(parseJobTimestamp('not a timestamp').getTime())).toBe(true);
  });
});
