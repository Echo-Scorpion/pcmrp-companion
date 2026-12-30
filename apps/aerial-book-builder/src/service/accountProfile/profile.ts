import { canonicalUuid, counter, isContext, record, sameContext } from '../../lib/remoteProtocol';
import type {
  ProfileChangeWritable,
  ProfileResult,
  ProfileStatus,
  ServiceContext,
  ServiceUser,
} from '../generated/types.gen';

type Employee = Pick<ServiceUser, 'sid' | 'revision' | 'enabled' | 'removed'>;
export type Request =
  | { action: 'invite'; employee: Employee; email: string }
  | { action: 'verify_contact'; email?: string }
  | { action: 'request_removal' };
export type Action =
  | Request
  | { action: 'confirm_contact'; challenge_id: string; code: string; previous_code?: string }
  | { action: 'confirm_removal'; challenge_id: string; code: string; confirmation: string };

export function emailAddress(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 254 || /[^\x21-\x7e]/.test(value)) return false;
  const [local, domain, ...rest] = value.split('@');
  if (rest.length || !domain || local.length > 64) return false;
  const labels = domain.split('.');
  return (
    local.split('.').every((part) => /^[A-Za-z0-9!#$%&'*+/=?^_{}|~-]+$/.test(part)) &&
    labels.length >= 2 &&
    labels.every((part) => /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(part)) &&
    /^[a-z]+$/i.test(labels[labels.length - 1])
  );
}

function envelope(
  value: unknown,
  context: ServiceContext,
  keys: string[],
): value is Record<string, unknown> {
  return (
    record(value) &&
    value.contract === 'companion-v1' &&
    isContext(value.context) &&
    sameContext(value.context, context) &&
    Object.keys(value).length === keys.length + 2 &&
    keys.every((key) => Object.hasOwn(value, key))
  );
}

export function checkedProfile(value: unknown, context: ServiceContext): ProfileStatus {
  if (
    !envelope(value, context, [
      'revision',
      'account_kind',
      'contact',
      'pending_contact',
      'mail_ready',
      'can_invite',
      'can_remove',
      'removal_reason',
    ]) ||
    !counter(value.revision) ||
    (value.account_kind !== 'managed' && value.account_kind !== 'windows') ||
    (value.contact !== null && !emailAddress(value.contact)) ||
    (value.pending_contact !== null &&
      (!emailAddress(value.pending_contact) || value.contact !== null)) ||
    typeof value.mail_ready !== 'boolean' ||
    typeof value.can_invite !== 'boolean' ||
    (value.can_invite && !value.mail_ready)
  )
    throw Error();
  const reason =
    value.removal_reason === 'last_admin'
      ? 'last_admin'
      : !value.mail_ready
        ? 'mail_unavailable'
        : !value.contact
          ? 'verification_required'
          : null;
  if (value.removal_reason !== reason || value.can_remove !== (reason === null)) throw Error();
  return value as ProfileStatus;
}

function validProof(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{32}$/.test(value);
}

export function changeBody(profile: ProfileStatus, input: Action): ProfileChangeWritable {
  if (!profile.mail_ready) throw Error();
  const base = {
    expected_context: profile.context,
    expected_revision: profile.revision,
    action: input.action,
  };
  switch (input.action) {
    case 'invite': {
      const { employee, email } = input;
      if (
        !profile.can_invite ||
        !employee.enabled ||
        employee.removed ||
        employee.sid === profile.context.actor_sid ||
        !counter(employee.revision) ||
        !isContext({ ...profile.context, actor_sid: employee.sid }) ||
        !emailAddress(email)
      )
        throw Error();
      return { ...base, target_sid: employee.sid, target_revision: employee.revision, email };
    }
    case 'verify_contact':
      if (profile.contact) {
        if (
          !emailAddress(input.email) ||
          profile.contact.toLowerCase() === input.email.toLowerCase()
        )
          throw Error();
        return { ...base, email: input.email };
      }
      if (!profile.pending_contact || input.email !== undefined) throw Error();
      return base;
    case 'request_removal':
      if (!profile.can_remove) throw Error();
      return base;
    case 'confirm_contact': {
      if (
        !canonicalUuid(input.challenge_id) ||
        !validProof(input.code) ||
        (profile.contact
          ? !validProof(input.previous_code)
          : !profile.pending_contact || input.previous_code !== undefined)
      )
        throw Error();
      return {
        ...base,
        challenge_id: input.challenge_id,
        code: input.code,
        ...(profile.contact && { previous_code: input.previous_code }),
      };
    }
    case 'confirm_removal':
      if (
        !profile.can_remove ||
        !canonicalUuid(input.challenge_id) ||
        !validProof(input.code) ||
        input.confirmation !== 'REMOVE'
      )
        throw Error();
      return {
        ...base,
        challenge_id: input.challenge_id,
        code: input.code,
        confirmation: 'REMOVE',
      };
  }
}

export const reasons = {
  unavailable: 'Email is unavailable. Ask your administrator to check private delivery.',
  stale_profile: 'This account changed. Refresh before trying again.',
  protected_user:
    'This change is unavailable. Check the account and contact with an administrator.',
  invalid_proof: 'Check the codes. Request fresh codes after 15 minutes or five failed attempts.',
  already_verified: 'This is already your verified contact address.',
  try_later: 'Too many requests. Wait before requesting another email.',
  changed_command: 'An earlier request used different details. Refresh your profile.',
} as const;

type ContactResult = ProfileResult & { status: Exclude<ProfileResult['status'], 'saved'> };

export function checkedResult(
  http: number | undefined,
  value: unknown,
  context: ServiceContext,
  action: Action['action'],
): ContactResult {
  if (!envelope(value, context, ['status', 'challenge_id']) || typeof value.status !== 'string')
    throw Error();
  const expected =
    action === 'confirm_contact' ? 'verified' : action === 'confirm_removal' ? 'removed' : 'queued';
  const challenge = http === 200 && expected === 'queued' && action !== 'invite';
  if (
    http === 200 ? value.status !== expected : http !== 409 || !Object.hasOwn(reasons, value.status)
  )
    throw Error();
  if (challenge ? !canonicalUuid(value.challenge_id) : value.challenge_id !== null) throw Error();
  return value as ContactResult;
}
