import { counter } from '../lib/remoteProtocol';
import type { PersonalSettings, UserAccessResponse } from './generated/types.gen';

export type MenuLayout = NonNullable<PersonalSettings['default_menu']>;
export type MenuMode = 'service' | 'practice' | 'preview';
export const menuLabels = {
  side: 'Left menu',
  compact: 'Collapsed left menu',
  top: 'Top menus',
} as const;

export function personalMenu(
  profile: string | undefined,
  mode: MenuMode,
  access: Pick<UserAccessResponse, 'context' | 'personal_settings'> | null,
) {
  if (
    !profile ||
    mode !== 'service' ||
    !access?.personal_settings ||
    access.context.instance_id + '/' + access.context.actor_sid !== profile
  )
    return;
  const { default_menu, menu_revision } = access.personal_settings;
  if (menu_revision !== null && !counter(menu_revision)) return;
  if (
    default_menu !== null &&
    (typeof default_menu !== 'string' ||
      !Object.hasOwn(menuLabels, default_menu) ||
      menu_revision === null)
  )
    return;
  return access.personal_settings;
}
