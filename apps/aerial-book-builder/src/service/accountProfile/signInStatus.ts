import { counter, record } from '../../lib/remoteProtocol';
import type { AccountSignIn, ServiceContext, SignInReadiness } from '../generated/types.gen';
import { checkedProfile } from './profile';

function exact(value: Record<string, unknown>, keys: string[]) {
  return (
    Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key))
  );
}

function count(n: unknown): n is number {
  return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
}

function totals(value: unknown, selfLinked: boolean): SignInReadiness {
  if (
    !record(value) ||
    !exact(value, ['enabled', 'mapped', 'unassigned', 'mapped_administrators', 'inactive'])
  )
    throw Error();
  const { enabled, mapped, unassigned, mapped_administrators, inactive } = value;
  if (
    !count(enabled) ||
    !count(mapped) ||
    !count(unassigned) ||
    !count(mapped_administrators) ||
    !count(inactive) ||
    !enabled ||
    mapped !== enabled - unassigned ||
    mapped_administrators > mapped ||
    (selfLinked ? !mapped_administrators : !unassigned)
  )
    throw Error();
  return { enabled, mapped, unassigned, mapped_administrators, inactive };
}

// This read is independent from the contact form. A legacy reply cannot prove
// which method is in use. Never infer it from an email, account label or SID.
export function checkedSignIn(
  value: unknown,
  context: ServiceContext,
  administrator: boolean,
): AccountSignIn {
  if (!record(value)) throw Error();
  const { sign_in: detail, ...base } = value;
  const profile = checkedProfile(base, context);
  if (!record(detail)) throw Error();
  const { method, mode, mapped } = detail;
  if (method !== 'windows' && method !== 'employee' && method !== 'company') throw Error();
  if (
    (method === 'employee' && profile.account_kind !== 'managed') ||
    (method === 'windows' && profile.account_kind !== 'windows')
  )
    throw Error();
  if (mode === 'off') {
    if (method === 'company' || !exact(detail, ['method', 'mode'])) throw Error();
    return { method, mode };
  }
  if (
    (mode !== 'optional' && mode !== 'required_mfa') ||
    typeof mapped !== 'boolean' ||
    (method === 'company' && !mapped) ||
    (mode === 'required_mfa' && method !== 'company')
  )
    throw Error();
  const keys = ['method', 'mode', 'mapped'];
  if (administrator) keys.push('readiness');
  const staged = administrator && mode === 'optional' && Object.hasOwn(detail, 'activation');
  if (staged) keys.push('activation');
  if (!exact(detail, keys)) throw Error();
  if (!administrator) return { method, mode, mapped };
  const readiness = totals(detail.readiness, mapped);
  if (!staged) return { method, mode, mapped, readiness };
  const proof = detail.activation;
  if (!record(proof) || !exact(proof, ['revision', 'tested', 'fresh'])) throw Error();
  const { revision, tested, fresh } = proof;
  if (
    !counter(revision) ||
    !count(tested) ||
    tested > readiness.mapped ||
    typeof fresh !== 'boolean' ||
    (fresh && (method !== 'company' || !tested))
  )
    throw Error();
  return { method, mode, mapped, readiness, activation: { revision, tested, fresh } };
}
