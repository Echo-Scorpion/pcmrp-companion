import { expect, it } from 'vitest';
import { uiText } from '../interfaceLanguage';
import { issueText, UiFailure } from '../interfaceLanguage/issue';
import { newProcedure } from '../procedureWork';
import { acceptWriting, reviewNotes, reviewStep } from './writing';

it('preserves the parsed keyword and note number when switching validation languages', () => {
  const draft = newProcedure({});
  const issue = (() => {
    try {
      reviewNotes(draft, 0, 'Check part A.\n\nCheck part B.\nWarning:');
    } catch (error) {
      return error;
    }
  })();
  expect(issue).toBeInstanceOf(UiFailure);
  if (issue instanceof UiFailure) {
    expect(issueText(issue, uiText('es'))).toBe(
      'Nota 2 · Warning está vacío. Complete el campo o quite la etiqueta.',
    );
    expect(issueText(issue, uiText('en'))).toBe(
      'Note 2 · Warning is empty. Fill it in or remove the label.',
    );
  }
});

it('previews each dictated line without touching the draft or inventing a passing result', () => {
  const draft = newProcedure({});
  const review = reviewNotes(draft, 0, 'Inspect pin A-1.\r\n\r\nMeasure the gap at 12.50 mm.');
  expect(review.rows.map((row) => row.step)).toEqual([
    { title: 'Inspect pin A-1.', instruction: 'Inspect pin A-1.', expected: '', warning: null },
    {
      title: 'Measure the gap at 12.50 mm.',
      instruction: 'Measure the gap at 12.50 mm.',
      expected: '',
      warning: null,
    },
  ]);
  expect(draft.steps).toEqual([{ title: '', instruction: '', expected: '', warning: null }]);
});

it('offers distinct ways to phrase a compound action without changing IDs or readings', () => {
  const source = 'Please utilize gauge R/02-1 at −12.50 ± 0.03 mm and then record G-12.7.';
  const [row] = reviewNotes(newProcedure({}), 0, source).rows;
  expect(row.step.instruction).toBe(source);
  expect(row.step.title).toBe('Use gauge R/02-1 at −12.50 ± 0.03 mm');
  expect(row.options).toEqual([
    {
      label: 'Plain wording',
      text: 'Please use gauge R/02-1 at −12.50 ± 0.03 mm and then record G-12.7.',
    },
    {
      label: 'Direct wording',
      text: 'Use gauge R/02-1 at −12.50 ± 0.03 mm and then record G-12.7.',
    },
    {
      label: 'Separate actions',
      text: 'Use gauge R/02-1 at −12.50 ± 0.03 mm\nand then record G-12.7.',
    },
  ]);
});

it.each([
  ['en', 'Please utilize a 4.2 mm spacer and then do NOT exceed 8 N·m.'],
  ['en', 'Please utilize DIN-8 only if the pressure is below 30 psi.'],
  ['en', 'Please utilize lever A-18 — CAUTION! Watch the latch.'],
  ['en', 'Please utilize “and then” and then record the message.'],
  ['en', 'Please utilize a matching fitting or don’t restart.'],
  ['en', 'UTILIZE-A and then AB-12'],
  ['fr-CA', 'Please utilize gauge G-1 and then check the pin.'],
])(
  'keeps constrained, quoted, ambiguous and non-English lines verbatim (%s, %s)',
  (language, line) => {
    const [row] = reviewNotes({ ...newProcedure({}), language }, 0, line).rows;
    expect(row.step.instruction).toBe(line);
    expect(row.step.title).toBe(line);
    expect(row.options).toEqual([]);
  },
);

it.each([
  ['please inspect bearing ID-A.', 'Inspect bearing ID-A.'],
  ['Take a measurement of slot B at 30 °C.', 'Measure slot B at 30 °C.'],
  ['Carry out an inspection of P-09.', 'Inspect P-09.'],
  ['Perform a visual inspection of bend Ω.', 'Visually inspect bend Ω.'],
  ['Please perform a check of Ø4.2.', 'Check Ø4.2.'],
  ['Make use of tool K-6.', 'Use tool K-6.'],
  ['position tab T-4 and then align the pin.', 'Position tab T-4\nand then align the pin.'],
  ['Check pin B. Then install clip 7.', 'Check pin B.\nThen install clip 7.'],
])('shortens a known lead or separates explicit actions in %s', (line, suggestion) => {
  const [row] = reviewNotes({ ...newProcedure({}), language: 'en-US' }, 0, line).rows;
  expect(row.options.at(-1)?.text).toBe(suggestion);
});

