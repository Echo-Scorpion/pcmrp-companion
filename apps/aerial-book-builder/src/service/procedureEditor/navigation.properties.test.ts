import { expect, it } from 'vitest';
import { uiText } from '../interfaceLanguage';
import { contentIssue } from '../procedureWork';
import { editField, translationFields } from '../procedureLanguage/translationReview';
import { exampleDraft } from './examples';
import { correctionFor, hasTranslationText, outlineCommand } from './navigation';

it('returns a localized save correction for the actual source field even when every title is the same', () => {
  for (const language of ['en', 'es'] as const)
    for (const count of [1, 3, 40]) {
      const t = uiText(language);
      const content = exampleDraft(count, 1);
      content.steps.forEach((step) => {
        step.title = 'Step 7 · Paso 1';
      });
      function target() {
        const issue = contentIssue(content, t);
        expect(issue).not.toBeNull();
        return correctionFor(content, issue!, t)?.target;
      }
      for (const [field, control] of [
        ['procedure_id', 'id'],
        ['title', 'title'],
        ['station', 'station'],
        ['revision_note', 'note'],
      ] as const) {
        const old = content[field];
        content[field] = '';
        expect(target()).toEqual({ field: control });
        content[field] = old;
      }
      for (const n of new Set([0, Math.floor(count / 2), count - 1])) {
        const original = content.steps[n];
        for (const [step, field] of [
          [{ ...original, title: ' ' }, 'step-title'],
          [{ ...original, instruction: '' }, 'instruction'],
          [{ ...original, expected: '' }, 'expected'],
          [{ ...original, warning: ' ' }, 'warning'],
          [{ ...original, fields: [{ label: '', text: 'Keep' }] }, 'heading-0'],
          [{ ...original, fields: [{ label: 'Why', text: '' }] }, 'detail-0'],
          [{ ...original, check: null }, 'check'],
          [{ ...original, check: { ...original.check!, minimum: 'x' } }, 'minimum'],
          [{ ...original, check: { ...original.check!, maximum: 'x' } }, 'maximum'],
          [{ ...original, check: { ...original.check!, unit: '' } }, 'unit'],
        ] as const) {
          content.steps[n] = { ...original, ...step, fields: step.fields?.slice() };
          expect(target()).toEqual({ step: n, field });
        }
        content.steps[n] = original;
      }
      expect(contentIssue(content, t)).toBeNull();
    }
});

it('preserves the language, row and original source when a translated field stops a save', () => {
  const content = exampleDraft(3, 8);
  const t = uiText('es');
  const initial = structuredClone(content);
  for (const [language, local] of content.translations!.entries()) {
    const rows = translationFields(content, local);
    for (const { index } of rows) {
      const temporary = editField(content, local, index, '');
      const draft = {
        ...content,
        translations: content.translations!.map((item, at) => (at === language ? temporary : item)),
      };
      const issue = contentIssue(draft, t);
      expect(issue?.translation).toBe(language);
      expect(correctionFor(draft, issue!, t)?.target).toEqual({
        language,
        field: 'translation-' + index,
      });
    }
  }
  expect(content).toEqual(initial);
});

it('navigates every outline slot without reordering unless the author uses the move shortcut', () => {
  for (let count = 1; count <= 40; count++)
    for (let at = 0; at < count; at++) {
      const first = 0,
        last = count - 1;
      const up = at === first ? at : at - 1;
      const down = at === last ? at : at + 1;
      const press = (key: string, options = {}) => outlineCommand(count, at, { key, ...options });
      expect(press('Home')).toEqual({ move: false, to: first });
      expect(press('End')).toEqual({ move: false, to: last });
      for (const [key, to] of [
        ['ArrowUp', up],
        ['ArrowDown', down],
      ] as const) {
        expect(press(key)).toEqual({ move: false, to });
        expect(press(key, { altKey: true })).toEqual({ move: true, to });
        for (const extra of ['ctrlKey', 'metaKey', 'shiftKey'])
          expect(press(key, { altKey: true, [extra]: true })).toBeUndefined();
      }
      for (const key of ['Tab', 'Enter', ' ', 'Escape', 'Home', 'End'])
        expect(press(key, { altKey: true })).toBeUndefined();
    }
});

it('asks before discarding any translated words including just a choice, caption or detail', () => {
  const blank = {
    language: 'es',
    title: '',
    steps: [{ title: '', instruction: '', expected: '' }],
  };
  expect(hasTranslationText(blank)).toBe(false);
  expect(hasTranslationText({ ...blank, title: 'Título' })).toBe(true);
  for (const extra of [
    { title: 'Paso' },
    { instruction: 'Coloque' },
    { expected: 'Listo' },
    { warning: 'Pare' },
    { choices: ['', 'Azul'] },
    { captions: ['Imagen'] },
    { fields: [{ label: 'Clave', text: '' }] },
    { fields: [{ label: '', text: 'Vertical' }] },
  ])
    expect(
      hasTranslationText({ ...blank, steps: [blank.steps[0], { ...blank.steps[0], ...extra }] }),
    ).toBe(true);
});
