import { counter, isContext, record, sameContext } from '../../lib/remoteProtocol';
import type { PersonalView, ProfileChangeWritable, ServiceContext } from '../generated/types.gen';
import { checkedProfile } from './profile';

export const edge = 128;

export function profileName(raw: string) {
  const value = raw.trim().normalize('NFC');
  if (!value) return null;
  if (
    Array.from(value).length > 80 ||
    !/[\p{L}\p{N}]/u.test(value) ||
    /[\p{C}\p{Z}]/u.test(value.replaceAll(' ', ''))
  )
    throw Error();
  return value;
}

function picture(value: unknown): value is string | null {
  return (
    value === null ||
    (typeof value === 'string' && value.length === edge * edge * 4 && !/[^a-zA-Z0-9+/]/.test(value))
  );
}

export function checkedPersonal(value: unknown, context: ServiceContext): PersonalView {
  if (!record(value)) throw Error();
  const { personal, ...rest } = value;
  checkedProfile(rest, context);
  if (
    !record(personal) ||
    Object.keys(personal).length !== 3 ||
    !counter(personal.revision) ||
    !picture(personal.picture) ||
    (personal.display_name !== null &&
      (typeof personal.display_name !== 'string' ||
        profileName(personal.display_name) !== personal.display_name))
  )
    throw Error();
  return {
    revision: personal.revision,
    display_name: personal.display_name,
    picture: personal.picture,
  };
}

export function personalBody(
  context: ServiceContext,
  initial: PersonalView,
  name: string,
  pixels: string | null,
): ProfileChangeWritable {
  if (!isContext(context) || !counter(initial.revision) || !picture(pixels)) throw Error();
  return {
    action: 'set_personal',
    expected_context: context,
    expected_revision: initial.revision,
    personal: {
      display_name: profileName(name),
      ...(pixels === initial.picture
        ? { picture_action: 'keep' }
        : pixels === null
          ? { picture_action: 'remove' }
          : { picture_action: 'replace', picture: pixels }),
    },
  };
}

export function checkedSave(http: number | undefined, value: unknown, context: ServiceContext) {
  if (
    !record(value) ||
    Object.keys(value).length !== 4 ||
    value.contract !== 'companion-v1' ||
    !isContext(value.context) ||
    !sameContext(value.context, context) ||
    value.challenge_id !== null
  )
    throw Error();
  if (
    (http === 200 && value.status === 'saved') ||
    (http === 409 && (value.status === 'stale_profile' || value.status === 'changed_command'))
  )
    return value.status;
  throw Error();
}
