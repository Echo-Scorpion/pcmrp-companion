import { expect, it } from 'vitest';
import type { ProcedureContent, ProcedureTranslation } from '../generated/types.gen';
import { alignTranslation } from '../sopAuthor';
import {
  applyTranslations,
  reviewTranslations,
  translationFields,
  nextField,
  editField,
} from './translationReview';

const draft: ProcedureContent = {
  procedure_id: 'TEST-2',
  title: 'Inspect the clip',
  station: 'Training bench',
  language: 'en',
  requires_reverification: true,
  revision_note: 'Practice',
  steps: [
    {
      title: 'Check alignment',
      instruction: 'Set stop A-12 to 5 mm.',
      expected: 'The marks line up.',
      warning: 'Wear gloves.',
      fields: [{ label: 'Reason', text: 'Avoid damage.' }],
      photo: { mime: 'image/png', data: 'test', alt: 'Side view' },
      check: { kind: 'choice', options: ['Blue', 'Yellow'] },
    },
  ],
};
const blank: ProcedureTranslation = {
  title: '',
  language: 'es',
  steps: draft.steps.map((step) => alignTranslation({}, step)),
};
const spanish: ProcedureTranslation = {
  language: 'es',
  title: 'Inspeccionar el clip',
  steps: [
    {
      title: 'Comprobar la alineación',
      instruction: 'Ajustar el tope A-12 a 5 mm.',
      expected: 'Las marcas coinciden.',
      warning: 'Usar guantes.',
      fields: [{ label: 'Motivo', text: 'Evitar daños.' }],
      captions: ['Vista lateral'],
      choices: ['Azul', 'Amarillo'],
    },
  ],
};
const item = {
  procedure_id: 'TEST-1',
  revision: '3',
  status: 'approved' as const,
  languages: ['en', 'es'],
};
const approved = {
  selected: item,
  current: item,
  held: false,
  content: { ...draft, procedure_id: item.procedure_id, translations: [spanish] },
};

it('preserves reviewed target emphasis only for matching source formatting and checks it again before applying', () => {
  const mark = { start: 16, text: 'A-12', style: 'bold' as const };
  const translated = { ...spanish, steps: [{ ...spanish.steps[0], instruction_marks: [mark] }] };
  const reference = { ...approved, content: { ...approved.content, translations: [translated] } };
  const chosen = reviewTranslations(draft, blank, item, reference).filter(
    (row) => row.field === 'Instruction',
  );
  expect(chosen[0].marks).toEqual([mark]);
  expect(
    applyTranslations(draft, blank, item, reference, chosen).steps[0].instruction_marks,
  ).toEqual([mark]);
  expect(() => applyTranslations(draft, blank, item, approved, chosen)).toThrow(/changed/);
  const changed = {
    ...draft,
    steps: [
      {
        ...draft.steps[0],
        instruction_marks: [{ start: 9, text: 'A-12', style: 'italic' as const }],
      },
    ],
  };
  expect(
    reviewTranslations(changed, blank, item, reference).find((row) => row.field === 'Instruction')
      ?.marks,
  ).toBeUndefined();
});

it('previews exact approved phrases for empty fields including captions, details and choices', () => {
  const review = reviewTranslations(draft, { ...blank, title: 'Mi título' }, item, approved);
  expect(review.map((row) => [row.original, row.proposed])).toEqual([
    ['Check alignment', 'Comprobar la alineación'],
    ['Wear gloves.', 'Usar guantes.'],
    ['Set stop A-12 to 5 mm.', 'Ajustar el tope A-12 a 5 mm.'],
    ['The marks line up.', 'Las marcas coinciden.'],
    ['Reason', 'Motivo'],
    ['Avoid damage.', 'Evitar daños.'],
    ['Side view', 'Vista lateral'],
    ['Blue', 'Azul'],
    ['Yellow', 'Amarillo'],
  ]);
});

