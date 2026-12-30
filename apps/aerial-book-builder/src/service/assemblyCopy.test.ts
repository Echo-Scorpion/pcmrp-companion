import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CopyPlanPreview } from './CopyPlanPreview';
import { DirectCopyPreview } from './DirectCopyPreview';
import { copyImpact } from './assemblyCopyImpact';
import type { CopySource, SavedCopy, EngineeringBomDisplayLine } from './generated/types.gen';
import {
  copyTree,
  draftFor,
  planDraft,
  lineEdit,
  changeLine,
  choosePart,
  numberBranch,
  confirmCopyReceipt,
} from './assemblyCopy';

const placement = (line_id: string, part_number: string): EngineeringBomDisplayLine => ({
  line_id,
  part_number,
  quantity: -2.25,
  unit: 'EA',
  description: part_number,
  item_number: '4',
  reference: 'Keep this note',
  part_kind: part_number === 'SUB' ? 'A' : 'P',
  effective_from: '2099-01-01',
  effective_to: null,
  has_children: part_number === 'SUB',
});
const assembly = {
  description: 'Panel',
  revision: 'B',
  model: 'M9',
  part_type: 'FAB',
  unit: 'EA',
  parents: ['UJI99000001', 'UJI99000002'],
  comments: null,
};
const source: CopySource = {
  action: 'copy_source',
  source_fingerprint: 'a'.repeat(64),
  serial_eligible: true,
  occurrence_count: 6,
  assemblies: [
    {
      ...assembly,
      part_number: 'UJI99000001',
      lines: [placement('left', 'SUB'), placement('right', 'SUB')],
    },
    {
      ...assembly,
      part_number: 'SUB',
      lines: [placement('one', 'LABEL'), placement('two', 'LABEL')],
    },
  ],
};
const selected = {
  number: 'LABEL-ES',
  description: 'Spanish label',
  unit: 'EA',
  fingerprint: 'b'.repeat(64),
  part_type: 'PURCHASED',
  part_kind: 'P' as const,
};

