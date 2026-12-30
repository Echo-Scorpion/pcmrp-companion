import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { TranslationFields } from '../procedureLanguage/TranslationFields';
import { translationFields } from '../procedureLanguage/translationReview';
import { FormattedField } from './FormattedField';

it('keeps a native plain textarea and a collapsed format control with the original label', () => {
  const html = renderToStaticMarkup(
    createElement(FormattedField, {
      label: 'Instruction',
      value: 'A <button> literal',
      rows: 3,
      id: 'test-field',
      change: () => {},
    }),
  );
  expect(html).toContain('for="test-field"');
  expect(html).toContain('<textarea');
  expect(html).toContain('A &lt;button&gt; literal');
  expect(html).toContain('aria-expanded="false"');
  expect(html).not.toContain('contenteditable');
});

it('offers translation formatting only on paragraphs and flags a change in source emphasis', () => {
  const step = {
    title: 'Check',
    instruction: 'Set 12 mm',
    warning: 'Stop at 14 mm.',
    expected: '12 mm',
    fields: [{ label: 'Key point', text: 'Use G-3' }],
  };
  const local = {
    title: 'Vérification',
    language: 'fr',
    steps: [
      {
        title: 'Mesurer',
        instruction: 'Régler 12 mm',
        warning: 'Arrêter à 14 mm.',
        expected: '12 mm',
        fields: [{ label: 'Point clé', text: 'Utiliser G-3' }],
      },
    ],
  };
  const old = {
    procedure_id: 'FR-2',
    title: 'Test',
    station: 'A',
    steps: [step],
    language: 'en',
    revision_note: 'Test',
    requires_reverification: true,
    translations: [local],
  };
  const draft = {
    ...old,
    steps: [{ ...step, instruction_marks: [{ start: 4, text: '12 mm', style: 'bold' as const }] }],
  };
  const fields = translationFields(draft, local, old);
  const html = renderToStaticMarkup(
    createElement(TranslationFields, { draft, local, fields, apply: () => {} }),
  );
  expect(html.match(/class="sop-text-field"/g)).toHaveLength(3);
  expect(html).toContain('The source emphasis changed');
  expect(html).toContain('Set <strong>12 mm</strong>');
  expect(html).toContain('Stop at 14 mm.');
});
