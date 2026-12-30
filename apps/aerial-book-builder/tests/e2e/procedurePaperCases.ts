import { createHash } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import type { ProcedureResponse } from '../../src/service/generated/types.gen';
import { button, home, nav } from './guideMovie';
import {
  attachPracticeDiagram,
  leanGuideHandler,
  practiceSop,
  registerLeanFixture,
} from './leanGuideFixture';
import { pilotFor } from './pilotFixture';
import { cornerMarks, verifyPrintedPhotos } from './procedureImageProof';
import { renderedPages } from './purchasingMrpCases';

async function capture(page: Page) {
  await page.evaluate(() => {
    window.print = () => {
      const paper = document.querySelector('body > .lean-paper');
      if (!paper) throw new Error('Missing verified paper');
      const saved = paper.cloneNode(true) as HTMLElement;
      saved.id = 'practice-paper';
      document.body.append(saved);
    };
  });
  await button(page.locator('.lean-area'), 'Print or save PDF').click();
  const copy = page.locator('body > #practice-paper');
  await expect(copy).toHaveCount(1);
  await expect(page.locator('body > .lean-paper:not(#practice-paper)')).toHaveCount(0);
  return copy;
}

test('Procedure paper · review a custom mark and print both sides of a station QR card @unattended', async ({
  page,
}) => {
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
  await step.getByLabel('Warning (optional)').fill(practiceSop.step.warning);
  await step.getByLabel('Instruction', { exact: true }).fill(practiceSop.step.instruction);
  await step.getByLabel('Expected result').fill(practiceSop.step.expected);
  await attachPracticeDiagram(step.getByLabel('Photo', { exact: true }));
  await step.getByLabel('Image description').fill(practiceSop.alt);
  await step.getByLabel('Required check').selectOption('pass');
  const setup = area
    .locator('details')
    .filter({ has: page.getByText('Print settings for this revision', { exact: true }) })
    .last();
  await setup.locator('summary').first().click();
  await setup.getByLabel('Steps per page').selectOption('2');
  await setup.getByLabel('Larger photos').check();
  await setup.getByLabel('Custom PDF colors').check();
  await setup.getByLabel('Header background').fill('#ffdd22');
  await setup.getByLabel('Header text').selectOption('black');
  await setup.getByLabel('Footer background').fill('#143955');
  await setup.getByLabel('Footer text').selectOption('white');
  await setup.getByLabel('Border color').fill('#7f255a');
  await setup.getByLabel('Use the UTEM badge').uncheck();
  await setup.getByLabel('Company name').fill('Practice workshop');
  await attachPracticeDiagram(setup.getByLabel('Company logo'));
  await setup.getByLabel('Logo description').fill('Practice logo');
  await setup.getByLabel('Customize two-sided QR cards').check();
  await setup.getByLabel('Pending background').fill('#ffdd22');
  await setup.getByLabel('Pending text color').fill('#fffcca');
  await expect(setup.getByText(/Using black for readability/)).toBeVisible();
  await setup.getByLabel('Passed background').fill('#002244');
  await setup.getByLabel('Passed text color').fill('#ffdd77');
  await setup.getByLabel('Passed label').fill('Cleared');
  await setup.getByLabel('Pending label').fill('Check first');
  await setup.getByLabel('Pending or failed side message').fill('Call the lead');
  await setup.getByLabel('Print the passed side first').check();
  await area.getByLabel('What changed?').fill(practiceSop.revision_note);
  await button(area, 'Save draft').click();
  const review = area.locator('.instruction-review');
  await expect(review).toContainText('Practice workshop');
  await expect(review).toContainText('Call the lead');
  await expect(review.getByRole('img', { name: 'Practice logo' })).toBeVisible();
  await expect(area.locator('.sop-step[data-full-images="true"] .sop-step-body')).toHaveCSS(
    'display',
    'grid',
  );
  await area.getByRole('checkbox', { name: /I reviewed the English instruction/ }).check();
  await area.getByLabel('Review note').fill('Checked the mark, print colors and task prompts.');
  await button(area, 'Approve revision').click();
  await button(area, 'Print preview').click();
  const preview = area.locator('.sop-preview');
  await expect(preview.locator('.sop-page-stamp')).toHaveCSS(
    'background-color',
    'rgb(255, 221, 34)',
  );
  await expect(preview.locator('.sop-page-footer')).toHaveCSS('color', 'rgb(255, 255, 255)');
  await expect(preview.locator('.sop-page')).toHaveCSS('border-left-color', 'rgb(127, 37, 90)');
  await expect(preview.getByRole('img', { name: 'Practice logo' })).toBeVisible();
  const picture = preview.locator('.sop-sheet[data-large="true"] .sop-step-body figure img');
  await expect(picture).toHaveAttribute('alt', practiceSop.alt);
  await expect(picture).toHaveCSS('object-fit', 'contain');
  expect(
    await picture.evaluate(
      (node) => node.clientWidth > node.closest('.sop-step-body')!.clientWidth * 0.85,
    ),
  ).toBe(true);
  await expect(preview.getByRole('img', { name: 'UTEM' })).toHaveCount(0);
  await expect(preview.locator('.sop-sheet')).toHaveAttribute('data-large', 'true');
  await area.getByText('Page setup', { exact: true }).click();
  await expect(area.getByLabel('Company logo')).toHaveCount(0);
  await expect(area.getByLabel('Pending label')).toHaveCount(0);
  const sheet = await capture(page);
  await expect(sheet.locator('tfoot')).toContainText('Revision 1');
  const pages = await renderedPages(
    await page.pdf({ format: 'Letter', preferCSSPageSize: true, printBackground: true }),
  );
  expect(pages.join(' ')).toContain('Practice workshop');
  expect(pages.join(' ')).toContain(practiceSop.procedure_id);
  await sheet.evaluate((node) => node.remove());
  await button(area, 'Two-sided station QR card').click();
  await area.getByLabel('Cut size').selectOption('small');
  const card = await capture(page);
  await expect(card.locator('.task-card header strong')).toHaveText(['Cleared', 'Check first']);
  await expect(card.locator('.task-card header').first()).toHaveCSS('color', 'rgb(255, 221, 119)');
  await expect(card.locator('.task-card header').last()).toHaveCSS('color', 'rgb(0, 0, 0)');
  // The paper portal is deliberately hidden from assistive technology while it is off screen.
  // Check both print-only SVG labels and their actual QR module paths.
  const labels = card.locator('svg[role="img"][aria-label="SOP/' + practiceSop.procedure_id + '"]');
  await expect(labels).toHaveCount(2);
  const paths = await labels
    .locator('path')
    .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('d')));
  expect(paths[0]?.length).toBeGreaterThan(120);
  expect(paths[1]).toBe(paths[0]);
  const faces = await renderedPages(
    await page.pdf({ format: 'Letter', preferCSSPageSize: true, printBackground: true }),
  );
  expect(faces).toHaveLength(2);
  expect(faces[0]).toContain('Cleared');
  expect(faces[0]).not.toContain('Call the lead');
  expect(faces[1]).toContain('Call the lead');
  for (const face of faces) expect(face).toContain(practiceSop.procedure_id);
  await card.evaluate((node) => node.remove());
  await button(area, 'Back to print preview').click();
  await area.getByText('Page setup', { exact: true }).click();
  await expect(area.getByLabel('Steps per page')).toHaveValue('2');
  await expect(area.getByLabel('Larger photos')).toBeChecked();
  await expect(area.getByLabel('Cut size')).toHaveCount(0);
});

