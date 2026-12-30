import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import {
  changeLine,
  choosePart,
  copyTree,
  draftFor,
  lineEdit,
  numberBranch,
  planDraft,
  type CopyDraft,
} from './assemblyCopy';
import { copyImpact } from './assemblyCopyImpact';
import { CopyComponents, CopyNumbers } from './AssemblyCopyComponents';
import { DirectCopyPreview } from './DirectCopyPreview';
import { copyBomLines, retainedCopyOrigins } from './engineeringBomLines';
import type { CopySource, EngineeringBomDisplayLine, SavedCopy } from './generated/types.gen';

const root = 'UJI99000001';
function line(part: string, i: number): EngineeringBomDisplayLine {
  const assembly = ['PANEL', 'KIT', 'CLIP'].includes(part);
  return {
    line_id: 'p' + i,
    part_number: part,
    description: part + ' description',
    quantity: i % 2 ? -2.25 : 1,
    unit: 'EA',
    item_number: '4',
    reference: 'Mount ' + i,
    part_kind: assembly ? 'A' : 'P',
    part_category: 'FAB',
    effective_from: i % 2 ? '2099-01-01' : null,
    effective_to: i % 2 ? null : '2000-01-01',
    has_children: assembly,
  };
}
const assembly = (part_number: string, parts: string[]) => ({
  part_number,
  description: part_number + ' description',
  unit: 'EA',
  revision: 'B',
  model: 'M9',
  comments: ['First', ...Array<string>(18).fill(''), 'Last'],
  part_type: 'FAB',
  lines: parts.map(line),
  parents: part_number === 'PANEL' ? [root, 'UJI99000002'] : [],
});
const source: CopySource = {
  action: 'copy_source',
  serial_eligible: true,
  source_fingerprint: 'a'.repeat(64),
  occurrence_count: 10,
  assemblies: [
    assembly(root, ['PANEL', 'PANEL', 'KIT']),
    assembly('PANEL', ['LABEL', 'LABEL']),
    assembly('KIT', ['CLIP']),
    assembly('CLIP', ['PIN', 'PIN']),
  ],
};
const choice = (number: string) => ({
  number,
  unit: 'EA',
  description: number + ' description',
  part_type: 'FAB',
  part_kind: number === 'KIT' ? 'A' : 'P',
  hasChildren: number === 'KIT',
  fingerprint: (number === 'KIT' ? 'c' : 'b').repeat(64),
});

it('counts resulting positions for every pair of retained, edited and substituted panels', () => {
  const original = structuredClone(source);
  const tree = copyTree(source);
  // One independent table of expected component numbers below each possible panel.
  const outcomes = [
    { parent: 'PANEL', children: ['LABEL', 'LABEL'] },
    { parent: null, children: ['ES', 'LABEL'] },
    { parent: null, children: ['LABEL', 'ES'] },
    { parent: null, children: ['ES', 'ES'] },
    { parent: 'KIT', children: ['CLIP', 'PIN', 'PIN'] },
  ];
  const initial = numberBranch(draftFor(source), tree.root, { new_part_number: 'FRAME' });
  for (const left of outcomes)
    for (const right of outcomes)
      for (const reverse of [false, true]) {
        let draft = initial;
        const targets = [left, right, outcomes[4]];
        const indices = reverse ? [1, 0] : [0, 1];
        for (const i of indices) {
          const row = tree.rows[i * 3];
          const target = targets[i];
          if (target.parent === 'KIT') {
            draft = changeLine(draft, row, choosePart(row, lineEdit(draft, row), choice('KIT')));
          } else if (!target.parent) {
            draft = numberBranch(draft, row, { new_part_number: 'NEW-' + i });
            for (const j of indices)
              if (target.children[j] === 'ES') {
                const child = tree.rows[i * 3 + j + 1];
                draft = changeLine(
                  draft,
                  child,
                  choosePart(child, lineEdit(draft, child), choice('ES')),
                );
              }
          }
        }
        const plan = planDraft(tree, draft);
        const expected = targets.flatMap(({ parent, children }, i) => {
          const p = String(i + 1);
          const base = 'FRAME/' + (parent ?? 'NEW-' + i);
          return [
            ...(parent ? [p + ' ' + base] : []),
            ...children.map((n, j) =>
              n === 'PIN'
                ? p + '.1.' + j + ' ' + base + '/CLIP/PIN'
                : p + '.' + (j + 1) + ' ' + base + '/' + n,
            ),
          ];
        });
        const impact = copyImpact(tree, draft, plan);
        expect(plan.command?.branches.length).toBe(1 + targets.filter((t) => !t.parent).length);
        expect(impact.shared.map((p) => p.positions.join('.') + ' ' + p.target.join('/'))).toEqual(
          expected,
        );
        expect(impact.sharedParts).toBe(new Set(expected.map((x) => x.split('/').at(-1))).size);
        expect(impact.sharedCount).toBe(expected.length);
        expect(impact.copies.slice(1).every((c) => c.otherParents.join() === 'UJI99000002')).toBe(
          true,
        );
        expect(source).toEqual(original);
      }
});

