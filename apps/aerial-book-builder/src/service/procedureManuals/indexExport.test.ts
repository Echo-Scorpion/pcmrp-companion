import { expect, it, vi } from 'vitest';
import type { ProcedureSummary, PostStatus } from '../generated/types.gen';
import { parseTable } from '../bomChangePreview';
import { approvedCsv, approvedPdfCsv, verifyLibrary } from './indexExport';
import { collectCatalog } from '../procedureLibrary/catalog';

// The separate synthetic browser fixture verifies actual QR pixels.
vi.mock('../procedureFeedback/paper', () => ({
  verifyPrintedCode: async (url: string, grid: string[]) => {
    if (grid?.[0] !== url) throw Error('mismatch');
  },
}));

const version = (id: string): ProcedureSummary => ({
  procedure_id: id,
  revision: '3',
  title: 'Measure, "A"',
  station: '\t=1+1',
  approvals: 1,
  signoffs: 1,
  status: 'approved',
  languages: ['en', 'es'],
  changed_at: '2026-12-25',
  revision_note: 'Keep\nboth lines',
  requires_reverification: true,
  part_number: '0041',
  operation: null,
  tags: ['Night shift', 'Weld'],
  folder: 'First / Weld',
  review_on: '2027-01-31',
});

it('exports every approved row with round-trippable text, neutralized formulas and actual Companion codes', () => {
  const rows = Array.from({ length: 211 }, (_, index) => version('INS-' + index));
  const [headers, ...records] = parseTable(approvedCsv(rows));
  expect(records).toHaveLength(211);
  const last = Object.fromEntries(headers.map((heading, i) => [heading, records[210][i]]));
  expect(last).toMatchObject({
    'Procedure ID': 'INS-210',
    Title: 'Measure, "A"',
    Station: "'\t=1+1",
    'Revision note': 'Keep\nboth lines',
    Part: '0041',
    'Current code': 'SOP/INS-210',
    'Revision code': 'REV/INS-210/3',
    Languages: 'en, es',
    'Review date': '2027-01-31',
  });
  expect(JSON.stringify(last)).not.toMatch(/https?:|data:|blob:/);
});

function status(active = true) {
  const origin = 'https://manuals.example:8443';
  const token = 'A'.repeat(32);
  const link = (kind: string) => {
    const url = origin + '/posted/#' + kind + '=' + token;
    return { url, grid: [url] };
  };
  return {
    contract: 'companion-v1',
    context: { actor_sid: 'practice', instance_id: 'demo' },
    version: '2',
    active,
    available: true,
    origin,
    revision: '3',
    protected: true,
    expires_at: '2099-01-01T00:00:00Z',
    token: active ? token : null,
    links: active ? { steps: link('steps'), pdf: link('pdf') } : {},
  } as PostStatus;
}

it('requires a second status for each current PDF, leaves unavailable rows blank and never includes step links', async () => {
  const rows = [version('A'), version('B')];
  const read = vi.fn(async (row: ProcedureSummary) => status(row.procedure_id === 'A'));
  const fresh = vi.fn(async () => rows);
  const csv = await approvedPdfCsv(
    rows,
    read,
    fresh,
    new AbortController().signal,
    () => true,
    () => {},
  );
  const [headers, first, second] = parseTable(csv);
  expect(first[headers.indexOf('Live PDF')]).toBe(status().links?.pdf.url);
  expect(first[headers.indexOf('Password required')]).toBe('Yes');
  expect(second[headers.indexOf('Live PDF')]).toBe('');
  expect(csv).not.toContain('#steps=');
  expect(read).toHaveBeenCalledTimes(3);
  expect(fresh).toHaveBeenCalledOnce();
  expect(approvedCsv(rows)).not.toContain('Live PDF');
});

it('refuses changed permissions, status, QR codes and expired or missing links without leaking links to errors', async () => {
  const rows = [version('A')];
  for (const changed of [
    status(false),
    { ...status(), revision: '4' },
    { ...status(), protected: false },
    { ...status(), version: '3' },
    { ...status(), expires_at: '2020-01-01T00:00:00Z' },
    { ...status(), links: { steps: status().links!.steps } },
    {
      ...status(),
      links: { ...status().links, pdf: { url: 'https://private.example', grid: [] } },
    },
  ]) {
    let reads = 0;
    const result = approvedPdfCsv(
      rows,
      async () => (reads++ ? changed : status()),
      async () => rows,
      new AbortController().signal,
      () => true,
      () => {},
    );
    await expect(result).rejects.toThrow(
      /^A visitor link or print permission changed\. Refresh the library and check sharing before exporting again\.$/,
    );
  }
  const read = vi.fn(async () => status(false));
  await expect(
    approvedPdfCsv(
      rows,
      read,
      async () => rows,
      new AbortController().signal,
      () => false,
      () => {},
    ),
  ).rejects.toThrow();
  expect(read).not.toHaveBeenCalled();
  await expect(
    approvedPdfCsv(
      rows,
      read,
      async () => rows,
      new AbortController().signal,
      () => true,
      () => {},
    ),
  ).rejects.toThrow(/No eligible/);
  const controller = new AbortController();
  await expect(
    approvedPdfCsv(
      rows,
      async () => status(),
      async () => rows,
      controller.signal,
      () => true,
      () => controller.abort(),
    ),
  ).rejects.toMatchObject({ name: 'AbortError' });
});

it('refuses incomplete, changed and mixed approvals before exporting the whole library', () => {
  const a = version('A'),
    b = version('B');
  expect(() => verifyLibrary([a, b], [b, a])).not.toThrow();
  for (const stale of [
    [a],
    [a, b, version('C')],
    [a, { ...b, revision: '9' }],
    [a, { ...b, status: 'draft' as const }],
    [a, a],
  ])
    expect(() => verifyLibrary([a, b], stale)).toThrow(/changed/);
  for (const rows of [
    [],
    [a, a],
    [{ ...a, procedure_id: '../A' }],
    [{ ...a, revision: '9223372036854775808' }],
    [{ ...a, status: 'draft' as const }],
  ])
    expect(() => approvedCsv(rows)).toThrow();
});

it('never calls a skipped or oversized directory page a complete export', async () => {
  const signal = new AbortController().signal;
  const items = Array.from({ length: 200 }, (_, i) => version('INS-' + i));
  const end = { items: [version('NEXT')], next_offset: null };
  expect(
    await collectCatalog(
      async (offset) => (offset ? end : { items, next_offset: 200 }),
      signal,
      true,
    ),
  ).toHaveLength(201);
  for (const page of [
    { items, next_offset: 201 },
    { items: items.slice(0, 1), next_offset: 200 },
    { items: [...items, version('EXTRA')], next_offset: null },
  ])
    await expect(
      collectCatalog(async (offset) => (offset ? end : page), signal, true),
    ).rejects.toThrow(/changed/);
});