it('pairs an authored warning, result and reason only with their own action', () => {
  const note =
    'DANGER: Never use B-2 below −10 °C!\nPlease check tab G-01.\nExpected: Gap ≤ 2 mm.\nWhy: Prevents contact with A-4.';
  const { rows } = reviewNotes(newProcedure({}), 0, note + '\n\nInstall plate C.');
  expect(rows).toHaveLength(2);
  expect(rows[0].original).toBe(note);
  expect(rows[0].step).toMatchObject({
    instruction: 'Please check tab G-01.',
    warning: 'DANGER: Never use B-2 below −10 °C!',
    expected: 'Gap ≤ 2 mm.',
    fields: [{ label: 'Reasons why', text: 'Prevents contact with A-4.' }],
  });
  expect(rows[1].step).toMatchObject({ warning: null, expected: '' });
  expect(rows[1].step.fields).toBeUndefined();
});

it.each<[string, RegExp]>([
  [' \n  ', /enter/i],
  ['Warning: Keep the guard closed.', /action/i],
  ['Check A.\nWarning: Stop if jammed.\nCheck B.', /blank line/i],
  ['Check A.\nExpected: 1\nExpected result: 2', /one expected result/i],
  ['Check A.\nWarning: Stop!\nCaution: Do not start.', /one warning/i],
  ['Check A.\nWhy: Prevents wear.\nReason: Prevents failure.', /one reason/i],
  ['Check A.\nWhy:', /empty/i],
  ['Check iD\u200b-15', /hidden/i],
  ['A'.repeat(1201), /1,200/],
  ['Check D.\nExpected: ' + '2'.repeat(1201), /1,200/],
  ['Check E.\nWarning: ' + '2'.repeat(1200), /1,200/],
  ['Check F.\nWhy: ' + '2'.repeat(1201), /1,200/],
  ['Inspect.\n'.repeat(41), /40 steps/],
  ['Q'.repeat(250_000), /too long/i],
])(
  'refuses ambiguous, hidden or oversized content in case %# without dropping any line',
  (note, error) => {
    expect(() => reviewNotes(newProcedure({}), 0, note)).toThrow(error);
  },
);

it('asks for specific evidence and references instead of guessing an action or a result', () => {
  const draft = newProcedure({});
  draft.steps[0].instruction = 'Tighten it properly as needed.';
  draft.steps[0].expected = 'Looks good.';
  const [row] = reviewStep(draft, 0).rows;
  const advice = row.advice.join(' ');
  expect(advice).toMatch(/“it”/i);
  expect(advice).toMatch(/“properly”/i);
  expect(advice).toMatch(/“as needed”/i);
  expect(advice).toMatch(/“Looks good”/i);
  expect(row.options).toEqual([]);
  expect(row.step.expected).toBe('Looks good.');
});

it('leaves the title open when an instruction cannot fit without cutting an identifier', () => {
  const instruction = 'Read marking ' + 'ABC-'.repeat(22) + '04.';
  const [row] = reviewNotes(newProcedure({}), 0, instruction).rows;
  expect(row.step.title).toBe('');
  expect(row.step.instruction).toBe(instruction);
  expect(row.advice.join(' ')).toMatch(/title.*expected result/i);
});

it('asks the author to explain why a critical step matters, without creating technical claims', () => {
  const draft = newProcedure({});
  draft.steps[0] = {
    title: 'Check',
    instruction: 'Check lever A.',
    expected: 'Lever A is visible.',
    critical: true,
    check: { kind: 'pass' },
  };
  const [row] = reviewStep(draft, 0).rows;
  expect(row.advice.join(' ')).toMatch(/why/i);
  expect(row.step).toEqual(draft.steps[0]);
});