it('retains the selected source-to-target line pairs after every deletion and order reversal', () => {
  const lines = ['PANEL', 'LABEL', 'PANEL', 'LABEL', 'PIN'].map(line);
  const original = structuredClone(lines);
  for (let selected = 1; selected < 32; selected++) {
    const chosen = lines.filter((_, i) => selected & (1 << i));
    const copied = copyBomLines(chosen);
    const selectedIds = chosen.map((l) => l.line_id);
    const targetIds = copied.map((l) => l.line_id);
    expect(new Set([...selectedIds, ...targetIds]).size).toBe(chosen.length * 2);
    expect(
      copied.map((l, i) => ({ ...l, quantity: Number(l.quantity), line_id: selectedIds[i] })),
    ).toEqual(chosen);
    const origin = {
      source_part_number: root,
      source_revision: 'B',
      source_fingerprint: source.source_fingerprint,
      preliminary_revision: 2,
      selected_line_ids: selectedIds,
      target_line_ids: targetIds,
      mode: 'append' as const,
    };
    const preview = renderToStaticMarkup(
      createElement(DirectCopyPreview, {
        mode: 'lines',
        lines,
        omitted: new Set(lines.filter((l) => !chosen.includes(l)).map((l) => l.line_id)),
        target: 'FRAME',
        disabled: false,
        onOmit: () => {},
      }),
    );
    const count = new Set(chosen.map((l) => l.part_number)).size;
    expect(preview).toContain(
      count + ' shared ' + (count === 1 ? 'part' : 'parts') + ' in ' + chosen.length + ' placement',
    );
    for (let keep = 0; keep < 1 << chosen.length; keep++) {
      const kept = copied.filter((_, i) => keep & (1 << i)).reverse();
      const remaining = retainedCopyOrigins([origin], kept);
      const expected = kept.map((l) => [l.reference, l.line_id]).sort();
      const actual = remaining
        .flatMap((item) =>
          item.selected_line_ids.map((id, i) => [
            lines.find((l) => l.line_id === id)!.reference,
            item.target_line_ids![i],
          ]),
        )
        .sort();
      expect(actual).toEqual(expected);
      expect(remaining).toHaveLength(kept.length ? 1 : 0);
    }
  }
  expect(lines).toEqual(original);
});

function serialCopy(): SavedCopy {
  const original = source.assemblies[0];
  const lines = structuredClone(original.lines);
  lines[0].quantity = 3;
  return {
    proposal_id: '11111111-2222-4333-8444-555555555555',
    revision: 1,
    status: 'approved',
    mode: 'serial',
    serial_number: root,
    source,
    source_part_number: root,
    source_revision: 'B',
    root_part_number: 'FRAME',
    description: 'New frame',
    branch_count: 1,
    saved_by: 'Designer',
    saved_at: '2026-12-01T00:00:00Z',
    content_hash: 'd'.repeat(64),
    serial_link: { serial_number: root, root_part_number: 'FRAME' },
    branches: [
      {
        occurrence_path: [],
        source_part_number: root,
        new_part_number: 'FRAME',
        description: 'New frame',
        unit: 'EA',
        lines,
      },
    ],
    changes: [{ occurrence_path: ['p0'], quantity: 3 }],
  };
}

it('refuses every changed attribute of an untouched sibling including exact unit spelling', () => {
  expect(draftFor(source, serialCopy()).mode).toBe('serial');
  const changes: Partial<EngineeringBomDisplayLine>[] = [
    { line_id: 'other' },
    { part_number: 'KIT' },
    { quantity: 9 },
    { unit: 'ea' },
    { unit: 'FT' },
    { description: 'Other' },
    { item_number: '7' },
    { reference: '' },
    { part_kind: 'P' },
    { part_category: 'OTHER' },
    { effective_from: null },
    { effective_to: '2100-01-01' },
    { has_children: false },
  ];
  for (const change of changes) {
    const saved = serialCopy();
    Object.assign(saved.branches[0].lines[1], change);
    expect(() => draftFor(source, saved), JSON.stringify(change)).toThrow(/Reopen/);
  }
});

it('rejects saved serial copies with no effective change or an impossible substitution', () => {
  for (const replacement of [null, 'PANEL', root, 'KIT']) {
    const saved = serialCopy();
    const row = saved.branches[0].lines[0];
    row.quantity = 1;
    saved.changes = [];
    if (replacement) {
      row.part_number = replacement;
      if (replacement === 'KIT') row.has_children = false;
      saved.changes.push({
        occurrence_path: ['p0'],
        replacement,
        replacement_fingerprint: 'e'.repeat(64),
      });
    }
    expect(() => draftFor(source, saved), String(replacement)).toThrow(/Reopen/);
  }
  const unchanged = serialCopy();
  unchanged.branches[0].lines[0].quantity = 1;
  unchanged.changes[0].quantity = 1;
  expect(() => draftFor(source, unchanged)).toThrow(/Reopen/);
});

