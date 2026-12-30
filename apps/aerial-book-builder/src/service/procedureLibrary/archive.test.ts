import { issueText } from '../interfaceLanguage/issue';
import { digest } from '../procedureMediaStudio/attachments';
import { expect, it } from 'vitest';
import { uiText } from '../interfaceLanguage';
import { matchesWord } from '../procedureManuals/wordIdentity';
import { collectCatalog } from './catalog';
import { archiveMessage, canCancelArchive, type ArchiveStatus } from './archiveStatus';
import {
  exportProcedures,
  archivePositions,
  archiveFailure,
  type ArchivePort,
  type ArchiveCommand,
} from './archive';
import type { ProcedureResponse, ProcedureSummary } from '../generated/types.gen';
const row: ProcedureSummary = {
  procedure_id: 'WELD-01',
  revision: '3',
  title: 'Check the fixture',
  languages: ['en', 'es'],
  status: 'approved',
  approvals: 1,
  signoffs: 1,
  operation: null,
  part_number: null,
  revision_note: 'Verify width',
  changed_at: '2027-01-03',
  requires_reverification: true,
  station: 'Weld',
};
const sha256 = 'ab'.repeat(32);
const id = 'a52692c2-8fc2-4212-aa80-13be0529db7f';
function example() {
  const calls: ArchiveCommand[] = [];
  const clip = { mime: 'video/webm', sha256, size: 333, alt: 'Align the stop' };
  const source = {
    held: false,
    current: row,
    selected: row,
    latest: row,
    content: {
      procedure_id: row.procedure_id,
      language: 'en',
      translations: [{ language: 'es' }],
      steps: [{ media: [clip] }, { media: [clip] }],
    },
  } as unknown as ProcedureResponse;
  const port: ArchivePort = {
    read: async () => source,
    snapshot: async () => digest(new Blob(['WELD-01\t3\t0\t\t\n'])),
    word: async (item) => ({
      revision: item.revision,
      procedure_id: item.procedure_id,
      data: 'UEs=',
    }),
    media: async () => 'AAAA',
    execute: async (command) => {
      calls.push(command);
      switch (command.action) {
        case 'begin':
          return { id };
        case 'choose':
          return { chosen: true };
        case 'finish':
          return { saved: true };
        case 'cancel':
          return { saved: false };
        default:
          return { ok: true };
      }
    },
  };
  return { port, source, calls };
}
const run = (port: ArchivePort, signal = new AbortController().signal) =>
  exportProcedures([row], port, signal, () => {});

it('accepts an older Word reply but requires an exact language, reference and revision when supplied', () => {
  const link = { procedure_id: row.procedure_id, revision: row.revision };
  expect(matchesWord(link, link, 'es-MX')).toBe(true);
  expect(matchesWord({ ...link, language: 'es-MX' }, link, 'es-MX')).toBe(true);
  for (const change of [
    { language: null },
    { language: 'es' },
    { language: 'en' },
    { procedure_id: 'OTHER' },
    { revision: '4' },
  ])
    expect(matchesWord({ ...link, ...change }, link, 'es-MX')).toBe(false);
});

it('drops the whole archive when a Word reply echoes a different language', async () => {
  const { port, calls } = example();
  port.word = async (item) => ({ ...item, language: 'en', data: 'UEs=' });
  await expect(run(port)).rejects.toThrow(/Word document did not match WELD-01/);
  expect(calls.filter((c) => c.action === 'word')).toHaveLength(1);
  expect(calls.at(-1)?.action).toBe('cancel');
  expect(calls.some((c) => c.action === 'choose')).toBe(false);
});

it('keeps cancellation tied to the actual ZIP phase in either language', async () => {
  const { port } = example();
  const events: ArchiveStatus[] = [];
  await exportProcedures(
    [row],
    port,
    new AbortController().signal,
    (status) => events.push(status),
    async () => [row],
  );
  expect(events.map((event) => event.kind)).toEqual([
    'prepare',
    'choose',
    'verify',
    'library',
    'finish',
  ]);
  const english = events.map((event) => archiveMessage(event, uiText('en')));
  const spanish = events.map((event) => archiveMessage(event, uiText('es')));
  expect(english[0]).toBe('Preparing 1 of 1 · WELD-01');
  expect(spanish[0]).toBe('Preparando 1 de 1 · WELD-01');
  expect(english[1]).toBe('Choose where to save the ZIP in Windows.');
  expect(spanish[1]).toBe('Elija dónde guardar el ZIP en Windows.');
  expect(english[4]).toBe('Saving the checked ZIP…');
  expect(spanish[4]).toBe('Guardando el ZIP verificado…');
  expect(events.map(canCancelArchive)).toEqual([true, false, true, true, false]);
});

