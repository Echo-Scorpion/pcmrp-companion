import type { PostStatus } from '../generated/types.gen';
import type { UiText } from '../interfaceLanguage';
import { UiFailure } from '../interfaceLanguage/issue';
import { verifyPrintedCode } from '../procedureFeedback/paper';

export type Target = { procedure_id: string; revision: string } | { folder: string };
export type Kind = 'steps' | 'pdf' | 'folder';
export const changed = 'This guide or its access changed. Refresh and review the current approval.';

const standalone =
  'Choose a standalone approved procedure without linked steps, private sources, active holds or restricted tags.';

export function visitorReason(reason: string, t: UiText) {
  switch (reason) {
    case 'Visitor links need a separate HTTPS site. Ask the service owner to configure it.':
    case 'Share at least one approved guide inside this folder first.':
    case 'The previous link expired or its owner no longer has permission. Create a new link.':
      return t(reason);
    case 'Choose a released procedure with no holds, private sources, restricted tags or changed links.':
    case standalone:
      return t(standalone);
    default:
      return reason;
  }
}

export function address(target: Target) {
  return 'folder' in target ? { folder: target.folder } : { procedure_id: target.procedure_id };
}
export function readyToPost(
  days: number,
  confirmed: boolean,
  protectedLink: boolean,
  password: string,
) {
  return (
    confirmed &&
    Number.isInteger(days) &&
    days >= 1 &&
    days <= 365 &&
    (!protectedLink ||
      (Array.from(password).length >= 15 &&
        Array.from(password).length <= 128 &&
        password.trim() !== '' &&
        !password.includes(String.fromCharCode(0))))
  );
}
export async function validateGuide(status: PostStatus, target: Target): Promise<Kind[]> {
  const keys = Object.keys(status.links ?? {});
  const { origin, token } = status;
  if (!status.active) {
    if (token || keys.length > 0) throw new UiFailure(changed);
    return [];
  }
  if (
    !status.available ||
    !origin ||
    !/^https:\/\/[a-z0-9.-]+(:[0-9]{1,5})?$/.test(origin) ||
    origin.length > 100 ||
    new URL(origin).origin !== origin ||
    !token ||
    !/^[A-F0-9]{32}$/.test(token) ||
    !status.expires_at ||
    !(Date.parse(status.expires_at) > Date.now()) ||
    !/^[1-9]\d*$/.test(status.version)
  )
    throw new UiFailure(changed);
  const folder = 'folder' in target;
  if (folder ? status.revision != null || !status.count : status.revision !== target.revision)
    throw new UiFailure(changed);
  const kinds: Kind[] = folder ? ['folder'] : status.links?.pdf ? ['steps', 'pdf'] : ['steps'];
  if (keys.length !== kinds.length) throw new UiFailure(changed);
  for (const kind of kinds) {
    const link = status.links?.[kind];
    if (!link || link.url !== origin + '/posted/#' + kind + '=' + token)
      throw new UiFailure(changed);
    await verifyPrintedCode(link.url, link.grid, new UiFailure(changed));
  }
  return kinds;
}
export function unchanged(a: PostStatus, b: PostStatus, kind: Kind) {
  const link = a.links?.[kind],
    current = b.links?.[kind];
  return !!(
    a.active &&
    b.active &&
    b.available &&
    a.version === b.version &&
    a.protected === b.protected &&
    a.origin === b.origin &&
    a.token === b.token &&
    a.revision === b.revision &&
    a.expires_at === b.expires_at &&
    Date.parse(b.expires_at ?? '') > Date.now() &&
    link &&
    current &&
    link.url === current.url &&
    link.grid.join() === current.grid.join()
  );
}