async function illustratedCopies(page: Page) {
  await pilotFor(page, ['procedures']);
  const base = leanGuideHandler();
  const detail = base('/lean/procedure', JSON.stringify({ procedure_id: 'INS-10' }))
    .data as ProcedureResponse;
  let bytes = '';
  let hash = '';
  const reads: string[] = [];
  await page.exposeFunction('__leanService', (path: string, raw: string, command?: string) => {
    const request = JSON.parse(raw);
    const reply = (data: object) => ({
      status: 200,
      data: { ...data, contract: 'companion-v1', context: request.expected_context },
    });
    if (!command && request.procedure_id === 'INS-10') {
      if (path === '/lean/procedure') {
        reads.push(request.revision ?? 'current');
        return reply(detail);
      }
      if (path === '/lean/sop-media' && request.sha256 === hash && request.revision === '3')
        return reply({ mime: 'image/png', sha256: hash, data: bytes });
    }
    return base(path, raw, command);
  });
  await home(page);
  bytes = await page.evaluate((colors) => {
    const canvas = document.createElement('canvas');
    canvas.width = 480;
    canvas.height = 160;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#08716a';
    ctx.fillRect(0, 0, 480, 160);
    [
      [0, 0],
      [456, 0],
      [456, 136],
      [0, 136],
    ].forEach(([x, y], index) => {
      ctx.fillStyle = 'rgb(' + colors[index].join(',') + ')';
      ctx.fillRect(x, y, 24, 24);
    });
    return canvas.toDataURL('image/png').split(',')[1];
  }, cornerMarks);
  const image = Buffer.from(bytes, 'base64');
  hash = createHash('sha256').update(image).digest('hex');
  const wording = (prefix: 'EN' | 'ES') =>
    Array.from({ length: 7 }, (_, i) => ({
      title: prefix + 'STEP' + (i + 1),
      instruction:
        i === 1
          ? (prefix === 'EN'
              ? 'Record each dimension separately. '
              : 'Registre cada medida por separado. '
            ).repeat(20) +
            prefix +
            'ENDNOTE'
          : prefix === 'EN'
            ? 'Read the gauge.'
            : 'Lea el medidor.',
      expected: prefix + 'RESULT' + (i + 1),
      ...(i === 1
        ? {
            warning:
              prefix +
              'ALERT ' +
              (prefix === 'EN'
                ? 'Stop if a mark is missing. '
                : 'Deténgase si falta una marca. '
              ).repeat(8) +
              prefix +
              'ENDALERT',
          }
        : {}),
    }));
  const summary = {
    ...detail.selected,
    step_count: 7,
    changed_at: '2026-12-23T23:59:45-06:00',
    review_on: '2027-02-03',
  };
  detail.selected = detail.current = detail.latest = summary;
  detail.raised_on = '2025-10-07';
  detail.saved_on = '2026-12-21';
  detail.content.review_on = summary.review_on;
  detail.history = [summary];
  detail.content.paper = { ...detail.content.paper, full_images: true };
  detail.content.steps = wording('EN');
  detail.content.steps[0].photo = { mime: 'image/png', data: bytes, alt: 'ENPHOTO' };
  detail.content.steps[0].photo_role = 'good';
  detail.content.steps[0].media = [
    { mime: 'image/png', sha256: hash, size: image.length, alt: 'ENFILE', role: 'show' },
  ];
  detail.content.translations = [
    {
      language: 'es',
      title: 'Verificar las marcas',
      steps: wording('ES').map((step, i) =>
        i ? step : { ...step, captions: ['ESPHOTO', 'ESFILE'] },
      ),
    },
  ];
  await nav(page, 'Procedures').click();
  const area = page.locator('.lean-area');
  await button(area, 'Verify clip spacing').click();
  const edition = area.locator('.sop-revision-details').first();
  for (const line of [
    'Date raised 2025-10-07',
    'Revision saved 2026-12-21',
    'Approved 2026-12-24',
    'Review by 2027-02-03',
    'Signatures 1/1',
    summary.revision_note,
  ])
    await expect(edition).toContainText(line);
  const step = area.locator('.sop-step[data-full-images="true"]').first();
  for (const name of ['ENPHOTO', 'ENFILE']) {
    const photo = step.getByRole('img', { name, exact: true });
    await expect(photo).toHaveCSS('object-fit', 'contain');
    await expect
      .poll(() =>
        photo.evaluate(
          (node: HTMLImageElement) =>
            node.naturalWidth === 480 &&
            node.naturalHeight === 160 &&
            node.clientWidth > node.closest('.sop-step-body')!.clientWidth * 0.85,
        ),
      )
      .toBe(true);
    await step.getByRole('button', { name: 'Enlarge ' + name }).click();
    const dialog = page.getByRole('dialog', { name, exact: true });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('img', { name })).toHaveCSS('object-fit', 'contain');
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  }
  await button(area, 'Print preview').click();
  await area.getByLabel('Copies to print').selectOption('all');
  await area.getByText('Page setup', { exact: true }).click();
  await area.getByLabel('Larger photos').check();
  return { area, reads };
}

