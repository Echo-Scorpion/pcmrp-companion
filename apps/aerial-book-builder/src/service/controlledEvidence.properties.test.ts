import { expect, it, vi } from 'vitest';
import { selectedRecord, verifyOutput, type ControlledClient } from './controlledClient';
import { libraryWorkbook, evidenceWorkbook } from './controlledExcel';
import type { LibraryDetail, LibraryPage } from './controlledLibrary';
import { cleanScope, responseStatus, scopeProblem, sourceProblem } from './controlledModel';

const actor = { sid: 'S-1-5-21-1-2-3-4', name: 'Test supervisor', at: '2026-12-25T00:00:00Z' };
const scope = {
  job: 'J1',
  serial: '000120',
  operation: '10',
  occurrence: 'ROOT/010/020',
  part: '0007',
  bom_revision: 'D',
  order_number: 'S23',
  model: 'A',
};
const pin = {
  link_id: 'abb45d6f-4441-4207-8657-16a15f3ac32a',
  issued: actor,
  note: 'Use left hole',
  scope,
  version: '0',
  stage: null,
  exceptions: [],
  updated: null,
};
const file = { media_type: 'application/pdf' as const, byte_length: 16, sha256: 'a'.repeat(64) };
const drawing: LibraryDetail = {
  contract: 'companion-v1',
  context: { actor_sid: actor.sid, instance_id: 'cddf6e35-3659-44ec-be64-50fcb231237c' },
  publication: {
    code: 'D1',
    kind: 'drawing',
    label: 'A',
    revision: '1',
    title: 'Left tab',
    latest_revision: '1',
    latest_label: 'A',
    approved: actor,
    withdrawn: null,
    withdrawal_reason: null,
    scope: { part: scope.part },
    reason: 'First release',
    status: 'current',
  },
  definition: {
    fields: [],
    file,
    pages: 1,
    source: 'SharePoint',
    reference: 'L4',
    source_version: '001.0',
    instructions: 'Check hole',
  },
  link: pin,
  entry: null,
};
const signal = new AbortController().signal;
const read = () => vi.fn<ControlledClient['read']>();

function issued(version: number, latest: number): LibraryDetail {
  const exception = (n: number) => (n > 1 && n % 2 === 0 ? ['gap'] : []);
  const stage = (n: number) => (n === 1 ? ('complete' as const) : ('correct' as const));
  return {
    ...drawing,
    publication: { ...drawing.publication, kind: 'form' },
    definition: {
      instructions: 'Measure',
      file: null,
      pages: null,
      source: null,
      reference: null,
      fields: [
        {
          key: 'gap',
          label: 'Gap',
          required: true,
          kind: 'measurement',
          unit: 'mm',
          minimum: '0.010',
        },
      ],
    },
    link: {
      ...pin,
      version: String(latest),
      updated: actor,
      stage: stage(latest),
      exceptions: exception(latest),
    },
    entry: {
      version: String(version),
      stage: stage(version),
      recorded: actor,
      reason: version === 1 ? '' : 'Rechecked',
      note: 'Measurement ' + version,
      answers: [{ key: 'gap', value: exception(version).length ? '0.001' : '0.100' }],
      exceptions: exception(version),
    },
  };
}

