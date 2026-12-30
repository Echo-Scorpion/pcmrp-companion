import { test, expect, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { zipSync, unzipSync, strToU8, strFromU8 } from 'fflate';
import { Buffer } from 'node:buffer';
import { readFileSync, writeFileSync } from 'node:fs';
import { installDocumentLessonFixture } from './guideDocumentsFixture';
import { pilotFor } from './pilotFixture';
import { button, home, nav } from './guideMovie';
import type {
  ControlledUpload,
  ControlledDocumentApproval,
} from '../../src/service/generated/types.gen';

const mime = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const main = 'word/document.xml';
const w = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const pkg = 'http://schemas.openxmlformats.org/package/2006/relationships';
const picture = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=',
  'base64',
);
const sha = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');

function sample(locked = false) {
  return zipSync({
    '[Content_Types].xml': strToU8(
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="' +
        mime +
        '.main+xml"/></Types>',
    ),
    '_rels/.rels': strToU8(
      '<Relationships xmlns="' +
        pkg +
        '"><Relationship Id="rd" Type="' +
        rel +
        '/officeDocument" Target="word/document.xml"/></Relationships>',
    ),
    'word/_rels/document.xml.rels': strToU8(
      '<Relationships xmlns="' +
        pkg +
        '"><Relationship Id="rImage" Type="' +
        rel +
        '/image" Target="media/photo.png"/></Relationships>',
    ),
    [main]: strToU8(
      '<w:document xmlns:w="' +
        w +
        '" xmlns:r="' +
        rel +
        '" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><w:body>' +
        '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Check the first piece</w:t></w:r></w:p>' +
        '<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Check</w:t></w:r><w:r><w:t xml:space="preserve"> the plate.</w:t></w:r></w:p>' +
        '<w:p><w:r><w:drawing><a:blip r:embed="rImage"/></w:drawing></w:r></w:p>' +
        '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Qty</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>12</w:t></w:r></w:p></w:tc></w:tr></w:tbl>' +
        (locked ? '<w:p><w:del><w:r><w:delText>Old</w:delText></w:r></w:del></w:p>' : '') +
        '<w:sectPr/></w:body></w:document>',
    ),
    'word/media/photo.png': picture,
  });
}

async function setup(page: Page, input: Uint8Array) {
  await pilotFor(page);
  const bytes = Buffer.from(input);
  const code = 'WI-040';
  let upload: ControlledUpload | undefined, approval: ControlledDocumentApproval | undefined;
  const writes: string[] = [];
  let changed = false;
  await installDocumentLessonFixture(page, (path, raw, key) => {
    const request = JSON.parse(raw);
    const context = request.expected_context;
    const reply = (data: object) => ({
      status: 200,
      headers: { 'content-type': 'application/json' },
      bodyBase64: Buffer.from(
        JSON.stringify({ contract: 'companion-v1', context, ...data }),
      ).toString('base64'),
    });
    if (key) writes.push(path);
    if (path === '/documents/upload') {
      const part: ControlledUpload = request;
      expect(part.offset).toBe(0);
      expect(part.file.media_type).toBe(mime);
      expect(sha(Buffer.from(part.data_base64, 'base64'))).toBe(part.file.sha256);
      upload = part;
      return reply({ upload_id: part.upload_id, received: part.file.byte_length });
    }
    if (path === '/documents/approve') {
      approval = request;
      expect(request).toMatchObject({
        code,
        kind: 'sop',
        expected_revision: '1',
        confirmed: true,
        sha256: upload?.file.sha256,
        upload_id: upload?.upload_id,
      });
      return reply({ code, revision: '2' });
    }
    const rev = approval ? '2' : '1';
    const label = approval ? 'B' : 'A';
    const publication = {
      code,
      title: 'Inspect the plate',
      label,
      revision: rev,
      latest_revision: changed ? '3' : rev,
      latest_label: changed ? 'C' : label,
      status: changed ? 'superseded' : 'current',
      kind: 'sop',
      reason: 'Use the fixture',
      scope: {},
      approved: { name: 'Jamie', at: '2026-12-25T09:00:00Z', sid: context.actor_sid },
    };
    if (path === '/documents/list')
      return reply({ items: [{ publication, link: null }], next_offset: null });
    const file =
      approval && upload
        ? upload.file
        : { media_type: mime, byte_length: bytes.length, sha256: sha(bytes) };
    if (path === '/documents/detail')
      return reply({
        publication,
        entry: null,
        link: null,
        definition: { file, fields: [], instructions: '', pages: 1, source: 'Engineering' },
      });
    if (path === '/documents/content')
      return reply({
        code,
        revision: rev,
        file,
        data_base64: approval ? upload?.data_base64 : bytes.toString('base64'),
      });
    throw Error('Unexpected document command ' + path);
  });
  await page.addInitScript(() => {
    window.addEventListener(
      'DOMContentLoaded',
      () => {
        const bridge = (
          window as unknown as {
            __TAURI_INTERNALS__: {
              invoke: (key: string, request: { method: string }) => Promise<unknown>;
            };
          }
        ).__TAURI_INTERNALS__;
        const original = bridge.invoke.bind(bridge);
        bridge.invoke = (key, request) =>
          key === 'sidecar_call' && request?.method === 'service.procedure.manual-text'
            ? Promise.resolve({
                paragraphs: ['Check the first piece', 'Check the plate.', 'Qty', '12'],
              })
            : original(key, request);
      },
      { once: true },
    );
  });
  await home(page);
  await nav(page, 'Documents').click();
  const edit = button(page, 'Edit Word manual');
  if (!(await edit.isVisible())) {
    const row = page.getByText('Inspect the plate', { exact: true }).first();
    await row.click();
  }
  await edit.click();
  return {
    draft: page.getByRole('dialog', { name: 'Edit Word manual' }),
    editor: page.getByRole('form', { name: 'Document approval' }),
    writes,
    upload: () => upload,
    approval: () => approval,
    invalidate: () => {
      changed = true;
    },
  };
}