it('keeps CSV progress cancelable and clears the action for every final response', () => {
  const statuses: ArchiveStatus[] = [
    { kind: 'starting' },
    { kind: 'links', current: 4, total: 10 },
    { kind: 'csv', total: 10 },
    { kind: 'private' },
    { kind: 'zip', total: 10 },
    { kind: 'saved' },
    { kind: 'dismissed' },
    { kind: 'aborted' },
  ];
  expect(statuses.map(canCancelArchive)).toEqual([
    true,
    true,
    false,
    false,
    false,
    false,
    false,
    false,
  ]);
  for (const status of statuses) {
    expect(archiveMessage(status, uiText('es'))).not.toEqual(archiveMessage(status, uiText('en')));
  }
  expect(archiveMessage({ kind: 'zip', total: 1 }, uiText('es'))).toContain(
    '1 procedimiento aprobado.',
  );
  expect(archiveMessage({ kind: 'csv', total: 20 }, uiText('es'))).toContain(
    '20 procedimientos aprobados.',
  );
  expect(canCancelArchive(undefined)).toBe(false);
});

it('includes only explicitly published, current manuals and rechecks the grant after choosing a destination', async () => {
  const { port, source, calls } = example();
  const manual = { code: 'M-1', revision: '4', page: 1, sha256, manual: true as const };
  const copy = {
    ...source,
    manual,
    source_snapshot: '1'.repeat(64),
    content: {
      ...source.content,
      steps: [{ ...source.content.steps[0], document_source: manual }],
    },
  };
  port.read = async () => copy;
  port.snapshot = async () =>
    digest(new Blob(['WELD-01\t3\t0\t' + copy.source_snapshot + '\t' + sha256 + '\n']));
  let reads = 0;
  port.manual = async (reference) => {
    reads++;
    expect(reference).toEqual(manual);
    return { sha256, mime: 'application/pdf', data: 'JVBERi0=' };
  };
  await expect(run(port)).resolves.toBe(true);
  expect(calls.filter((command) => command.action === 'manual')).toEqual([
    {
      action: 'manual',
      id,
      procedure_id: row.procedure_id,
      revision: '3',
      sha256,
      mime: 'application/pdf',
      data: 'JVBERi0=',
    },
  ]);
  expect(reads).toBe(2);
  calls.length = 0;
  port.read = async () => ({ ...copy, held: true });
  await expect(run(port)).rejects.toThrow(/manual/i);
  expect(reads).toBe(2);
  expect(calls.map((c) => c.action)).toEqual(['begin', 'cancel']);
  calls.length = 0;
  port.read = async () =>
    calls.some((c) => c.action === 'choose') ? { ...copy, manual: null } : copy;
  await expect(run(port)).rejects.toThrow(/manual/i);
  expect(calls.at(-1)?.action).toBe('cancel');
  calls.length = 0;
  port.manual = async () => ({ sha256: 'e'.repeat(64), mime: 'application/pdf', data: 'JVBERi0=' });
  await expect(run(port)).rejects.toThrow(/manual/i);
  expect(calls.at(-1)?.action).toBe('cancel');
});
it('counts every approved page and admits exactly 10,000 to ZIP without truncating 10,001', async () => {
  const signal = new AbortController().signal;
  const code = (n: number) => 'WI-' + String(n).padStart(5, '0');
  let pages = 0;
  const rows = await collectCatalog(
    async (offset) => {
      expect(offset).toBe(200 * pages);
      pages++;
      const last = offset === 10_000;
      return {
        items: Array.from({ length: last ? 1 : 200 }, (_, i) => ({
          ...row,
          procedure_id: code(offset + i + 1),
        })),
        next_offset: last ? null : offset + 200,
      };
    },
    signal,
    true,
  );
  expect(pages).toBe(51);
  expect(rows).toHaveLength(10_001);

  // Intercept the actual begin command. No session, document data or per-row calls.
  const { port } = example();
  const boundary = new Error('Stop at ZIP admission');
  let begins = 0;
  port.execute = async (command) => {
    if (command.action !== 'begin') throw new Error('Unexpected ZIP command');
    begins++;
    expect(command.items).toHaveLength(10_000);
    expect(
      command.items.every(
        (item, i) => item.procedure_id === code(i + 1) && item.revision === row.revision,
      ),
    ).toBe(true);
    throw boundary;
  };
  const attempt = () => exportProcedures(rows, port, signal, () => {});
  await expect(attempt()).rejects.toThrow('Choose between one and 10,000 approved procedures.');
  expect(begins).toBe(0);
  expect(rows.pop()?.procedure_id).toBe('WI-10001');
  await expect(attempt()).rejects.toBe(boundary);
  expect(begins).toBe(1);
});

