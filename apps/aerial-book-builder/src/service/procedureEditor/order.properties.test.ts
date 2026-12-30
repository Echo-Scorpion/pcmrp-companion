import { expect, it } from 'vitest';
import type { ProcedureContent } from '../generated/types.gen';
import { checkContent, displayedProcedure, moveStep, newProcedure } from '../procedureWork';
import { alignTranslation, editSourceStep, insertStep, plannedTime } from '../sopAuthor';
import { applyLayout } from '../procedureLayouts/layout';
import { exampleDraft, orders } from './examples';

function titles(draft: ProcedureContent) {
  return [draft.steps, ...(draft.translations ?? []).map((t) => t.steps)].map((rows) =>
    rows.map((s) => s.title),
  );
}

it('moves each source step with every translation and leaves all other pairs in relative order', () => {
  for (const length of [1, 2, 3, 4, 5, 6, 7, 8, 39, 40]) {
    const draft = exampleDraft(length, 8);
    const original = structuredClone(draft);
    // Repeat the headings. A heading or translated label cannot serve as identity.
    for (const step of draft.steps) step.title = 'Check';
    const observe = (d: ProcedureContent) => [d.steps, ...d.translations!.map((v) => v.steps)];
    const prior = observe(draft);
    for (let from = 0; from < length; from++) {
      for (let to = -1; to < length; to++) {
        const result = moveStep(draft, from, to);
        const next = observe(result);
        // Independent oracle: the moved pair occupies the requested slot and
        // erasing it from the result leaves exactly the untouched subsequence.
        const intact =
          next.length === prior.length &&
          prior.every((before, i) => {
            const after = next[i];
            if (to >= 0 && before[from] !== after[to]) return false;
            const survivors = after.filter((_, index) => index !== to);
            return (
              survivors.length === length - 1 &&
              before
                .filter((_, index) => index !== from)
                .every((row, slot) => row === survivors[slot])
            );
          });
        expect(intact, JSON.stringify({ length, from, to })).toBe(true);
        if (to !== -1) expect(plannedTime(result.steps, 7)).toBe(plannedTime(original.steps, 7));
      }
    }
    expect(draft.steps).toEqual(original.steps.map((s) => ({ ...s, title: 'Check' })));
    expect(draft.translations).toEqual(original.translations);
  }
});

it('retains complete step content at every intermediate move for all permutations up to five steps', () => {
  for (let size = 1; size <= 5; size++) {
    const initial = exampleDraft(size);
    for (const order of orders(size)) {
      let edited = initial;
      for (const [slot, marker] of order.entries()) {
        const from = edited.steps.indexOf(initial.steps[marker]);
        edited = moveStep(edited, from, slot);
        expect(edited.steps.slice(0, slot + 1)).toEqual(
          order.slice(0, slot + 1).map((n) => initial.steps[n]),
        );
        for (const copy of initial.translations!) {
          const screen = displayedProcedure(edited, copy.language);
          expect(
            screen.steps.every((step, n) => {
              const id = edited.steps[n].planned_seconds! - 1;
              const source = initial.steps[id];
              const local = copy.steps[id];
              return (
                step.expected === local.expected &&
                step.warning === local.warning &&
                step.fields?.[0].text === local.fields?.[0].text &&
                step.check?.minimum === source.check?.minimum &&
                step.require_photo === source.require_photo
              );
            }),
          ).toBe(true);
        }
      }
    }
  }
});

it('copies independently and reverses the insertion without reassigning translated details or passing the step limit', () => {
  for (const size of [1, 2, 3, 7, 39, 40]) {
    const draft = exampleDraft(size, size < 8 ? 8 : 1);
    const previous = structuredClone(draft);
    for (const slot of new Set([0, Math.floor(size / 2), size])) {
      for (let copy = 0; copy < size; copy++) {
        const next = insertStep(draft, slot, copy);
        if (size === 40) {
          expect(next).toBe(draft);
          continue;
        }
        expect(next.steps[slot]).toEqual(draft.steps[copy]);
        expect(next.steps[slot].check).not.toBe(draft.steps[copy].check);
        for (const [index, local] of next.translations!.entries()) {
          const prior = draft.translations![index].steps[copy];
          expect(local.steps[slot]).toEqual(prior);
          expect(local.steps[slot].fields![0]).not.toBe(prior.fields![0]);
        }
        next.steps[slot].check!.unit = 'cm';
        next.translations![0].steps[slot].fields![0].text = 'New datum';
        expect(titles(moveStep(next, slot, -1))).toEqual(titles(previous));
      }
    }
    expect(draft).toEqual(previous);
  }
});

