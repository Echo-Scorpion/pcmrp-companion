import { expect, it } from 'vitest';
import { newProcedure, newStep } from '../procedureWork';
import { checkCover } from '../sopCoverWork';
import type { ProcedureContent } from '../generated/types.gen';
import { fromWord, fromSteps, mergeNotes } from './cover';

const draft: ProcedureContent = {
  ...newProcedure({}),
  paper: {
    cover: true,
    cover_notes: {
      language: 'en',
      sections: [{ position: 1, heading: 'Purpose', text: 'Retain.' }],
    },
  },
  steps: [
    {
      ...newStep(),
      title: 'Align',
      warning: 'Hold fixture.',
      expected: '12.50 mm',
      check: { kind: 'pass' },
      fields: [{ label: 'Tools', text: 'Gauge 0041' }],
    },
  ],
};
it('prepares seven editable Word sections and replaces only the chosen positions', () => {
  const sections = fromWord(
    Array.from({ length: 7 }, (_, index) => 'Heading ' + (index + 1) + '\tCheck 004' + index + '.'),
  );
  expect(sections).toHaveLength(7);
  const notes = mergeNotes(draft, sections.slice(1));
  expect(notes.sections[0]).toEqual(draft.paper!.cover_notes!.sections[0]);
  expect(notes.sections[6]).toEqual({ heading: 'Heading 7', text: 'Check 0046.', position: 7 });
  expect(draft.paper!.cover_notes!.sections).toHaveLength(1);
  expect(fromWord(['Tools', 'Gauge 0041', 'Expected', '12.50 mm'])).toEqual([
    { position: 1, heading: 'Tools', text: 'Gauge 0041' },
    { position: 2, heading: 'Expected', text: '12.50 mm' },
  ]);
});
it('keeps generated notes traceable to exact steps and blocks stale wording before acceptance and approval', () => {
  const options = fromSteps(draft);
  expect(options.map((item) => item.position)).toEqual([1, 4, 5, 6]);
  expect(options.find((item) => item.position === 4)).toMatchObject({
    text: 'Gauge 0041',
    quote: { step: 1, field: 'detail', label: 'Tools' },
  });
  const notes = mergeNotes(draft, options);
  const changed = {
    ...draft,
    steps: [{ ...draft.steps[0], warning: 'Changed.' }],
    paper: { ...draft.paper, cover_notes: notes },
  };
  expect(checkCover(changed)).toContain('source changed');
  expect(() => mergeNotes(changed, options)).toThrow(/source changed/);
  expect(() => mergeNotes(draft, [{ heading: 'PURPOSE', position: 2, text: 'Other.' }])).toThrow(
    /different/,
  );
});
it('never truncates an odd pair, extra table column, eighth section or invalid heading', () => {
  for (const rows of [
    [],
    ['Title'],
    ['A\tB\tC'],
    ['A\tB\t'],
    ['\tA\tB'],
    ['A\tB', 'C'],
    ['A\tB', '\t'],
    Array(8).fill('Heading\tBody'),
    ['a'.repeat(97), 'Body'],
    ['A', 'x'.repeat(1201)],
  ])
    expect(() => fromWord(rows)).toThrow();
  expect(() => mergeNotes(draft, [])).toThrow();
  expect(() => mergeNotes({ ...draft, language: 'es' }, fromWord(['A', 'B']))).toThrow();
});
