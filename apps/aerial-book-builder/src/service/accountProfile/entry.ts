import { canonicalUuid, counter, isContext, record, sameContext } from '../../lib/remoteProtocol';
import type {
  ServiceContext,
  WorkDecision,
  WorkProcedureAccess,
  WorkProcedureOption,
  WorkDecisionResult,
  WorkRequests,
} from '../generated/types.gen';
import { emailAddress } from './profile';

export type HelpMode = 'join' | 'recover' | 'activate';
export const titles = {
  activate: 'Use invitation',
  join: 'Request access',
  recover: 'Forgot password?',
} as const;

export function permittedSelection(options: WorkProcedureOption[], value?: WorkProcedureAccess) {
  if (!value) return true;
  const site = options.find((o) => o.site === value.site && o.reviewed === value.reviewed);
  return (
    !!site &&
    value.tags.length > 0 &&
    new Set(value.tags).size === value.tags.length &&
    value.tags.every((tag) => site.tags.includes(tag))
  );
}

export function suggestedUsername(email: string) {
  return email
    .trim()
    .split('@')[0]
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/gu, '.')
    .replace(/^[^a-z0-9]+/u, '')
    .slice(0, 64);
}

function validName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    value.length <= 128 &&
    !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(value)
  );
}

function validUsername(value: unknown) {
  return typeof value === 'string' && /^[a-z0-9][a-z0-9._-]{0,63}$/iu.test(value);
}

export function verifiedRequest(
  action: HelpMode,
  address: string,
  name: string,
  proof?: string,
  password?: string,
) {
  const email = address.trim();
  if (!emailAddress(email)) throw Error();
  if (proof === undefined) {
    if (action === 'activate' || (action === 'join' && !validName(name))) throw Error();
    return {
      action: 'request-code',
      request: { action, email, ...(action === 'join' && { display_name: name.trim() }) },
    };
  }
  const code = proof.trim().toLowerCase();
  if (!/^[a-f0-9]{32}$/u.test(code)) throw Error();
  if (
    action !== 'join' &&
    (!password || Array.from(password).length < 15 || Array.from(password).length > 128)
  )
    throw Error();
  return {
    action: 'use-code',
    request: { action, email, code, ...(action !== 'join' && { new_password: password }) },
  };
}

function isEnvelope(value: unknown, expected: ServiceContext): value is Record<string, unknown> {
  return (
    record(value) &&
    value.contract === 'companion-v1' &&
    isContext(value.context) &&
    sameContext(value.context, expected) &&
    counter(value.revision)
  );
}

function domains(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length <= 32 &&
    new Set(value).size === value.length &&
    value.every((x) => typeof x === 'string' && x.toLowerCase() === x && emailAddress('x@' + x))
  );
}
function validSites(value: unknown): boolean {
  if (!Array.isArray(value)) return false;
  const sites = new Set<string>();
  for (const item of value) {
    if (
      !record(item) ||
      Object.keys(item).length !== 4 ||
      !validName(item.site) ||
      item.site.trim() !== item.site ||
      item.site.length > 96 ||
      ['.', '..'].includes(item.site) ||
      /[/\\]/.test(item.site) ||
      typeof item.pilot !== 'boolean' ||
      typeof item.reviewed !== 'string' ||
      !/^[0-9a-f]{64}$/.test(item.reviewed) ||
      !Array.isArray(item.tags) ||
      !item.tags.length ||
      item.tags.length > 20
    )
      return false;
    const key = item.site.toLowerCase().normalize('NFC');
    if (sites.has(key)) return false;
    sites.add(key);
    const tags = new Set<string>();
    for (const tag of item.tags) {
      if (!validName(tag) || tag.trim() !== tag || tag.length > 96 || tag.includes(','))
        return false;
      tags.add(tag.toLowerCase().normalize('NFC'));
    }
    if (tags.size !== item.tags.length) return false;
  }
  return true;
}
const time = (x: unknown) => typeof x === 'string' && Number.isFinite(Date.parse(x));
export function checkedDesk(
  value: unknown,
  expected: ServiceContext,
  offset: number,
): WorkRequests {
  if (
    !isEnvelope(value, expected) ||
    Object.keys(value).length !== (Object.hasOwn(value, 'procedure_options') ? 12 : 11) ||
    (Object.hasOwn(value, 'procedure_options') && !validSites(value.procedure_options)) ||
    typeof value.mail_ready !== 'boolean' ||
    typeof value.company_required !== 'boolean' ||
    typeof value.can_configure !== 'boolean' ||
    !domains(value.domains) ||
    !domains(value.available_domains) ||
    (!value.mail_ready && value.available_domains.length > 0) ||
    !Array.isArray(value.requests) ||
    !Array.isArray(value.invitations)
  )
    throw Error();
  const count = value.requests.length + value.invitations.length;
  if (
    count > 50 ||
    ((value.company_required || !value.mail_ready) && count > 0) ||
    (value.next_offset !== null && (count !== 50 || value.next_offset !== offset + 50))
  )
    throw Error();
  const seen = new Set<string>();
  for (const invitation of [false, true]) {
    const list = invitation ? value.invitations : value.requests;
    for (const row of list) {
      if (
        !record(row) ||
        Object.keys(row).length !== (invitation ? 6 : 4) ||
        !canonicalUuid(row.request_id) ||
        seen.has(row.request_id) ||
        !emailAddress(row.email) ||
        !validName(row.display_name) ||
        !time(row.received_at) ||
        !value.available_domains.includes(row.email.split('@')[1]) ||
        (invitation
          ? !validUsername(row.username) || !time(row.expires_at)
          : !value.domains.includes(row.email.split('@')[1]))
      )
        throw Error();
      seen.add(row.request_id);
    }
  }
  return value as WorkRequests;
}

const success = {
  approve: 'invited',
  invite: 'invited',
  withdraw: 'withdrawn',
  decline: 'declined',
  domains: 'configured',
} as const;
const conflicts = [
  'stale_request',
  'stale_policy',
  'duplicate_username',
  'unavailable',
  'taken',
  'changed_command',
];
export function checkedOutcome(
  http: number | undefined,
  value: unknown,
  input: WorkDecision,
): WorkDecisionResult['status'] {
  if (
    !isEnvelope(value, input.expected_context) ||
    typeof value.status !== 'string' ||
    !Object.keys(value).every((k) =>
      ['context', 'contract', 'revision', 'sid', 'status'].includes(k),
    ) ||
    value.sid != null
  )
    throw Error();
  if (http === 409 && conflicts.includes(value.status))
    return value.status as WorkDecisionResult['status'];
  if (
    http !== 200 ||
    value.status !== success[input.action] ||
    value.revision !==
      (input.action === 'domains'
        ? String(BigInt(input.expected_revision) + 1n)
        : input.expected_revision)
  )
    throw Error();
  return success[input.action];
}
