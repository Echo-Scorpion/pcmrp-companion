import { expect, it, vi } from 'vitest';
import { newProcedure } from '../procedureWork';
import { alignTranslation } from '../sopAuthor';
import { applyModelTranslation, translateBlanks, revisedRows } from './translation';
import type { LocalModel } from './model';

const signal = new AbortController().signal;

it('covers warnings, detail text, choices, photo and video captions, preserving aligned emphasis and line breaks', async () => {
  const draft = newProcedure({});
  const step = draft.steps[0];
  step.title = 'Work';
  step.warning = 'Keep hands clear.';
  step.instruction = '• Fit A-12.\n• Check the clip.';
  step.instruction_marks = [
    { start: 6, text: 'A-12', style: 'bold' },
    { start: 24, text: 'clip', style: 'italic' },
  ];
  step.expected = 'Blue';
  step.expected_marks = [{ start: 0, text: 'Blue', style: 'both' }];
  step.fields = [
    { label: 'Reason', text: 'Fit A-12.', marks: [{ start: 4, text: 'A-12', style: 'bold' }] },
  ];
  step.check = { kind: 'choice', options: ['Blue', 'Red'] };
  step.photo = { alt: 'Upper', data: 'private', mime: 'image/png' };
  step.media = [
    {
      mime: 'video/mp4',
      role: 'show',
      duration_ms: 5000,
      size: 12345,
      sha256: 'a'.repeat(64),
      alt: 'Lower',
    },
  ];
  const local = { title: '', language: 'es', steps: [alignTranslation({}, step)] };
  const translated: Record<string, string> = {
    Work: 'Trabajo',
    'Keep hands clear.': 'Mantenga las manos alejadas.',
    'Fit A-12.': 'Colocar A-12.',
    'Check the clip.': 'Revisar el pasador.',
    clip: 'pasador',
    Blue: 'Azul',
    Red: 'Rojo',
    Reason: 'Motivo',
    Upper: 'Superior',
    Lower: 'Inferior',
  };
  const model: LocalModel = {
    availability: async () => 'available',
    generate: async (request) => {
      if (request.kind !== 'translate') throw Error();
      return {
        kind: 'translate',
        translations: request.texts.map((text) => translated[text] ?? text),
      };
    },
  };
  const preview = await translateBlanks(model, signal, draft, local);
  const accepted = applyModelTranslation(draft, local, preview, preview.rows);
  expect(accepted.steps[0]).toMatchObject({
    instruction: '• Colocar A-12.\n• Revisar el pasador.',
    warning: translated[step.warning],
    instruction_marks: [
      { start: 10, text: 'A-12', style: 'bold' },
      { start: 29, text: 'pasador', style: 'italic' },
    ],
    expected_marks: [{ start: 0, text: 'Azul', style: 'both' }],
    fields: [
      {
        label: 'Motivo',
        text: 'Colocar A-12.',
        marks: [{ start: 8, text: 'A-12', style: 'bold' }],
      },
    ],
    captions: ['Superior', 'Inferior'],
    choices: ['Azul', 'Rojo'],
  });
  expect(local.steps[0].instruction).toBe('');
});

it('requires a new check after edits and verifies corrected numbers and emphasis before insertion', async () => {
  const { draft, local, model, translations } = scenario();
  translations[2] = 'Ajustar A-12 a 15 cm.';
  const preview = await translateBlanks(model, signal, draft, local);
  const original = preview.rows.find((row) => row.field === 'Instruction')!;
  expect(original.proposed).toBeNull();
  const fixed = {
    text: 'Ajustar A-12 a 20 mm.',
    marks: [{ start: 8, text: 'A-12', style: 'italic' as const }],
  };
  const edits = new Map([[original.index, fixed]]);
  const revised = revisedRows(preview, edits).find((row) => row.index === original.index)!;
  expect(revised.proposed).toBe(fixed.text);
  expect(() => applyModelTranslation(draft, local, preview, [original], edits)).toThrow();
  expect(applyModelTranslation(draft, local, preview, [revised], edits).steps[0]).toMatchObject({
    instruction: fixed.text,
    instruction_marks: fixed.marks,
  });
  edits.set(original.index, { ...fixed, text: 'Ajustar A-10 a 20 mm.' });
  expect(() => applyModelTranslation(draft, local, preview, [revised], edits)).toThrow();
});

