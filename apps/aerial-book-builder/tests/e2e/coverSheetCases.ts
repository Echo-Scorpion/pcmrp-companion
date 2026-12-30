import { expect, test, type Locator, type Page } from '@playwright/test';
import type { ProcedureQuery, ProcedureResponse } from '../../src/service/generated/types.gen';
import { readPixels } from '../../src/service/stationScan/reader';
import { button, home, nav } from './guideMovie';
import {
  attachPracticeDiagram,
  leanGuideHandler,
  practiceSop,
  registerLeanFixture,
} from './leanGuideFixture';
import { pilotFor } from './pilotFixture';

async function newCover(page: Page) {
  await pilotFor(page, ['procedures']);
  await registerLeanFixture(page);
  await home(page);
  await nav(page, 'Procedures').click();
  const area = page.locator('.lean-area');
  await button(area, 'New procedure').click();
  await area.getByLabel('Procedure ID', { exact: true }).fill(practiceSop.procedure_id);
  await area.getByLabel('Title', { exact: true }).fill(practiceSop.title);
  await area.getByLabel('Station', { exact: true }).fill(practiceSop.station);
  const step = area.getByRole('region', { name: 'Step 1', exact: true });
  await step.getByLabel('Step title').fill(practiceSop.step.title);
  const warning = step.getByLabel('Warning (optional)');
  await warning.fill(practiceSop.step.warning);
  await step.getByLabel('Instruction', { exact: true }).fill(practiceSop.step.instruction);
  await step.getByLabel('Expected result').fill(practiceSop.step.expected);
  await attachPracticeDiagram(step.getByLabel('Photo', { exact: true }));
  await step.getByLabel('Image description').fill(practiceSop.alt);
  await step.getByLabel('Required check').selectOption('pass');
  await area.getByLabel('What changed?').fill(practiceSop.revision_note);
  await area.getByText('Print settings for this revision', { exact: true }).click();
  await area.getByLabel('Add cover sheet').check();
  const cover = area.getByRole('region', { name: 'Cover notes', exact: true });
  return { area, cover, warning };
}

test('SOP cover · seven imported Word sections stay editable and existing wording survives by choice @unattended', async ({
  page,
}) => {
  const { area, cover } = await newCover(page);
  const headings = ['Objective', 'Where used', 'Duties', 'Tools', 'Precautions', 'Checks', 'Proof'];
  const notes = [
    'Check the left slide.',
    'Bay 4 only.',
    'A second person reviews the result.',
    'Use the fixture gauge.',
    'Keep clear of the slide.',
    'Both marks must align.',
    'Record the result.',
  ];
  const paragraphs = headings.map((heading, i) => heading + '\t' + notes[i]);
  // Only the local DOCX decoding boundary is mocked. No filename leaves the picker.
  await page.evaluate((rows) => {
    type Request = { method: string; params: { data: string; expected_context: unknown } };
    const desktop = window as unknown as {
      __TAURI_INTERNALS__: { invoke: (cmd: string, r: Request) => Promise<unknown> };
    };
    const ipc = desktop.__TAURI_INTERNALS__,
      call = ipc.invoke.bind(ipc);
    ipc.invoke = async (cmd, r) => {
      if (cmd !== 'sidecar_call' || r?.method !== 'service.procedure.read-word')
        return call(cmd, r);
      if (
        !r.params.expected_context ||
        r.params.data !== 'UEsDBA==' ||
        Object.keys(r.params).length !== 2
      )
        throw Error('Unexpected Word input');
      return { paragraphs: rows };
    };
  }, paragraphs);
  await cover.getByLabel('Purpose notes').fill('Use the original fixture.');
  await cover.getByText('Prepare cover notes from steps or Word').click();
  const file = cover.getByLabel('Import Word cover text');
  async function choose() {
    await file.setInputFiles({
      name: 'synthetic-cover.docx',
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      buffer: Buffer.from([80, 75, 3, 4]),
    });
  }
  await choose();
  const first = cover.getByRole('checkbox', { name: /1\. Objective/ });
  await expect(first).not.toBeChecked();
  await expect(cover).toContainText('Replaces Purpose');
  await cover.getByLabel('Purpose notes').fill('Keep the original fixture in Bay 4.');
  await expect(cover).toContainText('The draft changed. Prepare the notes again.');
  await expect(button(cover, 'Use selected notes')).toBeDisabled();
  await choose();
  await expect(first).not.toBeChecked();
  await button(cover, 'Use selected notes').click();
  await expect(cover).toContainText('7 of 7 sections used');
  await expect(cover.getByLabel('Purpose notes')).toHaveValue(
    'Keep the original fixture in Bay 4.',
  );
  await cover.getByRole('button', { name: /^Proof/ }).click();
  await expect(cover.getByLabel('Records notes')).toHaveValue(notes[6]);
  await cover.getByLabel('Records heading').fill('Inspection log');
  await cover.getByLabel('Records notes').fill('Record both marks on the log.');
  await button(area, 'Save draft').click();
  const review = area.locator('.sop-cover-review');
  for (const heading of ['Purpose', ...headings.slice(1, 6), 'Inspection log'])
    await expect(review).toContainText(heading);
  await expect(review).toContainText('Keep the original fixture in Bay 4.');
  await expect(review).toContainText('Record both marks on the log.');
  await expect(review).not.toContainText(notes[0]);
  await expect(review).not.toContainText('synthetic-cover.docx');
  await expect(button(area, 'Print preview')).toHaveCount(0);
});

