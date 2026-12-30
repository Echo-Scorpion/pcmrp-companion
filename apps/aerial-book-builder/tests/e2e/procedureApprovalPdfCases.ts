import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import type {
  ProcedureResponse,
  SopApprovalPdfsQuery,
} from '../../src/service/generated/types.gen';
import {
  documentLessonFile,
  documentLessonService,
  installDocumentLessonFixture,
} from './guideDocumentsFixture';
import { button, home, nav } from './guideMovie';
import { leanGuideHandler } from './leanGuideFixture';
import { pilotFor } from './pilotFixture';

const source = documentLessonFile().buffer;
const documents = [
  ['en', 1],
  ['es', 1],
  ['es', 2],
].map(([language, volume], i) => {
  // Change one coordinate while preserving the synthetic PDF's text widths.
  const buffer = Buffer.from(
    source.toString('ascii').replace('392 142', 392 - i + ' 142'),
    'ascii',
  );
  return {
    item: {
      language,
      volume,
      size: buffer.length,
      pages: 1,
      source_sha256: '8'.repeat(64),
      sha256: createHash('sha256').update(buffer).digest('hex'),
    },
    data: buffer.toString('base64'),
  };
});

const image = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);
const digest = (data: Buffer) => createHash('sha256').update(data).digest('hex');
const photo = {
  role: 'good',
  alt: 'Bracket edge',
  sha256: digest(image),
  mime: 'image/png',
  size: image.length,
};
// As in the cover test, only the DOCX parsing boundary is stubbed. Signed service
// tests independently run a complete DOCX through storage and content checks.
const word = Buffer.from('UEsDBA==', 'base64');
async function fixture(
  page: Page,
  mode: 'supervisor' | 'operator' | 'archived' | 'drawing' | 'word' = 'supervisor',
) {
  const linked = mode === 'drawing' || mode === 'word';
  await pilotFor(page, linked ? ['procedures', 'documents'] : ['procedures']);
  const state = {
    picker: 'ok',
    protectedAttempts: 0,
    saved: [] as Record<string, unknown>[],
    queries: [] as SopApprovalPdfsQuery[],
    writes: [] as string[],
    corrupt: false,
    held: false,
    detached: false,
  };
  const archived = mode === 'archived' || linked;
  const service = documentLessonService({
    original: {
      file: {
        byte_length: word.length,
        media_type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        sha256: digest(word),
      },
      data_base64: word.toString('base64'),
    },
    pages: 1,
    withdrawn: () => false,
  });
  const previous = service('/documents/detail', JSON.stringify({ code: 'DW-15', revision: '1' }));
  const drawing = JSON.parse(Buffer.from(previous.bodyBase64, 'base64').toString()).definition.file;
  const pinned =
    mode === 'word'
      ? { code: 'DW-15', revision: '2', page: 1, manual: true, sha256: digest(word) }
      : {
          code: 'DW-15',
          revision: '1',
          page: 1,
          detail: 'Check the left flange',
          sha256: drawing.sha256,
        };
  if (linked)
    await installDocumentLessonFixture(page, (path, raw, command) => {
      const response = service(path, raw, command);
      if (path !== '/documents/detail' || mode !== 'word') return response;
      const record = JSON.parse(Buffer.from(response.bodyBase64, 'base64').toString());
      record.publication.kind = 'sop';
      return { ...response, bodyBase64: Buffer.from(JSON.stringify(record)).toString('base64') };
    });
  if (mode === 'operator') {
    await page.addInitScript(() => {
      document.addEventListener(
        'readystatechange',
        () => {
          window.__inventoryScenario.role = 'Operator';
          for (const system of window.__pilotSettings!.settings) system.supervisors = [];
        },
        { once: true },
      );
    });
  }
  const base = leanGuideHandler();
  await page.exposeFunction('__leanService', (path: string, raw: string, command?: string) => {
    expect(path).not.toBe('/lean/sop-protected-pdf');
    expect(raw.includes('"password"')).toBe(false);
    if (command) state.writes.push(path);
    const query = JSON.parse(raw);
    const reply = (fields: object) => ({
      status: 200,
      data: { ...fields, context: query.expected_context, contract: 'companion-v1' },
    });
    if (path === '/lean/sop-lifecycle')
      return reply({
        items: [
          {
            procedure_id: 'INS-10',
            revision: '3',
            version: '1',
            title: 'Verify clip spacing',
            station: 'Bay 4',
            archived: true,
            decided_by: 'Jamie',
            decided_at: '2026-12-25T00:00:00Z',
            blockers: [],
            reason: 'Fixture retired',
          },
        ],
        next_offset: null,
      });
    if (path === '/lean/sop-approval-pdfs') {
      const request: SopApprovalPdfsQuery = query;
      state.queries.push(request);
      expect(request.procedure_id).toBe('INS-10');
      const revision = request.revision;
      expect(['1', '3']).toContain(revision);
      const selection = request.file;
      if (request.media_sha256 && (!linked || request.media_sha256 !== photo.sha256))
        return { status: 409, data: { error: 'lean_missing' } };
      const selected = selection
        ? documents.find(
            (d) => d.item.language === selection.language && d.item.volume === selection.volume,
          )
        : undefined;
      if (selection && !selected) return { status: 409, data: { error: 'lean_missing' } };
      return reply({
        procedure_id: 'INS-10',
        revision,
        state: { current: archived ? null : '3', archived, held: state.held },
        approved_at: '2026-12-23T14:59:00Z',
        approved_by: 'Casey Nguyen',
        previous_revision: revision === '3' ? '1' : null,
        next_revision: revision === '1' ? '3' : null,
        items: revision === '1' ? [] : selected ? [selected.item] : documents.map((d) => d.item),
        ...(selected ? { data: state.corrupt ? documents[2].data : selected.data } : {}),
        ...(request.include_attachments && linked && revision === '3'
          ? {
              attachments: [
                {
                  step: 1,
                  media: [photo],
                  captions: { es: ['Borde del soporte'] },
                  ...(state.detached ? {} : { document_source: pinned }),
                },
              ],
            }
          : {}),
        ...(request.media_sha256 ? { media_data: image.toString('base64') } : {}),
      });
    }
    const response = base(path, raw, command);
    if (path === '/lean/procedure' && response.status === 200) {
      const detail = structuredClone(response.data) as unknown as ProcedureResponse;
      detail.history = [
        detail.selected,
        { ...detail.selected, revision: '2', approvals: 0, status: 'returned' },
        { ...detail.selected, revision: '1' },
      ];
      return reply(detail);
    }
    return response;
  });
  await page.exposeFunction('__saveAuditRecord', (params: Record<string, unknown>) => {
    const { password, ...selection } = params;
    const protectedCopy = typeof password === 'string';
    if (protectedCopy) state.protectedAttempts++;
    state.saved.push(selection);
    if (state.picker === 'denied') throw new Error('library-denied');
    return state.picker === 'changed'
      ? { saved: false, changed: true }
      : { saved: state.picker === 'ok', protected: protectedCopy };
  });
  await page.addInitScript(() => {
    document.addEventListener(
      'DOMContentLoaded',
      () => {
        type Request = { method: string; params: Record<string, unknown> };
        const desktop = window as unknown as {
          __TAURI_INTERNALS__: { invoke: (cmd: string, request: Request) => Promise<unknown> };
          __saveAuditRecord: (params: Record<string, unknown>) => Promise<unknown>;
        };
        const ipc = desktop.__TAURI_INTERNALS__,
          invoke = ipc.invoke.bind(ipc);
        ipc.invoke = async (cmd, request) =>
          cmd === 'sidecar_call' &&
          request?.method === 'service.procedure.manual-text' &&
          request.params.data === 'UEsDBA=='
            ? { paragraphs: ['Inspect both edges', 'Record the dimensions.'] }
            : cmd === 'sidecar_call' && request?.method === 'service.procedure.save-pdf'
              ? desktop.__saveAuditRecord(request.params)
              : invoke(cmd, request);
      },
      { once: true },
    );
  });
  await home(page);
  await nav(page, 'Procedures').click();
  const area = page.locator('.lean-area');
  if (archived) await button(area, 'Archived procedures').click();
  else {
    await button(area, 'Verify clip spacing').click();
    await area.getByText('Revision history and comparison', { exact: true }).click();
  }
  const dialog = page.getByRole('dialog', { name: 'Approval PDF' });
  const rendered = dialog.locator('canvas[data-rendered-page="1"]');
  return { area, dialog, rendered, state };
}

