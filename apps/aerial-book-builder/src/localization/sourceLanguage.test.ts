import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Details } from '../procedureMobile/Details';
import { UiLanguageContext, uiText } from '../service/interfaceLanguage';
import { newProcedure } from '../service/procedureWork';
import type { SopReviewers } from '../service/generated/types.gen';
import { localeCodes, type InterfaceLocale } from './locales';

function author(language: string, ui: InterfaceLocale) {
  const draft = { ...newProcedure({}), title: 'Keep UTF-8 + 442046', language };
  return renderToStaticMarkup(
    createElement(
      UiLanguageContext.Provider,
      { value: ui },
      createElement(Details, {
        draft,
        view: {} as SopReviewers,
        location: { site: '', folder: '', tags: '' },
        change: () => {
          throw Error('Changing the page language must not edit content.');
        },
        place: () => {},
        start: () => {},
      }),
    ),
  );
}

describe('phone source language remains independent from interface choice', () => {
  it('keeps each authoring choice visibly selected through a language switch, including an existing regional tag', () => {
    for (const code of [...localeCodes, 'pt-BR']) {
      for (const ui of ['ar', 'es'] as const) {
        const markup = author(code, ui);
        expect(markup).toContain('Keep UTF-8 + 442046');
        expect(markup).toMatch(new RegExp('<option[^>]*value="' + code + '"[^>]*selected'));
      }
    }
  });
  it('exposes site-copy close, form choices and signed names through the language lookup', () => {
    expect(uiText('es')('Close site copy')).toBe('Cerrar copia entre plantas');
    expect(uiText('de')('Step title')).toBe('Schritttitel');
    expect(uiText('fr')('Sign in with {provider}')).toContain('{provider}');
  });
});
