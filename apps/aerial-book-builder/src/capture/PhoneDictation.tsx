import { useContext } from 'react';
import { UiLanguageContext } from '../service/interfaceLanguage';
import { DictateInstruction } from '../service/procedureMediaStudio/DictateInstruction';
import { Locale } from './labels';

// Paired capture retains the current step and its remaining capacity. Give it
// only the reviewed words, just as for the built-in phone speech provider.
export default function PhoneDictation({
  language,
  onWords,
}: {
  language: string;
  onWords: (words: string) => void;
}) {
  const locale = useContext(Locale);
  return (
    <UiLanguageContext.Provider value={locale}>
      <DictateInstruction language={language} value="" change={onWords} handheld />
    </UiLanguageContext.Provider>
  );
}
