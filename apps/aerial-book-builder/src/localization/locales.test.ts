import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { interfaceLocales, isLocale, languageDirection, deviceLocale } from './locales';
import { LocaleChoice } from './LocaleChoice';
import { core } from './core';
import { labelFor } from '../capture/labels';
import { uiText } from '../service/interfaceLanguage';
import { handheldText } from '../handheld/labels';

const expected = 'en es pt de uk nl it pl vi zh sk ht no fr km ja ar si fil th my'.split(' ');

describe('interface languages', () => {
  it('offers each advertised language in its own script with a right-to-left Arabic option', () => {
    expect(Object.keys(interfaceLocales)).toEqual(expected);
    expect(languageDirection('ar')).toBe('rtl');
    for (const code of expected) {
      if (!isLocale(code)) throw Error(code);
      const markup = renderToStaticMarkup(
        createElement(LocaleChoice, { language: code, choose: () => {}, label: 'Language' }),
      );
      expect(markup.match(/<option /g)).toHaveLength(expected.length);
      expect(markup).toContain('lang="' + code + '"');
      expect(markup).toContain(interfaceLocales[code]);
      expect(markup).toContain('dir="' + languageDirection(code) + '"');
      if (code !== 'ar') expect(languageDirection(code)).toBe('ltr');
    }
  });

  it('preserves only approved choices and maps regional browser suggestions without storing anything', () => {
    expect(deviceLocale('pt-BR')).toBe('pt');
    expect(deviceLocale('nb-NO')).toBe('no');
    expect(deviceLocale('tl-PH')).toBe('fil');
    expect(deviceLocale('zh-CN')).toBe('zh');
    expect(deviceLocale('xx')).toBe('en');
    for (const code of [
      null,
      '',
      {},
      'constructor',
      '__proto__',
      'es/',
      'AR',
      'ar-SA',
      'toString',
      'en\n',
    ])
      expect(isLocale(code)).toBe(false);
  });

  it('keeps navigation and action sentences usable on desktop and handheld, with exact labels only', () => {
    for (const code of expected) {
      if (!isLocale(code)) throw Error(code);
      const t = uiText(code);
      if (code !== 'en') {
        expect(t('Change interface language')).not.toBe('Change interface language');
        expect(t('New procedure')).not.toBe('New procedure');
        expect(t('Save')).not.toBe('Save');
        expect(handheldText(code).t('Check access again')).not.toBe('Check access again');
      }
      if (code === 'en' || code === 'es') continue;
      const entries = Object.entries(core[code]);
      expect(entries.length).toBeGreaterThanOrEqual(2523);
      expect(Object.keys(core[code])).toEqual(Object.keys(core.pt));
      expect(uiText(code)).toBe(t);
      const tokens = (value: string) => (value.match(/\{\w+\}/g) ?? []).sort().join('|');
      const invalid = entries.filter(
        ([source, translated]) =>
          !translated.trim() ||
          /[\p{Cc}\p{Cs}\u202A-\u202E\u2066-\u2069\uFFFD]/u.test(translated.replaceAll('\n', '')) ||
          source.split('\n').length !== translated.split('\n').length ||
          tokens(source) !== tokens(translated),
      );
      expect(invalid, code).toEqual([]);
      expect(t('Save guided ZIP')).toContain('ZIP');
      expect(t('Review hold')).not.toBe('Review hold');
      expect(t('Confirm bin refilled')).not.toBe('Confirm bin refilled');
      expect(t('Check training')).not.toBe('Check training');
      expect(
        t('Inspect the clip.\nExpected: The mark lines up with the slot.\n\nRecord the reading.'),
      ).toContain('\nExpected: ');
      expect(
        t(
          'Use up to 31 letters, numbers, periods, underscores or hyphens. Start with a letter or number.',
        ),
      ).toContain('31');
      expect(labelFor(code, 'clear')).not.toBe('Clear this phone');
      expect(handheldText(code).t('I am')).not.toBe('I am');
    }
  });
});

it('distinguishes waiting, renewal today, a changed session and a partial refill in every language', () => {
  const wait = 'Waiting for a trainer. Show your work to a Skills supervisor.';
  const more =
    'Waiting for a trainer. Show your work to a Skills supervisor. You can work on another item while you wait.';
  const today = 'Arrange a renewal today.';
  const changed =
    'This assignment changed. Check the new dates and sign again if you still want to make a change.';
  for (const language of expected) {
    if (!isLocale(language)) throw Error(language);
    const t = uiText(language);
    for (const key of [wait, more, today, changed, 'Record placement'] as const) {
      expect.soft(t(key).trim().length, language).toBeGreaterThan(0);
      if (language !== 'en') expect.soft(t(key), language + ' ' + key).not.toBe(key);
    }
    expect(t(wait), language).not.toBe(t(more));
    expect(t(today), language).not.toBe(t('Arrange a renewal before'));
    expect(t('Record placement'), language).not.toBe(t('Confirm bin refilled'));
  }
});