for (const label of ['2', '4', '6']) {
  test(`Procedure paper · ${label} steps per page with long bilingual warnings and expanded images @unattended`, async ({
    page,
  }) => {
    const size = Number(label);
    const { area, reads } = await illustratedCopies(page);
    await area.getByLabel('Steps per page').selectOption(String(size));
    const preview = area.locator('.sop-preview');
    await expect(preview.locator('.sop-sheet')).toHaveCount(2);
    const groups = Array.from({ length: Math.ceil(7 / size) }, (_, n) =>
      Math.min(size, 7 - n * size),
    );
    for (const lang of ['en', 'es']) {
      const sheet = preview.locator('.sop-sheet[lang="' + lang + '"][data-large="true"]');
      await expect(sheet.locator('.sop-leaf')).toHaveCount(groups.length);
      expect(
        await sheet
          .locator('.sop-leaf')
          .evaluateAll((nodes) => nodes.map((node) => node.querySelectorAll('.sop-step').length)),
      ).toEqual(groups);
      const images = sheet.locator('.sop-step-body figure img');
      await expect(images).toHaveCount(2);
      await expect
        .poll(() =>
          images.evaluateAll((nodes) =>
            nodes.every(
              (node) =>
                node instanceof HTMLImageElement &&
                node.complete &&
                node.naturalWidth === 480 &&
                getComputedStyle(node).objectFit === 'contain' &&
                node.clientWidth > node.closest('.sop-step-body')!.clientWidth * 0.85,
            ),
          ),
        )
        .toBe(true);
    }
    const initial = reads.length;
    const sheet = await capture(page);
    expect(reads.length).toBeGreaterThan(initial);
    await expect(
      sheet.locator('.sop-sheet[data-large="true"] .sop-step-body figure img'),
    ).toHaveCount(4);
    const pdf = await page.pdf({
      format: 'Letter',
      preferCSSPageSize: true,
      printBackground: true,
    });
    if (size === 2) await verifyPrintedPhotos(pdf, 4);
    const pages = (await renderedPages(pdf)).map((text) => text.replace(/\s+/g, ''));
    // Long text may continue on a new physical sheet. Never shrink or lose a warning to force a count.
    const all = pages.join('');
    for (const line of [
      'Dateraised2025-10-07',
      'Revisionsaved2026-12-21',
      'Approved2026-12-24',
      'Reviewby2027-02-03',
      'Signatures1/1',
      'Aprobado2026-12-24',
      'Firmas1/1',
    ])
      expect(all).toContain(line);
    expect(all.split('Measurebetweenthetwoinsidefaces.')).toHaveLength(3);
    expect(all).not.toContain('2026-12-23');
    for (const prefix of ['EN', 'ES']) {
      for (const label of ['PHOTO', 'FILE', 'ALERT', 'ENDALERT', 'ENDNOTE'])
        expect(all).toContain(prefix + label);
      for (const label of ['STEP', 'RESULT']) {
        const matches = all.match(new RegExp(prefix + label + '[1-7]', 'g'));
        expect(matches).toEqual(Array.from({ length: 7 }, (_, i) => prefix + label + (i + 1)));
      }
    }
    for (const text of pages) {
      const steps = text.match(/(?:EN|ES)STEP[1-7]/g) ?? [];
      expect(steps.length).toBeLessThanOrEqual(size);
      if (steps.length) expect(text).toContain('INS-10');
      expect(new Set(steps.map((step) => step.slice(0, 2))).size).toBeLessThanOrEqual(1);
    }
  });
}