it('rechecks the complete pinned record before output and ignores record key order', async () => {
  const originals = [drawing, issued(1, 1), issued(1, 3), issued(3, 3)];
  for (const item of originals) {
    const { publication: p, definition: d, link, entry } = item;
    const mutations: Partial<LibraryDetail>[] = [
      { context: { ...item.context, actor_sid: actor.sid + '2' } },
      ...[
        { label: 'B' },
        { revision: '2' },
        { code: 'D2' },
        { title: 'Right tab' },
        { scope: { part: '0008' } },
        { reason: 'Other release' },
        { approved: { ...actor, name: 'Another reviewer' } },
        { withdrawn: actor, withdrawal_reason: 'Reject', status: 'withdrawn' as const },
        { latest_revision: '2', latest_label: 'B', status: 'superseded' as const },
      ].map((change) => ({ publication: { ...p, ...change } })),
      { definition: { ...d, instructions: 'Do not drill' } },
      { link: { ...link!, note: 'Use right hole' } },
      { link: { ...link!, issued: { ...actor, sid: actor.sid + '2' } } },
      ...Object.keys(scope).map((key) => ({
        link: { ...link!, scope: { ...scope, [key]: 'DIFFERENT' } },
      })),
    ];
    if (entry) {
      mutations.push(
        { entry: { ...entry, answers: [{ key: 'gap', value: '3.00' }] } },
        { entry: { ...entry, reason: 'Other' } },
        { entry: { ...entry, recorded: { ...actor, at: '2026-12-26T00:00:00Z' } } },
        { link: { ...link!, version: '4' } },
        { definition: { ...d, fields: [{ ...d.fields[0], unit: 'in' }] } },
      );
    } else {
      for (const change of [
        { source_version: '002.0' },
        { reference: 'L5' },
        { pages: 2 },
        { file: { ...file, byte_length: 17 } },
        { file: { ...file, media_type: 'image/png' as const } },
        { file: { ...file, sha256: 'b'.repeat(64) } },
      ])
        mutations.push({ definition: { ...d, ...change } });
    }
    for (const change of mutations) {
      const changed = vi.fn();
      const lookup = read().mockResolvedValue({ ...item, ...change });
      await expect(
        verifyOutput({ read: lookup }, item, signal, changed),
        JSON.stringify(change),
      ).rejects.toThrow(/changed/i);
      expect(changed).toHaveBeenCalledOnce();
      expect(lookup).toHaveBeenCalledWith(
        { link_id: pin.link_id, version: entry?.version },
        signal,
      );
    }
    const reordered = {
      ...item,
      link: { ...link!, scope: Object.fromEntries(Object.entries(scope).reverse()) },
    };
    await expect(
      verifyOutput({ read: read().mockResolvedValue(reordered) }, item, signal, vi.fn()),
    ).resolves.toEqual(reordered);
  }
});

it('tracks later corrections without silently moving the selected signed response', async () => {
  for (let head = 1; head <= 8; head++) {
    for (let version = 1; version <= head; version++) {
      const initial = issued(version, version);
      const fresh = issued(version, head);
      const lookup = read().mockResolvedValueOnce(initial).mockResolvedValueOnce(fresh);
      const selected = selectedRecord({ read: lookup }, { link_id: pin.link_id });
      expect(await selected(signal)).toEqual(initial);
      const updated = await selected(signal);
      expect(lookup.mock.calls.map(([selection]) => selection)).toEqual([
        { link_id: pin.link_id },
        { link_id: pin.link_id, version: String(version) },
      ]);
      expect(updated.entry).toEqual(initial.entry);
      const state = responseStatus(updated.entry!, updated.link!);
      expect(state.historical).toBe(head !== version);
      expect(state.notice.includes('Exception')).toBe(head !== version && head % 2 === 0);
      expect(state.heading).toContain('Response ' + version + ' of ' + head);
      if (head !== version) {
        lookup.mockResolvedValueOnce(fresh);
        await expect(verifyOutput({ read: lookup }, initial, signal, vi.fn())).rejects.toThrow(
          /changed/,
        );
      }
    }
  }
});

it('rejects any mixed issue or template during an exact signed evidence export', async () => {
  const original = issued(2, 4);
  for (const version of [1, 2, 3, 4]) {
    for (const change of ['link', 'scope', 'instructions', 'units', 'unchanged']) {
      const lookup = read().mockImplementation(async (request) => {
        const n = Number(request.version);
        const fresh = issued(n, 4);
        if (n !== version) return fresh;
        switch (change) {
          case 'link':
            return {
              ...fresh,
              link: { ...fresh.link!, link_id: 'abb45d6f-4441-4207-8657-16a15f3ac32b' },
            };
          case 'scope':
            return { ...fresh, link: { ...fresh.link!, scope: { ...scope, serial: '120' } } };
          case 'instructions':
            return { ...fresh, definition: { ...fresh.definition, instructions: 'Elsewhere' } };
          case 'units':
            return {
              ...fresh,
              definition: {
                ...fresh.definition,
                fields: [{ ...fresh.definition.fields[0], unit: 'in' }],
              },
            };
          default:
            return fresh;
        }
      });
      const progress = vi.fn();
      const exported = evidenceWorkbook({ read: lookup }, original, signal, progress);
      if (change === 'unchanged') {
        const book = await exported;
        expect(book.sheets[0].rows.every((row) => row.includes('000120'))).toBe(true);
        expect(book.sheets[1].rows.map((row) => [row[1], row[7], row[8]])).toEqual([
          ['1', '0.100', 'mm'],
          ['2', '0.001', 'mm'],
          ['3', '0.100', 'mm'],
          ['4', '0.001', 'mm'],
        ]);
        expect(progress.mock.calls).toEqual([
          [1, 4],
          [2, 4],
          [3, 4],
          [4, 4],
        ]);
      } else {
        await expect(exported, change + ' at version ' + version).rejects.toThrow(/changed/);
        expect(progress).toHaveBeenCalledTimes(version === 2 ? 0 : version - 1);
      }
      expect(
        lookup.mock.calls.every(
          ([selection]) => selection.for_export && selection.link_id === pin.link_id,
        ),
      ).toBe(true);
    }
  }
});

