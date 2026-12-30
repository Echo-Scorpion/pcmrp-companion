import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import type { ProcedureContent, ProcedureTranslation } from '../generated/types.gen';
import { IllustratedStep } from '../ProcedureSheet';
import { editField, needsCheck, translationFields } from '../procedureLanguage/translationReview';
import { checkContent, displayedProcedure, revisionChanges } from '../procedureWork';
import { acceptWriting, reviewStep } from '../procedureWriting/writing';
import { readTranslation, translationBook } from '../sopTranslation';
import { coverSuggestions } from '../sopCoverWork';

const local: ProcedureTranslation = {
  language: 'es',
  title: 'Ajuste',
  steps: [
    {
      title: 'Medir',
      instruction: 'Medir 12 mm.',
      expected: '12 mm',
      warning: 'Parar si falta.',
      fields: [{ label: 'Equipo', text: 'G-3' }],
    },
  ],
};
const draft: ProcedureContent = {
  procedure_id: 'INS-5',
  station: 'Fixture',
  title: 'Check gap',
  revision_note: 'Test formatting',
  language: 'en',
  requires_reverification: true,
  translations: [local],
  steps: [
    {
      title: 'Measure',
      instruction: 'Check 12 mm.\n**Literal** <a href="file:///secret">click</a>',
      instruction_marks: [{ start: 6, text: '12 mm', style: 'both' }],
      expected: '12 mm',
      expected_marks: [{ start: 0, text: '12', style: 'bold' }],
      warning: 'Stop if missing.',
      fields: [
        { label: 'Tools', text: 'G-3', marks: [{ start: 0, text: 'G-3', style: 'italic' }] },
      ],
    },
  ],
};

it.each([false, true])(
  'renders only trusted inline elements from exact source text (paper %s)',
  (paper) => {
    const html = renderToStaticMarkup(
      createElement(IllustratedStep, {
        step: draft.steps[0],
        index: 0,
        language: 'en',
        paper,
      }),
    );
    expect(html).toContain('Check <strong><em>12 mm</em></strong>.\n**Literal** &lt;a href=');
    expect(html).not.toContain('<a ');
    expect(html).toContain('<strong>12</strong> mm');
    expect(html).toContain('<em>G-3</em>');
    expect(html).toContain('Stop if missing.');
    expect(coverSuggestions(draft, 4)[0].text).toBe('G-3');
  },
);

it('shows formatting changes in review and fails safely on stale emphasis', () => {
  const old = structuredClone(draft);
  delete old.steps[0].instruction_marks;
  delete old.steps[0].expected_marks;
  expect(revisionChanges(old, draft)).toEqual([
    'Step 1 · Instruction formatting',
    'Step 1 · Expected result formatting',
  ]);
  expect(checkContent(draft)).toBeNull();
  const bad = structuredClone(draft);
  bad.steps[0].fields![0].marks![0].text = 'G-9';
  expect(checkContent(bad)).toMatch(/Step 1.*formatting/i);
  const html = renderToStaticMarkup(
    createElement(IllustratedStep, {
      step: bad.steps[0],
      index: 0,
      language: 'en',
    }),
  );
  expect(html).toContain('G-3');
  expect(html).not.toContain('G-9');
});

it('reviews source-only emphasis changes with the translator and keeps target selections independent', () => {
  const previous = structuredClone(draft);
  delete previous.steps[0].expected_marks;
  const fields = translationFields(draft, local, previous);
  const expected = fields.find((row) => row.field === 'Expected result')!;
  const step = displayedProcedure(draft, 'es').steps[0];
  expect(step.expected_marks).toBeUndefined();
  expect(step.instruction_marks).toBeUndefined();
  expect(step.fields![0].marks).toBeUndefined();
  expect(needsCheck(expected)).toBe(true);
  expect(expected.difference).toBeUndefined();
  const emphasis = [{ start: 3, text: 'mm', style: 'italic' as const }];
  const revised = editField(draft, local, expected.index, '12 mm', emphasis);
  expect(revised.steps[0].expected_marks).toEqual(emphasis);
  const changed = editField(draft, revised, expected.index, '13 mm');
  expect(changed.steps[0].expected_marks).toBeUndefined();
  expect(translationFields(draft, changed)[expected.index].difference).toEqual({
    before: ['12', 'mm'],
    after: ['13', 'mm'],
  });
  expect(draft.steps[0].expected_marks![0].text).toBe('12');
});

it('drops only changed workbook emphasis without putting formatting data in text cells', async () => {
  const saved = structuredClone(local);
  saved.steps[0].instruction_marks = [{ start: 0, text: 'Medir', style: 'italic' }];
  saved.steps[0].fields![0].marks = [{ start: 0, text: 'G-3', style: 'bold' }];
  const file = await translationBook(draft, saved);
  const sheets = file.sheets.map((sheet) => ({
    name: sheet.name,
    rows: [sheet.columns.map(String), ...sheet.rows.map((row) => row.map(String))],
  }));
  const words = sheets[0].rows.find((row) => row[1] === 'Instruction')!;
  expect(words.slice(2)).toEqual([draft.steps[0].instruction, 'Medir 12 mm.']);
  words[3] = 'Revisar 12 mm.';
  const reopened = await readTranslation(draft, saved, sheets);
  expect(reopened.steps[0].instruction_marks).toBeUndefined();
  expect(reopened.steps[0].fields![0].marks).toEqual(saved.steps[0].fields![0].marks);
  expect(saved.steps[0].instruction_marks[0].text).toBe('Medir');
});

it('keeps emphasis with original wording and clears it only where writing assistance replaces text', () => {
  const source = structuredClone(draft);
  source.steps[0].instruction = 'Please utilize gauge A-9.';
  source.steps[0].instruction_marks = [{ start: 7, text: 'utilize', style: 'bold' }];
  const review = reviewStep(source, 0);
  const accept = (wording: number) =>
    acceptWriting(source, review, [{ wording, title: false }]).content.steps[0];
  expect(accept(0).instruction_marks).toEqual(source.steps[0].instruction_marks);
  const changed = accept(1);
  expect(changed.instruction).toContain('gauge A-9.');
  expect(changed.instruction_marks).toBeUndefined();
  expect(changed.expected_marks).toEqual(source.steps[0].expected_marks);
});
