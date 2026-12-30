import { expect, it, vi } from 'vitest';
import type { ProcedureResponse, ProcedureSummary } from '../generated/types.gen';
import { emptyChange, proposedChanges } from './catalog';
import { inspectBatch, submitBatch, type BatchChecks } from './batch';
import { applyDetails, revisionLimit } from './batchDetails';
import { pageColours } from '../instructionPaper';

const signal = new AbortController().signal;
const row = (i = 1) =>
  ({
    procedure_id: 'INS-' + i,
    title: 'Read gauge ' + i,
    station: 'Cell 4',
    revision: '3',
    status: 'approved',
    languages: ['en'],
    signoffs: 1,
    approvals: 1,
    requires_reverification: false,
    revision_note: 'Initial',
    changed_at: '2026-12-25',
  }) as ProcedureSummary;
function detail(item: ProcedureSummary) {
  return {
    selected: item,
    current: item,
    latest: item,
    held: false,
    content: {
      procedure_id: item.procedure_id,
      title: item.title,
      station: item.station,
      language: 'en',
      signoffs: 1,
      steps: [{ title: 'Measure', instruction: 'Read the mark.', expected: '12.50 mm' }],
      paper: {
        orientation: 'portrait',
        steps_per_page: 4,
        cover: true,
        watermark: 'Controlled',
        cover_notes: {
          language: 'en',
          sections: [{ position: 1, heading: 'Purpose', text: 'Keep this.' }],
        },
        header_colour: '#000000',
        brand: { name: 'Plant A' },
      },
    },
  } as unknown as ProcedureResponse;
}
const api = (read: BatchChecks['read'] = async (item) => detail(item)): BatchChecks => ({
  author: 'author',
  read,
  reviewers: async () => ({ people: [{ sid: 'one', name: 'Morgan' }] }),
});
const receipt = () =>
  vi.fn(async () => ({ reference: 'INS-1', revision: '4', outcome: 'draft' as const }));

it('previews 500 unique current instructions and refuses oversized or duplicate revisions before a read', async () => {
  const rows = Array.from({ length: 500 }, (_, i) => row(i + 1));
  const input = {
    ...emptyChange,
    details: { station: 'Bay A', rename: { find: 'Read', replace: 'Check' } },
  };
  const batch = await inspectBatch(proposedChanges(rows, input), api(), signal);
  expect(revisionLimit).toBe(500);
  expect(batch).toHaveLength(500);
  expect(batch.every((item) => item.ready)).toBe(true);
  expect(batch[499].detailsPreview).toContainEqual({
    label: 'Title',
    before: 'Read gauge 500',
    after: 'Check gauge 500',
  });
  for (const bad of [
    [...rows, row(501)],
    [rows[0], rows[0]],
  ])
    expect(() => proposedChanges(bad, input)).toThrow(/500|once/i);
});

it('preserves all unselected paper data and work while applying names, station, photo layout and color overrides', async () => {
  const plan = proposedChanges([row()], {
    ...emptyChange,
    details: {
      titles: { 'INS-1': 'Calibrate gauge 0041' },
      station: 'Cell 6',
      orientation: 'landscape',
      steps_per_page: 2,
      full_images: true,
      palette: {
        colour: 'teal',
        border_colour: '#005511',
        header_colour: '#eeeeee',
        header_text: 'black',
      },
    },
  });
  const batch = await inspectBatch(plan, api(), signal);
  const save = receipt();
  await submitBatch(batch, 'Move to new cell', api(), save, vi.fn(), signal);
  expect(save).toHaveBeenCalledWith(
    expect.objectContaining({
      content: expect.objectContaining({
        title: 'Calibrate gauge 0041',
        station: 'Cell 6',
        requires_reverification: true,
        steps: detail(row()).content.steps,
        paper: expect.objectContaining({
          ...detail(row()).content.paper,
          orientation: 'landscape',
          steps_per_page: 2,
          full_images: true,
          colour: 'teal',
          border_colour: '#005511',
          header_colour: '#eeeeee',
          header_text: 'black',
        }),
      }),
    }),
    expect.any(Function),
  );
});