it('applies only the selected wording to the source while retaining review settings, checks, media and translations', () => {
  const draft = newProcedure({});
  draft.requires_reverification = false;
  draft.signoffs = 2;
  draft.revision_note = 'Source wording revision';
  draft.steps[0] = {
    title: 'Verify diameter',
    instruction: 'Please utilize fixture G-10 and then record the diameter.',
    expected: '12.000 ± 0.03 mm',
    warning: 'DO NOT remove part K-4.',
    check: { kind: 'measure', minimum: '11.970', maximum: '12.030', unit: 'mm' },
    critical: true,
    planned_seconds: 22,
    seconds_per_part: 3,
    require_photo: true,
    photo: { mime: 'image/png', data: 'synthetic', alt: 'Pin A' },
    photo_role: 'good',
    link: { procedure_id: 'SYNTHETIC', revision: '3' },
    fields: [{ label: 'Key points', text: 'Read the lower scale.' }],
  };
  draft.translations = [
    {
      language: 'es',
      title: 'Inspección',
      steps: [
        {
          title: 'Medir',
          instruction: 'Medir el diámetro.',
          expected: '12.000 ± 0.03 mm',
          warning: 'NO quitar K-4.',
        },
      ],
    },
  ];
  const before = structuredClone(draft);
  const review = reviewStep(draft, 0);
  const { content, at } = acceptWriting(draft, review, [{ wording: 2, title: false }]);
  expect(at).toBe(0);
  expect(content).toEqual({
    ...before,
    steps: [{ ...before.steps[0], instruction: 'Use fixture G-10 and then record the diameter.' }],
  });
  expect(draft).toEqual(before);
});

it('fills an empty first step and adds each reviewed action with aligned untranslated details', () => {
  const draft = newProcedure({});
  draft.translations = [
    { language: 'es', title: 'Prueba', steps: [{ title: '', instruction: '', expected: '' }] },
  ];
  const review = reviewNotes(
    draft,
    0,
    'Please utilize gauge G-02.\nWarning: Do not bend.\nExpected: 12 mm.\nWhy: Prevents jamming.\n\nLift pin T-1.',
  );
  const { content, at } = acceptWriting(draft, review, [
    { wording: 1, title: true },
    { wording: 0, title: false },
  ]);
  expect(at).toBe(0);
  expect(content.steps).toEqual([
    {
      title: 'Use gauge G-02.',
      instruction: 'Please use gauge G-02.',
      warning: 'Warning: Do not bend.',
      expected: '12 mm.',
      fields: [{ label: 'Reasons why', text: 'Prevents jamming.' }],
    },
    { title: '', instruction: 'Lift pin T-1.', expected: '', warning: null },
  ]);
  expect(content.translations?.[0].steps).toMatchObject([
    { title: '', instruction: '', fields: [{ label: '', text: '' }] },
    { title: '', instruction: '', fields: [] },
  ]);
});

it('inserts after the selected step without replacing existing source or translated work', () => {
  const draft = newProcedure({});
  draft.steps.push({ title: 'Last', instruction: 'Read A.', expected: '12 mm' });
  draft.translations = [
    {
      language: 'es',
      title: 'Prueba',
      steps: [
        { title: 'Primero', instruction: '', expected: '' },
        { title: 'Último', instruction: 'Leer A.', expected: '12 mm' },
      ],
    },
  ];
  const review = reviewNotes(draft, 0, 'Inspect hinge B.');
  const { content, at } = acceptWriting(draft, review, [{ wording: 0, title: true }]);
  expect(at).toBe(1);
  expect(content.steps.map((step) => step.title)).toEqual(['', 'Inspect hinge B.', 'Last']);
  expect(content.translations?.[0].steps.map((step) => step.title)).toEqual([
    'Primero',
    '',
    'Último',
  ]);
});

it('keeps a final step with pending translations or timing, even when its text is empty', () => {
  const draft = newProcedure({});
  draft.steps[0].planned_seconds = 60;
  expect(reviewNotes(draft, 0, 'Check A.').mode).toBe('insert');
  draft.steps[0].planned_seconds = null;
  draft.translations = [
    { language: 'es', title: 'Prueba', steps: [{ title: 'Leer', instruction: '', expected: '' }] },
  ];
  expect(reviewNotes(draft, 0, 'Check A.').mode).toBe('insert');
});

it('refuses a stale draft, missing or invalid wording choices, and an invalid target', () => {
  const draft = newProcedure({});
  const review = reviewNotes(draft, 0, 'Check A.');
  const selected = [{ wording: 0, title: true }];
  expect(() => acceptWriting({ ...draft, title: 'Revised' }, review, selected)).toThrow(
    /draft changed/i,
  );
  expect(() => acceptWriting(draft, review, [])).toThrow(/choose/i);
  expect(() => acceptWriting(draft, review, [{ wording: 20, title: true }])).toThrow(/choose/i);
  expect(() => reviewNotes(draft, 1, 'Check B.')).toThrow(/select a step/i);
  expect(() => reviewStep(draft, 0)).toThrow(/instruction/i);
});

