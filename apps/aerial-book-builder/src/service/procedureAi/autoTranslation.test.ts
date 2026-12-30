import { expect, it, vi } from 'vitest';
import { moveStep, newProcedure } from '../procedureWork';
import { alignTranslation, editSourceStep } from '../sopAuthor';
import {
  planOnSave,
  rememberSources,
  prepareLanguage,
  reviewRows,
  acceptReview,
  emptyReview,
  type PreparedLanguage,
} from './autoTranslation';
import type { LocalModel, ModelRequest } from './model';

function fixture() {
  const p = newProcedure({});
  p.procedure_id = 'DEMO';
  p.title = 'Sample';
  p.steps = [
    { title: 'Test', instruction: 'Check the clip.', warning: 'Wear gloves.', expected: 'Blue' },
    { title: 'Pack', instruction: 'Pack it.', expected: 'Sealed' },
  ];
  p.translations = ['es', 'fr', 'de'].map((language) => ({
    language,
    title: language + ' fixture',
    auto_translate_on_save: language !== 'de',
    steps: p.steps.map((s) => ({
      ...alignTranslation({}, s),
      title: language + s.title,
      instruction: language + ' hand corrected ' + s.instruction,
      warning: s.warning ? language + s.warning : null,
      expected: language + s.expected,
    })),
  }));
  return p;
}
function translator() {
  const generate = vi.fn(async (command: ModelRequest) => {
    if (command.kind !== 'translate') throw Error();
    return {
      kind: 'translate' as const,
      translations: command.texts.map((text) => command.target + ' ' + text),
    };
  });
  return { availability: vi.fn(async () => 'available' as const), generate } satisfies LocalModel;
}
const current = () => true;
const signal = new AbortController().signal;
function accept(language: PreparedLanguage) {
  const review = emptyReview();
  review.use = reviewRows(language, review).map((r) => r.index);
  return review;
}
it('never starts local work for a manual-only save, an unchanged save or an unchanged pair after reordering', () => {
  const p = fixture();
  expect(planOnSave(p, p)).toEqual([]);
  expect(planOnSave(moveStep(p, 1, 0), p)).toEqual([]);
  const manual = editSourceStep(p, 0, { instruction: 'Inspect both sides.' });
  manual.translations?.forEach((t) => {
    t.auto_translate_on_save = false;
  });
  expect(planOnSave(manual, p)).toEqual([]);
});
it('sends only a changed field in two selected languages and binds proposals to the moved step', async () => {
  const before = fixture();
  const p = moveStep(editSourceStep(before, 0, { instruction: 'Inspect both sides.' }), 0, 1);
  const model = translator();
  const plans = planOnSave(p, before);
  expect(plans.map((r) => r.local.language)).toEqual(['es', 'fr']);
  const prepared = await Promise.all(
    plans.map((plan) => prepareLanguage(plan, [model], signal, current)),
  );
  for (const [i, language] of prepared.entries()) {
    const target = language.plan.local.language;
    expect(model.generate.mock.calls[i][0]).toEqual({
      kind: 'translate',
      language: 'en',
      target,
      texts: ['Inspect both sides.'],
    });
    const [row] = reviewRows(language, emptyReview());
    expect(row).toMatchObject({
      step: 'Step 2',
      field: 'Instruction',
      current: target + ' hand corrected Check the clip.',
      previous: 'Check the clip.',
      individual: true,
    });
  }
  const choices = prepared.map(accept);
  const [correct] = reviewRows(prepared[0], choices[0]);
  choices[0].edits.set(correct.index, { text: 'Compruebe ambos lados.' });
  const next = acceptReview(p, prepared, choices, signal, current);
  expect(next.translations?.[0].steps[1].instruction).toBe('Compruebe ambos lados.');
  expect(next.translations?.[1].steps[1].instruction).toBe('fr Inspect both sides.');
  expect(next.translations?.[2]).toBe(p.translations?.[2]);
  expect(next.translations?.[0].steps[0]).toBe(p.translations?.[0].steps[0]);
  expect(p.translations?.[0].steps[1].instruction).toContain('hand corrected');
  expect(
    planOnSave(
      next,
      before,
      new Map([
        ['es', next],
        ['fr', next],
      ]),
    ),
  ).toEqual([]);
});
it('offers explicit keep for revised warnings and a separate choice when the source warning was removed', async () => {
  const before = fixture();
  const p = editSourceStep(before, 0, { warning: 'Wear safety gloves.' });
  const model = translator();
  const [job] = planOnSave(p, before);
  const proposed = await prepareLanguage(job, [model], signal, current);
  const [row] = reviewRows(proposed, emptyReview());
  expect(row).toMatchObject({ field: 'Warning', individual: true });
  expect(() => acceptReview(p, [proposed], [emptyReview()], signal, current)).toThrow();
  const keep = accept(proposed);
  keep.edits.set(row.index, { text: row.current });
  expect(acceptReview(p, [proposed], [keep], signal, current).translations?.[0]).toEqual(
    p.translations?.[0],
  );
  model.generate.mockClear();
  const deleted = editSourceStep(before, 0, { warning: null });
  const removed = await prepareLanguage(planOnSave(deleted, before)[0], [model], signal, current);
  expect(model.generate).not.toHaveBeenCalled();
  expect(removed.plan.removed).toHaveLength(1);
  expect(() => acceptReview(deleted, [removed], [emptyReview()], signal, current)).toThrow();
  const change = emptyReview();
  change.warnings.set(0, 'remove');
  const next = acceptReview(deleted, [removed], [change], signal, current);
  expect(next.translations?.[0].steps[0].warning).toBeNull();
  expect(next.translations?.[1].steps[0].warning).toBeTruthy();
});
it('protects corrected fields, keeps unavailable models editable and validates quantities on retry', async () => {
  const p = fixture();
  const target = p.translations![0];
  target.steps[1].instruction = '';
  p.steps[1].instruction = 'Cut 8 mm.';
  const [job] = planOnSave(p);
  const manual = await prepareLanguage(job, [], signal, current);
  expect(manual.issue).toBeTruthy();
  const [row] = reviewRows(manual, emptyReview());
  expect(row).toMatchObject({ field: 'Instruction', step: 'Step 2', proposed: null });
  const choice = accept(manual);
  choice.edits.set(row.index, { text: 'Corte 9 mm.' });
  expect(() => acceptReview(p, [manual], [choice], signal, current)).toThrow();
  choice.edits.set(row.index, { text: 'Corte 8 mm.' });
  const result = acceptReview(p, [manual], [choice], signal, current);
  expect(result.translations?.[0].steps[1].instruction).toBe('Corte 8 mm.');
  expect(result.translations?.[0].steps[0].instruction).toContain('hand corrected');
  const available = await prepareLanguage(job, [translator()], signal, current);
  expect(available.issue).toBeUndefined();
});
it('cancels stale batches, does not reuse an edited review and checks authority before generation and application', async () => {
  const original = fixture();
  const draft = editSourceStep(original, 1, { expected: 'Closed' });
  const model = translator();
  const [job] = planOnSave(draft, original);
  await expect(prepareLanguage(job, [model], signal, () => false)).rejects.toThrow();
  expect(model.generate).not.toHaveBeenCalled();
  const result = await prepareLanguage(job, [model], signal, current);
  const choice = accept(result);
  expect(() => acceptReview(moveStep(draft, 1, 0), [result], [choice], signal, current)).toThrow();
  expect(() => acceptReview(draft, [result], [choice], signal, () => false)).toThrow();
  const controller = new AbortController();
  controller.abort();
  expect(() => acceptReview(draft, [result], [choice], controller.signal, current)).toThrow();
  draft.translations![0].steps[0].title = 'Manual edit';
  expect(() => acceptReview(draft, [result], [choice], signal, current)).toThrow();
});
it('keeps a baseline for a new language before its first revision and refreshes retained text when changing the target language', () => {
  const p = fixture();
  const baselines = new Map();
  rememberSources(baselines, p);
  const changed = editSourceStep(p, 0, { expected: 'Both faces visible.' });
  rememberSources(baselines, changed, undefined, p);
  const updates = planOnSave(changed, undefined, baselines);
  expect(updates.map((item) => item.fields.size)).toEqual([1, 1]);
  const renamed = {
    ...p,
    translations: p.translations!.map((t) => (t.language === 'fr' ? { ...t, language: 'it' } : t)),
  };
  rememberSources(baselines, renamed, undefined, p);
  const [replacement] = planOnSave(renamed, undefined, baselines);
  expect(replacement.local.language).toBe('it');
  expect(replacement.fields.size).toBe(8);
  expect(baselines.has('fr')).toBe(false);
  const typing = {
    ...renamed,
    translations: renamed.translations.map((t) =>
      t.language === 'it' ? { ...t, language: 'i' } : t,
    ),
  };
  rememberSources(baselines, typing, undefined, renamed);
  rememberSources(baselines, p, undefined, typing);
  expect(planOnSave(p, undefined, baselines).map((j) => [j.local.language, j.fields.size])).toEqual(
    [['fr', 8]],
  );
});
it('does not invalidate aligned heading, detail, choice and media translations after moving them', () => {
  const p = fixture();
  const step = p.steps[1];
  step.fields = [
    { label: 'Tools', text: 'Pliers' },
    { label: 'Method', text: 'Close' },
  ];
  step.check = { kind: 'choice', options: ['Left', 'Right'] };
  step.media = ['Upper', 'Lower'].map((alt, i) => ({
    alt,
    sha256: String(i).repeat(64),
    mime: 'image/png',
    size: 12,
    role: 'show',
  }));
  for (const t of p.translations!) {
    Object.assign(t.steps[1], {
      fields: [
        { label: 'A', text: 'B' },
        { label: 'C', text: 'D' },
      ],
      choices: ['L', 'R'],
      captions: ['U', 'L'],
    });
  }
  const moved = editSourceStep(p, 1, {
    fields: step.fields.slice().reverse(),
    check: { kind: 'choice', options: ['Right', 'Left'] },
    media: step.media.slice().reverse(),
  });
  expect(planOnSave(moved, p)).toEqual([]);
});
it('drops model results that arrive after access loss or cancellation', async () => {
  const p = fixture();
  p.translations![0].title = '';
  const [job] = planOnSave(p);
  for (const mode of ['cancel', 'permission']) {
    let valid = true;
    const controller = new AbortController();
    const model = translator();
    model.generate.mockImplementationOnce(async () => {
      if (mode === 'cancel') controller.abort();
      else valid = false;
      return { kind: 'translate', translations: ['Canceled'] };
    });
    await expect(prepareLanguage(job, [model], controller.signal, () => valid)).rejects.toThrow();
  }
});