it('rejects unapproved, outdated, held or mismatched sources even if the text matches', () => {
  for (const candidate of [
    { ...approved, selected: { ...item, status: 'reviewing' as const } },
    { ...approved, selected: { ...item, procedure_id: 'TEST-3' } },
    { ...approved, selected: { ...item, revision: '4' } },
    { ...approved, current: null },
    { ...approved, current: { ...item, revision: '4' } },
    { ...approved, held: true },
    { ...approved, links_changed: [{ procedure_id: 'TEST-4', revision: '2' }] },
    { ...approved, content: { ...approved.content, procedure_id: 'TEST-5' } },
    { ...approved, content: { ...approved.content, language: 'en-CA' } },
    { ...approved, content: { ...approved.content, translations: [spanish, spanish] } },
    { ...approved, content: { ...approved.content, translations: [{ ...spanish, steps: [] }] } },
  ]) {
    expect(() => reviewTranslations(draft, blank, item, candidate)).toThrow(/approved/);
  }
  expect(() => reviewTranslations(draft, { ...blank, language: 'es-MX' }, item, approved)).toThrow(
    /approved/,
  );
  expect(() => reviewTranslations(draft, blank, { ...item, status: 'draft' }, approved)).toThrow(
    /approved/,
  );
});

it('leaves conflicting translations for the author and never guesses at similar phrases', () => {
  const twoSteps = {
    ...approved,
    content: {
      ...approved.content,
      steps: [draft.steps[0], draft.steps[0]],
      translations: [
        { ...spanish, steps: [spanish.steps[0], { ...spanish.steps[0], title: 'Revisar' }] },
      ],
    },
  };
  const changed = { ...draft, steps: [{ ...draft.steps[0], expected: 'The marks line up!' }] };
  const rows = reviewTranslations(changed, blank, item, twoSteps);
  expect(rows.find((r) => r.original === 'Check alignment')).toMatchObject({
    reason: 'conflict',
    proposed: null,
  });
  expect(rows.find((r) => r.field === 'Expected result')).toBeUndefined();
  expect(rows.find((r) => r.field === 'Warning')).toMatchObject({ proposed: 'Usar guantes.' });
});

it('withholds reuse when a value, sign, limit, unit or identifier changed', () => {
  for (const [source, target] of [
    ['Set stop A-12 to 5 mm.', 'Ajustar el tope B-12 a 5 mm.'],
    ['Set stop A-12 to 5 mm.', 'Ajustar el tope A-12 a 5 cm.'],
    ['Set stop A-12 to 5 mm.', 'Ajustar el tope A-12 a 50 mm.'],
    ['Set to 32°F', 'Ajustar a 32°C'],
    ['Keep < 4.5 N·m', 'Mantener > 4.5 N·m'],
    ['Mark -3.2 ± 0.1 mm', 'Marcar 3.2 ± 0.1 mm'],
    ['Hold 3/8 in', 'Sujetar 3/8'],
    ['Use ABC or TR-Red', 'Usar ABD o TR-Red'],
    ['Set 4 psi then 7 psi', 'Ajustar 7 psi y luego 4 psi'],
    ['Set 4 psi then 7 psi', 'Ajustar 4 psi'],
    ['Lift 20kg', 'Levantar 20lb'],
    ['Insert Ø5 + 2', 'Insertar Ø5 − 2'],
  ]) {
    const sourceDraft = { ...draft, title: source };
    const content = {
      ...approved.content,
      title: source,
      steps: [],
      translations: [{ ...spanish, steps: [], title: target }],
    };
    const rows = reviewTranslations(sourceDraft, blank, item, { ...approved, content });
    expect(rows[0], source).toMatchObject({ proposed: null, reason: 'values' });
  }
});

it('allows ordinary translation around unchanged values and protects adjacent code suffixes', () => {
  const source = 'A clip 42X fits in 8 mm.';
  const sourceDraft = { ...draft, title: source };
  const titleOf = (title: string) => {
    const content = { ...approved.content, title: source, translations: [{ ...spanish, title }] };
    return reviewTranslations(sourceDraft, blank, item, { ...approved, content })[0];
  };
  const translated = 'El clip 42X cabe en 8 mm.';
  expect(titleOf(translated).proposed).toBe(translated);
  expect(titleOf('El clip 42Y cabe en 8 mm.').reason).toBe('values');
});

it('applies only the previewed selection to a draft without changing source checks or existing work', () => {
  const local = { ...blank, title: 'My own title' };
  const rows = reviewTranslations(draft, local, item, approved);
  const selected = rows.filter((row) => ['Warning', 'Heading 1', 'Choice 2'].includes(row.field));
  const translated = applyTranslations(draft, local, item, approved, selected);
  expect(translated).toMatchObject({
    title: 'My own title',
    steps: [
      {
        title: '',
        instruction: '',
        warning: 'Usar guantes.',
        fields: [{ label: 'Motivo', text: '' }],
        choices: ['', 'Amarillo'],
      },
    ],
  });
  expect(draft.steps[0].check?.options).toEqual(['Blue', 'Yellow']);
  expect(local.steps[0].fields).toEqual([{ label: '', text: '' }]);
  expect(local.steps[0].warning).toBeNull();

  const edited = { ...local, steps: [{ ...local.steps[0], warning: 'Ya comprobado' }] };
  expect(() => applyTranslations(draft, edited, item, approved, selected)).toThrow(/changed/);
  expect(() =>
    applyTranslations(draft, local, item, approved, [{ ...selected[0], proposed: 'Override' }]),
  ).toThrow(/changed/);
  expect(() =>
    applyTranslations(draft, local, item, { ...approved, current: null }, selected),
  ).toThrow(/approved/);
});

