import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { newProcedure } from '../procedureWork';
import { WritingDialog } from '../procedureWriting/WritingDialog';
import { UiLanguageContext, uiText } from '../interfaceLanguage';
import { issueText } from '../interfaceLanguage/issue';
import { chooseModel } from './model';
import { LocalModels } from './useModel';

it('displays disabled on-device options without invoking adapters or accepting a suggestion on open', () => {
  const draft = newProcedure({});
  draft.steps[0].instruction = 'Inspect the clip.';
  const adapter = { availability: vi.fn(), generate: vi.fn() };
  const html = renderToStaticMarkup(
    createElement(
      LocalModels.Provider,
      { value: [adapter] },
      createElement(WritingDialog, { draft, active: 0, close: vi.fn(), apply: vi.fn() }),
    ),
  );
  expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Polish with on-device AI/);
  expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Explain the photo/);
  expect(html).toContain('Key points');
  expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Apply to step 1/);
  expect(adapter.generate).not.toHaveBeenCalled();
});

it('keeps the source instruction intact while displaying Spanish writing guidance and local model status', () => {
  const draft = newProcedure({});
  draft.steps[0].instruction = 'Inspect it carefully.';
  const adapter = { availability: vi.fn(), generate: vi.fn() };
  const html = renderToStaticMarkup(
    createElement(
      UiLanguageContext.Provider,
      { value: 'es' },
      createElement(
        LocalModels.Provider,
        { value: [adapter] },
        createElement(WritingDialog, { draft, active: 0, close: vi.fn(), apply: vi.fn() }),
      ),
    ),
  );
  expect(html).toContain('Inspect it carefully.');
  expect(html).toContain('“carefully” · Describa el método o cite la especificación.');
  expect(html).toContain('Buscando un modelo disponible en este dispositivo…');
  expect(html).toContain('Agregue un campo Key points con una línea de texto.');
  expect(adapter.generate).not.toHaveBeenCalled();
});

it('keeps model availability localizable without any new adapter call', async () => {
  const adapter = { availability: vi.fn(async () => 'unavailable' as const), generate: vi.fn() };
  const selection = await chooseModel([adapter], {
    kind: 'translate',
    language: 'en',
    target: 'es-MX',
  });
  expect(selection.issue).toBeDefined();
  expect(issueText(selection.issue!, uiText('es'))).toContain('de en a es-MX no está disponible');
  expect(issueText(selection.issue!, uiText('en'))).toBe(selection.reason);
  expect(adapter.availability).toHaveBeenCalledTimes(1);
  expect(adapter.generate).not.toHaveBeenCalled();
});
