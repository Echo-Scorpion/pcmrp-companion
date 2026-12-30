import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { UiFailure } from './interfaceLanguage/issue';
import type { ControlledDetail, ProcedureResponse, SopDocumentSource } from './generated/types.gen';
import type { LeanOwner } from './leanClient';
import {
  sourceAt,
  matchesSource,
  needsSourceReview,
  sourceWarning,
} from './instructionSourceTools';
import { InstructionSources } from './InstructionSources';
import { insertStep, editSourceStep } from './sopAuthor';
import { displayedProcedure, moveStep, revisionChanges } from './procedureWork';

const sha256 = 'a'.repeat(64);
const original = {
  publication: {
    code: 'CONTROL-7',
    revision: '3',
    latest_revision: '3',
    status: 'current',
    kind: 'drawing',
    withdrawn: null,
  },
  definition: { file: { sha256, media_type: 'application/pdf' }, pages: 2 },
} as ControlledDetail;
const source: SopDocumentSource = {
  code: 'CONTROL-7',
  revision: '3',
  sha256,
  page: 2,
  detail: 'Face B',
};
const step = {
  title: 'Align',
  instruction: 'Place the block flat.',
  expected: 'Both faces touch.',
  document_source: source,
};
const detail = {
  content: {
    procedure_id: 'SET',
    language: 'en',
    title: 'Setup',
    station: 'Bay 1',
    revision_note: 'Use the new fixture.',
    requires_reverification: true,
    steps: [step, { title: 'Check', instruction: 'Check the gap.', expected: 'No light visible.' }],
    translations: [
      {
        language: 'es',
        title: 'Ajuste',
        steps: [
          {
            title: 'Alinear',
            instruction: 'Coloque el bloque plano.',
            expected: 'Ambas caras se tocan.',
          },
          { title: 'Comprobar', instruction: 'Compruebe el espacio.', expected: 'No se ve luz.' },
        ],
      },
    ],
  },
  source_status: [{ step: 1, state: 'current', current_revision: '3' }],
} as ProcedureResponse;

it('pins only a complete current approval and strips original file data from the resulting reference', () => {
  expect(sourceAt(original, 2, '  Face B  ')).toEqual(source);
  for (const page of [0, 3, 1.2]) expect(() => sourceAt(original, page, '')).toThrow(UiFailure);
  const superseded = {
    ...original,
    publication: { ...original.publication, status: 'superseded' as const, latest_revision: '4' },
  };
  expect(() => sourceAt(superseded, 1, '')).toThrow();
  expect(matchesSource(source, superseded)).toBe(true);
  expect(matchesSource({ ...source, page: 4 }, original)).toBe(false);
  expect(matchesSource({ ...source, sha256: 'b'.repeat(64) }, original)).toBe(false);
  expect(matchesSource({ ...source, code: 'OTHER' }, original)).toBe(false);
});

it('keeps the exact page with its step through copy, translation, text edits and reordering', () => {
  const content = detail.content;
  const translated = displayedProcedure(content, 'es');
  expect(translated.steps[0].document_source).toEqual(source);
  expect(moveStep(content, 0, 1).steps[1].document_source).toEqual(source);
  expect(insertStep(content, 1, 0).steps[1].document_source).toEqual(source);
  const edited = editSourceStep(content, 0, { document_source: { ...source, page: 1 } });
  expect(revisionChanges(content, edited)).toContain('Step 1 · Controlled document source');
  expect(
    editSourceStep(content, 0, { title: 'Align with the guide' }).steps[0].document_source,
  ).toEqual(source);
});

it('blocks approval while a source is stale, withheld or unverified', () => {
  expect(needsSourceReview(detail)).toBe(false);
  expect(needsSourceReview({ ...detail, source_review_required: true })).toBe(true);
  expect(needsSourceReview({ ...detail, source_status: [] })).toBe(true);
  for (const state of ['withdrawn', 'superseded', 'unavailable'] as const) {
    const status = { state, step: 1, current_revision: '4' };
    expect(needsSourceReview({ ...detail, source_status: [status] })).toBe(true);
    expect(sourceWarning(status)).toContain('Current revision 4');
  }
});

it('exposes no reference to a reader or a supervisor with revoked document access even with a cached response', () => {
  function panel(supervise: boolean, documents: boolean, data = detail) {
    const owner = { supervise, documents } as LeanOwner;
    return renderToStaticMarkup(createElement(InstructionSources, { owner, detail: data }));
  }
  expect(panel(false, true)).toBe('');
  expect(panel(true, false)).toBe('');
  const notice = panel(true, false, { ...detail, source_review_required: true });
  expect(notice).not.toContain('CONTROL-7');
  expect(notice).not.toContain(sha256);
  const visible = panel(true, true);
  expect(visible).toContain('CONTROL-7');
  expect(visible).toContain(sha256);
  expect(visible).toContain('Page 2');
  expect(visible).toContain('Face B');
  expect(visible).not.toContain('data:application/pdf');
});
