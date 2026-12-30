import { describe, expect, it } from 'vitest';
import type { SopReadPolicy, SopAccessPreview } from '../generated/types.gen';
import { policyKey, reviewReady } from '../procedureAccess/rules';
import { siteError, siteRoot, destinationFolder, copyLocations } from './site';

const north = { name: 'North', members: ['N'], supervisors: ['S'], tags: ['Inspection'] };
const south = { name: 'South' };
const staff = {
  people: [{ sid: 'N', name: 'Jess' }],
  reviewers: [
    { sid: 'S', name: 'Lee' },
    { sid: 'A', name: 'Pat' },
  ],
  site_admins: ['A'],
};
const before: SopReadPolicy = {
  sites: [north, south],
  groups: [{ name: 'Inspection', tags: ['Inspection'] }],
};
const check = (policy: SopReadPolicy) => siteError(policy, staff);

describe('Governed procedure locations', () => {
  it('keeps every reader limit when editing locations and refuses an empty or stale selection', () => {
    const limit = { sid: 'N', tags: ['Inspection'] };
    const policy = (reader_tags: (typeof limit)[]) => ({
      ...before,
      sites: [{ ...north, reader_tags }, south],
    });
    expect(check(policy([limit]))).toBeFalsy();
    expect(check(policy([]))).toBeFalsy();
    for (const limits of [
      [limit, limit],
      [{ ...limit, sid: 'S' }],
      [{ ...limit, tags: ['Packing'] }],
      [{ ...limit, tags: ['Inspection', 'Inspection'] }],
      [{ ...limit, tags: [] }],
    ])
      expect(check(policy(limits))).toBeTruthy();
    expect(policyKey(policy([limit]))).not.toEqual(policyKey(policy([])));
  });
  it('compares the first full folder, including spacing and mixed case', () => {
    expect(siteRoot(' North  / Brake / Mill ')).toBe('north');
    expect(siteRoot('North 2 / Brake')).not.toBe('north');
    expect(destinationFolder('South', '  Detail / Pumps ')).toBe('South / Detail / Pumps');
    expect(destinationFolder('South', '../North')).toBe('');
    expect(destinationFolder('South', 'Shop / ')).toBe('');
    expect(copyLocations('North / Mill', ['NORTH', 'South'])).toEqual(['South']);
    expect(copyLocations('Central', ['North', 'South'])).toEqual([]);
  });
  it('checks duplicate locations, unavailable accounts and authority', () => {
    expect(check(before)).toBe('');
    expect(check({ sites: [north, { name: ' north ' }] })).toContain('different');
    expect(check({ sites: [{ ...north, members: ['gone'] }] })).toContain('reader');
    expect(check({ sites: [{ ...north, supervisors: ['A'] }] })).toContain('supervisor');
    expect(
      check({ ...before, groups: [{ name: 'G', members: ['N'], tags: ['Red'], site: 'South' }] }),
    ).toContain('G');
    expect(
      check({ ...before, routes: [{ name: 'Quality', tags: ['Red'], required: ['S'] }] }),
    ).toContain('Quality');
    expect(
      check({
        ...before,
        routes: [{ name: 'Quality', tags: ['Red'], site: 'North', required: ['S'] }],
      }),
    ).toBe('');
  });
  it('accounts for local rule and member changes and requires a deliberate acknowledgement', () => {
    expect(policyKey(before)).not.toBe(policyKey({ ...before, sites: [south] }));
    expect(policyKey(before)).not.toBe(
      policyKey({ ...before, groups: [{ ...before.groups![0], site: 'South' }] }),
    );
    const preview = { digest: 'a'.repeat(64), sites_changed: true } as SopAccessPreview;
    expect(reviewReady('2', '2', preview, 'North added')).toBe(false);
    expect(reviewReady('2', '2', preview, 'North added', false, false, true)).toBe(true);
    expect(reviewReady('2', '3', preview, 'North added', false, false, true)).toBe(false);
  });
});
