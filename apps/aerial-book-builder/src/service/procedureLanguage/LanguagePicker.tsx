import { useUiText } from '../interfaceLanguage';
import { useId, useLayoutEffect, useState, type KeyboardEvent, type Ref } from 'react';
import { ChevronDown } from 'lucide-react';
import { instructionLabels } from '../instructionLabels';
import { languageCode, languageName } from '../procedureWork';
import {
  findLanguages,
  languageOption,
  type draftLanguages,
  type useReadingLanguage,
} from './languageChoice';
import './languageChoice.css';

type PickerProps = {
  kind: 'source' | 'translation';
  field: ReturnType<typeof draftLanguages>[number];
  inputRef?: Ref<HTMLInputElement>;
  change: (code: string) => void;
};

export function LanguagePicker({ kind, field, inputRef, change }: PickerProps) {
  const t = useUiText();
  const id = useId();
  const label = kind === 'source' ? t('Source language') : t('Translation language');
  const codeLabel = kind === 'source' ? t('Source language code') : t('Translation code');
  const [query, search] = useState<string | null>(null);
  const [cursor, move] = useState(-1);
  const { value, used, problem } = field;
  const open = query !== null;
  const name = languageCode.test(value) ? languageOption(value).label : '';
  const results = open ? findLanguages(query) : [];
  const active =
    cursor >= 0 ? cursor : query?.trim() ? 0 : results.findIndex((row) => row.code === value);
  const current = results[active];
  const activeId = current ? id + '-' + current.code : undefined;
  const help = problem ? id + '-issue' : undefined;

  useLayoutEffect(() => {
    if (open) document.getElementById(id)?.parentElement?.scrollIntoView({ block: 'nearest' });
  }, [open, id]);
  useLayoutEffect(() => {
    if (activeId) document.getElementById(activeId)?.scrollIntoView({ block: 'nearest' });
  }, [activeId]);

  function filter(next: string | null) {
    search(next);
    move(-1);
  }
  function choose(code: string) {
    if (used.includes(code)) return;
    if (code !== value) change(code);
    filter(null);
  }
  function navigate(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      if (current) choose(current.code);
    } else if (event.key === 'Escape' && open) {
      event.preventDefault();
      event.stopPropagation();
      filter(null);
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!open) filter('');
      else if (results.length)
        move(
          event.key === 'ArrowDown'
            ? Math.min(active + 1, results.length - 1)
            : Math.max(active - 1, 0),
        );
    }
  }

  return (
    <div className="sop-language-picker">
      <div className="sop-language-controls">
        <label>
          {label}
          <span>
            <input
              ref={inputRef}
              role="combobox"
              autoComplete="off"
              spellCheck={false}
              aria-autocomplete="list"
              aria-expanded={open}
              aria-controls={open ? id : undefined}
              aria-activedescendant={activeId}
              aria-invalid={!!problem}
              aria-describedby={help}
              maxLength={96}
              placeholder={name || t('Find by name')}
              value={query ?? name}
              onFocus={() => filter('')}
              onClick={() => {
                if (!open) filter('');
              }}
              onBlur={() => filter(null)}
              onKeyDown={navigate}
              onChange={(event) => filter(event.target.value)}
            />
            <ChevronDown size={16} aria-hidden="true" />
          </span>
        </label>
        <label>
          {t('Code')}
          <input
            aria-label={codeLabel}
            aria-describedby={help}
            aria-invalid={!!problem}
            required
            autoComplete="off"
            spellCheck={false}
            maxLength={6}
            placeholder={kind === 'source' ? 'en' : 'es'}
            value={value}
            onKeyDown={(event) => {
              if (event.key === 'Enter') event.preventDefault();
            }}
            onChange={(event) => change(event.target.value.trim())}
          />
        </label>
        {open && (
          <div className="sop-language-options" onMouseDown={(event) => event.preventDefault()}>
            <ul id={id} role="listbox" aria-label={label}>
              {results.map((row) => {
                const taken = used.includes(row.code);
                return (
                  <li
                    key={row.code}
                    id={id + '-' + row.code}
                    role="option"
                    aria-disabled={taken}
                    aria-selected={value === row.code}
                    data-active={row === current}
                    onClick={() => choose(row.code)}
                  >
                    <span>
                      {row.name}
                      {row.native && (
                        <>
                          {' '}
                          · <bdi lang={row.code}>{row.native}</bdi>
                        </>
                      )}
                    </span>
                    <span>
                      {taken ? t('In use ·') + ' ' : ''}
                      {row.code}
                    </span>
                  </li>
                );
              })}
            </ul>
            {!results.length && (
              <p role="status">{t('No match. Try another name or enter the code.')}</p>
            )}
          </div>
        )}
      </div>
      {problem && (
        <p id={help} role="status" className={value ? 'lean-alert' : 'lean-muted'}>
          {problem}
        </p>
      )}
    </div>
  );
}

export function ReadingLanguage({ choice }: { choice: ReturnType<typeof useReadingLanguage> }) {
  const t = useUiText();
  const { language, languages, source, preferred, missing, remember } = choice;
  const prompt = missing && instructionLabels(missing);
  return (
    <div className="sop-reading-language">
      <label>
        {t('Language')}
        <select value={language} onChange={(event) => choice.select(event.target.value)}>
          {languages.map((code) => (
            <option value={code} key={code}>
              {languageOption(code).label} · {code}
              {code === source && ' ' + t('· Source')}
            </option>
          ))}
        </select>
      </label>
      {remember && (
        <>
          {missing ? (
            <p className="lean-alert" role="status">
              {languageOption(missing).label} {t('is unavailable for this revision. Showing the')}{' '}
              {languageName(language)} {language === source ? t('source') : t('translation')}.
              {prompt && prompt.locale !== 'en' && (
                <span lang={prompt.locale}> {prompt.unavailable}</span>
              )}
            </p>
          ) : preferred ? (
            <small role="status">
              {t('Preferred on this computer ·')} {languageName(preferred)}
            </small>
          ) : (
            <small>{t('For approved instructions on this computer')}</small>
          )}
          <div className="lean-actions">
            {preferred !== language && (
              <button type="button" className="lean-link" onClick={() => remember(language)}>
                {t('Remember this language')}
              </button>
            )}
            {preferred && (
              <button type="button" className="lean-link" onClick={() => remember(undefined)}>
                {t('Forget preference')}
              </button>
            )}
          </div>
          {choice.failed && (
            <p role="alert" className="lean-alert">
              {t(
                'Could not change the preference on this computer. You can still choose a language here.',
              )}
            </p>
          )}
        </>
      )}
    </div>
  );
}
