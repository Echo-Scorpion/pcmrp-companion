import { expect, it } from 'vitest';
import type { ProcedureResponse } from '../generated/types.gen';
import { approvedReading, linkProblem } from './reading';

it('prevents cycles into any open revision and never treats a broken revision as a station lookup', () => {
  const parent = { procedure_id: 'INS-10', revision: '3' };
  const trail = [parent, link];
  expect(linkProblem(parent, trail)).toBe('cycle');
  expect(linkProblem({ ...link }, trail)).toBe('cycle');
  expect(linkProblem({ ...link, revision: '2' }, trail)).toBeUndefined();
  for (const revision of ['', '0', '2.5', 'LATEST', '9999999999999999999'])
    expect(linkProblem({ ...link, revision }, [])).toBe('unavailable');
  expect(linkProblem({ ...link, procedure_id: '../OTHER' }, [])).toBe('unavailable');
  const detail = reference();
  detail.current!.revision = '5';
  expect(approvedReading(link, detail, 'en')).toBeNull();
});

const link = { procedure_id: 'GAUGE', revision: '6' };
const original = { title: 'Set the stop', instruction: 'Read the mark.', expected: 'Mark A' };
function reference() {
  const selected = { ...link, status: 'approved', languages: ['en', 'es'] };
  return {
    selected,
    current: { ...selected, revision: '9' },
    content: {
      procedure_id: 'GAUGE',
      language: 'en',
      title: 'Set the gauge',
      steps: [original],
      translations: [
        {
          language: 'es',
          title: 'Preparar el calibre',
          steps: [{ title: 'Ajustar el tope', instruction: 'Lea la marca.', expected: 'Marca A' }],
        },
      ],
    },
    held: false,
  } as unknown as ProcedureResponse;
}

it('displays only the exact approved reference and shows a newer approval without substituting it', () => {
  const detail = reference();
  expect(approvedReading(link, detail, 'en')).toMatchObject({
    language: 'en',
    title: 'Set the gauge',
    newer: '9',
    steps: [original],
  });
  for (const bad of [
    { ...detail, selected: { ...detail.selected, revision: '9' } },
    { ...detail, selected: { ...detail.selected, status: 'draft' as const } },
    { ...detail, selected: { ...detail.selected, procedure_id: 'OTHER' } },
    { ...detail, content: { ...detail.content, procedure_id: 'OTHER' } },
    { ...detail, current: null },
    { ...detail, current: { ...detail.current!, procedure_id: 'OTHER' } },
    { ...detail, current: { ...detail.current!, status: 'returned' as const } },
  ])
    expect(approvedReading(link, bad, 'en')).toBeNull();
});

it('keeps the requested language independent and falls back visibly if that copy is unavailable', () => {
  const detail = reference();
  expect(approvedReading(link, detail, 'es')).toMatchObject({
    language: 'es',
    missing: false,
    title: 'Preparar el calibre',
    steps: [{ title: 'Ajustar el tope' }],
  });
  expect(approvedReading(link, detail, 'fr')).toMatchObject({
    language: 'en',
    missing: true,
    title: 'Set the gauge',
    languages: ['en', 'es'],
  });
  detail.content.translations![0].steps = [];
  expect(approvedReading(link, detail, 'es')).toMatchObject({
    language: 'en',
    missing: true,
    languages: ['en'],
  });
  expect(detail.content.language).toBe('en');
});
