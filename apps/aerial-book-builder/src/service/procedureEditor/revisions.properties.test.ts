import { expect, it } from 'vitest';
import type { ProcedureContent } from '../generated/types.gen';
import { compareContent } from '../procedureComparison/comparison';
import { translationFields } from '../procedureLanguage/translationReview';
import { checkDraft } from '../procedureLayouts/check';
import { contentIssue, moveStep } from '../procedureWork';
import { editSourceStep } from '../sopAuthor';
import { exampleDraft, orders } from './examples';

// The integer on each fixture is its physical action, independent of the
// editor's matching heuristics. A revision can move, replace and edit it.
function select(content: ProcedureContent, positions: number[]): ProcedureContent {
  return {
    ...content,
    steps: positions.map((n) => content.steps[n]),
    translations: content.translations?.map((t) => ({
      ...t,
      steps: positions.map((n) => t.steps[n]),
    })),
  };
}

it('accounts once for every edited, added and removed action in both comparison directions', () => {
  const pool = exampleDraft(6);
  const initial = [0, 1, 2, 3, 4];
  const before = select(pool, initial);
  for (const permutation of orders(initial.length)) {
    const current = permutation.map((id) => (id === 1 ? 5 : id));
    const edited = current.indexOf(2);
    const translated = current.indexOf(3);
    const after = structuredClone(select(pool, current));
    after.steps[edited].check!.maximum = '4.25';
    after.translations![1].steps[translated].expected += ' corrected';
    for (const reverse of [false, true]) {
      const [from, to] = reverse ? [current, initial] : [initial, current];
      const { rows } = reverse ? compareContent(after, before) : compareContent(before, after);
      expect(rows).toHaveLength(6);
      expect(
        rows
          .filter((r) => r.before != null)
          .map((r) => r.before)
          .sort(),
      ).toEqual(initial);
      expect(
        rows
          .filter((r) => r.after != null)
          .map((r) => r.after)
          .sort(),
      ).toEqual(initial);
      for (const row of rows) {
        if (row.before == null) {
          expect(row.kind).toBe('added');
          expect(from).not.toContain(to[row.after!]);
        } else if (row.after == null) {
          expect(row.kind).toBe('removed');
          expect(to).not.toContain(from[row.before]);
        } else {
          const action = from[row.before];
          expect(to[row.after]).toBe(action);
          expect(row.technical).toBe(action === 2);
          expect(row.fields).toEqual(action === 2 ? ['Measurement limits'] : []);
          expect(row.translations).toEqual(
            action === 3 ? [{ language: 'fr-CA', fields: ['Expected result'] }] : [],
          );
          if (action === 2 || action === 3) expect(['edited', 'moved']).toContain(row.kind);
        }
      }
    }
  }
});

it('refuses to imply an exact match when repeated identical instructions have different counts', () => {
  const pool = exampleDraft(2);
  for (let oldCount = 1; oldCount <= 5; oldCount++)
    for (let newCount = 1; newCount <= 5; newCount++) {
      if (oldCount === newCount) continue;
      const before = select(pool, [...Array<number>(oldCount).fill(0), 1]);
      const after = select(pool, [1, ...Array<number>(newCount).fill(0)]);
      const result = compareContent(before, after).rows;
      expect(result.filter((row) => row.before != null && row.after != null)).toMatchObject([
        { before: oldCount, after: 0 },
      ]);
      const unresolved = result.filter((row) => row.kind === 'uncertain');
      expect(unresolved.filter((r) => r.before != null)).toHaveLength(oldCount);
      expect(unresolved.filter((r) => r.after != null)).toHaveLength(newCount);
    }
});

it('routes changed source wording to the original translated action after a move, never its new neighbour', () => {
  for (const count of [2, 3, 4])
    for (let from = 0; from < count; from++)
      for (let to = 0; to < count; to++) {
        const before = exampleDraft(count);
        const moved = moveStep(before, from, to);
        for (const local of moved.translations!)
          expect(
            translationFields(moved, local, before).filter((row) => row.previous !== undefined),
          ).toEqual([]);
        const after = editSourceStep(moved, to, {
          instruction: before.steps[from].instruction + ' slowly',
        });
        after.translations![1].steps[to].instruction += ' doucement';
        const stale = translationFields(after, after.translations![0], before).filter(
          (row) => row.previous !== undefined,
        );
        expect(stale).toMatchObject([
          {
            step: 'Step ' + (to + 1),
            field: 'Instruction',
            previous: before.steps[from].instruction,
            value: before.translations![0].steps[from].instruction,
          },
        ]);
        expect(
          translationFields(after, after.translations![1], before).filter(
            (row) => row.previous !== undefined,
          ),
        ).toEqual([]);
        expect(
          checkDraft(after, { content: before })
            .filter((f) => f.kind === 'review')
            .map((f) => f.target),
        ).toEqual([{ language: 0, field: 'translation-' + stale[0].index }]);
      }
});

it('flags a removed warning at the new position of the same noncritical action after a reorder', () => {
  for (const order of orders(4))
    for (const id of order) {
      const before = exampleDraft(4, 0);
      before.steps[id].critical = false;
      const step = order.indexOf(id);
      const after = editSourceStep(select(before, order), step, { warning: null });
      expect(checkDraft(after, { content: before }).map((f) => f.target)).toEqual([
        { step, field: 'warning' },
      ]);
    }
});

it('distinguishes valid tag lists that display as the same joined text', () => {
  const labels = ['Blue', 'Spare', 'Service'];
  for (const order of orders(labels.length)) {
    const values = order.map((i) => labels[i]);
    const before = { ...exampleDraft(1), tags: values };
    for (const at of [0, 1]) {
      const tags = values.slice();
      tags.splice(at, 2, values.slice(at, at + 2).join(' · '));
      const after = { ...before, tags };
      expect(contentIssue(after)).toBeNull();
      const { details } = compareContent(before, after);
      expect(details).toMatchObject([{ field: 'Tags' }]);
      expect(details[0].before).not.toBe(details[0].after);
    }
  }
});

it('shows a change of source language even for codes sharing an international display name', () => {
  for (const [a, b] of [
    ['tl', 'fil'],
    ['he', 'iw'],
    ['id', 'in'],
    ['pt', 'pt-BR'],
  ]) {
    const before = { ...exampleDraft(1, 0), language: a };
    const after = { ...before, language: b };
    expect(contentIssue(before)).toBeNull();
    expect(contentIssue(after)).toBeNull();
    const { details } = compareContent(before, after);
    expect(details).toMatchObject([{ field: 'Source language' }]);
    expect(details[0].before).not.toBe(details[0].after);
    const [reversed] = compareContent(after, before).details;
    expect(reversed).toEqual({
      field: 'Source language',
      before: details[0].after,
      after: details[0].before,
    });
  }
});