test('Station QR paper · an open card rechecks approval, print permission and library holds @unattended', async ({
  page,
}) => {
  const base = leanGuideHandler();
  let allow = true;
  let held = false;
  await pilotFor(page, ['procedures']);
  await page.exposeFunction('__leanService', (path: string, raw: string, command?: string) => {
    const result = base(path, raw, command);
    if (path !== '/lean/procedure') return result;
    const query = JSON.parse(raw);
    return {
      ...result,
      data: {
        ...(result.data as object),
        reader_print: allow,
        held: held && !!query.check_library_holds,
      },
    };
  });
  await home(page);
  await page.evaluate(() => {
    window.print = () => sessionStorage.setItem('card-printed', 'yes');
  });
  await nav(page, 'Procedures').click();
  const area = page.locator('.lean-area');
  await button(area, 'Verify clip spacing').click();
  await button(area, 'Print preview').click();
  await button(area, 'Two-sided station QR card').click();
  const print = button(area, 'Print or save PDF');
  await expect(print).toBeVisible();
  held = true;
  await print.click();
  await expect(area.getByText(/Work is on hold/)).toBeVisible();
  held = false;
  allow = false;
  await print.click();
  await expect(area.getByText(/procedure is for on-screen use/)).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.getItem('card-printed'))).toBeNull();
});
