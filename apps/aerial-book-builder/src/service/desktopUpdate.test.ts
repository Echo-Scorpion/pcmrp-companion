import { expect, it } from 'vitest';
import { readDesktopUpdate } from './desktopUpdate';

const current = {
  channel: 'stable',
  state: 'current',
  checkedUtc: '2026-12-14T02:00:00.9013456Z',
  targetVersion: null,
};

it.each(['current', 'installed', 'failed', 'ahead', 'unpublished'])(
  'reads a local %s result and preserves its timestamp',
  (state) => {
    const value = { ...current, state };
    expect(readDesktopUpdate(value)).toEqual(value);
  },
);

it('distinguishes a downloaded trial from a channel with no recorded check', () => {
  const download = { ...current, channel: 'candidate', state: 'waiting', targetVersion: '3.0.4' };
  expect(readDesktopUpdate(download)).toEqual(download);
  const fresh = { ...current, state: 'unchecked', checkedUtc: null };
  expect(readDesktopUpdate(fresh)).toEqual(fresh);
});

it.each([
  null,
  {},
  { ...current, state: 'Update check failed. Private information' },
  { ...current, state: 'waiting' },
  { ...current, checkedUtc: null },
  { ...current, checkedUtc: 'not a date' },
  { ...current, checkedUtc: '2026-02-31T02:00:00.0000000Z' },
  { ...current, state: 'unchecked' },
  { ...current, channel: 'unknown' },
  { ...current, installationId: 'should not cross into the UI' },
  { ...current, targetVersion: '2.3.4' },
  { ...current, state: 'waiting', targetVersion: 'not a version' },
])('rejects malformed, inconsistent or private updater fields %j', (value) => {
  expect(readDesktopUpdate(value)).toBeNull();
});
