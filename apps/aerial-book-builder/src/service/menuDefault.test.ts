import { describe, expect, it } from 'vitest';
import { personalMenu } from './menuDefault';

const context = {
  instance_id: '00000000-0000-4000-8000-000000000001',
  actor_sid: 'S-1-5-21-1-2-3-4',
};
const profile = context.instance_id + '/' + context.actor_sid;
const saved = { default_menu: 'top' as const, menu_revision: '1' };
const access = { context, personal_settings: saved };

describe('new computer menu defaults', () => {
  it('uses only the matching Companion employee and service, excluding practice and preview', () => {
    expect(personalMenu(profile, 'service', access)).toEqual(saved);
    expect(personalMenu(undefined, 'service', access)).toBeUndefined();
    expect(personalMenu(profile + '2', 'service', access)).toBeUndefined();
    expect(personalMenu('other/' + context.actor_sid, 'service', access)).toBeUndefined();
    expect(personalMenu(profile, 'practice', access)).toBeUndefined();
    expect(personalMenu(profile, 'preview', access)).toBeUndefined();
  });
  it('keeps older, unavailable or malformed service responses local', () => {
    expect(personalMenu(profile, 'service', { context })).toBeUndefined();
    expect(personalMenu(profile, 'service', null)).toBeUndefined();
    expect(
      personalMenu(profile, 'service', {
        context,
        personal_settings: { ...saved, menu_revision: '0' },
      }),
    ).toBeUndefined();
    expect(
      personalMenu(profile, 'service', {
        context,
        personal_settings: { ...saved, menu_revision: null },
      }),
    ).toBeUndefined();
    const initial = { default_menu: null, menu_revision: null };
    expect(personalMenu(profile, 'service', { context, personal_settings: initial })).toEqual(
      initial,
    );
  });
});
