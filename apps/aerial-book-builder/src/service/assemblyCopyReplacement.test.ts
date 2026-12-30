import { beforeEach, expect, it, vi } from 'vitest';
import { readEngineeringWorkspace, changeEngineeringWorkspace } from './client';
import { readReplacementTree } from './assemblyCopyReplacement';
import type { CopySource, PartDetailResult } from './generated/types.gen';

vi.mock('./client', () => ({
  readEngineeringWorkspace: vi.fn(),
  changeEngineeringWorkspace: vi.fn(),
}));
const context = {
  instance_id: '11111111-1111-4111-8111-111111111111',
  actor_sid: 'S-1-5-21-1-2-3-1001',
};
const authority = { context, onAccessLost: vi.fn() };
const signal = new AbortController().signal;
const read = vi.mocked(readEngineeringWorkspace);
const request = new Request('https://fixture.invalid/engineering/bom/workspace');
const source: CopySource = {
  action: 'copy_source',
  source_fingerprint: 'a'.repeat(64),
  serial_eligible: false,
  occurrence_count: 1,
  assemblies: [
    {
      part_number: 'PANEL',
      description: 'Panel',
      model: 'M',
      revision: 'B',
      part_type: 'FAB',
      unit: 'EA',
      comments: [],
      parents: [],
      lines: [
        {
          line_id: 'one',
          item_number: '1',
          part_number: 'PIN',
          description: 'Pin',
          unit: 'EA',
          has_children: false,
          quantity: -1,
          reference: 'Left',
          effective_from: null,
          effective_to: null,
        },
      ],
    },
  ],
};
const selected: PartDetailResult = {
  action: 'part_detail',
  part_number: 'PANEL',
  source_fingerprint: 'b'.repeat(64),
  has_bom: true,
  current: { description: 'Panel', part_kind: 'A', unit: 'EA' },
};
const reply = (result: CopySource | PartDetailResult) => ({
  request,
  response: new Response(),
  error: undefined,
  data: { contract: 'companion-v1' as const, context, result },
});
beforeEach(() => vi.resetAllMocks());

it('confirms an outside assembly against the selected copy candidate before showing its components', async () => {
  read.mockResolvedValueOnce(reply(source)).mockResolvedValueOnce(reply(selected));
  const tree = await readReplacementTree(authority, 'PANEL', selected.source_fingerprint, signal);
  expect(tree.rows.map((row) => row.line.part_number)).toEqual(['PIN']);
  expect(read.mock.calls.map(([input]) => input.body.query)).toEqual([
    { action: 'copy_source', source_part_number: 'PANEL' },
    { action: 'part_detail', part_number: 'PANEL', for_copy: true },
  ]);
  expect(changeEngineeringWorkspace).not.toHaveBeenCalled();
});

it('does not show descendants of a changed candidate, wrong assembly or incomplete capture', async () => {
  for (const change of [
    { source_fingerprint: 'c'.repeat(64) },
    { part_number: 'OTHER' },
    { has_bom: false },
    { current: null },
  ]) {
    read
      .mockResolvedValueOnce(reply(source))
      .mockResolvedValueOnce(reply({ ...selected, ...change }));
    await expect(
      readReplacementTree(authority, 'PANEL', selected.source_fingerprint, signal),
    ).rejects.toThrow();
  }
  read.mockResolvedValueOnce(reply({ ...source, occurrence_count: 9 }));
  await expect(
    readReplacementTree(authority, 'PANEL', selected.source_fingerprint, signal),
  ).rejects.toThrow();
  read.mockResolvedValueOnce(reply(source));
  await expect(
    readReplacementTree(authority, 'OTHER', selected.source_fingerprint, signal),
  ).rejects.toThrow();
  expect(changeEngineeringWorkspace).not.toHaveBeenCalled();
});