test('Approval PDF · open a signed revision without issuing paper and save the exact chosen language and part @unattended', async ({
  page,
}) => {
  const { area, dialog, rendered, state } = await fixture(page);
  expect(state.queries).toHaveLength(0);
  await expect(button(area, 'Approval PDF for revision 2')).toHaveCount(0);
  await button(area, 'Approval PDF for revision 3').click();
  await expect(rendered).toBeVisible();
  await expect(dialog).toContainText('Casey Nguyen');
  await expect(dialog).toContainText('Audit only.');
  await expect(dialog).toContainText('Current revision 3');
  await dialog.getByLabel('Approval file').selectOption('es/2');
  await expect(rendered).toHaveAttribute('aria-label', /es · 2.pdf/);
  expect(state.queries.map((q) => q.file)).toEqual([
    undefined,
    { language: 'en', volume: 1 },
    { language: 'es', volume: 2 },
  ]);
  for (const [width, height] of [
    [1366, 768],
    [900, 700],
    [540, 740],
  ]) {
    await page.setViewportSize({ width, height });
    await expect
      .poll(() => dialog.evaluate((el) => el.scrollWidth - el.clientWidth))
      .toBeLessThanOrEqual(2);
    await expect(button(dialog, 'Save audit PDF')).toBeInViewport();
    if (process.env.COMPANION_LEAN_VISUAL === '1')
      await page.screenshot({ path: test.info().outputPath('approval-' + width + '.png') });
  }
  await button(dialog, 'Save audit PDF').click();
  await expect(dialog).toContainText('Audit PDF saved.');
  expect(state.saved).toEqual([
    {
      procedure_id: 'INS-10',
      revision: '3',
      expected_context: state.queries[0].expected_context,
      expected_state: { current: '3', archived: false, held: false },
      approval: documents[2].item,
    },
  ]);
  await button(dialog, 'Earlier approval').click();
  await expect(dialog).toContainText('This approval predates saved PDFs.');
  await expect(rendered).toHaveCount(0);
  await expect(button(dialog, 'Save audit PDF')).toHaveCount(0);
  await button(dialog, 'Later approval').click();
  await expect(rendered).toHaveAttribute('aria-label', /es · 2.pdf/);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  expect(state.writes).toEqual([]);
});

