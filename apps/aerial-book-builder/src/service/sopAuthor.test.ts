import { expect, it } from 'vitest';
import type { ProcedureContent } from './generated/types.gen';
import {
  answerResult,
  checkContent,
  displayedProcedure,
  moveStep,
  revisionChanges,
} from './procedureWork';
import {
  alignTranslation,
  editSourceStep,
  insertStep,
  plannedTime,
  stepCaptions,
} from './sopAuthor';

const content: ProcedureContent = {
  procedure_id: 'SET-A',
  title: 'Check seals',
  language: 'en',
  station: 'Bench 6',
  requires_reverification: true,
  revision_note: 'First sample',
  steps: [
    {
      title: 'Inspect',
      instruction: 'Turn the label up',
      expected: 'Blue mark visible',
      check: { kind: 'pass' },
      critical: true,
      planned_seconds: 15,
      seconds_per_part: 3,
      fields: [{ label: 'Key points', text: 'Blue only' }],
      media: [
        {
          mime: 'image/jpeg',
          size: 1350,
          sha256: '2'.repeat(64),
          role: 'good',
          alt: 'Mark in place',
        },
      ],
    },
    {
      title: 'Sort',
      instruction: 'Read the size',
      expected: 'Size known',
      check: { kind: 'choice', options: ['Small', 'Large'] },
    },
  ],
  translations: [
    {
      language: 'es',
      title: 'Ver sellos',
      steps: [
        {
          title: 'Revisar',
          instruction: 'Gire la etiqueta',
          expected: 'Marca azul visible',
          fields: [{ label: 'Clave', text: 'Solo azul' }],
          captions: ['Marca correcta'],
        },
        {
          title: 'Clasificar',
          instruction: 'Lea el tamaño',
          expected: 'Tamaño conocido',
          choices: ['Chico', 'Grande'],
        },
      ],
    },
  ],
};

it('copies and inserts with translated evidence and time still on the right step', () => {
  const copy = insertStep(content, 2, 0);
  expect(copy.steps).toHaveLength(3);
  expect(plannedTime(copy.steps, 5)).toBe(60);
  const moved = moveStep(copy, 2, 1);
  const display = displayedProcedure(moved, 'es');
  expect(display.steps[1].fields?.[0].text).toBe('Solo azul');
  expect(display.steps[1].media?.[0].alt).toBe('Marca correcta');
  expect(display.steps[2].choices).toEqual(['Chico', 'Grande']);
  expect(checkContent(moved)).toBeNull();
  expect(insertStep(content, 1).translations?.[0].steps[1].title).toBe('');
  expect(content.steps).toHaveLength(2);
});

it('realigns media captions and custom text without silently labeling new media', () => {
  const first = content.steps[0];
  const extra = {
    ...first.media![0],
    alt: 'Overhang',
    role: 'bad' as const,
    sha256: '4'.repeat(64),
  };
  const updated = editSourceStep(content, 0, {
    media: [extra, ...first.media!],
    fields: [...first.fields!, { label: 'Why', text: 'Fit' }],
  });
  const translated = updated.translations![0].steps[0];
  expect(translated.captions).toEqual(['', 'Marca correcta']);
  expect(translated.fields?.[1].text).toBe('');
  expect(checkContent(updated)).toMatch(/es.*Step 1/);
  expect(stepCaptions(first)).toEqual(['Mark in place']);
  expect(alignTranslation({}, first).captions).toEqual(['']);
  expect(revisionChanges(content, updated)).toContain('Step 1 · Media');
});

it('checks required evidence choices and flags invalid critical steps before upload', () => {
  expect(answerResult(content.steps[1].check, 'Large')).toBe('pass');
  expect(answerResult(content.steps[1].check, 'Grande')).toBe('missing');
  expect(answerResult({ kind: 'confirm' }, 'confirmed')).toBe('pass');
  expect(answerResult({ kind: 'confirm' }, 'pass')).toBe('missing');
  expect(checkContent(editSourceStep(content, 0, { check: null }))).toMatch(/critical/i);
  expect(
    checkContent(editSourceStep(content, 1, { link: { procedure_id: 'SET-A', revision: '1' } })),
  ).toMatch(/different/i);
});
