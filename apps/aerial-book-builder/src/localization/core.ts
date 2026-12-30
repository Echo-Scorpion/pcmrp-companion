import { localeCodes, type ExtraLocale, type InterfaceLocale } from './locales';
import { catalogs } from './catalog';

type Vocabulary = Readonly<Record<string, string>>;

// Each file contains complete, authored control labels. No user text, translated
// procedure content or machine-draft directories belong to these bundles.
const labelsFor = (code: ExtraLocale): Vocabulary => {
  const labels: Record<string, string> = Object.create(null);
  for (const words of catalogs[code]) Object.assign(labels, words);
  return labels;
};
export const core = Object.create(null) as Readonly<Record<ExtraLocale, Vocabulary>>;
for (const code of localeCodes) {
  if (code === 'en' || code === 'es') continue;
  let labels: Vocabulary | undefined;
  Object.defineProperty(core, code, { enumerable: true, get: () => (labels ??= labelsFor(code)) });
}

export function coreLabel(language: InterfaceLocale, english: string): string {
  if (language === 'en' || language === 'es') return english;
  const labels = core[language];
  return labels && Object.hasOwn(labels, english) ? labels[english] : english;
}

export function pairLabel(language: InterfaceLocale, pair: readonly [string, string]): string {
  return language === 'es' ? pair[1] : coreLabel(language, pair[0]);
}