test('Word revision · retain the image, table, styled runs and original through review @unattended', async ({
  page,
}, info) => {
  const fixture = process.env.COMPANION_EXAMPLE_WORD;
  const bytes = fixture ? readFileSync(fixture) : sample();
  const original = unzipSync(bytes);
  const { draft, editor, writes, approval, upload } = await setup(page, bytes);
  await expect(draft.getByRole('img').first()).toBeVisible();
  await expect(button(draft, 'Use these edits')).toBeDisabled();
  const body = draft.getByRole('textbox', { name: 'Paragraph 2' });
  await expect(body).toHaveValue('Check the plate.');
  const search = draft.getByRole('searchbox', { name: 'Find in manual' });
  await body.press('Control+f');
  await expect(search).toBeFocused();
  await search.fill('plate');
  await search.press('Enter');
  await expect(body).toBeFocused();
  await body.fill('Check the plate & pins.');
  const cell = draft.getByRole('textbox', { name: 'Table 1, row 1, column 2' });
  await expect(cell).toHaveValue('12');
  await cell.fill('16');
  await expect(draft).toContainText('2 changes');
  await draft.screenshot({ path: info.outputPath('manual-wide.png') });
  await page.setViewportSize({ width: 520, height: 690 });
  await expect(cell).toBeEditable();
  await button(draft, 'Search changes').click();
  await expect(button(draft, 'Search changes')).toHaveAttribute('aria-pressed', 'true');
  await cell.press('Control+f');
  await expect(search).toBeFocused();
  await search.fill('');
  await search.press('Shift+Enter');
  await expect(cell).toBeFocused();
  await expect(cell).toHaveValue('16');
  await expect(cell).toBeInViewport();
  expect(
    await draft.evaluate(
      (node) =>
        node.scrollWidth <= node.clientWidth + 1 &&
        Array.from(node.querySelectorAll('input,textarea,button')).every(
          (n) => n.getBoundingClientRect().right <= innerWidth + 1,
        ),
    ),
  ).toBe(true);
  await draft.screenshot({ path: info.outputPath('manual-narrow.png') });
  await button(draft, 'Use these edits').click();
  await expect(draft).toBeHidden();
  expect(writes).toEqual([]);
  await editor.getByLabel('Reason for approval *').fill('Check the pins as well. Issue sixteen.');
  await button(editor, 'Review revision').click();
  await expect(editor.getByLabel('Manual contents')).toContainText('Check the plate & pins.');
  await expect(button(editor, 'Approve revision')).toBeDisabled();
  expect(writes).toEqual(['/documents/upload']);
  const result = Buffer.from(upload()!.data_base64, 'base64');
  const edited = unzipSync(result);
  expect(Object.keys(edited).sort()).toEqual(Object.keys(original).sort());
  for (const [name, part] of Object.entries(original))
    if (name !== main) expect(sha(edited[name]), name).toBe(sha(part));
  const xml = strFromU8(edited[main]);
  expect(xml).toMatch(/<w:b\s*\/>[\s\S]*?<w:t[^>]*>Check<\/w:t>/);
  expect(xml).toContain(' the plate &amp; pins.');
  expect(xml).toMatch(/<w:t[^>]*>16<\/w:t>/);
  expect(xml).toContain('w:tbl');
  expect(strFromU8(original[main])).not.toContain('&amp; pins.');
  // Use the browser's exact export as input to the detached service acceptance test.
  const revisedPath = info.outputPath('revised.docx');
  writeFileSync(revisedPath, result, { flag: 'wx' });
  await info.attach('revised.docx', { path: revisedPath, contentType: mime });
  await editor.getByRole('checkbox', { name: /I have reviewed revision B/ }).check();
  await button(editor, 'Approve revision').click();
  await expect(page.getByText('Revision approved. New work can use this revision.')).toBeVisible();
  expect(approval()?.expected_revision).toBe('1');
  expect(writes).toEqual(['/documents/upload', '/documents/approve']);
});

test('Word revision · a changed original blocks use of the edited copy @unattended', async ({
  page,
}) => {
  const { draft, writes, invalidate } = await setup(page, sample());
  await draft.getByRole('textbox', { name: 'Paragraph 2' }).fill('Do not use the old quantity.');
  invalidate();
  await button(draft, 'Use these edits').click();
  await expect(draft.getByRole('alert')).toContainText(/changed|current revision|verify/i);
  expect(writes).toEqual([]);
});

test('Word revision · refuse unresolved tracked changes while preserving the normal file option @unattended', async ({
  page,
}) => {
  const { draft, writes, editor } = await setup(page, sample(true));
  await expect(draft).toContainText(/tracked changes/i);
  await expect(button(draft, 'Use these edits')).toBeDisabled();
  await draft.getByRole('button', { name: 'Close Edit Word manual' }).click();
  await expect(editor.getByLabel('Approved file *')).toBeVisible();
  expect(writes).toEqual([]);
});