it('keeps separate edits to identical phrases independent and refuses late results after cancellation', async () => {
  const { draft, local, model, translations } = scenario();
  const preview = await translateBlanks(model, signal, draft, local);
  const first = preview.rows.find((row) => row.field === 'Media 1')!;
  const edits = new Map([[first.index, { text: 'Vista lateral azul' }]]);
  const revised = revisedRows(preview, edits);
  const accepted = applyModelTranslation(draft, local, preview, revised, edits);
  expect(accepted.steps[0].captions).toEqual(['Vista lateral azul']);
  expect(accepted.steps[0].expected).toBe('Pasador azul');
  const controller = new AbortController();
  const slow: LocalModel = {
    ...model,
    generate: async () => {
      controller.abort();
      return { kind: 'translate', translations };
    },
  };
  await expect(translateBlanks(slow, controller.signal, draft, local)).rejects.toThrow();
});
it.each([
  ['Handle the sheet with care.', 'Maneja la sábana con cuidado.', 'term'],
  ['Use the washer.', 'Usa la lavadora.', 'term'],
  ['Install one nut.', 'Instale una nuez.', 'term'],
  ['Do not press Start.', 'Pulse Inicio.', 'negative'],
  ['Never remove this guard.', 'Retire esta protección.', 'negative'],
  ['Wear gloves.', 'No use guantes.', 'negative'],
  ['Wear gloves.', 'Nunca se ponga guantes.', 'negative'],
  ['Wear gloves.', 'Use guantes.', ''],
  ['Wear gloves.', 'Nunca trabaje sin guantes.', ''],
  ['Wear gloves.', 'Póngase guantes, no mitones.', ''],
  ['Never wear gloves.', 'No use nunca guantes.', ''],
  ['Do not wear gloves.', 'En esta máquina, no se ponga guantes.', ''],
  [
    'Wear gloves only when the spindle is not moving.',
    'No use guantes si el husillo se mueve.',
    '',
  ],
  ['Count 12 washers.', 'Cuenta 12 arandelas.', ''],
  ['Do not touch the moving parts.', 'No toque las partes móviles.', ''],
  ['Use the sheet.', 'Use la lámina.', ''],
  [
    'Remove the blue label before attaching the bracket.',
    'Retire la etiqueta azul antes de colocar el soporte.',
    '',
  ],
])(
  'checks the meaning before quick selection · %s → %s',
  async (original, generated, alert) => {
    const { draft, local, model, translations } = scenario();
    const warning = original === draft.steps[0].warning;
    if (!warning) draft.steps[0].instruction = original;
    translations[warning ? 1 : 2] = generated;
    const review = await translateBlanks(model, signal, draft, local);
    const row = review.rows.find((r) => r.field === (warning ? 'Warning' : 'Instruction'))!;
    expect(row.meaning).toBe(alert);
    if (alert) {
      expect(row.proposed).toBeNull();
      expect(() =>
        applyModelTranslation(draft, local, review, [{ ...row, proposed: generated }]),
      ).toThrow();
      const corrected =
        original === 'Wear gloves.'
          ? 'Use guantes.'
          : alert === 'term'
            ? 'Coloque la lámina.'
            : 'Nunca retire el protector.';
      const fixed = revisedRows(review, new Map([[row.index, { text: corrected }]])).find(
        (r) => r.index === row.index,
      )!;
      expect(fixed.meaning).toBe('');
      expect(fixed.proposed).toBe(corrected);
    }
  },
);

it('shows the original numeric tokens when decimal punctuation changes', async () => {
  const { draft, local, model, translations } = scenario();
  draft.steps[0].instruction = 'Use 056150 at a quantity of 0.095.';
  translations[2] = 'Utilice 056150 en una cantidad de 0,095.';
  const review = await translateBlanks(model, signal, draft, local);
  const row = review.rows.find((r) => r.field === 'Instruction')!;
  expect(row.proposed).toBeNull();
  expect(row.numbers).toEqual({ before: ['056150', '0.095'], after: ['056150', '0,095'] });
});

it.each([
  ['ru', 'Используйте 2 болта на части ТБ-30.'],
  ['hi', 'यह टी-20 लीग में खेलते हैं।'],
  ['uk', 'Використовуйте два болти на частині TB-30.'],
  ['th', 'ใช้สองสกรูที่ส่วน TB-30'],
])('blocks a changed count or part number from a real %s draft', async (code, generated) => {
  const { draft, local, model, translations } = scenario();
  local.language = code;
  draft.steps[0].instruction = 'Use 2 bolts on part TB-30.';
  translations[2] = generated;
  const review = await translateBlanks(model, signal, draft, local);
  const row = review.rows.find((r) => r.field === 'Instruction')!;
  expect(row.proposed).toBeNull();
  expect(row.numbers?.before).toEqual(['2', 'TB-30']);
  expect(() =>
    applyModelTranslation(draft, local, review, [{ ...row, proposed: generated }]),
  ).toThrow();
});