it('allows an empty first page when no approvals are visible', async () => {
  await expect(
    collectCatalog(
      async () => ({ items: [], next_offset: null }),
      new AbortController().signal,
      true,
    ),
  ).resolves.toEqual([]);
});

const finalPages: { change: string; items: ProcedureSummary[]; promised?: boolean }[] = [
  { change: 'the only approval disappears', items: [] },
  { change: 'a hidden ID is replaced at the same count', items: [{ ...row, procedure_id: 'NEW' }] },
  { change: 'the approved revision advances', items: [{ ...row, revision: '4' }] },
  { change: 'a prior revision returns', items: [{ ...row, revision: '2' }] },
  { change: 'a draft leaks into the directory', items: [{ ...row, status: 'draft' }] },
  { change: 'a promised continuation returns empty', items: [], promised: true },
];
it('cancels the complete ZIP if the final membership or the promised continuation differs', async () => {
  for (const { items, promised, change } of finalPages) {
    const { port, calls } = example();
    const signal = new AbortController().signal;
    const reread = () =>
      collectCatalog(
        async (offset) =>
          promised && offset === 0
            ? { items: [row], next_offset: 1 }
            : { items, next_offset: null },
        signal,
        true,
      );
    await expect(exportProcedures([row], port, signal, () => {}, reread)).rejects.toThrow(
      /library changed/i,
    );
    expect(calls.slice(-2).map((c) => c.action)).toEqual(['choose', 'cancel']);
    expect(
      calls.some((c) => c.action === 'finish'),
      change,
    ).toBe(false);
  }
});

it('rechecks membership after Windows chooses a destination for a full-library ZIP', async () => {
  const { port, calls } = example();
  await expect(
    exportProcedures(
      [row],
      port,
      new AbortController().signal,
      () => {},
      async () => [],
    ),
  ).rejects.toThrow(/library changed/i);
  expect(calls.slice(-2).map((c) => c.action)).toEqual(['choose', 'cancel']);
});
it('exports the approved source, each language and one copy of repeated media', async () => {
  const { port, calls } = example();
  await expect(run(port)).resolves.toBe(true);
  expect(calls.map((item) => item.action)).toEqual([
    'begin',
    'content',
    'media',
    'word',
    'word',
    'choose',
    'finish',
  ]);
  expect(calls[0]).toEqual({
    action: 'begin',
    items: [{ procedure_id: 'WELD-01', revision: '3', languages: ['en', 'es'] }],
  });
  expect(calls[1]).toMatchObject({ id, held: false });
  expect(calls[2]).toEqual({
    id,
    action: 'media',
    revision: '3',
    procedure_id: row.procedure_id,
    sha256,
    mime: 'video/webm',
    data: 'AAAA',
  });
  expect(calls[4]).toMatchObject({ id, language: 'es' });
});
it('cancels a ZIP when access to the approved references changes in the save dialog', async () => {
  const { port, source, calls } = example();
  const document_source = { code: 'DW-1', revision: '2', page: 1, sha256 };
  const content = {
    ...source.content,
    steps: [{ ...source.content.steps[0], document_source }, source.content.steps[1]],
  };
  const approved = { ...source, content, source_snapshot: 'f'.repeat(64) };
  port.read = async () =>
    calls.some(({ action }) => action === 'choose')
      ? { ...source, source_review_required: true }
      : approved;
  await expect(run(port)).rejects.toThrow(/access to document references/i);
  expect(calls[1]).toMatchObject({ action: 'content', content });
  expect(calls.slice(-2).map((x) => x.action)).toEqual(['choose', 'cancel']);
  const missing = example();
  missing.port.read = async () => ({ ...source, content });
  await expect(run(missing.port)).rejects.toThrow(/verify the document references/i);
  expect(missing.calls.map((x) => x.action)).toEqual(['begin', 'cancel']);
  const permitted = example();
  permitted.port.read = async () => approved;
  permitted.port.snapshot = async () =>
    digest(new Blob(['WELD-01\t3\t0\t' + approved.source_snapshot + '\t\n']));
  await expect(run(permitted.port)).resolves.toBe(true);
});
it('marks an existing hold on non-manual revision data and each Word language', async () => {
  const { port, source, calls } = example();
  port.read = async () => ({ ...source, held: true });
  port.snapshot = async () => digest(new Blob(['WELD-01\t3\t1\t\t\n']));
  const words: string[] = [];
  port.word = async (item, held, language) => {
    if (held) words.push(language);
    return { ...item, language, data: 'UEs=' };
  };
  await expect(run(port)).resolves.toBe(true);
  expect(calls.find((c) => c.action === 'content')).toMatchObject({ held: true });
  expect(words).toEqual(row.languages);
});

