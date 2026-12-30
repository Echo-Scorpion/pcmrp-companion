// Interface language only. Approved text, employee names, entered quantities
// and record IDs are never keys in a runtime translation request.
export const interfaceLocales = {
  en: 'English',
  es: 'Español',
  pt: 'Português',
  de: 'Deutsch',
  uk: 'Українська',
  nl: 'Nederlands',
  it: 'Italiano',
  pl: 'Polski',
  vi: 'Tiếng Việt',
  zh: '中文',
  sk: 'Slovenčina',
  ht: 'Kreyòl ayisyen',
  no: 'Norsk',
  fr: 'Français',
  km: 'ខ្មែរ',
  ja: '日本語',
  ar: 'العربية',
  si: 'සිංහල',
  fil: 'Filipino',
  th: 'ไทย',
  my: 'မြန်မာ',
} as const;

export type InterfaceLocale = keyof typeof interfaceLocales;
export type ExtraLocale = Exclude<InterfaceLocale, 'en' | 'es'>;
export const localeCodes = Object.keys(interfaceLocales) as InterfaceLocale[];
export const isLocale = (code: unknown): code is InterfaceLocale =>
  typeof code === 'string' && Object.hasOwn(interfaceLocales, code);
export const languageDirection = (code: InterfaceLocale) => (code === 'ar' ? 'rtl' : 'ltr');

export function deviceLocale(browser: string | undefined): InterfaceLocale {
  const code = browser?.split('-')[0]?.toLowerCase();
  if (code === 'nb' || code === 'nn') return 'no';
  if (code === 'tl') return 'fil';
  return isLocale(code) ? code : 'en';
}
