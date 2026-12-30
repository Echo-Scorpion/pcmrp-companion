import { counter, isContext, record, sameContext } from '../../lib/remoteProtocol';
import type { AccountSignIn, MfaActivationResult, ServiceContext } from '../generated/types.gen';

export function activationReady(status: AccountSignIn) {
  const { activation, readiness } = status;
  return !!(
    status.mode === 'optional' &&
    status.method === 'company' &&
    status.mapped &&
    activation?.fresh &&
    readiness &&
    readiness.mapped_administrators > 0 &&
    !readiness.inactive &&
    !readiness.unassigned &&
    readiness.enabled === activation.tested
  );
}

export function checkedMfaResult(
  http: number | undefined,
  value: unknown,
  context: ServiceContext,
  expectedRevision: string,
): MfaActivationResult['status'] {
  if (
    !record(value) ||
    Object.keys(value).sort().join() !== 'context,contract,revision,status' ||
    value.contract !== 'companion-v1' ||
    !isContext(value.context) ||
    !sameContext(value.context, context) ||
    !counter(value.revision) ||
    !counter(expectedRevision)
  )
    throw Error();
  const { status } = value;
  if (
    http === 200 &&
    status === 'required_mfa' &&
    BigInt(value.revision) > BigInt(expectedRevision)
  )
    return status;
  if (
    http === 409 &&
    (status === 'check_sign_ins' ||
      status === 'sign_in_again' ||
      status === 'changed_policy' ||
      status === 'changed_command')
  )
    return status;
  throw Error();
}
