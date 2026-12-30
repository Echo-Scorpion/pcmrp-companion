import { expect, it } from 'vitest';
import { newProcedure } from '../procedureWork';
import { applyLayout, headingsFrom, layouts } from './layout';

it('reuses only detail headings from an authored step without carrying over any work or evidence', () => {
  const draft = newProcedure({});
  const prior = {
    ...draft.steps[0],
    title: 'Use fixture 824',
    fields: [{ label: 'Fixture', text: 'Restricted measurement' }],
    critical: true,
    check: { kind: 'pass' as const },
    warning: 'Private warning',
    photo: { mime: 'image/png' as const, data: 'Private image', alt: 'Restricted area' },
    document_source: { code: 'RESTRICTED', revision: '2', page: 4, sha256: 'e'.repeat(64) },
  };
  expect(headingsFrom(prior)).toEqual({ title: '', headings: ['Fixture'] });
});

it('starts an inspection with editable headings and leaves all work and limits for the author', () => {
  const draft = newProcedure({ partNumber: 'PLATE-6' });
  const result = applyLayout(draft, [layouts.inspection]);
  expect(result.at).toBe(0);
  expect(result.draft.part_number).toBe('PLATE-6');
  expect(result.draft.steps).toEqual([
    {
      title: 'Inspection',
      instruction: '',
      expected: '',
      warning: null,
      fields: [
        { label: 'Inspection point', text: '' },
        { label: 'Acceptance criteria', text: '' },
      ],
    },
  ]);
  expect(draft.steps[0].title).toBe('');
});

it('keeps prior checks, document pages and translated text when appending a customized sequence', () => {
  const draft = newProcedure({});
  const original = {
    ...draft.steps[0],
    title: 'Fixture',
    critical: true,
    require_photo: true,
    check: { kind: 'pass' as const },
    document_source: { code: 'DW-7', revision: '1', page: 1, sha256: 'f'.repeat(64) },
  };
  draft.steps = [original, draft.steps[0]];
  const authored = [
    { ...draft.steps[1], title: 'Montaje' },
    { ...draft.steps[1], title: 'Medir' },
  ];
  draft.translations = [{ language: 'es', title: 'Soporte', steps: authored }];
  const result = applyLayout(draft, [
    layouts.safety,
    layouts.setup,
    { title: 'Fit', headings: ['Gauge'] },
  ]);
  expect(result.at).toBe(2);
  expect(result.draft.steps.slice(0, 2)).toEqual(draft.steps);
  expect(result.draft.steps.slice(2).map((step) => step.title)).toEqual(['Safety', 'Setup', 'Fit']);
  const translated = result.draft.translations![0].steps;
  expect(translated.slice(0, 2)).toEqual(authored);
  expect(translated).toHaveLength(5);
  expect(translated[4]).toMatchObject({ title: '', fields: [{ label: '', text: '' }] });
  expect(result.draft.steps[4].fields).toEqual([{ label: 'Gauge', text: '' }]);
});

it('keeps the entire draft intact when prompts or available positions prevent insertion', () => {
  const full = newProcedure({});
  full.steps = Array.from({ length: 40 }, (_, i) => ({ ...full.steps[0], title: 'Task ' + i }));
  expect(() => applyLayout(full, [layouts.setup])).toThrow(/40 steps/);
  const draft = newProcedure({});
  for (const headings of [['Tool', ' tool '], [''], ['1', '2', '3', '4', '5'], ['Two\nlines']])
    expect(() => applyLayout(draft, [{ title: 'Test', headings }])).toThrow(/heading/);
  expect(() => applyLayout(draft, [])).toThrow(/layout/);
  expect(() => applyLayout(draft, [{ title: '', headings: [] }])).toThrow(/title/);
  draft.translations = [{ title: 'Manuel', language: 'fr', steps: [] }];
  expect(() => applyLayout(draft, [layouts.setup])).toThrow(/translations/);
  expect(full.steps[39].title).toBe('Task 39');
});