it('preserves every released identifier through its code point limit and rejects the first excess', () => {
  const limits = {
    part: 256,
    serial: 256,
    order_number: 256,
    bom_revision: 256,
    occurrence: 500,
    job: 120,
    model: 120,
    operation: 120,
  };
  for (const [key, limit] of Object.entries(limits)) {
    for (const glyph of ['8', '測', '🚧']) {
      for (const delta of [-1, 0, 1]) {
        const value = glyph.repeat(limit + delta);
        const clean = cleanScope({ ...scope, [key]: ' ' + value + ' ' });
        expect(clean).toEqual({ ...scope, [key]: value });
        expect(Boolean(scopeProblem(clean, true, false))).toBe(delta === 1);
      }
    }
  }
});

it('requires a paired external item and version and preserves internal source identifiers', () => {
  for (const source of ['Engineering', 'Other', 'Supplier', 'SharePoint', 'Vault'] as const) {
    const external = ['SharePoint', 'Vault'].includes(source);
    const ids = [
      null,
      '',
      '  ',
      '001.A',
      '測'.repeat(120),
      '🚧'.repeat(120),
      '0'.repeat(121),
      'a\nb',
      'bad\\path',
    ];
    for (const reference of ids)
      for (const source_version of ids) {
        const admissible = (value: string | null) =>
          [ids[3], ids[4], ids[5]].includes(value) || (!external && value === null);
        expect(
          !sourceProblem({ source, reference, source_version }),
          JSON.stringify([source, reference, source_version]),
        ).toBe(admissible(reference) && admissible(source_version));
      }
  }
});

it('stops paged Excel output on a changed snapshot, duplicate, stalled page or cancellation', async () => {
  for (const total of [1, 29, 30, 31, 60, 61]) {
    const summary = {
      total,
      snapshot: '1',
      counts: { all: total },
      folders: [],
      tags: [],
      more_folders: false,
      more_tags: false,
    };
    const items = Array.from({ length: total }, (_, i) => ({
      ...drawing,
      link: null,
      publication: { ...drawing.publication, code: 'D' + i },
    }));
    for (const failure of ['ok', 'stale', 'stall', 'cancel', 'duplicate']) {
      if (failure === 'duplicate' && total === 1) continue;
      const abort = new AbortController();
      const list = vi.fn<ControlledClient['list']>().mockImplementation(async (query) => {
        const start = query.offset ?? 0;
        const end = Math.min(start + 30, total);
        const page: LibraryPage = {
          contract: drawing.contract,
          context: drawing.context,
          items: items.slice(start, end),
          next_offset: end < total ? end : null,
          summary,
        };
        if (end === total) {
          if (failure === 'duplicate') page.items[page.items.length - 1] = items[0];
          if (failure === 'stall') page.next_offset = start;
          if (failure === 'stale') page.summary = { ...summary, snapshot: '2' };
          if (failure === 'cancel') abort.abort();
        }
        return page;
      });
      const progress = vi.fn();
      const exported = libraryWorkbook(
        { list, system: 'documents' },
        { view: 'catalog' },
        summary,
        abort.signal,
        progress,
      );
      if (failure === 'ok') {
        const book = await exported;
        expect(book.sheets[0].rows.map((row) => row[0])).toEqual(
          items.map((item) => item.publication.code),
        );
        expect(progress).toHaveBeenLastCalledWith(total, total);
      } else await expect(exported, failure).rejects.toThrow();
      expect(list).toHaveBeenCalledTimes(Math.ceil(total / 30));
      expect(
        list.mock.calls.every(([query], i) => query.offset === 30 * i && query.for_export),
      ).toBe(true);
    }
  }
});
