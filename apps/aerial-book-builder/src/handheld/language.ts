import { createContext, useContext, useMemo } from 'react';
import { handheldText, type HandheldLanguage } from './labels';

export const HandheldContext = createContext<{
  language: HandheldLanguage;
  choose: (value: HandheldLanguage) => void;
} | null>(null);

export function useHandheld() {
  const language = useContext(HandheldContext)?.language ?? 'en';
  return useMemo(() => handheldText(language), [language]);
}
