import { counter, sameContext } from '../../lib/remoteProtocol';
import { isLocale } from '../../localization/locales';
import type {
  PersonalSettings,
  SavePersonalLanguageBody,
  ServiceContext,
} from '../generated/types.gen';
import type { MenuMode } from '../menuDefault';
import type { UiLanguage } from './index';

type Access = { context: ServiceContext; personal_settings?: PersonalSettings | null };
type LanguageProfile = {
  key?: string;
  signed: boolean;
  expanded?: boolean;
  language: UiLanguage;
  revision: string | null;
  context?: ServiceContext;
};
type Receipt = { context: ServiceContext; revision: string; contract: string };
export const isLanguage = isLocale;
export const needsExpandedProfile = (language: UiLanguage) =>
  language !== 'en' && language !== 'es';

export function languageProfile(
  profile: string | undefined,
  mode: MenuMode,
  access: Access | null,
): LanguageProfile {
  const local: LanguageProfile = { language: 'en', signed: false, revision: null };
  if (
    !profile ||
    !access ||
    access.context.instance_id + '/' + access.context.actor_sid !== profile
  )
    return local;
  const key = 'companion.interface-language.v1/' + mode + '/' + profile;
  const personal = access.personal_settings;
  if (mode !== 'service' || personal?.language_available !== true) return { ...local, key };
  const { language_revision: revision, interface_language: language } = personal;
  if (
    !(
      (revision === null && language === null) ||
      (counter(revision) && (language === 'en' || language === 'es'))
    )
  )
    return local;
  const expanded = personal.supports_additional_languages === true;
  const locale = personal.interface_locale;
  if (
    locale != null &&
    (!expanded || language !== 'en' || !isLanguage(locale) || !needsExpandedProfile(locale))
  )
    return local;
  return {
    key,
    language: locale ?? language ?? 'en',
    expanded,
    signed: true,
    context: access.context,
    revision,
  };
}

export function readChoice(
  profile: LanguageProfile,
  storage?: Pick<Storage, 'getItem'>,
): UiLanguage {
  if (!profile.key || profile.signed) return profile.language;
  try {
    const value = (storage ?? localStorage).getItem(profile.key);
    return isLanguage(value) ? value : 'en';
  } catch {
    return 'en';
  }
}

export function writeChoice(
  profile: LanguageProfile,
  language: UiLanguage,
  storage?: Pick<Storage, 'setItem'>,
) {
  if (!profile.key || profile.signed) return false;
  try {
    (storage ?? localStorage).setItem(profile.key, language);
    return true;
  } catch {
    return false;
  }
}

export function languageRequest(profile: LanguageProfile, language: UiLanguage) {
  if (
    !profile.context ||
    !profile.signed ||
    !isLanguage(language) ||
    (needsExpandedProfile(language) && !profile.expanded)
  )
    throw Error('Language preference unavailable');
  const body: SavePersonalLanguageBody = {
    expected_context: profile.context,
    expected_revision: profile.revision,
    language,
  };
  return { body, id: crypto.randomUUID() };
}

export function confirmLanguage({ body }: ReturnType<typeof languageRequest>, receipt: Receipt) {
  return (
    receipt.contract === 'companion-v1' &&
    sameContext(receipt.context, body.expected_context) &&
    counter(receipt.revision) &&
    BigInt(receipt.revision) === BigInt(body.expected_revision ?? '0') + 1n
  );
}