describe('Assembly copy editor', () => {
  it('counts the selected sibling twice but links just one existing part number', () => {
    const family: CopySource = {
      ...source,
      occurrence_count: 2,
      assemblies: [
        { ...source.assemblies[0], lines: [placement('left', 'A'), placement('right', 'B')] },
      ],
    };
    const tree = copyTree(family);
    const base = numberBranch(draftFor(family), tree.root, { new_part_number: 'NEW' });
    const row = tree.rows[0];
    const draft = changeLine(
      base,
      row,
      choosePart(row, lineEdit(base, row), { ...selected, number: 'B' }),
    );
    const plan = planDraft(tree, draft);
    const impact = copyImpact(tree, draft, plan);
    expect(impact.sharedParts).toBe(1);
    expect(impact.shared.map((p) => [p.positions, p.target])).toEqual([
      [[1], ['NEW', 'B']],
      [[2], ['NEW', 'B']],
    ]);
    expect(impact.retained).toEqual([]);
    expect(
      renderToStaticMarkup(createElement(CopyPlanPreview, { tree, draft, plan, compact: true })),
    ).toContain('1 new BOM · 1 shared part in 2 placements');
    expect(tree.rows[0].line.part_number).toBe('A');
  });

  it('grafts the sibling assembly at the selected position and counts its descendants on both paths', () => {
    const family: CopySource = {
      ...source,
      occurrence_count: 6,
      assemblies: [
        {
          ...source.assemblies[0],
          lines: [{ ...placement('left', 'OLD'), has_children: true }, placement('right', 'SUB')],
        },
        { ...assembly, part_number: 'OLD', lines: [placement('tab', 'REMOVED')] },
        {
          ...assembly,
          part_number: 'SUB',
          lines: [{ ...placement('tab', 'NESTED'), has_children: true }],
        },
        {
          ...assembly,
          part_number: 'NESTED',
          lines: [placement('one', 'PIN'), placement('two', 'PIN')],
        },
      ],
    };
    const tree = copyTree(family);
    let draft = numberBranch(draftFor(family), tree.root, { new_part_number: 'NEW' });
    const row = tree.rows[0];
    draft = changeLine(
      draft,
      row,
      choosePart(row, lineEdit(draft, row), { ...selected, number: 'SUB', part_kind: 'A' }),
    );
    const impact = copyImpact(tree, draft, planDraft(tree, draft));
    expect(impact.sharedParts).toBe(3);
    expect(impact.sharedCount).toBe(8);
    expect(impact.shared.map((p) => [p.positions.join('.'), p.target.join('/')])).toEqual([
      ['1', 'NEW/SUB'],
      ['1.1', 'NEW/SUB/NESTED'],
      ['1.1.1', 'NEW/SUB/NESTED/PIN'],
      ['1.1.2', 'NEW/SUB/NESTED/PIN'],
      ['2', 'NEW/SUB'],
      ['2.1', 'NEW/SUB/NESTED'],
      ['2.1.1', 'NEW/SUB/NESTED/PIN'],
      ['2.1.2', 'NEW/SUB/NESTED/PIN'],
    ]);
    const siblingPin = tree.rows[4];
    draft = changeLine(
      draft,
      siblingPin,
      choosePart(siblingPin, lineEdit(draft, siblingPin), selected),
    );
    draft = numberBranch(draft, tree.rows[2], { new_part_number: 'RIGHT' });
    draft = numberBranch(draft, tree.rows[3], { new_part_number: 'RIGHT-NESTED' });
    const isolated = copyImpact(tree, draft, planDraft(tree, draft));
    expect(isolated.sharedParts).toBe(4);
    expect(isolated.sharedCount).toBe(6);
    expect(isolated.shared[2].target).toEqual(['NEW', 'SUB', 'NESTED', 'PIN']);
    expect(isolated.shared[4].target).toEqual(['NEW', 'RIGHT', 'RIGHT-NESTED', 'LABEL-ES']);
    expect(isolated.retained.map((p) => p.positions)).toEqual([
      [1, 1, 1],
      [1, 1, 2],
      [2, 1, 2],
    ]);
  });

  it('shows partial totals until a replacement BOM outside the captured family is confirmed', () => {
    const tree = copyTree(source);
    const base = numberBranch(draftFor(source), tree.root, { new_part_number: 'NEW' });
    const choice = { ...selected, number: 'EXTERNAL', part_kind: 'A', hasChildren: true };
    const draft = [tree.rows[0], tree.rows[3]].reduce(
      (d, row) => changeLine(d, row, choosePart(row, lineEdit(d, row), choice)),
      base,
    );
    const plan = planDraft(tree, draft);
    const partial = copyImpact(tree, draft, plan);
    expect(partial.missing).toEqual([choice]);
    expect(partial.sharedCount).toBe(2);
    expect(renderToStaticMarkup(createElement(CopyPlanPreview, { tree, draft, plan }))).toContain(
      'Partial count',
    );
    const external = copyTree({
      ...source,
      occurrence_count: 2,
      assemblies: [{ ...source.assemblies[1], part_number: 'EXTERNAL' }],
    });
    const result = copyImpact(tree, draft, plan, new Map([[choice.fingerprint, external]]));
    expect(result.missing).toEqual([]);
    expect(result.sharedParts).toBe(2);
    expect(result.sharedCount).toBe(6);
    expect(result.shared[5].target).toEqual(['NEW', 'EXTERNAL', 'LABEL']);
    expect(result.shared[5].positions).toEqual([2, 2]);
    expect(copyImpact(tree, draft, plan, new Map([[choice.fingerprint, tree]])).missing).toEqual([
      choice,
    ]);
  });
  it('counts every reuse of a large subtree even when the placement list is capped', () => {
    const family: CopySource = {
      ...source,
      occurrence_count: 303,
      assemblies: [
        {
          ...source.assemblies[0],
          lines: [
            ...Array.from({ length: 101 }, (_, i) => placement(String(i), 'A')),
            placement('last', 'SUB'),
            placement('retained', 'A'),
          ],
        },
        {
          ...source.assemblies[1],
          lines: Array.from({ length: 200 }, (_, i) =>
            placement(String(i), i === 199 ? 'A' : 'PIN'),
          ),
        },
      ],
    };
    const tree = copyTree(family);
    const base = numberBranch(draftFor(family), tree.root, { new_part_number: 'NEW' });
    const choice = { ...selected, number: 'SUB', hasChildren: true };
    const draft = tree.rows
      .slice(0, 101)
      .reduce((d, row) => changeLine(d, row, choosePart(row, lineEdit(d, row), choice)), base);
    const impact = copyImpact(tree, draft, planDraft(tree, draft));
    expect(impact.shared).toHaveLength(20000);
    expect(impact.sharedParts).toBe(3);
    expect(impact.sharedCount).toBe(102 * 201 + 1);
    expect(impact.retained).toHaveLength(103);
    expect(impact.retainedCount).toBe(103);
    expect(impact.retained.at(-1)?.positions).toEqual([103]);
    expect(impact.missing).toEqual([]);
  });

  it('traces one numbered serial path and distinguishes its shared sibling and other parents', () => {
    const tree = copyTree(source);
    let draft = numberBranch({ ...draftFor(source), mode: 'serial' }, tree.root, {
      new_part_number: 'NEW-ROOT',
    });
    draft = numberBranch(draft, tree.rows[0], { new_part_number: 'NEW-LEFT' });
    const decal = tree.rows[1];
    draft = changeLine(draft, decal, choosePart(decal, lineEdit(draft, decal), selected));
    const impact = copyImpact(tree, draft, planDraft(tree, draft));
    expect(impact.route(decal)).toEqual({
      source: ['UJI99000001', 'SUB', 'LABEL'],
      target: ['NEW-ROOT', 'NEW-LEFT', 'LABEL-ES'],
    });
    expect(impact.route(tree.rows[4]).target).toEqual(['NEW-ROOT', 'SUB', 'LABEL']);
    expect(impact.copies.map((entry) => entry.number)).toEqual(['NEW-ROOT', 'NEW-LEFT']);
    expect(impact.copies[1].otherParents).toEqual(['UJI99000002']);
    expect(impact.shared.map((row) => row.positions.join('.'))).toEqual([
      '1.1',
      '1.2',
      '2',
      '2.1',
      '2.2',
    ]);
    expect(impact.sharedParts).toBe(3);
  });

  it('groups three explicit decal choices without assuming the remaining occurrence is a substitute', () => {
    const tree = copyTree(source);
    let draft = draftFor(source);
    for (const [i, number] of [
      [1, 'ES-1'],
      [2, 'ES-2'],
      [4, 'ES-1'],
    ] as const) {
      const row = tree.rows[i];
      draft = changeLine(
        draft,
        row,
        choosePart(row, lineEdit(draft, row), { ...selected, number }),
      );
    }
    const impact = copyImpact(tree, draft, planDraft(tree, draft));
    expect(
      impact.substitutions.map(({ row, replacement }) => [
        row.positions.join('.'),
        row.line.part_number,
        replacement.number,
      ]),
    ).toEqual([
      ['1.1', 'LABEL', 'ES-1'],
      ['1.2', 'LABEL', 'ES-2'],
      ['2.1', 'LABEL', 'ES-1'],
    ]);
    expect(impact.retained.map((row) => row.positions)).toEqual([[2, 2]]);
    expect(impact.copies).toHaveLength(3);
    expect(draft.mode).toBe('design');
    const preview = renderToStaticMarkup(
      createElement(CopyPlanPreview, { tree, draft, plan: planDraft(tree, draft) }),
    );
    expect(preview).toContain('Selected substitutions (3)');
    expect(preview).toContain('Position 1.1');
    expect(preview).toContain('Position 1.2');
    expect(preview).toContain('Position 2.1');
    expect(preview).toContain('1 placement still uses the original part');
  });

  it('counts only included positions and makes a marked duplicate explicit before copying', () => {
    const lines = source.assemblies[0].lines;
    const common = { lines, disabled: false, target: 'NEW' };
    const duplicate = renderToStaticMarkup(
      createElement(DirectCopyPreview, {
        ...common,
        mode: 'duplicate',
        marked: [{ id: 'left', part: 'SUB', position: 1 }],
        onMark: () => {},
        onContinue: () => {},
      }),
    );
    expect(duplicate).toContain('1 shared part in 2 placements');
    expect(duplicate).toContain('SUB at 1');
    expect(duplicate).toContain('Continue in Copy assembly');
    const selectedLines = renderToStaticMarkup(
      createElement(DirectCopyPreview, {
        ...common,
        mode: 'lines',
        omitted: new Set(['right']),
        onOmit: () => {},
      }),
    );
    expect(selectedLines).toContain('1 shared part in 1 placement');
    expect(selectedLines).not.toContain('Continue in Copy assembly');
  });

  it('does not count removed descendants and checks a direct root substitution without making another BOM', () => {
    const tree = copyTree(source);
    const row = tree.rows[0];
    const original = draftFor(source);
    const draft = changeLine(original, row, choosePart(row, lineEdit(original, row), selected));
    const impact = copyImpact(tree, draft, planDraft(tree, draft));
    expect(impact.copies).toHaveLength(1);
    expect(impact.shared.map((r) => r.positions)).toEqual([[1], [2], [2, 1], [2, 2]]);
    expect(impact.retained.map((r) => r.positions)).toEqual([[2]]);
  });
  it('edits one full path and requests manual numbers only for the affected ancestors', () => {
    const tree = copyTree(source);
    const row = tree.rows[4];
    expect(row.path).toEqual(['right', 'one']);
    expect(row.positions).toEqual([2, 1]);
    expect(row.ancestors.map((a) => a.part_number)).toEqual(['UJI99000001', 'SUB']);
    let draft = draftFor(source);
    draft = numberBranch(draft, tree.root, { new_part_number: 'root-es' });
    expect(planDraft(tree, draft).command?.serial_number).toBeNull();
    draft = changeLine(draft, row, choosePart(row, lineEdit(draft, row), selected));
    const partial = planDraft(tree, draft);
    expect(partial.command).toBeNull();
    expect(partial.branches.map((b) => b.occurrence_path)).toEqual([[], ['right']]);
    draft = numberBranch(draft, tree.rows[3], {
      new_part_number: 'SUB-ES',
      description: 'Second panel',
    });
    const saved = planDraft(tree, draft).command!;
    expect(saved.mode).toBe('design');
    expect(saved.branches.map((b) => b.new_part_number)).toEqual(['ROOT-ES', 'SUB-ES']);
    expect(saved.changes).toEqual([
      {
        occurrence_path: ['right', 'one'],
        replacement: 'LABEL-ES',
        replacement_fingerprint: 'b'.repeat(64),
      },
    ]);
    const serial = planDraft(tree, { ...draft, mode: 'serial' }).command!;
    expect(serial.serial_number).toBe('UJI99000001');
    expect(changeLine(draft, row, null).edits).toEqual({});
    expect(planDraft(tree, changeLine(draft, row, null)).branches).toHaveLength(1);
  });

  it('keeps the entered usage when picking another part of the same unit, and never guesses a conversion', () => {
    const tree = copyTree(source);
    const row = tree.rows[3];
    const draft = numberBranch(draftFor(source), tree.root, { new_part_number: 'NEW' });
    const first = choosePart(row, lineEdit(draft, row), selected);
    const next = choosePart(row, { ...first, quantity: '4.25' }, { ...selected, number: 'OTHER' });
    expect(next.quantity).toBe('4.25');
    const different = choosePart(row, next, { ...selected, unit: 'FT' });
    expect(different.quantity).toBe('');
    expect(planDraft(tree, changeLine(draft, row, different)).command).toBeNull();
    const confirmed = planDraft(tree, changeLine(draft, row, { ...different, quantity: '4.25' }));
    expect(confirmed.command?.changes[0].unit_confirmation).toEqual({
      from_unit: 'EA',
      to_unit: 'FT',
      quantity: 4.25,
    });
    expect(choosePart(row, { ...different, quantity: '4.25' }, selected).quantity).toBe('-2.25');
  });

  it('does not create an edited branch from equivalent quantity text and validates native precision', () => {
    const tree = copyTree(source);
    const row = tree.rows[4];
    const draft = numberBranch(draftFor(source), tree.root, { new_part_number: 'ROOT-NEW' });
    const edit = (quantity: string) =>
      changeLine(draft, row, { quantity, reference: row.line.reference });
    const equivalent = planDraft(tree, edit('-2.2500'));
    expect(equivalent.changed).toHaveLength(0);
    expect(equivalent.command?.branches).toHaveLength(1);
    expect(equivalent.command?.changes).toEqual([]);
    expect(planDraft(tree, { ...edit('-2.2500'), mode: 'serial' }).command).toBeNull();
    for (const quantity of ['', '0', '-1000000', '1.23456', 'oops']) {
      const changed = planDraft(tree, edit(quantity));
      expect(changed.problems[0]).toContain('usage');
      expect(changed.command).toBeNull();
    }
  });

  it('rejects a receipt for a different branch, even with the same proposal, revision and root', () => {
    const expected = {
      status: 'approved',
      revision: 2,
      proposalId: 'id',
      parents: ['CHILD-A', 'CHILD-B', 'ROOT'],
    };
    const receipt = {
      action: 'approve_copy',
      status: 'approved',
      revision: 2,
      proposal_id: 'id',
      parents: ['CHILD-B', 'CHILD-A', 'ROOT'],
    };
    expect(confirmCopyReceipt(receipt, expected)).toBe('id');
    for (const difference of [
      { proposal_id: 'other' },
      { revision: 1 },
      { status: 'submitted' },
      { parents: ['CHILD-A', 'CHILD-A', 'ROOT'] },
      { parents: ['CHILD-A', 'OTHER', 'ROOT'] },
      { parents: ['CHILD-A', 'ROOT'] },
    ]) {
      expect(() => confirmCopyReceipt({ ...receipt, ...difference }, expected)).toThrow(/Reopen/);
    }
  });

  it('expands a 672-placement family and keeps two different edits of the same item separate', () => {
    const family: CopySource = {
      ...source,
      occurrence_count: 672,
      assemblies: [
        {
          ...source.assemblies[0],
          lines: Array.from({ length: 14 }, (_, i) => placement('panel-' + i, 'SUB')),
        },
        {
          ...source.assemblies[1],
          lines: Array.from({ length: 47 }, (_, i) => placement('label-' + i, 'LABEL')),
        },
      ],
    };
    const tree = copyTree(family);
    expect(tree.rows).toHaveLength(672);
    let draft = numberBranch(draftFor(family), tree.root, { new_part_number: 'ROOT' });
    for (const i of [0, 13]) {
      const row = tree.rows[i * 48 + 3];
      draft = changeLine(draft, row, { ...lineEdit(draft, row), reference: 'Change ' + i });
      draft = numberBranch(draft, tree.rows[i * 48], { new_part_number: 'SUB-' + i });
    }
    const plan = planDraft(tree, draft);
    expect(plan.placements.map((node) => node.positions)).toEqual([[], [1], [14]]);
    expect(plan.command?.changes.map((e) => e.occurrence_path)).toEqual([
      ['panel-0', 'label-2'],
      ['panel-13', 'label-2'],
    ]);
    expect(family.assemblies[1].lines[2].reference).toBe('Keep this note');
  });

  it('does not offer an incomplete or duplicate source for review', () => {
    expect(() =>
      copyTree({ ...source, assemblies: [source.assemblies[0]], occurrence_count: 2 }),
    ).toThrow(/complete/);
    expect(() =>
      copyTree({ ...source, assemblies: [...source.assemblies, source.assemblies[1]] }),
    ).toThrow(/complete/);
    expect(() => copyTree({ ...source, occurrence_count: 5 })).toThrow(/complete/);
  });

  it('checks the source, planned identities and exact approved serial association when reopening', () => {
    const root = source.assemblies[0],
      changed = root.lines[0];
    const saved: SavedCopy = {
      proposal_id: 'proposal',
      revision: 1,
      content_hash: 'c'.repeat(64),
      mode: 'serial',
      serial_number: root.part_number,
      source,
      source_part_number: root.part_number,
      source_revision: root.revision,
      root_part_number: 'NEW',
      branch_count: 1,
      status: 'approved',
      description: 'New panel',
      saved_at: '2026-12-01T14:00:00Z',
      saved_by: 'Designer',
      serial_link: { serial_number: root.part_number, root_part_number: 'NEW' },
      branches: [
        {
          source_part_number: root.part_number,
          occurrence_path: [],
          new_part_number: 'NEW',
          description: 'New panel',
          unit: 'EA',
          lines: [{ ...changed, quantity: 2 }, root.lines[1]],
        },
      ],
      changes: [{ occurrence_path: [changed.line_id], quantity: 2 }],
    };
    const restored = planDraft(copyTree(source), draftFor(source, saved));
    expect(restored.changes).toEqual(saved.changes);
    const replacement = {
      occurrence_path: [changed.line_id],
      replacement: 'OUTSIDE',
      replacement_fingerprint: selected.fingerprint,
    };
    const reopened = draftFor(source, {
      ...saved,
      branches: [
        {
          ...saved.branches[0],
          lines: [
            { ...changed, part_number: 'OUTSIDE', part_kind: 'P', has_children: true },
            root.lines[1],
          ],
        },
      ],
      changes: [replacement],
    });
    const tree = copyTree(source);
    const reopenedPlan = planDraft(tree, reopened);
    expect(reopenedPlan.changes).toEqual([replacement]);
    expect(copyImpact(tree, reopened, reopenedPlan).missing).toMatchObject([
      { number: 'OUTSIDE', hasChildren: true, fingerprint: selected.fingerprint },
    ]);
    const ghost = {
      ...saved.branches[0],
      occurrence_path: ['absent'],
      source_part_number: 'SUB',
      new_part_number: 'UNLINKED',
      lines: source.assemblies[1].lines,
    };
    const mismatches: Partial<SavedCopy>[] = [
      { description: 'A different root' },
      {
        root_part_number: 'SUB',
        serial_link: { serial_number: root.part_number, root_part_number: 'SUB' },
        branches: [{ ...saved.branches[0], new_part_number: 'SUB' }],
      },
      {
        branches: [...saved.branches, ghost],
        branch_count: 2,
        changes: [
          ...saved.changes,
          { occurrence_path: ['absent', 'one'], reference: 'Keep this note' },
        ],
      },
      { root_part_number: 'OTHER' },
      { serial_number: 'UJI99000002' },
      { source_revision: 'A' },
      { mode: 'design', serial_number: null },
      { serial_link: null },
      { branch_count: 2 },
      { serial_link: { serial_number: root.part_number, root_part_number: 'OTHER' } },
      { changes: [{ occurrence_path: [changed.line_id], quantity: 3 }] },
      ...[
        { part_number: 'OTHER' },
        { quantity: 3 },
        { reference: 'Edited the other position' },
        { unit: 'FT' },
        { effective_from: null },
        { item_number: '5' },
        { line_id: changed.line_id },
        { part_kind: 'P' },
        { part_category: 'Different category' },
      ].map((difference) => ({
        branches: [
          {
            ...saved.branches[0],
            lines: [saved.branches[0].lines[0], { ...root.lines[1], ...difference }],
          },
        ],
      })),
    ];
    for (const difference of mismatches) {
      expect(() => draftFor(source, { ...saved, ...difference })).toThrow(/Reopen/);
    }
  });
});
