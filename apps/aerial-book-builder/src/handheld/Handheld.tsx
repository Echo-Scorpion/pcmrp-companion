import { useContext, useState, type ReactNode } from 'react';
import { Languages } from 'lucide-react';
import { LocaleChoice } from '../localization/LocaleChoice';
import { languageDirection } from '../localization/locales';
import { HandheldContext, useHandheld } from './language';
import type { HandheldKey, HandheldLanguage } from './labels';
import './handheld.css';

// Keep the switch outside keyed forms. Page-local state has no identity, storage,
// URL, connection or approved-language dependency.
export function Handheld({ children }: { children: ReactNode }) {
  const [language, choose] = useState<HandheldLanguage>('en');
  return (
    <HandheldContext.Provider value={{ language, choose }}>
      <div className="staff-locale" lang={language} dir={languageDirection(language)}>
        {children}
      </div>
    </HandheldContext.Provider>
  );
}

export function LanguageSwitch() {
  const context = useContext(HandheldContext);
  const { t } = useHandheld();
  if (!context) return null;
  const next = context.language === 'en' ? 'es' : 'en';
  return (
    <div className="handheld-locales">
      <LocaleChoice
        compact
        label={t('Change interface language')}
        language={context.language}
        choose={context.choose}
      />
      <button
        type="button"
        className="handheld-switch"
        lang={next}
        onClick={() => context.choose(next)}
      >
        <Languages size={17} aria-hidden />
        {next === 'es' ? 'Español' : 'English'}
      </button>
    </div>
  );
}

export function Unavailable({ label }: { label: HandheldKey }) {
  const { t } = useHandheld();
  return (
    <main className="handheld-unavailable">
      <LanguageSwitch />
      <p role="alert">{t(label)}</p>
    </main>
  );
}
