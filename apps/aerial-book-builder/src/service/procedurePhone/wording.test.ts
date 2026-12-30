import { expect, it, vi } from 'vitest';
import { newProcedure, newStep } from '../procedureWork';
import type { LocalModel, ModelResult } from '../procedureAi/model';
import { destination, planImport } from './destination';
import { phoneAlternatives, reviewedRows } from './wording';

const source = { binding: 'draft', revision: '0', status: null };
const content = () => ({ ...newProcedure({}), procedure_id: 'CHECK-01' });
const signal = new AbortController().signal;
const words = 'Please check the XR-9 pin at 12 mm.';
const options = [
  'Check the XR-9 pin at 12 mm.',
  'Inspect the XR-9 pin at 12 mm.',
  'Verify the XR-9 pin at 12 mm.',
];
function writer(values = options): LocalModel {
  return {
    availability: async () => 'available',
    generate: vi.fn(async (): Promise<ModelResult> => ({ kind: 'polish', options: values })),
  };
}

it('edits only a selected phrase locally and keeps the received rows immutable', async () => {
  const draft = content();
  const scope = await destination(draft, source, null);
  const rows = [
    { title: 'First', words: 'Mark the box.' },
    { title: 'Second', words },
  ];
  const model = writer();
  const choices = await phoneAlternatives(model, signal, scope, rows, 1);
  expect(model.generate).toHaveBeenCalledExactlyOnceWith(
    { kind: 'polish', language: 'en', text: words },
    signal,
  );
  expect(reviewedRows(scope, rows, { 1: choices })).toEqual(rows);
  const picked = { 1: { ...choices, choice: 2 } };
  const selected = reviewedRows(scope, rows, picked);
  expect(rows[1].words).toBe(words);
  expect(selected[0]).toBe(rows[0]);
  const { content: plan } = await planImport(draft, source, scope, selected, {});
  expect(plan.steps.map((s) => s.instruction)).toEqual(['Mark the box.', options[1]]);
  expect(() =>
    reviewedRows(
      scope,
      rows.map((r) => ({ ...r })),
      picked,
    ),
  ).toThrow();
  expect(() => reviewedRows(scope, rows, { 1: { ...choices, choice: 4 } })).toThrow();
  expect(() => reviewedRows({ ...scope, edit_revision: true }, rows, picked)).toThrow();
});

it('retains existing instruction text and declines edits to sensitive or overfull steps', async () => {
  const draft = content();
  const step = { ...newStep(), instruction: 'Set out the jig.' };
  draft.steps = [step];
  const scope = await destination(draft, source, 0);
  const rows = [{ words }];
  const model = writer();
  for (const target of [
    undefined,
    { ...step, critical: true },
    { ...step, warning: 'Wear PPE.' },
    { ...step, instruction: 'Never move the pin.' },
  ]) {
    await expect(phoneAlternatives(model, signal, scope, rows, 0, target)).rejects.toThrow();
  }
  await expect(
    phoneAlternatives(model, signal, { ...scope, edit_revision: true }, rows, 0, step),
  ).rejects.toThrow();
  expect(model.generate).not.toHaveBeenCalled();
  const choices = await phoneAlternatives(model, signal, scope, rows, 0, step);
  const reviewed = reviewedRows(scope, rows, { 0: { ...choices, choice: 1 } });
  const { content: plan } = await planImport(draft, source, scope, reviewed, {});
  expect(plan.steps[0].instruction).toBe('Set out the jig. ' + options[0]);
  expect(step.instruction).toBe('Set out the jig.');
  await expect(
    phoneAlternatives(
      writer([options[0], options[1], 'Verify the XR-9 pin at 14 mm.']),
      signal,
      scope,
      rows,
      0,
      step,
    ),
  ).rejects.toThrow();
  await expect(
    phoneAlternatives(
      writer([...options.slice(0, 2), 'Carefully ' + options[2]]),
      signal,
      { ...scope, word_space: words.length },
      rows,
      0,
      step,
    ),
  ).rejects.toThrow();
});