it('requires aligned translations and available capacity before offering a review', () => {
  const draft = newProcedure({});
  draft.translations = [{ language: 'es', title: 'Prueba', steps: [] }];
  expect(() => reviewNotes(draft, 0, 'Inspect hinge B.')).toThrow(/align.*translations/i);
  draft.translations = [];
  draft.steps = Array.from({ length: 40 }, () => ({
    title: 'Inspect',
    instruction: 'Check A.',
    expected: 'A is visible.',
  }));
  expect(() => reviewNotes(draft, 39, 'Check B.')).toThrow(/40 steps/i);
  expect(reviewStep(draft, 39).at).toBe(39);
});

it('offers an authored reason without altering the instruction or filling the detail without consent', () => {
  const draft = newProcedure({});
  const note = 'Use spacer K-02 because the locating pin requires 2.50 mm of clearance.';
  const review = reviewNotes(draft, 0, note);
  expect(review.rows[0].reason).toBe('the locating pin requires 2.50 mm of clearance.');
  expect(review.rows[0].step.title).toBe('Use spacer K-02');
  const keep = acceptWriting(draft, review, [{ wording: 0, title: true }]);
  expect(keep.content.steps[0].fields).toBeUndefined();
  const copy = acceptWriting(draft, review, [{ wording: 0, title: true, reason: true }]);
  expect(copy.content.steps[0]).toMatchObject({
    instruction: note,
    fields: [{ label: 'Reasons why', text: 'the locating pin requires 2.50 mm of clearance.' }],
  });
});

it.each([
  'Use spacer B because the parts bind. Record the level.',
  'Inspect pin A because wear varies and then record the diameter.',
  'Inspect pin A because it sticks because the gap varies.',
  'Inspect pin A because of contamination.',
  'Inspect pin A because it must not move.',
  'Inspect pin A because the gap varies.\nWhy: The gap varies.',
])('avoids ambiguous or duplicate reasons in %s', (note) => {
  const [row] = reviewNotes(newProcedure({}), 0, note).rows;
  expect(row.reason).toBeUndefined();
});

it('adds an approved reason to a source step without replacing any translated or custom field', () => {
  const draft = newProcedure({});
  draft.steps[0] = {
    title: 'Inspect B',
    instruction: 'Mark pin B so that the inspector can locate pin B.',
    expected: 'Mark is visible.',
    fields: [{ label: 'Key point', text: 'Use blue.' }],
  };
  const spanish = {
    title: 'Inspeccionar B',
    instruction: 'Marcar B.',
    expected: 'Visible',
    fields: [{ label: 'Punto clave', text: 'Azul.' }],
  };
  draft.translations = [{ language: 'es', title: 'Prueba', steps: [spanish] }];
  const review = reviewStep(draft, 0);
  const { content } = acceptWriting(draft, review, [{ wording: 0, title: false, reason: true }]);
  expect(content.steps[0].fields).toEqual([
    { label: 'Key point', text: 'Use blue.' },
    { label: 'Reasons why', text: 'the inspector can locate pin B.' },
  ]);
  expect(content.translations?.[0].steps[0]).toEqual({
    ...spanish,
    fields: [...spanish.fields, { label: '', text: '' }],
  });
  expect(reviewStep(content, 0).rows[0].reason).toBeUndefined();
  draft.steps[0].fields = ['A', 'B', 'C', 'D'].map((label) => ({ label, text: label }));
  draft.translations = [];
  expect(reviewStep(draft, 0).rows[0].reason).toBeUndefined();
});

it('preserves punctuation in dictated safety labels and never detaches a warning from its action', () => {
  const draft = newProcedure({});
  const note = 'CAUTION! Keep T-04 at 2.0 bar.\nInspect latch B.\nExpected : Latch visible.';
  const [row] = reviewNotes(draft, 0, note).rows;
  expect(row.step.warning).toBe('CAUTION! Keep T-04 at 2.0 bar.');
  expect(row.step.instruction).toBe('Inspect latch B.');
  expect(row.step.expected).toBe('Latch visible.');
  expect(() => reviewNotes(draft, 0, 'Check A.\nDanger! Keep clear.\nCheck B.')).toThrow(
    /blank line/i,
  );
});

it('does not mistake “so that” or a part identifier for a vague reference', () => {
  const draft = newProcedure({});
  const [row] = reviewNotes(
    draft,
    0,
    'Inspect IT-05 so that the seal stays visible.\nExpected: Seal is visible.',
  ).rows;
  expect(row.advice).toEqual([]);
});