test('Protected procedure PDF · keyboard, privacy, cancellation and access recovery for a selected audit part @unattended', async ({
  page,
}) => {
  const { area, dialog, rendered, state } = await fixture(page);
  await button(area, 'Approval PDF for revision 3').click();
  await expect(rendered).toBeVisible();
  await dialog.getByLabel('Approval file').selectOption('es/2');
  await expect(rendered).toHaveAttribute('aria-label', /es · 2.pdf/);
  await page.setViewportSize({ width: 540, height: 740 });
  const launch = button(dialog, 'Save with password');
  const prompt = page.getByRole('dialog', { name: 'Save with password' });
  const first = prompt.getByLabel('PDF password', { exact: true });
  const repeat = prompt.getByLabel('Repeat PDF password', { exact: true });
  const key = randomUUID();
  await launch.focus();
  await page.keyboard.press('Enter');
  await expect(first).toBeFocused();
  await expect(first).toHaveAttribute('type', 'password');
  await expect(repeat).toHaveAttribute('type', 'password');
  await expect(prompt).toContainText('Audit only.');
  await expect(prompt).toContainText('Part 2 of 2');
  await expect(prompt).toContainText('even offline');
  await expect
    .poll(() => prompt.evaluate((el) => el.scrollWidth - el.clientWidth))
    .toBeLessThanOrEqual(2);
  await first.fill('short');
  await button(prompt, 'Save protected PDF').click();
  await expect(prompt.getByRole('alert')).toContainText('12 to 64');
  await first.fill(key);
  await first.press('Enter');
  await expect(repeat).toBeFocused();
  await repeat.fill(randomUUID());
  await repeat.press('Enter');
  await expect(prompt.getByRole('alert')).toContainText('do not match');
  await page.keyboard.press('Escape');
  await expect(prompt).toHaveCount(0);
  await expect(rendered).toBeVisible();
  expect(state.saved).toEqual([]);
  const protect = async () => {
    await launch.click();
    await expect(first).toHaveValue('');
    await expect(repeat).toHaveValue('');
    await first.fill(key);
    await repeat.fill(key);
    await repeat.press('Enter');
    await expect(prompt).toHaveCount(0);
  };
  state.picker = 'cancel';
  await protect();
  await expect(dialog).toContainText('Save cancelled.');
  state.picker = 'denied';
  await protect();
  await expect(dialog.getByRole('alert')).toContainText('Could not save the protected PDF.');
  await expect(rendered).toHaveCount(0);
  await expect(launch).toBeDisabled();
  await expect(button(dialog, 'Save audit PDF')).toBeDisabled();
  state.picker = 'ok';
  await button(dialog, 'Refresh').click();
  await expect(rendered).toHaveAttribute('aria-label', /es · 2.pdf/);
  await protect();
  await expect(dialog).toContainText('Protected copy saved. Keep it off the shop floor.');
  expect(state.protectedAttempts).toBe(3);
  expect(state.saved[2]).toEqual({
    procedure_id: 'INS-10',
    revision: '3',
    expected_context: state.queries[0].expected_context,
    expected_state: { current: '3', archived: false, held: false },
    approval: documents[2].item,
  });
  await button(dialog, 'Save audit PDF').click();
  await expect(dialog).toContainText('Audit PDF saved.');
  expect(state.protectedAttempts).toBe(3);
  expect(state.writes).toEqual([]);
  expect(
    await page.evaluate(
      (value) =>
        [localStorage, sessionStorage].some((store) => JSON.stringify(store).includes(value)),
      key,
    ),
  ).toBe(false);
});

