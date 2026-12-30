import { describe, expect, it } from 'vitest';
import type { WorkRequests } from '../generated/types.gen';
import { checkedDesk, checkedOutcome, suggestedUsername, verifiedRequest } from './entry';

const context = { actor_sid: 'S-1-5-21-1-2-3-1100', instance_id: crypto.randomUUID() };
const application = {
  request_id: crypto.randomUUID(),
  email: 'Liu.J@example.invalid',
  display_name: 'J Liu',
  received_at: '2026-12-22T19:13:00Z',
};
const invitation = {
  ...application,
  request_id: crypto.randomUUID(),
  email: 'new@example.invalid',
  username: 'new',
  expires_at: '2026-12-23T19:13:00Z',
};
const desk: WorkRequests = {
  contract: 'companion-v1',
  context,
  revision: '12',
  mail_ready: true,
  company_required: false,
  can_configure: true,
  domains: ['example.invalid'],
  available_domains: ['example.invalid'],
  requests: [application],
  invitations: [invitation],
  next_offset: null,
};

describe('Work access', () => {
  it('shows only unique, signed site choices suitable for a limited invitation', () => {
    const plant = {
      site: 'North',
      tags: ['Welding', 'Inspection'],
      reviewed: 'f'.repeat(64),
      pilot: true,
    };
    const valid = { ...desk, procedure_options: [plant] };
    expect(checkedDesk(valid, context, 0)).toEqual(valid);
    for (const options of [
      [plant, { ...plant, site: 'NORTH' }],
      [{ ...plant, tags: [] }],
      [{ ...plant, tags: ['Inspection', 'inspection'] }],
      [{ ...plant, tags: ['Not,a tag'] }],
      [{ ...plant, pilot: undefined }],
      [{ ...plant, site: 'North/Secret' }],
      [{ ...plant, reviewed: 'old' }],
      [{ ...plant, sid: 'someone' }],
    ])
      expect(() => checkedDesk({ ...desk, procedure_options: options }, context, 0)).toThrow();
    expect(() => checkedDesk({ ...desk, unexpected: true }, context, 0)).toThrow();
  });
  it('shows only verified addresses in the right workspace and on the right queue page', () => {
    expect(checkedDesk(desk, context, 0)).toEqual(desk);
    for (const value of [
      { ...desk, requests: [{ ...application, email: 'outside@sub.example.invalid' }] },
      { ...desk, requests: [{ ...application, code: 'private' }] },
      { ...desk, context: { ...context, instance_id: crypto.randomUUID() } },
      { ...desk, invitations: [{ ...invitation, expires_at: 'not a time' }] },
      { ...desk, invitations: [{ ...invitation, request_id: application.request_id }] },
      { ...desk, company_required: true },
      { ...desk, next_offset: 49 },
      { ...desk, mail_ready: false },
    ])
      expect(() => checkedDesk(value, context, 0)).toThrow();
  });
  it('verifies command identity, action-specific result and policy revision', () => {
    const input = {
      action: 'approve' as const,
      expected_context: context,
      expected_revision: '12',
    };
    const reply = {
      contract: 'companion-v1',
      context,
      revision: '12',
      status: 'invited',
      sid: null,
    };
    expect(checkedOutcome(200, reply, input)).toBe('invited');
    expect(checkedOutcome(409, { ...reply, status: 'taken' }, input)).toBe('taken');
    expect(
      checkedOutcome(
        200,
        { ...reply, status: 'configured', revision: '13' },
        { ...input, action: 'domains' },
      ),
    ).toBe('configured');
    for (const bad of [
      { status: 'configured' },
      { context: null },
      { revision: '9' },
      { sid: context.actor_sid },
      { token: 'private' },
    ])
      expect(() => checkedOutcome(200, { ...reply, ...bad }, input)).toThrow();
    expect(() => checkedOutcome(409, reply, input)).toThrow();
  });
  it('suggests an editable sign-in name and sends only fields for the current action', () => {
    expect(suggestedUsername(application.email)).toBe('liu.j');
    expect(suggestedUsername('user+store@example.invalid')).toBe('user.store');
    expect(verifiedRequest('join', ' staff@example.invalid ', '  Terry  ')).toEqual({
      action: 'request-code',
      request: { action: 'join', email: 'staff@example.invalid', display_name: 'Terry' },
    });
    const value = verifiedRequest(
      'recover',
      ' person@example.invalid ',
      'other name',
      'A'.repeat(32),
      'test words here.',
    );
    expect(value).toEqual({
      action: 'use-code',
      request: {
        action: 'recover',
        email: 'person@example.invalid',
        code: 'a'.repeat(32),
        new_password: 'test words here.',
      },
    });
    expect(() => verifiedRequest('activate', 'wrong email', '')).toThrow();
    expect(() => verifiedRequest('join', 'person@example.invalid', '')).toThrow();
    expect(() =>
      verifiedRequest('activate', application.email, '', 'a'.repeat(32), 'tiny'),
    ).toThrow();
    expect(() =>
      verifiedRequest('activate', application.email, '', 'no code', 'long-enough-test-string'),
    ).toThrow();
  });
});