it('drops the entire archive if a hold starts or an instruction changes while exporting', async () => {
  const { port, source, calls } = example();
  let checks = 0;
  port.read = async () => ({ ...source, held: checks++ > 0 });
  await expect(run(port)).rejects.toThrow(/changed/);
  expect(calls.at(-1)).toEqual({ id, action: 'cancel' });
  expect(calls.some((item) => item.action === 'finish')).toBe(false);
  const changed = example();
  changed.port.read = async () => ({ ...source, current: { ...row, revision: '5' } });
  await expect(run(changed.port)).rejects.toThrow(/changed/);
  expect(changed.calls.map((item) => item.action)).toEqual(['begin', 'cancel']);
});
it('checks again for holds after the Windows dialog and stops on cancellation', async () => {
  const { port, source, calls } = example();
  port.read = async () => ({ ...source, held: calls.some(({ action }) => action === 'choose') });
  await expect(run(port)).rejects.toThrow(/hold/i);
  expect(calls.slice(-2).map((x) => x.action)).toEqual(['choose', 'cancel']);
  const skip = example();
  const execute = skip.port.execute;
  skip.port.execute = async (command) => {
    const reply = await execute(command);
    return command.action === 'choose' ? { chosen: false } : reply;
  };
  await expect(run(skip.port)).resolves.toBe(false);
  expect(skip.calls.at(-1)).toEqual({ id, action: 'choose' });
});
it('never finishes after access loss, cancellation or a different document coming back', async () => {
  const stopped = example();
  const abort = new AbortController();
  stopped.port.media = async () => {
    abort.abort();
    return 'AAAA';
  };
  await expect(run(stopped.port, abort.signal)).rejects.toMatchObject({ name: 'AbortError' });
  expect(stopped.calls.map((item) => item.action)).toEqual(['begin', 'content', 'cancel']);
  const mixed = example();
  mixed.port.word = async () => ({ procedure_id: 'OTHER', revision: '3', data: 'UEs=' });
  await expect(run(mixed.port)).rejects.toThrow(/match/);
  expect(mixed.calls.at(-1)).toEqual({ id, action: 'cancel' });
  const denied = example();
  denied.port.read = async () => {
    throw new Error('Check your access');
  };
  await expect(run(denied.port)).rejects.toThrow(/access/);
  expect(denied.calls.at(-1)).toEqual({ id, action: 'cancel' });
});

it('rejects a late hold on an early row even after its detailed check passed', async () => {
  const { port, calls, source } = example();
  const later = { ...row, procedure_id: 'WELD-02' };
  const rows = [row, later];
  let late = false;
  port.read = async ({ procedure_id }) => {
    const selected = procedure_id === row.procedure_id ? row : later;
    if (selected === later && calls.some((c) => c.action === 'choose')) late = true;
    return { ...source, selected, current: selected, content: { ...source.content, procedure_id } };
  };
  let confirmations = 0;
  port.snapshot = async (items) => {
    confirmations++;
    expect(late).toBe(true);
    expect(items.map((item) => item.procedure_id)).toEqual(['WELD-01', 'WELD-02']);
    return digest(new Blob(['WELD-01\t3\t1\t\t\nWELD-02\t3\t0\t\t\n']));
  };
  await expect(
    exportProcedures(
      rows,
      port,
      new AbortController().signal,
      () => {},
      async () => rows,
    ),
  ).rejects.toThrow(/library changed/i);
  expect(confirmations).toBe(1);
  expect(calls.slice(-2).map((c) => c.action)).toEqual(['choose', 'cancel']);
});