it('rejects invalid move and insert coordinates without losing a step or creating an undefined copy', () => {
  for (const size of [1, 2, 39]) {
    const draft = exampleDraft(size);
    for (const index of [-2, -0.5, 0.5, NaN, Infinity, -Infinity, size, size + 1]) {
      expect(moveStep(draft, index, 0)).toEqual(draft);
      expect(moveStep(draft, 0, index)).toEqual(draft);
      expect(insertStep(draft, 0, index)).toEqual(draft);
      if (index !== size) expect(insertStep(draft, index)).toEqual(draft);
    }
    const misaligned = structuredClone(draft);
    misaligned.translations![0].steps.pop();
    expect(moveStep(misaligned, 0, -1)).toEqual(misaligned);
    expect(insertStep(misaligned, 0, 0)).toEqual(misaligned);
  }
});

it('applies only layouts that fit and reserves the initial empty row without replacing authored work', () => {
  for (const length of [0, 1, 2, 37, 38, 39, 40]) {
    for (const count of [1, 2, 3, 4, 40, 41]) {
      const draft = length ? exampleDraft(length) : newProcedure({});
      const before = structuredClone(draft);
      const rows = Array.from({ length: count }, (_, i) => ({
        title: ' Point ' + i,
        headings: ['Datum', 'Tool'],
      }));
      if (length + count > 40) {
        expect(() => applyLayout(draft, rows)).toThrow(/40/);
      } else {
        const result = applyLayout(draft, rows);
        expect(result.at).toBe(length);
        expect(result.draft.steps.slice(0, length)).toEqual(draft.steps.slice(0, length));
        expect(result.draft.steps.slice(length).map((s) => s.title)).toEqual(
          rows.map((r) => r.title.trim()),
        );
        for (const t of result.draft.translations ?? []) {
          expect(t.steps).toHaveLength(length + count);
          for (const text of t.steps.slice(length))
            expect(text.fields).toEqual([
              { label: '', text: '' },
              { label: '', text: '' },
            ]);
        }
      }
      expect(draft).toEqual(before);
    }
  }
});

it('follows the identity of each detail, caption and option through permutations and replacement', () => {
  const ids = [0, 1, 2, 3];
  const draft = exampleDraft(1, 1);
  const original = draft.steps[0];
  const details = ids.map((n) => ({ label: 'Key ' + n, text: 'Meaning ' + n }));
  const media = ids.map((n) => ({
    sha256: String(n).repeat(64),
    alt: 'Picture ' + n,
    size: 20,
    mime: 'image/jpeg' as const,
    role: 'good' as const,
  }));
  const options = ids.map((n) => 'Option ' + n);
  const text = {
    ...draft.translations![0].steps[0],
    fields: ids.map((n) => ({ label: 'Clave ' + n, text: 'Detalle ' + n })),
    captions: ids.map((n) => 'Foto ' + n),
    choices: ids.map((n) => 'Opción ' + n),
  };
  const before = {
    ...original,
    fields: details,
    media,
    critical: false,
    check: { kind: 'choice' as const, options },
  };
  for (const order of orders(4)) {
    const step = {
      ...before,
      fields: order.map((n) => details[n]),
      media: order.map((n) => media[n]),
      check: { kind: 'choice' as const, options: order.map((n) => options[n]) },
    };
    const next = alignTranslation(text, step, before);
    expect(next.captions).toEqual(order.map((n) => 'Foto ' + n));
    expect(next.choices).toEqual(order.map((n) => 'Opción ' + n));
    expect(next.fields?.map((f) => f.text)).toEqual(order.map((n) => 'Detalle ' + n));
    const revised = alignTranslation(
      next,
      {
        ...step,
        fields: [...step.fields.slice(0, 3), { label: 'Replacement', text: 'New' }],
        media: [{ ...media[0], sha256: 'f'.repeat(64) }, ...step.media],
        check: { ...step.check, options: ['Other', ...step.check.options] },
      },
      step,
    );
    expect(revised.choices).toEqual(['', ...next.choices!]);
    expect(revised.captions).toEqual(['', ...next.captions!]);
    expect(revised.fields?.at(-1)).toEqual({ label: '', text: '' });
  }
});

it('invalidates old emphasis on plain source replacements and preserves explicit formatting', () => {
  for (const field of ['instruction', 'expected'] as const) {
    const key = field === 'instruction' ? 'instruction_marks' : 'expected_marks';
    const draft = exampleDraft(1);
    draft.steps[0][field] = 'Old step';
    draft.steps[0][key] = [{ start: 0, text: 'Old', style: 'bold' }];
    for (const value of ['New step', 'Old part', 'New 🔷 step']) {
      const edited = editSourceStep(draft, 0, { [field]: value });
      expect(edited.steps[0][key] ?? []).toEqual([]);
      expect(checkContent(edited)).toBeNull();
      const marks = [{ start: 0, text: value.slice(0, 3), style: 'italic' as const }];
      expect(editSourceStep(draft, 0, { [field]: value, [key]: marks }).steps[0][key]).toEqual(
        marks,
      );
    }
    expect(editSourceStep(draft, 0, { [field]: 'Old step' }).steps[0][key]).toEqual(
      draft.steps[0][key],
    );
  }
});