it('skips a protected cover, a translated title, a stale manual or an attempt to inject work changes', async () => {
  const inspect = async (details: object, override?: (copy: ProcedureResponse) => void) => {
    const [item] = await inspectBatch(
      proposedChanges([row()], { ...emptyChange, details }),
      api(async (item) => {
        const copy = detail(item);
        override?.(copy);
        return copy;
      }),
      signal,
    );
    return item;
  };
  expect((await inspect({ cover: false })).message).toMatch(/cover notes/i);
  expect(
    (
      await inspect({ rename: { find: 'Read', replace: 'Check' } }, (copy) => {
        copy.content.translations = [{ language: 'es', title: 'Leer', steps: [] }];
      })
    ).message,
  ).toMatch(/translat/i);
  expect(
    (
      await inspect({ cover: true }, (copy) => {
        copy.source_review_required = true;
      })
    ).message,
  ).toMatch(/document/i);
  expect((await inspect({ palette: { colour: 'navy', cover_notes: null } })).ready).toBe(false);
  expect((await inspect({ full_images: true, steps: [] })).ready).toBe(false);
  expect((await inspect({ orientation: 'portrait' })).ready).toBe(false);
});

it('checks the same layout on the second read and keeps training current for a paper-only change', async () => {
  const base = proposedChanges([row()], { ...emptyChange, details: { steps_per_page: 2 } });
  const batch = await inspectBatch(base, api(), signal);
  const stale = api(async (item) => {
    const copy = detail(item);
    copy.content.paper!.steps_per_page = 6;
    return copy;
  });
  const save = receipt();
  await submitBatch(batch, 'Give photos space', stale, save, vi.fn(), signal);
  expect(save).not.toHaveBeenCalled();
  await submitBatch(batch, 'Give photos space', api(), save, vi.fn(), signal);
  expect(save).toHaveBeenCalledWith(
    expect.objectContaining({
      content: expect.objectContaining({ requires_reverification: false }),
    }),
    expect.any(Function),
  );
});

it('changes one PDF field without replacing the other effective colors, covers, or brand', () => {
  const source = detail(row()).content;
  const before = pageColours(source.paper);
  const replacement = applyDetails(row(), source, { colours: { header_colour: '#ffffff' } });
  expect(replacement.problem).toBe('');
  expect(pageColours(replacement.next.paper)).toEqual({
    ...before,
    header: '#ffffff',
    headerText: 'black',
  });
  expect(replacement.changes).toEqual([
    { label: 'Header background', before: '#000000', after: '#ffffff' },
    { label: 'Header lettering', before: 'white', after: 'black' },
  ]);
  expect(replacement.next.paper?.cover_notes).toBe(source.paper?.cover_notes);
  expect(replacement.next.paper?.brand).toBe(source.paper?.brand);
  expect(replacement.training).toBe(false);
  expect(pageColours(source.paper)).toEqual(before);
  const border = applyDetails(row(), source, { colours: { border_colour: '#163273' } });
  expect(border.changes).toEqual([{ label: 'Page border', before: '#000000', after: '#163273' }]);
  expect(border.next.paper).toEqual({ ...source.paper, border_colour: '#163273' });
});

it('will not accept an invisible lettering combination or use a color change to rewrite branding', () => {
  const source = detail(row()).content;
  for (const details of [
    { colours: { border_colour: '#000000', brand: null } },
    { colours: { header_colour: 'red' } },
    { colours: { header_colour: '#000000', header_text: 'black' } },
    { colours: { footer_colour: '#ff77bb' }, palette: { colour: 'teal' } },
  ] as const)
    expect(applyDetails(row(), source, details).problem).toBeTruthy();
});
