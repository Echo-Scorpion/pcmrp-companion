import { expect, it, vi } from 'vitest';
import type { ControlledDetail, ProcedureResponse, SopDocumentSource } from './generated/types.gen';
import { matchesSource, savedSourceStatus, sourceAt } from './instructionSourceTools';
import { bindCopy, identifyCopy } from './controlledIntake/linkedFile';
import type { LibraryItem } from './linkedLibrary';
import { readManual } from './procedureManuals/reader';
import { readOriginal } from './skillsMaterials/reference';
import { wordMime } from './procedureManuals/manual';

const source = { code: 'DRAW-77', revision: '3', page: 1, sha256: 'a'.repeat(64) };
const manual = { ...source, manual: true as const };
const record = { procedure_id: 'INS-1', revision: '4', status: 'approved' };
const procedure = {
  current: record,
  selected: record,
  content: { procedure_id: 'INS-1', steps: [{}] },
  manual,
} as unknown as ProcedureResponse;
const originalFile = {
  sha256: source.sha256,
  media_type: 'application/pdf' as const,
  byte_length: 5,
};
const detail = {
  publication: {
    ...source,
    kind: 'sop',
    title: 'Fixture',
    status: 'current',
    latest_revision: source.revision,
  },
  definition: { pages: 2, file: originalFile },
} as unknown as ControlledDetail;

it('keeps a saved warning with its exact source page and whole-manual choice after reorder', () => {
  const first: SopDocumentSource = { ...source, detail: 'Top left' };
  for (const other of [
    { ...source, page: 2 },
    manual,
    { ...source, revision: '4' },
    { ...source, code: 'ALT' },
    { ...source, sha256: 'b'.repeat(64) },
  ]) {
    for (const reverse of [true, false]) {
      const ordered = reverse ? [other, first] : [first, other];
      const saved = {
        content: { steps: ordered.map((document_source) => ({ document_source })) },
        source_status: ordered.map((s, i) => ({
          step: i + 1,
          state: s === first ? 'current' : 'unavailable',
        })),
      } as unknown as ProcedureResponse;
      const before = structuredClone(saved);
      expect(savedSourceStatus(saved, first)?.state).toBe('current');
      expect(savedSourceStatus(saved, other)?.state).toBe('unavailable');
      expect(savedSourceStatus(saved, { ...first, detail: 'Edited callout' })?.state).toBe(
        'current',
      );
      expect(savedSourceStatus({ ...saved, source_review_required: true }, other)).toBeUndefined();
      expect(savedSourceStatus(saved, { ...first, page: 64 })).toBeUndefined();
      expect(saved).toEqual(before);
    }
  }
});

it('only links a displayed page of the matching document and keeps exact callout text', () => {
  for (const pages of [1, 2, 63, 64]) {
    const doc = { ...detail, definition: { ...detail.definition, pages } };
    for (const page of [-1, 0, 1, 1.5, 2, 63, 64, 65, NaN]) {
      const allowed = Number.isInteger(page) && page >= 1 && page <= pages;
      const selected = { ...source, page };
      expect(matchesSource(selected, doc)).toBe(allowed);
      if (!allowed) expect(() => sourceAt(doc, page, 'Left side')).toThrow();
      else {
        for (const text of ['Left side', '測'.repeat(120), '📎'.repeat(120)]) {
          expect(sourceAt(doc, page, '  ' + text + ' ')).toEqual({ ...selected, detail: text });
          expect(() => sourceAt(doc, page, text.repeat(16))).toThrow();
        }
      }
    }
    for (const status of ['superseded', 'withdrawn'] as const) {
      const historic = { ...doc, publication: { ...doc.publication, status } };
      expect(matchesSource(source, historic)).toBe(true);
      expect(() => sourceAt(historic, 1, '')).toThrow();
    }
  }
});

it('keeps verified folder, version and leaf immutable between controlled copy reads', async () => {
  const data = '%PDF-1.4\nfixture';
  const preview = { kind: 'pdf' as const, data: btoa(data) };
  for (const inSubfolder of [false, true]) {
    const scope = { id: 'abb45d6f-4441-4207-8657-16a15f3ac32a', folders: ['Root'] };
    const item: LibraryItem = {
      name: 'D3.pdf',
      folder: false,
      version: '100-16',
      modified: 100,
      onlineOnly: false,
      bytes: data.length,
      ...(inSubfolder && { folders: ['Root', 'Weld'] }),
    };
    const identity = await identifyCopy(item, preview);
    const expected = structuredClone({ scope, item, identity });
    const fetch = vi.fn(async () => preview);
    const copy = bindCopy(identity, scope, item, fetch, async () => true);
    const signal = new AbortController().signal;
    await copy.read(signal);
    scope.folders[0] = 'Other';
    scope.id = 'abb45d6f-4441-4207-8657-16a15f3ac32b';
    if (item.folders) item.folders[1] = 'Press';
    item.version = '200-16';
    identity.file.byte_length = 15;
    const again = await copy.read(signal);
    expect(again.file).toEqual(expected.identity.file);
    expect(fetch.mock.calls).toEqual([
      [expected.scope, expected.item],
      [expected.scope, expected.item],
    ]);
    expect(copy.file).toEqual(expected.identity.file);
  }
});

