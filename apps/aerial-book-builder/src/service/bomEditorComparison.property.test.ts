import { expect, test } from 'vitest';
import type { DesignComparison, StructuralLine } from './generated/types.gen';
import { designHits, designReport, selectedDesignPath } from './bomDesignHits';
import { designRevisionOptions, validBuildQuantity } from './bomDesignChoices';
import type { EngineeringBom } from './generated/types.gen';

function line(root: string, branch: number, reference: string, parent = false): StructuralLine {
  const location = parent ? [branch] : [branch, 1];
  return {
    part_number: parent ? 'SUB' : 'RING',
    path: parent ? [root, 'SUB'] : [root, 'SUB', 'RING'],
    position_path: location,
    position: location.at(-1)!,
    occurrence_path: location.map(String),
    reference,
    unit: 'EA',
    item_number: '10',
    description: 'Shared design',
    quantity: -0.5,
    extended: -1,
    category: '',
    effective_from: null,
    effective_to: null,
    revision: root,
  };
}

function comparison(): DesignComparison {
  return {
    action: 'compare_designs',
    as_of: '2026-12-26',
    before_label: 'Old assembly',
    after_label: 'New assembly',
    build_quantity: 2,
    match: 'part',
    warnings: [],
    rows: [],
  };
}

test('revision choices distinguish source series and ignore missing evidence across repeated pages', () => {
  const loaded: EngineeringBom = {
    parent_part_number: 'FRAME',
    source_lines: [],
    source_revision: 'B',
    source_fingerprint: 'a'.repeat(64),
    unit: 'EA',
    description: 'Frame',
    source_comment: '',
    draft: {
      actor_sid: 'fixture',
      saved_at: '2026-12-01',
      lines: [],
      revision: 1,
      source_fingerprint: 'a'.repeat(64),
    },
  };
  const records = ['', 'A', 'B', undefined].flatMap((source_revision) =>
    [1, 2].map((revision) => ({
      source_revision,
      revision,
      action: 'save',
      saved_at: '2026-12-22',
    })),
  );
  for (let mask = 0; mask < 256; mask++) {
    const page = records.filter((_, i) => (mask & (1 << i)) !== 0);
    const events = [
      ...page,
      ...[...page].reverse(),
      { ...records[0], source_revision: 'X', action: 'approve' },
    ];
    const { options, unconfirmed } = designRevisionOptions(loaded, loaded, events);
    const expected = new Set(['B-1']);
    for (const record of page)
      if (record.source_revision !== undefined)
        expected.add(record.source_revision + '-' + record.revision);
    const saves = options.filter((r) => r.value.revision !== undefined);
    expect(saves.map(({ value }) => value.source_revision + '-' + value.revision)).toEqual([
      ...expected,
    ]);
    expect(unconfirmed).toBe(page.some((event) => event.source_revision === undefined));
    expect(options.filter((r) => r.value.working)).toHaveLength(1);
    const other = designRevisionOptions(loaded, { ...loaded, parent_part_number: 'BASE' }, events);
    expect(other.options.some((r) => r.value.working)).toBe(false);
  }
});

test('single and paired report requests reject quantities outside the same service bounds', () => {
  for (const magnitude of [Number.MIN_VALUE, 1e-12, 0.5, 999999.5, 1_000_000]) {
    expect(validBuildQuantity(magnitude)).toBe(true);
    expect(validBuildQuantity(-magnitude)).toBe(false);
  }
  for (const invalid of [0, -0, NaN, -Infinity, Infinity, 1_000_000.000001, Number.MAX_VALUE])
    expect(validBuildQuantity(invalid)).toBe(false);
});

test('a removed instruction hit opens its original path even though the component survives', () => {
  const data = comparison();
  data.rows.push({
    before: line('OLD', 1, 'Check lip', true),
    after: line('NEW', 1, 'Check gauge', true),
    parent_index: null,
    change: 'changed',
    fields: ['reference'],
    reason: 'Same component',
  });
  const [hit] = designHits(data, 'lip', 'all', false, new Set()).hits;
  expect(hit.change).toBe('removed');
  expect(hit.side).toBe('before');
  expect(selectedDesignPath(data, hit.index, hit.side)).toEqual([hit.pair.before]);
});

test('filtered design paths stay on the matching side through every repeated parent', () => {
  for (const change of ['changed', 'review'] as const) {
    for (let mask = 0; mask < 64; mask++) {
      const data = comparison();
      const left: number[] = [];
      const right: number[] = [];
      for (let branch = 1; branch <= 3; branch++) {
        const parent_index = data.rows.length;
        const before = (mask & (1 << parent_index)) !== 0;
        const after = (mask & (2 << parent_index)) !== 0;
        if (before) left.push(branch);
        if (after) right.push(branch);
        data.rows.push(
          {
            before: line('OLD', branch, '', true),
            after: line('NEW', branch, '', true),
            parent_index: null,
            change: 'unchanged',
            fields: [],
            reason: 'Same subassembly',
          },
          {
            before: line('OLD', branch, before ? 'Check lip' : ''),
            after: line('NEW', branch, after ? 'Check lip' : ''),
            parent_index,
            change,
            fields: ['reference'],
            reason: 'Inspect',
          },
        );
      }
      const original = designReport(data);
      const query = 'ring & lip';
      const { hits } = designHits(data, query, 'nested', true, new Set());
      expect(hits.map((hit) => hit.index)).toEqual(
        [1, 2, 3].filter((n) => left.includes(n) || right.includes(n)).map((n) => n * 2 - 1),
      );
      for (const hit of hits) {
        const branch = (hit.index + 1) / 2;
        const owner = right.includes(branch) ? 'NEW' : 'OLD';
        const path = selectedDesignPath(data, hit.index, hit.side);
        expect(path.map((r) => r.path)).toEqual([
          [owner, 'SUB'],
          [owner, 'SUB', 'RING'],
        ]);
        expect(path.map((r) => r.position_path)).toEqual([[branch], [branch, 1]]);
        expect(path.at(-1)?.reference).toBe('Check lip');
        if (change === 'review') expect(hit.change).toBe('review');
      }
      expect(designHits(data, query, 'direct', false, new Set()).hits).toHaveLength(0);
      expect(designReport(data)).toEqual(original);
    }
  }
});

test('the comparison outline exposes exactly the opened parents without losing export rows', () => {
  for (let branches = 1; branches <= 6; branches++) {
    const data = comparison();
    const roots: number[] = [];
    for (let n = 1; n <= branches; n++) {
      const common = { change: 'removed' as const, after: null, fields: [], reason: 'Left only' };
      const parent_index = data.rows.length;
      roots.push(parent_index);
      data.rows.push(
        { ...common, before: line('OLD', n, '', true), parent_index: null },
        { ...common, before: line('OLD', n, 'Check lip'), parent_index },
      );
    }
    const report = designReport(data);
    for (let mask = 0; mask < 2 ** branches; mask++) {
      const expanded = new Set(roots.filter((_, i) => mask & (1 << i)));
      const { hits } = designHits(data, '', 'all', false, expanded);
      expect(hits.map((hit) => hit.index)).toEqual(
        roots.flatMap((root) => (expanded.has(root) ? [root, root + 1] : [root])),
      );
      expect(designHits(data, 'lip', 'nested', false, expanded).hits).toHaveLength(branches);
      expect(designReport(data)).toEqual(report);
      expect(report.rows).toHaveLength(2 * branches);
    }
  }
});
