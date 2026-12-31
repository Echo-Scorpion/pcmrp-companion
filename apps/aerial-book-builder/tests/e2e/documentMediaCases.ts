import { expect, test, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { zipSync, strToU8 } from 'fflate';
import type { ControlledFile } from '../../src/service/generated/types.gen';
import { webm } from '../../src/service/procedureMediaStudio/webm';
import { documentLessonService, installDocumentLessonFixture } from './guideDocumentsFixture';
import { button, home, nav } from './guideMovie';
import { pilotFor } from './pilotFixture';

function workbook() {
  const ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const links = 'http://schemas.openxmlformats.org/package/2006/relationships';
  const worksheet = (name: string, count: number) =>
    strToU8(
      '<worksheet xmlns="' +
        ns +
        '"><sheetData>' +
        '<row r="1"><c r="A1" t="inlineStr"><is><t>Part</t></is></c><c r="B1" t="inlineStr"><is><t>Required</t></is></c></row>' +
        '<row r="2"><c r="A2" t="inlineStr"><is><t>' +
        name +
        '</t></is></c><c r="B2"><f>8*4</f><v>' +
        count +
        '</v></c></row>' +
        '<row r="3"><c r="A3" t="inlineStr"><is><t>Spacer</t></is></c><c r="B3"><v>24</v></c></row>' +
        '</sheetData></worksheet>',
    );
  return Buffer.from(
    zipSync({
      '[Content_Types].xml': strToU8(
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>',
      ),
      '_rels/.rels': strToU8(
        '<Relationships xmlns="' +
          links +
          '"><Relationship Id="rId1" Type="' +
          rel +
          '/officeDocument" Target="xl/workbook.xml"/></Relationships>',
      ),
      'xl/workbook.xml': strToU8(
        '<workbook xmlns="' +
          ns +
          '" xmlns:r="' +
          rel +
          '"><sheets><sheet name="Assembly" sheetId="1" r:id="rId1"/><sheet name="Service" sheetId="2" r:id="rId2"/></sheets></workbook>',
      ),
      'xl/_rels/workbook.xml.rels': strToU8(
        '<Relationships xmlns="' +
          links +
          '">' +
          [1, 2]
            .map(
              (i) =>
                '<Relationship Id="rId' +
                i +
                '" Type="' +
                rel +
                '/worksheet" Target="worksheets/sheet' +
                i +
                '.xml"/>',
            )
            .join('') +
          '</Relationships>',
      ),
      'xl/worksheets/sheet1.xml': worksheet('Mounting plate', 32),
      'xl/worksheets/sheet2.xml': worksheet('Spare bracket', 17),
    }),
  );
}

async function open(page: Page, withdrawDuringRead = false, roster?: string | Buffer) {
  await pilotFor(page, roster ? ['documents', 'skills'] : ['documents', 'forms']);
  if (roster)
    await page.exposeFunction('__leanService', (path: string, raw: string) => {
      const { expected_context: context } = JSON.parse(raw);
      const ok = (values: object) => ({
        status: 200,
        data: { contract: 'companion-v1', context, ...values },
      });
      if (path === '/lean/skills') return ok({ today: '2026-12-25', items: [], next_offset: null });
      if (path === '/lean/skills-mine')
        return ok({ today: '2026-12-25', targets: [], assignments: [], linked: false });
      if (path === '/lean/skills-roster') return ok({ accounts: [], people: [] });
      throw new Error('Unexpected Skills operation ' + path);
    });
  const data = roster ? Buffer.from(roster) : workbook();
  const file: ControlledFile = {
    media_type: Buffer.isBuffer(roster)
      ? 'image/png'
      : roster
        ? 'text/csv'
        : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    byte_length: data.length,
    sha256: createHash('sha256').update(data).digest('hex'),
  };
  const original = { file, data_base64: data.toString('base64') };
  let reads = 0;
  const lesson = documentLessonService({
    original,
    pages: 1,
    withdrawn: () => withdrawDuringRead && reads > 0,
  });
  await installDocumentLessonFixture(page, (path, raw, command) => {
    const request = JSON.parse(raw);
    const reply = (body: object) => ({
      status: 200,
      headers: { 'content-type': 'application/json' },
      bodyBase64: Buffer.from(
        JSON.stringify({ contract: 'companion-v1', context: request.expected_context, ...body }),
      ).toString('base64'),
    });
    if (path === '/documents/upload') {
      expect(command).toBeTruthy();
      const bytes = Buffer.from(request.data_base64, 'base64');
      expect(createHash('sha256').update(bytes).digest('hex')).toBe(request.file.sha256);
      return reply({
        upload_id: request.upload_id,
        received: bytes.length,
        resume_at: bytes.length,
      });
    }
    const response = lesson(path, raw, command);
    const result = JSON.parse(Buffer.from(response.bodyBase64, 'base64').toString());
    if (path === '/documents/content') {
      expect(request.offset).toBe(Buffer.isBuffer(roster) ? undefined : 0);
      reads++;
      return reply({ ...result, offset: request.offset });
    }
    if (path === '/documents/list') {
      for (const item of result.items)
        item.card = {
          file,
          pages: 1,
          organization: { folder: 'Parts › Assembly', tags: [] },
          review_due: false,
          work_count: 0,
          source: 'Engineering',
          field_count: 0,
          field_labels: [],
        };
      result.summary = {
        total: result.items.length,
        counts: { current: result.items.length, all: result.items.length },
        folders: [],
        tags: [],
        more_folders: false,
        more_tags: false,
        snapshot: '1',
        next_code: 'DOC-000101',
        allow_blank_reason: true,
        media_uploads: true,
      };
    }
    return reply(result);
  });
  await page.setViewportSize({ width: 1400, height: 960 });
  await home(page);
  await nav(page, 'Documents').click();
  const desk = page.locator('.cd-workspace:visible');
  await expect(button(desk, 'Preview original')).toBeVisible();
  expect(reads).toBe(0);
  return desk;
}

test('Document media · switch sheets and copy the exact approved file into an intake @unattended', async ({
  page,
}) => {
  const desk = await open(page);
  await button(desk, 'Preview original').click();
  await expect(desk.getByRole('table', { name: 'Assembly' })).toContainText('Mounting plate');
  await desk.getByRole('combobox', { name: 'Worksheet' }).selectOption({ label: 'Service' });
  const sheet = desk.getByRole('table', { name: 'Service' });
  await expect(sheet).toContainText('Spare bracket');
  await expect(sheet.getByRole('cell', { name: '17', exact: true })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('worksheet.png') });
  await button(desk, 'New document').click();
  const form = desk.getByRole('form', { name: 'Document approval' });
  await button(form, 'From Documents · Approved file *').click();
  const dialog = page.getByRole('dialog', { name: 'Choose from Documents' });
  const search = dialog.getByRole('searchbox');
  await search.fill('Bracket');
  await search.press('Enter');
  await dialog.getByRole('radio', { name: /DW-15/ }).check();
  await page.screenshot({ path: test.info().outputPath('document-picker.png') });
  await button(dialog, 'Use selected file').click();
  await expect(dialog).not.toBeVisible();
  await expect(form.getByText(/bytes · SHA-256/)).toBeVisible();
  expect(
    await form
      .locator('input[type=file]')
      .evaluate((node: HTMLInputElement) => node.files?.[0].name),
  ).toBe('DW-15_Rev-B.xlsx');
});