it('aborts an intake before any later step after a changed original, denial or cancellation', async () => {
  const data = '%PDF-1.4\nfixture';
  const preview = { kind: 'pdf' as const, data: btoa(data) };
  const scope = { id: 'abb45d6f-4441-4207-8657-16a15f3ac32a', folders: ['Root'] };
  const item = {
    name: 'D3.pdf',
    folder: false,
    version: '100-16',
    modified: 100,
    onlineOnly: false,
    bytes: data.length,
  };
  const identity = await identifyCopy(item, preview);
  for (const reason of [
    'ok',
    'before',
    'during',
    'after',
    'deny-before',
    'deny-after',
    'substitution',
  ]) {
    const controller = new AbortController();
    const trace: string[] = [];
    const allowed = async (refresh: boolean) => {
      trace.push(refresh ? 'refresh' : 'check');
      if (reason === 'after' && refresh) controller.abort();
      return reason !== (refresh ? 'deny-after' : 'deny-before');
    };
    const copy = bindCopy(
      identity,
      scope,
      item,
      async () => {
        trace.push('read');
        if (reason === 'during') controller.abort();
        return reason === 'substitution'
          ? { ...preview, data: btoa(data.replace('f', 'F')) }
          : preview;
      },
      allowed,
    );
    if (reason === 'before') controller.abort();
    const pending = copy.read(controller.signal);
    if (reason === 'ok') expect((await pending).file).toEqual(identity.file);
    else await expect(pending).rejects.toThrow();
    const calls = ['check', 'read', 'refresh'];
    const limit =
      reason === 'before'
        ? 0
        : reason === 'deny-before'
          ? 1
          : ['during', 'substitution'].includes(reason)
            ? 2
            : 3;
    expect(trace).toEqual(calls.slice(0, limit));
  }
});

it('rechecks the managed document and access around each manual or training attachment read', async () => {
  for (const reader of ['manual', 'training'])
    for (const type of ['application/pdf', wordMime] as const) {
      const file = { ...originalFile, media_type: type };
      const current = { ...detail, definition: { ...detail.definition, file, pages: 1 } };
      const bytes = new Uint8Array([1, 2, 3, 4, 5]);
      const original = { file, bytes, encoded: btoa(String.fromCharCode(...bytes)) };
      const checkpoints =
        reader === 'manual'
          ? ['procedure', 'detail', 'file', 'procedure', 'detail']
          : ['detail', 'file', 'detail'];
      const faults = [
        'pass',
        'substitute',
        'wrong-size',
        'new-revision',
        'new-size',
        'new-type',
        'withdrawn',
        ...checkpoints.flatMap((_, i) => ['abort' + i, 'revoke' + i]),
      ];
      for (const fault of faults) {
        const trace: string[] = [];
        let valid = true;
        const controller = new AbortController();
        const emit = (phase: string) => {
          const index = trace.length;
          trace.push(phase);
          if (fault === 'abort' + index) controller.abort();
          if (fault === 'revoke' + index) valid = false;
        };
        const document = async (): Promise<ControlledDetail> => {
          emit('detail');
          if (!trace.includes('file')) return current;
          if (fault === 'withdrawn')
            return {
              ...current,
              publication: { ...current.publication, status: 'withdrawn' as const },
            };
          if (fault === 'new-revision')
            return { ...current, publication: { ...current.publication, latest_revision: '4' } };
          if (fault === 'new-size')
            return {
              ...current,
              definition: { ...current.definition, file: { ...file, byte_length: 6 } },
            };
          if (fault === 'new-type')
            return {
              ...current,
              definition: {
                ...current.definition,
                file: {
                  ...file,
                  media_type: type === 'application/pdf' ? wordMime : ('application/pdf' as const),
                },
              },
            };
          return current;
        };
        const access = {
          valid: () => valid,
          original: async () => {
            emit('file');
            if (fault === 'substitute')
              return { ...original, file: { ...file, sha256: 'b'.repeat(64) } };
            if (fault === 'wrong-size') return { ...original, file: { ...file, byte_length: 6 } };
            return original;
          },
        };
        const pending =
          reader === 'manual'
            ? readManual(
                manual,
                {
                  ...access,
                  procedure: async () => {
                    emit('procedure');
                    return procedure;
                  },
                  document,
                },
                controller.signal,
              )
            : readOriginal(source, { ...access, read: document }, controller.signal);
        if (fault === 'pass') expect((await pending).file).toEqual(file);
        else await expect(pending, reader + ' ' + fault).rejects.toThrow();
        const end = /^(abort|revoke)(\d+)$/.exec(fault);
        const expected = end
          ? Number(end[2]) + 1
          : ['substitute', 'wrong-size'].includes(fault)
            ? checkpoints.indexOf('file') + 1
            : checkpoints.length;
        expect(trace).toEqual(checkpoints.slice(0, expected));
      }
    }
});
