import { isDesktopVersion } from '../lib/desktopVersion';
import { record } from '../lib/remoteProtocol';

type LocalStatus = {
  channel: 'candidate' | 'stable';
} & (
  | { state: 'unchecked'; checkedUtc: null; targetVersion: null }
  | { state: 'waiting'; checkedUtc: string; targetVersion: string }
  | {
      state: 'current' | 'installed' | 'unpublished' | 'ahead' | 'failed';
      checkedUtc: string;
      targetVersion: null;
    }
);

function validTime(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{7}Z$/.test(value))
    return false;
  const iso = value.slice(0, 23) + 'Z';
  const time = new Date(iso);
  return Number.isFinite(time.getTime()) && time.toISOString() === iso;
}

/** Display only. Never treat a local status file as an instruction to install. */
export function readDesktopUpdate(value: unknown): LocalStatus | null {
  if (
    !record(value) ||
    Object.keys(value).sort().join() !== 'channel,checkedUtc,state,targetVersion'
  )
    return null;
  const { channel, state, checkedUtc, targetVersion } = value;
  if (channel !== 'candidate' && channel !== 'stable') return null;
  if (state === 'unchecked' && checkedUtc === null && targetVersion === null)
    return { channel, state, checkedUtc, targetVersion };
  if (!validTime(checkedUtc)) return null;
  if (state === 'waiting' && isDesktopVersion(targetVersion))
    return { channel, state, checkedUtc, targetVersion };
  if (
    targetVersion === null &&
    (state === 'current' ||
      state === 'installed' ||
      state === 'ahead' ||
      state === 'failed' ||
      state === 'unpublished')
  )
    return { channel, state, checkedUtc, targetVersion };
  return null;
}
