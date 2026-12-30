import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { leanGuideHandler } from '../../../tests/e2e/leanGuideFixture';
import { feedbackGrid } from '../../../tests/e2e/procedureFeedbackGrid';
import { folderGrid, requestGrid } from '../../../tests/e2e/procedureDirectoryGrids';
import type { ProcedureResponse } from '../generated/types.gen';
import { ProcedureSheet } from '../ProcedureSheet';
import { verifyFeedbackCode, verifyPrintedCode, verifySameCodes } from './paper';

vi.mock('../../hooks/useSidecar', () => ({ sidecarCall: vi.fn() }));
const source = { procedure_id: 'INS-10', revision: '3' };
const original = leanGuideHandler()(
  '/lean/procedure',
  JSON.stringify({ ...source, expected_context: {} }),
).data as ProcedureResponse;
const detail = { ...original, feedback_grid: feedbackGrid };
const render = (data: ProcedureResponse, language = 'en') =>
  renderToStaticMarkup(createElement(ProcedureSheet, { detail: data, language, job: 'J55' }));

it('requires a decodable code for the exact station before printing its two-sided card', async () => {
  await expect(verifyPrintedCode('SOP/INS-10', original.grid)).resolves.toBeUndefined();
  for (const grid of [null, undefined, [], feedbackGrid, ['101']]) {
    await expect(verifyPrintedCode('SOP/INS-10', grid)).rejects.toThrow(/printed code/i);
  }
  await expect(verifyPrintedCode('SOP/INS-11', original.grid)).rejects.toThrow(/printed code/i);
});

it('keeps the missing instruction, directory and correction actions distinct on paper', async () => {
  const code = 'FOLDER/1234567890ABCDEF1234';
  await expect(verifyPrintedCode(code, folderGrid)).resolves.toBeUndefined();
  await expect(verifyPrintedCode('REQUEST/SOP', requestGrid)).resolves.toBeUndefined();
  await expect(verifyPrintedCode(code, requestGrid)).rejects.toThrow(/printed code/i);
  await expect(verifyPrintedCode('REQUEST/SOP', feedbackGrid)).rejects.toThrow(/printed code/i);
});

it('puts distinct current-work and feedback codes on each approved sheet in the chosen language', () => {
  const html = render(detail);
  expect(html).toContain('aria-label="SOP/INS-10"');
  expect(html).toContain('Scan for current');
  expect(html).toContain('aria-label="FEEDBACK/INS-10/3"');
  expect(html).toContain('>FEEDBACK/INS-10/3<');
  expect(html).toContain('Submit feedback');
  expect(render(detail, 'es')).toContain('Enviar comentario');
  expect(html).not.toContain('FEEDBACK/INS-10/3/J55');
  expect(render(original)).not.toContain('FEEDBACK/');
  expect(render({ ...detail, reader_print: false })).not.toContain('FEEDBACK/');
  const disabled = { ...detail, feedback_enabled: false };
  expect(render(disabled)).not.toContain('FEEDBACK/');
  expect(render(disabled)).toContain('SOP/INS-10');
  expect(() => verifySameCodes(detail, disabled)).toThrow();
  expect(render({ ...detail, selected: { ...detail.selected, status: 'draft' } })).toBe('');
});

it('decodes the signed grid before preview and rejects a swapped code, corrupt data or a changed reprint', async () => {
  await expect(verifyFeedbackCode(source, feedbackGrid)).resolves.toBeUndefined();
  await expect(verifyFeedbackCode(source, undefined)).resolves.toBeUndefined();
  await expect(verifyFeedbackCode({ ...source, revision: '2' }, feedbackGrid)).rejects.toThrow(
    /feedback code/i,
  );
  for (const grid of [
    original.grid,
    [],
    ['0'],
    feedbackGrid.slice(1),
    feedbackGrid.map((row) => row.replace(/1/g, '0')),
  ])
    await expect(verifyFeedbackCode(source, grid)).rejects.toThrow(/feedback code/i);
  expect(() => verifySameCodes(detail, detail)).not.toThrow();
  for (const changed of [
    original,
    { ...detail, feedback_grid: original.grid },
    { ...detail, grid: feedbackGrid },
    { ...detail, history_grid: feedbackGrid },
    { ...detail, selected: { ...detail.selected, procedure_id: 'INS-11' } },
  ])
    expect(() => verifySameCodes(detail, changed)).toThrow();
});
