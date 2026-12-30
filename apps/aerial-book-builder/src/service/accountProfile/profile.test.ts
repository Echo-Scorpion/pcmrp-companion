import { describe, expect, it } from 'vitest';
import type { ProfileStatus } from '../generated/types.gen';
import { changeBody, checkedProfile, checkedResult, emailAddress } from './profile';

const context = { instance_id: crypto.randomUUID(), actor_sid: 'S-1-5-21-1-2-3-1100' };
const status: ProfileStatus = {
  contract: 'companion-v1',
  context,
  revision: '2',
  account_kind: 'windows',
  contact: 'person@example.invalid',
  pending_contact: null,
  can_invite: true,
  can_remove: true,
  removal_reason: null,
  mail_ready: true,
};
const challenge = crypto.randomUUID();
const code = 'a'.repeat(32);
const employee = { sid: 'S-1-5-21-1-2-3-1101', enabled: true, revision: '5' };
const email = 'test@example.invalid';

describe('Profile status and identity', () => {
  it('requires the current actor, service and consistent capabilities', () => {
    expect(checkedProfile(status, context)).toEqual(status);
    for (const changed of [
      { context: { ...context, actor_sid: employee.sid } },
      { revision: '0' },
      { mail_ready: false },
      { contact: null },
      { pending_contact: email },
      { removal_reason: 'last_admin' },
      { code },
    ])
      expect(() => checkedProfile({ ...status, ...changed }, context)).toThrow();
  });
  it('does not bind a new address without an existing invitation or verified contact', () => {
    const pending = {
      ...status,
      contact: null,
      pending_contact: email,
      can_remove: false,
      removal_reason: 'verification_required' as const,
    };
    expect(changeBody(pending, { action: 'verify_contact' })).toEqual({
      expected_context: context,
      expected_revision: '2',
      action: 'verify_contact',
    });
    expect(() => changeBody(pending, { action: 'verify_contact', email })).toThrow();
    expect(() =>
      changeBody({ ...pending, pending_contact: null }, { action: 'verify_contact' }),
    ).toThrow();
    expect(() => changeBody(pending, { action: 'request_removal' })).toThrow();
    expect(() =>
      changeBody({ ...status, mail_ready: false }, { action: 'verify_contact', email }),
    ).toThrow();
  });
});

it('builds one invitation for the selected active employee without access or sign-in fields', () => {
  const action = { action: 'invite' as const, employee, email };
  expect(changeBody(status, action)).toEqual({
    expected_context: context,
    expected_revision: '2',
    action: 'invite',
    target_sid: employee.sid,
    target_revision: '5',
    email,
  });
  for (const edit of [
    { sid: context.actor_sid },
    { enabled: false },
    { removed: true },
    { revision: '0' },
  ])
    expect(() => changeBody(status, { ...action, employee: { ...employee, ...edit } })).toThrow();
  expect(() => changeBody({ ...status, can_invite: false }, action)).toThrow();
  expect(emailAddress('Test+tag@EXAMPLE.INVALID')).toBe(true);
  for (const invalid of [
    'a@example.invalid\nBcc:x',
    'x@example.invalid,y@example.invalid',
    '<x@example.invalid>',
    'a..b@example.invalid',
    'x@localhost',
  ])
    expect(emailAddress(invalid)).toBe(false);
});

it('requires both fresh codes when replacing a verified address and deliberate removal confirmation', () => {
  const confirm = { action: 'confirm_contact' as const, challenge_id: challenge, code };
  expect(() => changeBody(status, confirm)).toThrow();
  expect(changeBody(status, { ...confirm, previous_code: 'b'.repeat(32) })).toMatchObject(confirm);
  const remove = {
    action: 'confirm_removal' as const,
    challenge_id: challenge,
    code,
    confirmation: 'REMOVE',
  };
  expect(changeBody(status, remove)).toMatchObject(remove);
  expect(() => changeBody(status, { ...remove, confirmation: 'remove' })).toThrow();
  expect(() => changeBody(status, { ...remove, code: 'wrong' })).toThrow();
});

it('never treats a stale, malformed or unrelated reply as confirmed removal', () => {
  const result = { contract: 'companion-v1', context, status: 'removed', challenge_id: null };
  expect(checkedResult(200, result, context, 'confirm_removal')).toEqual(result);
  for (const [http, edit] of [
    [409, {}],
    [200, { challenge_id: challenge }],
    [200, { status: 'verified' }],
    [200, { context: { ...context, actor_sid: employee.sid } }],
    [200, { code }],
  ] as const)
    expect(() => checkedResult(http, { ...result, ...edit }, context, 'confirm_removal')).toThrow();
  const queued = { ...result, status: 'queued', challenge_id: challenge };
  expect(checkedResult(200, queued, context, 'request_removal')).toEqual(queued);
  expect(() => checkedResult(200, queued, context, 'invite')).toThrow();
  const rejected = { ...result, status: 'invalid_proof' };
  expect(checkedResult(409, rejected, context, 'confirm_removal')).toEqual(rejected);
});
