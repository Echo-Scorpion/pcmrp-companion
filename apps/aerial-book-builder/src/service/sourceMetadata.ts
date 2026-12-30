import type { Freshness, SourceCheck } from './generated/types.gen';

// Snapshot captures can be local. Scheduler observations use source_check.py's UTC format.
const timestamp = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.\d{1,7})?(Z|[+-]\d\d:\d\d)?$/;

function validTime(value: unknown, kind: 'capture' | 'check') {
  if (typeof value !== 'string' || value.startsWith('0000-')) return false;
  const match = timestamp.exec(value);
  if (!match || (kind === 'check' && match[2] !== 'Z')) return false;
  // Date.parse also accepts dates like February 30 and normalizes them into the next month.
  const calendar = new Date(match[1] + 'Z');
  return (
    Number.isFinite(calendar.getTime()) &&
    calendar.toISOString().startsWith(match[1]) &&
    Number.isFinite(Date.parse(value))
  );
}

export function validFreshness(freshness: Freshness) {
  return (
    typeof freshness?.offline === 'boolean' &&
    typeof freshness.is_stale === 'boolean' &&
    (freshness.last_load === null || validTime(freshness.last_load, 'capture'))
  );
}

export function validSourceCheck(check: SourceCheck) {
  const success = check.outcome === 'published' || check.outcome === 'unchanged';
  return (
    ['published', 'unchanged', 'failed', 'unverified'].includes(check.outcome) &&
    (!success || (!!check.checked_at && check.checked_at === check.last_success_at)) &&
    typeof check.overdue === 'boolean' &&
    [check.checked_at, check.last_success_at].every(
      (value) => value === null || validTime(value, 'check'),
    )
  );
}