test('Document media · withdrawing a file during selection keeps it out of the form @unattended', async ({
  page,
}) => {
  const desk = await open(page, true);
  await button(desk, 'New document').click();
  const form = desk.getByRole('form', { name: 'Document approval' });
  await button(form, 'From Documents · Approved file *').click();
  const dialog = page.getByRole('dialog', { name: 'Choose from Documents' });
  await dialog.getByRole('radio', { name: /DW-15/ }).check();
  await button(dialog, 'Use selected file').click();
  await expect(dialog.getByRole('alert')).toContainText('changed');
  await button(dialog, 'Cancel').click();
  expect(
    await form.locator('input[type=file]').evaluate((node: HTMLInputElement) => node.files?.length),
  ).toBe(0);
});

test('Document media · a video needs a decoded frame before the review can be confirmed @unattended', async ({
  page,
}) => {
  const desk = await open(page);
  await button(desk, 'New document').click();
  const form = desk.getByRole('form', { name: 'Document approval' });
  await expect(form.getByLabel('Document number *', { exact: true })).toHaveValue('DOC-000101');
  await form.getByLabel('Title *', { exact: true }).fill('Clamp alignment');
  // The production preview serves built assets. Encode in Chromium and mux in the test runner.
  const frames = await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 180;
    const drawing = canvas.getContext('2d')!;
    const chunks: EncodedVideoChunk[] = [];
    const encoder = new VideoEncoder({
      output: (chunk) => chunks.push(chunk),
      error: (error) => {
        throw error;
      },
    });
    encoder.configure({ codec: 'vp8', width: 320, height: 180, framerate: 10, bitrate: 100000 });
    for (let i = 0; i < 10; i++) {
      drawing.fillStyle = '#183041';
      drawing.fillRect(0, 0, 320, 180);
      drawing.fillStyle = '#69d5bd';
      drawing.fillRect(40 + i * 4, 72, 50, 40);
      drawing.fillStyle = '#f0e4cf';
      drawing.fillRect(130, 70, 140, 44);
      const frame = new VideoFrame(canvas, { timestamp: i * 100000 });
      encoder.encode(frame, { keyFrame: i === 0 });
      frame.close();
    }
    await encoder.flush();
    encoder.close();
    return chunks.map((chunk) => {
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      const { type, timestamp, duration } = chunk;
      return { type, timestamp, duration, data: Array.from(data) };
    });
  });
  const chunks: EncodedVideoChunk[] = frames.map(({ data, ...metadata }) => ({
    ...metadata,
    byteLength: data.length,
    copyTo(target) {
      if (!(target instanceof Uint8Array)) throw new TypeError('Expected a byte view');
      target.set(data);
    },
  }));
  const bytes = await webm(chunks, 320, 180, 1000).arrayBuffer();
  await form
    .locator('input[type=file]')
    .setInputFiles({ name: 'demo.webm', mimeType: 'video/webm', buffer: Buffer.from(bytes) });
  await expect(form.getByText(/bytes · SHA-256/)).toBeVisible();
  await button(form, 'Review revision').click();
  await expect(form.locator('video')).toBeVisible();
  await expect(form.getByRole('checkbox', { name: /I have reviewed/ })).toBeEnabled();
  expect(await form.locator('video').evaluate((v: HTMLVideoElement) => v.videoWidth)).toBe(320);
  await page.screenshot({ path: test.info().outputPath('video-review.png') });
});