function separateBoth(): CopyDraft {
  const tree = copyTree(source);
  let draft = numberBranch(draftFor(source), tree.root, { new_part_number: 'FRAME' });
  for (const i of [0, 3]) {
    const row = tree.rows[i + 1];
    draft = changeLine(draft, row, choosePart(row, lineEdit(draft, row), choice('ES')));
  }
  return draft;
}

it('checks manual part numbers after normalization and identifies the exact repeated branch', () => {
  const tree = copyTree(source);
  const left = numberBranch(separateBoth(), tree.rows[0], { new_part_number: 'P-1' });
  for (const [number, ok] of [
    [' right ', true],
    ['P'.repeat(31), true],
    ['P'.repeat(32), false],
    ['ß'.repeat(16), false],
    ['p-1', false],
    [' eS ', false],
    ['LABEL', false],
    [' clip ', false],
    ['FRAME', false],
    ['X\u2603', false],
    ['A\u007f', false],
    ['Café-€', true],
    ['  ', false],
  ] as const) {
    const plan = planDraft(tree, numberBranch(left, tree.rows[3], { new_part_number: number }));
    expect(Boolean(plan.command), number).toBe(ok);
    if (ok)
      expect(plan.command?.branches.at(-1)?.new_part_number).toBe(number.trim().toUpperCase());
    else expect(plan.problems.join(' ')).toContain('Position 2');
  }
});

it('renders the repeated position and a field-specific correction before saving', () => {
  const tree = copyTree(source);
  const both = separateBoth();
  for (const [title, valid] of [
    ['A'.repeat(90), true],
    ['A'.repeat(91), false],
    ['Café – frame', true],
    ['X\u2603', false],
    [' ', false],
  ] as const) {
    const first = numberBranch(both, tree.rows[0], { new_part_number: 'FIRST' });
    const draft = numberBranch(first, tree.rows[3], {
      new_part_number: 'SECOND',
      description: title,
    });
    const plan = planDraft(tree, draft);
    expect(Boolean(plan.command), title).toBe(valid);
    if (!valid) {
      const html = renderToStaticMarkup(
        createElement(CopyNumbers, {
          plan,
          canAssignType: false,
          disabled: false,
          onChange: () => {},
          conflicts: [],
        }),
      );
      expect(html).toContain('aria-invalid="true"');
      expect(html).toContain('aria-describedby=');
      expect(plan.problems[0]).toMatch(/Position 2.*description/i);
    }
  }
});

it('links every repeated component to its own reference, parent and quantity', () => {
  const tree = copyTree(source);
  const context = {
    instance_id: '11111111-1111-4111-8111-111111111111',
    actor_sid: 'S-1-5-21-1-2-3-1001',
  };
  for (const marked of [[], [{ id: 'p1', position: 2, part: 'PANEL' }]]) {
    const draft = separateBoth();
    const html = renderToStaticMarkup(
      createElement(CopyComponents, {
        tree,
        marked,
        draft,
        plan: planDraft(tree, draft),
        disabled: false,
        owner: { context, role: 'Operator' },
        authority: { context, onAccessLost: () => {} },
        onEdit: () => {},
        onChecking: () => {},
      }),
    );
    const descriptions = new Set<string>();
    for (const row of tree.rows) {
      const label = 'Edit position ' + row.positions.join('.') + ' ' + row.line.part_number;
      const permitted = !marked.length || (row.positions.length > 1 && row.positions[0] === 2);
      const button = html
        .match(/<button\b[^>]*>[\s\S]*?<\/button>/g)
        ?.find((s) => s.includes('aria-label="' + label + '"'));
      expect(Boolean(button), label).toBe(permitted);
      if (!button) continue;
      const ids = button.match(/aria-describedby="([^"]+)"/)?.[1].split(' ') ?? [];
      expect(ids).toHaveLength(
        draft.edits[row.key] || planDraft(tree, draft).affected.has(row.key) ? 2 : 1,
      );
      for (const id of ids) expect(button).toContain('id="' + id + '"');
      expect(button).toContain(row.line.reference);
      expect(button).toContain(row.ancestors.at(-1)!.part_number);
      expect(button).toContain(row.line.quantity + ' ' + row.line.unit);
      descriptions.add(ids[0]);
    }
    expect(descriptions.size).toBe(marked.length ? 2 : 10);
  }
});

it('requires encodable replacement references while preserving multiline text and blanking', () => {
  const tree = copyTree(source);
  const initial = numberBranch(draftFor(source), tree.root, { new_part_number: 'FRAME' });
  const row = tree.rows[3];
  for (const [reference, valid] of [
    ['', true],
    ['Café – €\nTab\tEnd', true],
    ['x'.repeat(16384), true],
    ['x'.repeat(16385), false],
    ['\u0000', false],
    ['\u0081', false],
    ['\u2603', false],
  ] as const) {
    const plan = planDraft(
      tree,
      changeLine(initial, row, { ...lineEdit(initial, row), reference }),
    );
    expect(Boolean(plan.command)).toBe(valid);
    if (valid) expect(plan.command?.changes).toEqual([{ occurrence_path: ['p1'], reference }]);
    else expect(plan.componentProblem).toMatch(/reference.*position 2/i);
  }
});
