import {
  interfaceLocales,
  localeCodes,
  isLocale,
  languageDirection,
  type InterfaceLocale,
} from './locales';
import './locale.css';

type Props = {
  language: InterfaceLocale;
  choose: (language: InterfaceLocale) => void;
  label: string;
  compact?: boolean;
  disabled?: boolean;
  numericPair?: boolean;
};

export function LocaleChoice({ language, choose, label, compact, disabled, numericPair }: Props) {
  // Existing capture devices use 0 and 1 for EN and ES. The other values
  // are language IDs. The native popup shows full names in their own script.
  const value = (code: InterfaceLocale) =>
    numericPair && code === 'en' ? '0' : numericPair && code === 'es' ? '1' : code;
  return (
    <select
      aria-label={label}
      title={label + ' · ' + interfaceLocales[language]}
      disabled={disabled}
      value={value(language)}
      lang={language}
      dir={languageDirection(language)}
      className={compact ? 'ui-locale ui-locale-short' : 'ui-locale'}
      onChange={(event) => {
        const match = localeCodes.find((code) => value(code) === event.target.value);
        if (isLocale(match)) choose(match);
      }}
    >
      {localeCodes.map((code) => (
        <option key={code} lang={code} value={value(code)} dir={languageDirection(code)}>
          {compact && language === code ? code.toUpperCase() : interfaceLocales[code]}
        </option>
      ))}
    </select>
  );
}