test('Document media · use an approved CSV from Skills and keep its usual import review @unattended', async ({
  page,
}) => {
  const roster =
    'Employee ID,Name,Station,Shift,Clock number,Department,Tags\n005,Jo Sample,Bay 3,Night,0010,Assembly,Fixture';
  await open(page, false, roster);
  await nav(page, 'Skills').click();
  const area = page.locator('.lean-area:visible');
  await button(area, 'People').click();
  await button(area, 'Import people').click();
  await button(area, 'From Documents · Choose a CSV or tab-separated file').click();
  const dialog = page.getByRole('dialog', { name: 'Choose from Documents' });
  await dialog.getByRole('radio', { name: /DW-15/ }).check();
  await button(dialog, 'Use selected file').click();
  await expect(area.getByRole('textbox', { name: 'Paste people' })).toHaveValue(roster);
  await button(area, 'Preview people').click();
  await expect(area.getByRole('table', { name: 'New training records' })).toContainText(
    'Jo Sample',
  );
  await button(area, 'From Documents · Choose employee photos').click();
  await expect(dialog.getByText(/No current approvals/)).toBeVisible();
  await button(dialog, 'Cancel').click();
});

test('Document media · require the employee match before previewing an approved photo @unattended', async ({
  page,
}) => {
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 100;
    canvas.height = 100;
    const drawing = canvas.getContext('2d')!;
    drawing.fillStyle = '#195669';
    drawing.fillRect(0, 0, 100, 100);
    return canvas.toDataURL().split(',')[1];
  });
  await open(page, false, Buffer.from(png, 'base64'));
  await nav(page, 'Skills').click();
  const area = page.locator('.lean-area:visible');
  await button(area, 'People').click();
  await button(area, 'Import people').click();
  await area
    .getByRole('textbox', { name: 'Paste people' })
    .fill(
      'Employee ID,Name,Station,Shift,Clock number,Department,Tags\n005,Jo Sample,Bay 3,Night,0010,Assembly,Fixture',
    );
  await button(area, 'Preview people').click();
  await button(area, 'From Documents · Choose employee photos').click();
  const dialog = page.getByRole('dialog', { name: 'Choose from Documents' });
  await dialog.getByRole('checkbox', { name: /DW-15/ }).check();
  const use = button(dialog, 'Use selected files');
  await expect(use).toBeDisabled();
  await dialog.getByRole('combobox', { name: /Employee for DW-15/ }).selectOption('005');
  await use.click();
  const table = area.getByRole('table', { name: 'New training records' });
  await expect(table).toContainText('005.png');
  await expect(table.locator('img')).toBeVisible();
  await expect(table.getByLabel('Describe photo for 005', { exact: true })).toBeVisible();
});