it('points out unchanged translations after an edit, and shows the differing values for manual checks', () => {
  const changed = {
    ...draft,
    title: 'Inspect the new clip',
    steps: [{ ...draft.steps[0], warning: null, instruction: 'Set stop A-12 to 6 mm.' }],
  };
  const original = { ...draft, translations: [spanish] };
  const fields = translationFields(changed, spanish, original);
  expect(fields.filter((f) => f.previous !== undefined).map((f) => f.previous)).toEqual([
    'Inspect the clip',
    'Wear gloves.',
    'Set stop A-12 to 5 mm.',
  ]);
  expect(fields.find((f) => f.field === 'Warning')).toMatchObject({
    required: false,
    value: 'Usar guantes.',
  });
  expect(fields.find((f) => f.field === 'Instruction')?.difference).toEqual({
    before: ['A-12', '6', 'mm'],
    after: ['A-12', '5', 'mm'],
  });
  expect(
    translationFields(changed, { ...spanish, title: 'Comprobar el nuevo clip' }, original)[0]
      .previous,
  ).toBeUndefined();
});

it('moves between required blanks, wraps past the last field and keeps an optional warning editable', () => {
  const noWarning = { ...draft, steps: [{ ...draft.steps[0], warning: null }] };
  const fields = translationFields(noWarning, blank);
  expect(nextField(fields, 1)).toBe(3);
  expect(nextField(fields, fields.length - 1)).toBe(0);
  const custom = editField(noWarning, blank, 2, 'Usar guantes.');
  expect(custom.steps[0].warning).toBe('Usar guantes.');
  expect(editField(noWarning, custom, 2, '').steps[0].warning).toBeNull();
  expect(nextField(translationFields(noWarning, spanish), 0)).toBe(-1);
  expect(nextField(translationFields(draft, spanish), 0, 'check')).toBe(-1);
  const changed = { ...draft, title: 'Inspect 3 clips' };
  expect(nextField(translationFields(changed, spanish), 2, 'check')).toBe(0);
});

it('keeps proposals within the receiving field limit and distinct from translated choices', () => {
  const short = { ...draft, title: 'The marks line up.' };
  const content = {
    ...approved.content,
    translations: [{ ...spanish, steps: [{ ...spanish.steps[0], expected: 'Frase '.repeat(20) }] }],
  };
  const local = { ...blank, steps: [{ ...blank.steps[0], choices: [' amarillo ', ''] }] };
  const rows = reviewTranslations(short, local, item, { ...approved, content });
  expect(rows.find((row) => row.step === 'Procedure')).toMatchObject({
    proposed: null,
    reason: 'length',
  });
  expect(rows.find((row) => row.field === 'Choice 2')).toMatchObject({
    proposed: null,
    reason: 'duplicate',
  });
});

it('checks common shop dimensions, revision letters and the actual measurement unit on a step', () => {
  for (const [source, value] of [
    ['Check REV B', 'Verificar REV C'],
    ['Set to 5 ft-lbs', 'Ajustar a 5 in-lbs'],
    ['Cut to 5"', 'Cortar a 5'],
    ['Apply 10 duros', 'Aplicar 10'],
  ]) {
    const current = {
      ...draft,
      steps: [
        {
          ...draft.steps[0],
          instruction: source,
          check: { kind: 'measure' as const, unit: 'duros' },
        },
      ],
    };
    const local = { ...spanish, steps: [{ ...spanish.steps[0], instruction: value }] };
    const reference = {
      ...approved,
      content: { ...approved.content, steps: current.steps, translations: [local] },
    };
    const manual = translationFields(current, local);
    const proposed = reviewTranslations(current, blank, item, reference);
    expect(manual.find((row) => row.field === 'Instruction')?.difference, source).toBeDefined();
    expect(proposed.find((row) => row.field === 'Instruction')?.reason, source).toBe('values');
  }
});