test('Approval PDF · a corrupt file or status change during save leaves no usable stale copy @unattended', async ({
  page,
}) => {
  const { area, dialog, rendered, state } = await fixture(page);
  state.corrupt = true;
  await button(area, 'Approval PDF for revision 3').click();
  await expect(dialog.getByRole('alert')).toContainText('could not be verified');
  await expect(rendered).toHaveCount(0);
  const save = button(dialog, 'Save audit PDF');
  await expect(save).toBeDisabled();
  await expect(button(dialog, 'Save with password')).toBeDisabled();
  state.corrupt = false;
  await button(dialog, 'Retry').click();
  await expect(rendered).toBeVisible();
  state.picker = 'changed';
  await save.click();
  await expect(dialog.getByRole('alert')).toContainText('approval changed');
  await expect(rendered).toHaveCount(0);
  await expect(save).toBeDisabled();
  state.picker = 'cancel';
  state.held = true;
  await button(dialog, 'Refresh').click();
  await expect(dialog).toContainText('Procedure on hold');
  await expect(rendered).toBeVisible();
  await save.click();
  await expect(dialog).toContainText('Save cancelled.');
  await button(dialog, 'Close').click();
  await expect(dialog).toHaveCount(0);
  expect(state.writes).toEqual([]);
});

test('Approval PDF · inspect retired instructions without restoring or issuing them @unattended', async ({
  page,
}) => {
  const { area, dialog, rendered, state } = await fixture(page, 'archived');
  await button(area, 'Approval PDF for revision 3').click();
  await expect(rendered).toBeVisible();
  await expect(dialog).toContainText('Archived procedure');
  await button(dialog, 'Earlier approval').click();
  await expect(dialog).toContainText('This approval predates saved PDFs.');
  await button(dialog, 'Close').click();
  expect(state.writes).toEqual([]);
  await expect(area).toContainText('Fixture retired');
});

