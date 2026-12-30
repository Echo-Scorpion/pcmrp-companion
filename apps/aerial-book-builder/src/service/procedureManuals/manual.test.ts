import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { sidecarCall } from '../../hooks/useSidecar';
import { prepareIntake, verifiedBytes } from '../controlledClient';
import { draftFor } from '../controlledBatch/draft';
import { fileConflict } from '../controlledBatch/queue';
import { OriginalPreview } from '../ControlledOutput';
import type { LeanOwner } from '../leanClient';
import ProcedureLibrary from '../procedureLibrary';
import ManualReader from './ManualReader';
import SelectManuals from './SelectManuals';
import type { ControlledDetail, ProcedureResponse } from '../generated/types.gen';
import { approvedManual, checkOriginal, wordMime } from './manual';
import { manualText } from './manualText';
import { UiFailure } from '../interfaceLanguage/issue';

vi.mock('../../hooks/useSidecar', () => ({ sidecarCall: vi.fn() }));
const call = vi.mocked(sidecarCall);
const context = {
  actor_sid: 'S-1-5-21-1-2-3-9',
  instance_id: '48bcde33-59d9-4829-8d7a-34d95d3801c6',
};
const source = {
  manual: true as const,
  code: 'M-7',
  revision: '6',
  page: 1,
  sha256: 'a'.repeat(64),
};
const row = { procedure_id: 'INS-1', status: 'approved', revision: '2' };
const copy = {
  selected: row,
  current: row,
  content: { procedure_id: 'INS-1', steps: [{}] },
  manual: source,
} as unknown as ProcedureResponse;
const detail = {
  publication: { ...source, latest_revision: '6', kind: 'sop', status: 'current' },
  definition: { pages: 1, file: { media_type: wordMime, sha256: source.sha256 } },
} as unknown as ControlledDetail;
beforeEach(() => call.mockReset());

it('requires the explicit current manual grant and a matching approved SOP original, never an ordinary source page', () => {
  expect(approvedManual(copy)).toEqual(source);
  for (const manual of [
    undefined,
    null,
    { ...source, manual: null },
    { ...source, page: 2 },
    { ...source, code: '../M' },
    { ...source, revision: '0' },
    { ...source, revision: '9223372036854775808' },
  ])
    expect(approvedManual({ ...copy, manual })).toBeUndefined();
  expect(approvedManual({ ...copy, current: { ...copy.current!, revision: '3' } })).toBeUndefined();
  expect(approvedManual({ ...copy, source_review_required: true })).toBeUndefined();
  expect(approvedManual({ ...copy, held: true })).toBeUndefined();
  expect(
    approvedManual({
      ...copy,
      content: {
        ...copy.content,
        steps: [{ ...copy.content.steps[0], document_source: { ...source, revision: '7' } }],
      },
    }),
  ).toBeUndefined();
  expect(checkOriginal(source, detail)).toBe(wordMime);
  for (const alter of [
    { kind: 'drawing' as const },
    { status: 'withdrawn' as const },
    { latest_revision: '7' },
    { code: 'M-8' },
  ])
    expect(() =>
      checkOriginal(source, { ...detail, publication: { ...detail.publication, ...alter } }),
    ).toThrow();
  expect(() => checkOriginal({ ...source, sha256: 'b'.repeat(64) }, detail)).toThrow();
});