test('SOP cover · a changed excerpt needs review before approval @unattended', async ({ page }) => {
  const { area, cover, warning } = await newCover(page);
  await cover.getByLabel('Purpose heading').fill('Fixture use');
  await cover.getByLabel('Purpose notes').fill('For the left slide only.');
  await button(cover, 'Safety').click();
  await button(cover, 'Use excerpt').click();
  await expect(cover.getByLabel('Safety notes')).toHaveValue(practiceSop.step.warning);
  const correction = 'Stop if either blue mark is missing.';
  await warning.fill(correction);
  await button(area, 'Save draft').click();
  await expect(area.getByRole('alert')).toContainText('The source changed');
  expect(
    await page.evaluate(() =>
      window.__inventoryRequests.some((r) => r.params.path === '/lean/save-procedure'),
    ),
  ).toBe(false);
  await button(cover, 'Replace with excerpt').click();
  await expect(cover.getByLabel('Safety notes')).toHaveValue(correction);
  await page.setViewportSize({ width: 780, height: 680 });
  await expect
    .poll(() => area.evaluate((node) => node.scrollWidth - node.clientWidth))
    .toBeLessThanOrEqual(1);
  if (process.env.COMPANION_LEAN_VISUAL === '1')
    await cover.screenshot({ path: test.info().outputPath('cover-editor.png') });
  await button(area, 'Save draft').click();
  const review = area.locator('.sop-cover-review');
  await expect(review).toContainText('Fixture use');
  await expect(review).toContainText('Step 1 · Warning');
  await expect(review).toContainText(correction);
  await expect(button(area, 'Print preview')).toHaveCount(0);
  await area.getByRole('checkbox', { name: /I reviewed the English instruction/ }).check();
  await area.getByLabel('Review note').fill('Verified the revised warning.');
  await button(area, 'Approve revision').click();
  await button(area, 'Print preview').click();
  const preview = area.locator('.sop-preview .sop-cover');
  await expect(preview).toContainText('For the left slide only.');
  await expect(preview).toContainText(correction);
  await expect(preview).not.toContainText(practiceSop.step.warning);
  await area.getByText('Page setup', { exact: true }).click();
  await area.getByLabel('Add cover sheet').uncheck();
  await expect(preview).toHaveCount(0);
  await button(area, 'Use saved settings').click();
  await expect(preview).toContainText(correction);
});

// Fixed scan_grid('REV/GAUGE/6') for a synthetic approved child.
const linkedGrid = [
  '111111100100001111111',
  '100000100011101000001',
  '101110100110001011101',
  '101110100101101011101',
  '101110100011101011101',
  '100000101100001000001',
  '111111101010101111111',
  '000000000100000000000',
  '100101101001110100000',
  '100110011111011001100',
  '010111100111011001000',
  '001100001110111000011',
  '100010110001001011010',
  '000000001110011100100',
  '111111100111101001111',
  '100000101110001111100',
  '101110100000111001001',
  '101110101110011011011',
  '101110100101011000001',
  '100000100111100101101',
  '111111101000010001000',
];

async function heldCover(page: Page) {
  const base = leanGuideHandler();
  await pilotFor(page, ['procedures']);
  await page.exposeFunction('__leanService', (path: string, raw: string, command?: string) => {
    if (path !== '/lean/procedure') return base(path, raw, command);
    const query = JSON.parse(raw) as ProcedureQuery;
    const response = base(path, JSON.stringify({ ...query, procedure_id: 'INS-10' }));
    const data = response.data as ProcedureResponse;
    if (query.procedure_id === 'GAUGE') {
      if (query.revision !== '6') return { status: 409, data: { error: 'stale_lean' } };
      data.selected = {
        ...data.selected,
        procedure_id: 'GAUGE',
        title: 'Set the gauge',
        revision: '6',
      };
      data.current = data.latest = { ...data.selected, revision: '9' };
      data.content = { ...data.content, procedure_id: 'GAUGE', title: data.selected.title };
      data.history = [data.current, data.selected];
      return response;
    }
    data.held = query.job === 'WO-20';
    data.content.paper = {
      cover: true,
      watermark: 'Training only',
      cover_notes: {
        language: 'en',
        sections: Array.from({ length: 7 }, (_, n) => ({
          position: n + 1,
          heading: 'Section ' + (n + 1),
          text:
            Array.from(
              { length: 12 },
              (_, line) => 'Note ' + (n + 1) + ' line ' + (line + 1) + ' for the blue fixture.',
            ).join('\n') +
            '\n' +
            'M'.repeat(100) +
            ' END-' +
            (n + 1),
        })),
      },
    };
    data.content.steps[1].link = { procedure_id: 'GAUGE', revision: '6' };
    data.links_changed = [{ procedure_id: 'GAUGE', revision: '9' }];
    data.link_grids = { 'GAUGE/6': linkedGrid };
    data.history.push(
      { ...data.selected, revision: '2', status: 'returned', revision_note: 'Unpublished note' },
      { ...data.selected, revision: '1', revision_note: 'Initial issue' },
    );
    return response;
  });
  await home(page);
  await nav(page, 'Procedures').click();
  const area = page.locator('.lean-area');
  await button(area, 'Verify clip spacing').click();
  await area.getByLabel('Job', { exact: true }).fill('WO-20');
  await button(area, 'Print preview').click();
  return area;
}