it('keeps instructions, warnings, prohibitions and exact values out of bulk selection in every language', async () => {
  const { draft, local, model, translations } = scenario();
  local.language = 'hi';
  draft.steps[0].instruction = 'Never turn on the machine while the guard is open.';
  translations[2] = 'जब तक कि यंत्र चालू न हो, तब तक यंत्र को बंद न करें।';
  draft.steps[0].expected = 'Bolt TB-30';
  translations[3] = 'बोल्ट TB-30';
  draft.steps[0].photo!.alt = 'Bolt TB-30';
  draft.steps[0].title = 'Do not release';
  const review = await translateBlanks(model, signal, draft, local);
  expect(review.rows.filter((r) => r.individual).map((r) => r.field)).toEqual([
    'Title',
    'Warning',
    'Instruction',
    'Expected result',
    'Media 1',
  ]);
  expect(review.rows.every((r) => r.proposed)).toBe(true);
});

function scenario() {
  const draft = newProcedure({});
  draft.title = 'Keep this';
  draft.steps = [
    {
      title: 'Inspect',
      instruction: 'Fit A-12 at 20 mm.',
      expected: 'Blue pin',
      warning: 'Wear gloves.',
      check: { kind: 'choice', options: ['Red', 'Blue'] },
      photo: { alt: 'Blue pin', data: 'private bytes', mime: 'image/png' },
    },
  ];
  const local = {
    language: 'es',
    title: 'Conservar',
    steps: [alignTranslation({}, draft.steps[0])],
  };
  const translations = [
    'Revisar',
    'Usar guantes.',
    'Ajustar A-12 a 20 mm.',
    'Pasador azul',
    'Rojo',
    'Azul',
  ];
  const model: LocalModel = {
    availability: async () => 'available',
    generate: vi.fn(async () => ({ kind: 'translate' as const, translations })),
  };
  return { draft, local, translations, model };
}

it('translates each unique blank phrase once without sending existing translations, media or unrelated metadata', async () => {
  const { draft, local, model } = scenario();
  const review = await translateBlanks(model, signal, draft, local);
  expect(model.generate).toHaveBeenCalledWith(
    {
      kind: 'translate',
      language: 'en',
      target: 'es',
      texts: ['Inspect', 'Wear gloves.', 'Fit A-12 at 20 mm.', 'Blue pin', 'Red', 'Blue'],
    },
    signal,
  );
  expect(review.rows).toHaveLength(7);
  const updated = applyModelTranslation(
    draft,
    local,
    review,
    review.rows.filter((row) => row.field !== 'Warning'),
  );
  expect(updated.title).toBe('Conservar');
  expect(updated.steps[0]).toMatchObject({
    title: 'Revisar',
    instruction: 'Ajustar A-12 a 20 mm.',
    expected: 'Pasador azul',
    captions: ['Pasador azul'],
    choices: ['Rojo', 'Azul'],
  });
  expect(updated.steps[0].warning).toBeFalsy();
  expect(local.steps[0].instruction).toBe('');
  expect(() => applyModelTranslation({ ...draft }, local, review, review.rows)).toThrow();
  expect(() => applyModelTranslation(draft, { ...local }, review, review.rows)).toThrow();
  expect(() =>
    applyModelTranslation(draft, local, review, [{ ...review.rows[0], proposed: 'Changed' }]),
  ).toThrow();
});

it('prevents selected model text from changing units, overriding previous cells or merging choices', async () => {
  const { draft, local, translations, model } = scenario();
  translations[2] = 'Ajustar A-12 a 20 cm.';
  translations[5] = translations[4];
  const review = await translateBlanks(model, signal, draft, local);
  expect(review.rows.find((r) => r.field === 'Instruction')?.reason).toBe('values');
  expect(review.rows.filter((r) => r.reason === 'duplicate')).toHaveLength(2);
  expect(() => applyModelTranslation(draft, local, review, review.rows)).toThrow();
  const row = review.rows.find((r) => r.field === 'Expected result')!;
  local.steps[0].expected = 'Manual';
  expect(() => applyModelTranslation(draft, local, review, [row])).toThrow();
});

it.each(['missing', 'extra', 'hidden', 'empty'])(
  'refuses %s results and never changes the draft',
  async (problem) => {
    const { draft, local, translations, model } = scenario();
    if (problem === 'missing') translations.pop();
    if (problem === 'extra') translations.push('Extra');
    if (problem === 'hidden') translations[0] += '\u202e';
    if (problem === 'empty') translations[0] = ' ';
    await expect(translateBlanks(model, signal, draft, local)).rejects.toThrow();
    expect(local.steps[0].instruction).toBe('');
  },
);