test('Approval PDF · exact retired drawing and full photo retain their step and translated caption @unattended', async ({
  page,
}) => {
  const { area, dialog, rendered, state } = await fixture(page, 'drawing');
  await button(area, 'Approval PDF for revision 3').click();
  await expect(rendered).toBeVisible();
  const picker = dialog.getByLabel('Approval file');
  await picker.selectOption('es/2');
  await picker.selectOption('media/1/1');
  await expect(dialog.getByRole('img', { name: 'Borde del soporte' })).toBeVisible();
  expect(state.queries.filter((q) => q.media_sha256).map((q) => q.media_sha256)).toEqual([
    photo.sha256,
  ]);
  await picker.selectOption('original/1');
  await expect(rendered).toHaveAttribute('aria-label', /DW-15/);
  await expect(dialog).toContainText('Check the left flange');
  await expect(dialog).toContainText(/Historical original.*superseded/i);
  await expect(button(dialog, 'Save audit PDF')).toHaveCount(0);
  await expect(button(dialog, 'Save with password')).toHaveCount(0);
  const download = page.waitForEvent('download');
  await button(dialog, 'Download original').click();
  expect((await download).suggestedFilename()).toBe('Companion_DW-15_Rev-A_SUPERSEDED.pdf');
  await picker.selectOption('es/2');
  await expect(rendered).toHaveAttribute('aria-label', /es · 2.pdf/);
  expect(state.writes).toEqual([]);
});

test('Approval PDF · keep the whole authorized DOCX beside its text preview and recheck revoked links before saving @unattended', async ({
  page,
}) => {
  const { area, dialog, rendered, state } = await fixture(page, 'word');
  await button(area, 'Approval PDF for revision 3').click();
  await expect(rendered).toBeVisible();
  await dialog.getByLabel('Approval file').selectOption('original/1');
  await expect(dialog).toContainText('Record the dimensions.');
  await expect(dialog).toContainText('Check the original DOCX');
  const save = button(dialog, 'Download original DOCX');
  const file = page.waitForEvent('download');
  await save.click();
  const received = await file;
  expect(received.suggestedFilename()).toBe('Companion_DW-15_Rev-B.docx');
  expect(await readFile(await received.path())).toEqual(word);
  state.detached = true;
  await save.click();
  await expect(dialog.getByRole('alert')).toContainText('does not match');
  await expect(dialog).not.toContainText('Record the dimensions.');
  await expect(button(dialog, 'Download original DOCX')).toHaveCount(0);
  expect(state.saved).toEqual([]);
  expect(state.writes).toEqual([]);
});

test('Approval PDF · operators keep revision comparison without supervisor audit files @unattended', async ({
  page,
}) => {
  const { area, state } = await fixture(page, 'operator');
  await expect(button(area, 'Compare with 1')).toBeVisible();
  await expect(area.getByRole('button', { name: /Approval PDF/ })).toHaveCount(0);
  await expect(button(area, 'Save with password')).toHaveCount(0);
  expect(state.queries).toEqual([]);
});