it('separates reader, supervisor and Documents export controls before any service call', () => {
  const owner = {
    context,
    documents: true,
    procedures: true,
    supervise: false,
    superviseDocuments: false,
    valid: () => true,
  } as unknown as LeanOwner;
  const browse = (access: LeanOwner) =>
    renderToStaticMarkup(
      createElement(ProcedureLibrary, { owner: access, back: vi.fn(), open: vi.fn() }),
    );
  expect(browse(owner)).not.toMatch(/Import manuals|Export all/);
  expect(browse({ ...owner, supervise: true })).toContain('Export all');
  expect(browse({ ...owner, supervise: true })).not.toContain('Import manuals');
  expect(browse({ ...owner, supervise: true, superviseDocuments: true })).toContain(
    'Import manuals',
  );
  expect(renderToStaticMarkup(createElement(ManualReader, { owner, detail: copy }))).toContain(
    'Open approved manual',
  );
  expect(
    renderToStaticMarkup(
      createElement(ManualReader, { owner: { ...owner, documents: false }, detail: copy }),
    ),
  ).toBe('');
  const intake = renderToStaticMarkup(createElement(SelectManuals, { accept: vi.fn() }));
  expect(intake).toContain('300 paragraphs');
  expect(intake).toContain('4,096 characters');
  expect(call).not.toHaveBeenCalled();
});

it('accepts DOCX intake only for SOPs and retains exact hash-checked bytes', async () => {
  const file = new File([Uint8Array.of(80, 75, 3, 4)], 'Manual.docx', { type: wordMime });
  const intake = await prepareIntake(file);
  expect((await prepareIntake(new File(['%PDF-1.4'], 'Plain.pdf'))).file.media_type).toBe(
    'application/pdf',
  );
  const draft = draftFor(file.name);
  expect(draft.kind).toBe('sop');
  expect(draft.title).toBe('Manual');
  const item = {
    id: 'first',
    name: file.name,
    draft: { ...draft, code: 'SOP-9' },
    intake,
    selected: true,
  };
  expect(fileConflict(item, [item])).toBeUndefined();
  expect(fileConflict({ ...item, draft: { ...draft, kind: 'drawing', code: 'DW-1' } }, [])).toMatch(
    /SOP/i,
  );
  const content = {
    contract: 'companion-v1' as const,
    context,
    code: 'SOP-9',
    revision: '1',
    file: intake.file,
    data_base64: 'UEsDBA==',
  };
  expect(await verifiedBytes(content, intake.file)).toEqual(intake.bytes);
  await expect(
    verifiedBytes({ ...content, data_base64: 'UEsDBQ==' }, intake.file),
  ).rejects.toThrow();
  for (const bad of [
    new File(['other'], 'Fake.docx', { type: wordMime }),
    new File([intake.bytes], 'macro.docm', { type: wordMime }),
  ])
    await expect(prepareIntake(bad)).rejects.toThrow();
});

it('uses the bounded managed text decoder, ignores a late result and never passes Word to an image renderer', async () => {
  const markup = renderToStaticMarkup(
    createElement(OriginalPreview, { context, title: 'M-7', type: wordMime, encoded: 'UEsDBA==' }),
  );
  expect(markup).not.toMatch(/<img|data:|<iframe|<object/);
  expect(call).not.toHaveBeenCalled();
  const cancel = new AbortController();
  call.mockResolvedValueOnce({ paragraphs: ['Measure', 'Pin\t12.5 mm'] });
  await expect(manualText(context, 'UEsDBA==', cancel.signal)).resolves.toEqual([
    'Measure',
    'Pin\t12.5 mm',
  ]);
  expect(call).toHaveBeenCalledExactlyOnceWith('service.procedure.manual-text', {
    expected_context: context,
    data: 'UEsDBA==',
  });
  await expect(manualText(context, 'https://example.invalid', cancel.signal)).rejects.toThrow();
  await expect(manualText(context, 'UEsDBA=X', cancel.signal)).rejects.toBeInstanceOf(UiFailure);
  expect(call).toHaveBeenCalledTimes(1);
  for (const paragraphs of [[null], ['x'.repeat(4097)], Array(301).fill('x'), [' ']]) {
    call.mockResolvedValueOnce({ paragraphs });
    await expect(manualText(context, 'UEsDBA==', cancel.signal)).rejects.toThrow();
  }
  call.mockImplementationOnce(async () => {
    cancel.abort();
    return { paragraphs: ['late'] };
  });
  await expect(manualText(context, 'UEsDBA==', cancel.signal)).rejects.toMatchObject({
    name: 'AbortError',
  });
});