it('cannot finish with an absent, stale or interrupted final library response', async () => {
  for (const mode of ['missing', 'revision', 'held', 'cancel'] as const) {
    const { port, calls } = example();
    const stop = new AbortController();
    port.snapshot = async () => {
      if (mode === 'missing') return undefined;
      if (mode === 'cancel') stop.abort();
      return digest(
        new Blob([
          'WELD-01\t' +
            (mode === 'revision' ? '4' : '3') +
            '\t' +
            (mode === 'held' ? '1' : '0') +
            '\t\t\n',
        ]),
      );
    };
    await expect(run(port, stop.signal)).rejects.toThrow();
    expect(calls.slice(-2).map((c) => c.action)).toEqual(['choose', 'cancel']);
  }
});

it('finishes ten thousand approvals with one final decision and respects the file budget', async () => {
  const { port, source } = example();
  const rows = Array.from({ length: 10_000 }, (_, i) => ({
    ...row,
    procedure_id: 'ITEM-' + String(i).padStart(5, '0'),
    languages: ['en'],
  }));
  const lookup = new Map(rows.map((r) => [r.procedure_id, r]));
  const reference = rows.map((r) => r.procedure_id + '\t3\t0\t\t\n').join('');
  let reads = 0,
    reviews = 0,
    pending = false;
  const phase: string[] = [];
  port.read = async ({ procedure_id }) => {
    const selected = lookup.get(procedure_id)!;
    reads++;
    if (pending) throw Error('unexpected per-item wait after choosing a large ZIP');
    return {
      ...source,
      current: selected,
      selected,
      content: { ...source.content, procedure_id, translations: [], steps: [] },
    };
  };
  port.execute = async (command) => {
    if (command.action === 'begin') {
      phase.push('begin');
      return { id };
    }
    if (command.action === 'choose') {
      pending = true;
      phase.push('choose');
      return { chosen: true };
    }
    if (command.action === 'finish') {
      phase.push('finish');
      return { saved: true };
    }
    if (command.action === 'cancel') phase.push('cancel');
    return { ok: true };
  };
  port.snapshot = async (items) => {
    expect(pending).toBe(true);
    expect(items).toHaveLength(10_000);
    reviews++;
    return digest(new Blob([reference]));
  };
  await expect(
    exportProcedures(
      [...rows].reverse(),
      port,
      new AbortController().signal,
      () => {},
      async () => rows,
    ),
  ).resolves.toBe(true);
  expect([reads, reviews]).toEqual([10_000, 1]);
  expect(phase).toEqual(['begin', 'choose', 'finish']);
  const tooMany = rows.map((r) => ({
    ...r,
    languages: ['en', 'es', 'de', 'fr', 'it', 'pt', 'nl', 'no', 'uk'],
  }));
  await expect(
    exportProcedures(tooMany, port, new AbortController().signal, () => {}),
  ).rejects.toThrow(/100,000 files and 64 GiB/);
  expect(phase).toEqual(['begin', 'choose', 'finish']);
});

it('keeps selection payloads small for long IDs and rejects stale positions', () => {
  const current = Array.from({ length: 10_000 }, (_, i) => ({
    ...row,
    procedure_id: 'P'.repeat(26) + String(i).padStart(5, '0'),
  }));
  const picked = [current[9_999], current[34], current[0]];
  expect(archivePositions(current, picked)).toEqual([0, 34, 9_999]);
  expect(JSON.stringify(archivePositions(current, current)).length).toBeLessThan(60_000);
  for (const selection of [
    [],
    [current[0], current[0]],
    [row],
    [{ ...current[0], revision: '2' }],
  ]) {
    expect(() => archivePositions(current, selection)).toThrow(/library changed/i);
  }
  expect(() => archivePositions([{ ...row, status: 'draft' }], [row])).toThrow(/library changed/i);
});

it('distinguishes native expiry and file limits without exposing a private Windows path', () => {
  const closed = archiveFailure('This procedure export is no longer open. Start a new export.');
  const limited = archiveFailure(
    'Choose a smaller export. One ZIP can contain up to 10,000 procedures, 100,000 files and 64 GiB.',
  );
  const disk = archiveFailure('Private file path');
  expect(closed.message).toMatch(/no longer open/);
  expect(limited.message).toMatch(/100,000 files and 64 GiB/);
  expect(disk.message).toMatch(/disk space/);
  expect(disk.message).not.toMatch(/Private file/);
  expect(issueText(closed, uiText('es'))).toContain('Inicie');
  expect(issueText(limited, uiText('es'))).toContain('archivos');
});
