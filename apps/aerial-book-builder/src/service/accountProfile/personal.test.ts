import { expect, it } from 'vitest';
import { checkedPersonal, checkedSave, personalBody, profileName } from './personal';
import { checkedProfile, checkedResult } from './profile';
import { imageBounds } from './personalPhoto';

const context = { instance_id: crypto.randomUUID(), actor_sid: 'S-1-5-21-1-2-3-1201' };
const picture = 'AQID'.repeat(128 * 128);
const details = { revision: '7', display_name: 'Emily Chen', picture };
const response = {
  contract: 'companion-v1',
  context,
  account_kind: 'windows',
  revision: '17',
  contact: null,
  pending_contact: null,
  can_invite: false,
  can_remove: false,
  mail_ready: false,
  removal_reason: 'mail_unavailable',
  personal: details,
};
const saved = { contract: response.contract, context, status: 'saved', challenge_id: null };
const other = { ...context, actor_sid: 'S-1-5-21-1-2-3-1202' };

it('accepts just the private fields from this signed-in person and no hidden instructions', () => {
  expect(checkedPersonal(response, context)).toEqual(details);
  expect(
    checkedPersonal(
      { ...response, personal: { ...details, picture: null, display_name: null } },
      context,
    ).picture,
  ).toBeNull();
  expect(() => checkedPersonal(response, other)).toThrow();
  expect(() => checkedProfile(response, context)).toThrow();
  for (const changed of [
    { revision: '0' },
    { display_name: 'Name\u202e' },
    { display_name: '' },
    { url: 'image.png' },
    { picture: 'file://picture.jpg' },
    { picture: picture + 'AQID' },
    { picture: picture.slice(4) },
    { picture: '!' + picture.slice(1) },
    { picture: undefined },
  ])
    expect(() =>
      checkedPersonal({ ...response, personal: { ...details, ...changed } }, context),
    ).toThrow();
});

it('keeps private photos out of rename and remove commands and accepts only canonical name text', () => {
  const update = personalBody(context, details, '  Elia  ', picture);
  expect(update).toEqual({
    expected_context: context,
    expected_revision: '7',
    action: 'set_personal',
    personal: { display_name: 'Elia', picture_action: 'keep' },
  });
  expect(personalBody(context, details, '', null).personal).toEqual({
    display_name: null,
    picture_action: 'remove',
  });
  const replacement = 'AAEA'.repeat(128 * 128);
  expect(personalBody(context, details, 'Kye', replacement).personal).toEqual({
    display_name: 'Kye',
    picture_action: 'replace',
    picture: replacement,
  });
  expect(profileName(' Ume\u0301 ')).toBe('Umé');
  expect(profileName('')).toBeNull();
  for (const name of ['\u202eAlice', '  ?  ', 'A'.repeat(81), 'Ada\nL', 'Demo\u200b']) {
    expect(() => profileName(name)).toThrow();
  }
  expect(() => personalBody(context, details, 'Sam', '')).toThrow();
});

it('isolates private saves from contact verification and unverified success', () => {
  expect(checkedSave(200, saved, context)).toBe('saved');
  expect(checkedSave(409, { ...saved, status: 'stale_profile' }, context)).toBe('stale_profile');
  for (const wrong of [
    { context: other },
    { status: 'verified' },
    { status: 'queued' },
    { challenge_id: crypto.randomUUID() },
    { picture },
  ])
    expect(() => checkedSave(200, { ...saved, ...wrong }, context)).toThrow();
  expect(() => checkedResult(200, saved, context, 'confirm_contact')).toThrow();
});

it('bounds both declared image dimensions before asking the browser to decode', () => {
  const png = new Uint8Array([
    137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 1, 0, 0, 0, 0, 128,
  ]);
  const jpeg = new Uint8Array([
    255, 216, 255, 224, 0, 4, 1, 2, 255, 192, 0, 11, 8, 0, 128, 1, 0, 1, 1, 17, 0,
  ]);
  expect(imageBounds('image/png', png)).toEqual([256, 128]);
  expect(imageBounds('image/jpeg', jpeg)).toEqual([256, 128]);
  expect(() => imageBounds('image/jpeg', png)).toThrow();
  expect(() => imageBounds('image/svg+xml', png)).toThrow();
  expect(() => imageBounds('image/jpeg', jpeg.slice(0, -3))).toThrow();
  png[16] = 100;
  expect(() => imageBounds('image/png', png)).toThrow();
  jpeg[13] = 255;
  expect(() => imageBounds('image/jpeg', jpeg)).toThrow();
  jpeg[13] = 0;
  jpeg[5] = 1;
  expect(() => imageBounds('image/jpeg', jpeg)).toThrow();
});