async function decode(symbol: Locator) {
  const { side, rgba } = await symbol.evaluate((node) => {
    if (!(node instanceof SVGSVGElement)) throw new Error('Missing QR symbol');
    const side = node.viewBox.baseVal.width * 8;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = side;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, side, side);
    ctx.scale(8, 8);
    ctx.fillStyle = 'black';
    ctx.fill(new Path2D(node.querySelector('path')!.getAttribute('d')!));
    return { side, rgba: Array.from(ctx.getImageData(0, 0, side, side).data) };
  });
  return readPixels({ width: side, height: side, data: new Uint8ClampedArray(rgba) });
}

async function inspectLetter(pdf: Buffer, landscape: boolean) {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = getDocument({ data: Uint8Array.from(pdf), useSystemFonts: true });
  try {
    const doc = await task.promise;
    expect(doc.numPages).toBeGreaterThan(2);
    const pages: string[] = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const { width, height } = page.getViewport({ scale: 1 });
      expect(Math.abs(width - (landscape ? 792 : 612))).toBeLessThan(2);
      expect(Math.abs(height - (landscape ? 612 : 792))).toBeLessThan(2);
      const words = (await page.getTextContent()).items.flatMap((item) =>
        'str' in item && item.str.trim() ? [item] : [],
      );
      const clipped = words.filter(
        ({ transform, width: span }) =>
          transform[4] < 16 ||
          transform[4] + span > width - 16 ||
          transform[5] < 16 ||
          transform[5] > height - 16,
      );
      expect(clipped, 'Text outside the print area on page ' + n).toEqual([]);
      const text = words
        .map((item) => item.str)
        .join(' ')
        .replace(/\s+/g, ' ');
      for (const identity of ['INS-10', 'Revision 3', 'WO-20', 'Hold', 'Training only'])
        expect(text, 'Page ' + n).toContain(identity);
      pages.push(text);
    }
    const text = pages.join(' ');
    for (let n = 1; n <= 7; n++) {
      expect(text).toContain('Note ' + n + ' line 12 for the blue fixture.');
      expect(text).toContain('END-' + n);
    }
    for (const value of [
      'Initial issue',
      'REV/GAUGE/6',
      'Revision 9',
      '12 to 14 mm',
      'Set aside any unmarked part.',
    ])
      expect(text).toContain(value);
    expect(text).not.toContain('Unpublished note');
  } finally {
    await task.destroy();
  }
}

test('SOP cover · held Letter copies retain identity, source text and pinned QR across pages @unattended', async ({
  page,
}) => {
  const area = await heldCover(page);
  const preview = area.locator('.sop-preview .sop-cover');
  await expect(preview).toContainText('Initial issue');
  await button(preview, 'Open linked procedure · REV/GAUGE/6').click();
  await expect(area.getByRole('heading', { name: 'Set the gauge' })).toBeVisible();
  await expect(area.getByText('GAUGE · Approved · Revision 6')).toBeVisible();
  await button(area, 'Back to my steps').first().click();
  const language = area.getByLabel('Copies to print');
  await language.selectOption('es');
  await expect(preview).toContainText('Notas de portada');
  await expect(preview).not.toContainText('END-1');
  await language.selectOption('en');
  await area.getByText('Page setup', { exact: true }).click();
  await page.evaluate(() => {
    window.print = () => {
      const copy = document.querySelector('body > .lean-paper')!.cloneNode(true) as HTMLElement;
      copy.id = 'held-copy';
      document.body.append(copy);
    };
  });
  for (const orientation of ['portrait', 'landscape']) {
    await area.getByLabel('Letter paper').selectOption(orientation);
    await button(area, 'Print or save PDF').click();
    const print = page.locator('body > #held-copy');
    await expect(print.locator('.sop-cover')).toHaveCount(1);
    await expect(print.locator('button')).toHaveCount(0);
    expect(await decode(print.locator('.sop-cover svg[aria-label="REV/GAUGE/6"]'))).toBe(
      'REV/GAUGE/6',
    );
    await inspectLetter(
      await page.pdf({ preferCSSPageSize: true, format: 'Letter' }),
      orientation === 'landscape',
    );
    await print.evaluate((node) => node.remove());
  }
});
