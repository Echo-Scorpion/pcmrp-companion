// Real signed operations travel over stdio to the owned PostgreSQL fixture.
// Headless Chromium supplies the screen and print layout. Capture the actual
// Excel request at the native save dialog boundary, without desktop control.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { expect } from '@playwright/test';

const directory = process.env.CONTROLLED_OUTPUT;

export async function serviceFixture() {
  assert.ok(directory);
  const input = createInterface({ input: process.stdin });
  const stream = input[Symbol.asyncIterator]();
  const next = async () => {
    const message = await stream.next();
    assert.equal(message.done, false);
    return JSON.parse(message.value);
  };
  const { roles, a, b } = await next();
  const books = [];
  return {
    roles,
    close() {
      input.close();
      process.stdin.destroy();
    },
    async invoke(method, params) {
      if (method === 'service.export-excel') {
        await writeFile(
          join(directory, 'workbook-' + books.length + '.json'),
          JSON.stringify(params),
        );
        books.push(params);
        return { saved: true };
      }
      assert.equal(method, 'service.http');
      process.stdout.write('@controlled ' + JSON.stringify(params) + '\n');
      return next();
    },
    async run(ui) {
      const { page, snapshot } = ui;
      page.setDefaultTimeout(25000);
      page.on('dialog', (dialog) => {
        console.error('Unexpected prompt', dialog.message());
        void dialog.dismiss();
      });
      await page.route(/^https?:\/\//, (route) =>
        new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort(),
      );
      try {
        await forms(ui, books);
        await documents(ui, books, a, b);
      } catch (error) {
        console.error((await page.locator('body').innerText()).slice(-1800));
        await snapshot('failed-step');
        throw error;
      }
    },
  };
}

async function exportBook(region, books) {
  const index = books.length;
  await region.getByRole('button', { name: 'Preview Excel totals' }).click();
  await region.page().getByRole('button', { name: 'Save workbook' }).click();
  await expect.poll(() => books.length).toBe(index + 1);
  return books[index].sheets;
}

async function printPage({ page, button }, action, name) {
  await page.evaluate(() => {
    window.printSheet = null;
  });
  await button(action).click();
  await page.waitForFunction(() => window.printSheet !== null);
  await page.evaluate(async () => {
    const sheet = window.printSheet;
    document.body.append(sheet);
    await Promise.all(Array.from(sheet.querySelectorAll('img'), (image) => image.decode()));
    await document.fonts.ready;
  });
  try {
    await page.pdf({
      path: join(directory, name + '.pdf'),
      format: 'Letter',
      margin: { top: '0.4in', bottom: '0.4in', left: '0.4in', right: '0.4in' },
    });
  } finally {
    await page.evaluate(() => window.printSheet.remove());
  }
}

async function renderedPages(container, count) {
  await expect
    .poll(
      () =>
        container.locator('.cd-preview canvas').evaluateAll(
          (canvases) =>
            canvases.filter((canvas) => {
              const rgba = canvas
                .getContext('2d')
                .getImageData(0, 0, canvas.width, canvas.height).data;
              return rgba.some((color, i) => i % 4 === 0 && rgba[i + 3] > 0 && color < 120);
            }).length,
        ),
      { timeout: 15000 },
    )
    .toBe(count);
}

async function documents(ui, books, a, b) {
  const { page, url, button, field, fill, visible, design, approve, link, snapshot } = ui;
  await page.setViewportSize({ width: 1260, height: 835 });
  const input = page.locator('input[type=file]');
  const file = (data) => ({
    name: 'private-filename.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from(data, 'base64'),
  });
  const library = page.getByRole('region', { name: 'Approved revisions' });
  await page.goto(url + '?documents');
  await design('DW-24', 'Left bracket plate', false);
  await page.getByRole('combobox', { name: 'Source', exact: true }).selectOption('Vault');
  await fill('Source reference *', 'Plate 480');
  await fill('Source version *', '001.60');
  await field('Folder').fill('Weld cell');
  await field('Tags, separated by commas').fill('Plate, plate');
  await field('Review on').fill('2020-02-29');
  await input.setInputFiles(file(a));
  await button('Review revision').click();
  await visible('List each tag only once.');
  await field('Tags, separated by commas').fill('Plate, Gauge');
  await approve();
  await button('Grid view').click();
  await expect(library.locator('canvas[data-preview="shown"]')).toHaveCount(1, { timeout: 20000 });
  await snapshot('drawing-grid');
  await field('Browse by folder').selectOption('folder:');
  await expect(library.getByText('No matching records.')).toBeVisible();
  await field('Browse by folder').selectOption('folder:Weld cell');
  await expect(library.getByText('Left bracket plate')).toBeVisible();
  await button('Review due').click();
  await expect(button('Review due')).toHaveAttribute('aria-pressed', 'true');
  await expect(library.getByText('Left bracket plate')).toBeVisible();
  await page.keyboard.press('/');
  await expect(field('Search records')).toBeFocused();
  await page.keyboard.type('gauge 480 bracket');
  await page.keyboard.press('Enter');
  await expect(library.getByText('Left bracket plate')).toBeVisible();
  await button('Filters').click();
  await field('Folder').fill('Weld cell');
  await field('Tag').fill('Plate');
  await page.getByRole('combobox', { name: 'File source' }).selectOption('Vault');
  await field('Through date').fill('2025-01-01');
  await field('From date').fill('2026-01-01');
  await button('Apply filters').click();
  await visible('Choose a start date on or before the end date.');
  await field('Through date').fill('2099-01-01');
  await snapshot('filters');
  await button('Apply filters').click();
  await expect(library.getByText('Left bracket plate')).toBeVisible();
  const [catalog] = await exportBook(library, books);
  assert.equal(catalog.rows.length, 1);
  assert.ok(catalog.rows[0].includes('Weld cell') && catalog.rows[0].includes('Plate, Gauge'));
  assert.equal(catalog.rows[0][catalog.columns.indexOf('Source version')], '001.60');
  await button('Clear').click();
  await link(false);
  await button('Preview original').click();
  await renderedPages(page, 1);
  await printPage(ui, 'Print all pages', 'drawing');
  await button('Latest revision').click();
  await button('New revision').click();
  await expect(field('Revision label *')).toHaveValue('B');
  await fill('Source version *', '001.61');
  await fill('Reason for approval (optional)', 'Drill the fourth hole');
  await fill('Instructions', 'Check all four holes.');
  await field('Review on').fill('2099-01-01');
  await input.setInputFiles(file(b));
  await approve();
  await button('Pinned to work').click();
  await button('Needs review').click();
  await button('Compare revisions').click();
  await visible('Different original files');
  await expect(page.getByRole('table', { name: 'Revision differences' })).toContainText(
    'Check all four holes.',
  );
  await button('Compare originals').click();
  const dialog = page.getByRole('dialog');
  await renderedPages(dialog, 2);
  await snapshot('compare-originals');
  await page.keyboard.press('Escape');
  await expect(button('Compare revisions')).toBeFocused();
  await button('Review rev B for this work').click();
  await expect(dialog.getByLabel('Job', { exact: true })).toHaveValue('WO-15');
  await expect(dialog.getByLabel('Operation *', { exact: true })).not.toBeEditable();
  await dialog.getByRole('button', { name: 'Confirm pin' }).click();
  await visible('Revision pinned to this work.');
  await button('Needs review').click();
  await visible('Check the left bracket before assembly.');
  await button('Revision history').click();
  await library.getByRole('button', { name: /DW-24 · Rev A/ }).click();
  await button('Work using this revision · 1').click();
  await visible('Verify the left tab.');
  await button('Back to results').click();
  await button('Withdraw').click();
  await fill('Withdrawal reason *', 'Hold this sheet for a new review');
  await button('Confirm withdrawal').click();
  await visible('Retained for evidence only. Do not use for new work.');
  await button('Restore as new revision').click();
  await expect(field('Revision label *')).toHaveValue('C');
  await expect(field('Source version *')).toHaveValue('001.60');
  await expect(field('Source version *')).not.toBeEditable();
  await fill(
    'Reason for approval (optional)',
    'Approved the original three-hole plate for new work',
  );
  await fill(
    'Instructions',
    Array.from(
      { length: 24 },
      (_, i) =>
        'Step ' + (i + 1) + ' — Check each plate against the approved manufacturing instructions.',
    ).join('\n'),
  );
  await field('Review on').fill('2099-01-01');
  await button('Review revision').click();
  await renderedPages(page, 1);
  await snapshot('restore');
  await page.getByRole('checkbox', { name: /I have reviewed/ }).check();
  await button('Approve revision').click();
  await visible('Revision approved. New work can use this revision.');
  await page.reload();
  const download = page.waitForEvent('download');
  await button('Download original').click();
  const saved = await download;
  assert.equal(saved.suggestedFilename(), 'Companion_DW-24_Rev-C.pdf');
  assert.deepEqual(await readFile(await saved.path()), file(a).buffer);
  await saved.delete();
  await printPage(ui, 'Print all pages', 'long');
  await button('Filters').click();
  await field('Include older revisions').check();
  await button('Apply filters').click();
  await visible('3 revisions');
  await library.getByRole('button', { name: /DW-24 · Rev C/ }).focus();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await visible('Retained for evidence only. Do not use for new work.');
  await field('Sort records').selectOption('oldest');
  await button('Grid view').click();
  await expect(library.locator('canvas[data-preview="shown"]')).toHaveCount(3, { timeout: 30000 });
  await page.setViewportSize({ width: 1024, height: 640 });
  await snapshot('all-revisions');
  // The desktop provides the palette. Exercise the library against the
  // same inherited variables with a light host and a narrow navigation rail.
  await page.emulateMedia({ colorScheme: 'light' });
  const palette = await page.addStyleTag({
    content: `
    .companion-workspace { margin-left: 175px; color-scheme:light;
      --workspace-canvas:#fafbfc; --workspace-panel:white; --workspace-field:white;
      --workspace-muted:#414951; --workspace-chrome:#e9eef4; --workspace-edge:#a5afbb;
      --workspace-text:#101012; --workspace-line:#c6cbd2; --workspace-hover:#e9eff4;
      --workspace-input-edge:#707078; --workspace-selected:#e1edf8;
      --workspace-selection-ink:#0f3457; --workspace-warning:#fff6e0;
      --workspace-warning-edge:#b68038; --color-warning:#773b03; --color-success:#095f42;
      --color-error:#a51c1c; --color-sky:#114f89; --color-surface-2:#f6f8fa;
      --color-surface-3:#ebeef1; --color-lift:#101012; --color-off:#505862; --color-steel:#2b333a;
    }`,
  });
  await snapshot('light-host');
  await palette.evaluate((node) => node.remove());
  await page.emulateMedia({ colorScheme: 'dark' });
  await button('Compare revisions').click();
  await visible('Same original file');
  await page.evaluate(() => window.show('off'));
  await visible('This system is unavailable for the signed-in employee.');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('canvas')).toHaveCount(0);
  await page.goto(url + '?documents&job');
  await page.getByRole('button', { name: /DW-24 · Rev A.*Withdrawn/ }).click();
  await visible('Retained for evidence only. Do not use for new work.');
  await visible('Verify the left tab.');
  await expect(button('Pin revision')).toHaveCount(0);
  await page.reload();
  await button('Choose a document').click();
  await button('Pin revision').click();
  await expect(field('BOM occurrence')).toHaveValue('ROOT/010/020');
  await expect(field('Job')).not.toBeEditable();
  await button('Cancel').click();
  await button('Show all work').click();
  await expect(button('Show all work')).toHaveCount(0);
  console.log(
    'Verified signed document intake, filters, pins, original comparison, withdrawal, restoration and access loss.',
  );
}

async function forms(ui, books) {
  const { page, url, button, field, fill, visible, design, approve, link, snapshot } = ui;
  const dialog = page.getByRole('dialog');
  const records = page.getByRole('region', { name: 'Work records' });
  const evidence = page.getByRole('region', { name: 'Recorded evidence' });
  const confirm = page.getByRole('checkbox', { name: /I confirm/ });
  await page.setViewportSize({ width: 1200, height: 830 });
  await page.goto(url + '?forms');
  await design('FI-24', 'Bracket quality inspection', true);
  await button('Start with an inspection').click();
  await fill('Minimum', '3.000');
  await fill('Maximum', '4.000');
  await button('Duplicate field 1').click();
  await button('Move field 2 down').focus();
  await page.keyboard.press('Enter');
  await visible('Side copy moved to position 3.');
  await button('Remove field 3').click();
  await button('Undo removal').click();
  await button('Remove field 3').click();
  await button('Insert after field 4').click();
  await button('Remove field 5').click();
  await button('Review revision').click();
  await button('Try the form').click();
  await fill('Width *', '2.9');
  await button('Fail').click();
  await visible('An operator would need notes for Width, Surface finish.');
  await snapshot('trial-form');
  await button('Clear answers').click();
  await expect(field('Width *')).toHaveValue('');
  await button('Return to review').click();
  await page.getByRole('checkbox', { name: /I have reviewed/ }).check();
  await button('Approve revision').click();
  await visible('Revision approved. New work can use this revision.');
  await button('Grid view').click();
  await expect(page.getByText('Surface finish').first()).toBeVisible();
  await link(true);
  await page.evaluate(() => window.show('member'));
  await expect(button('Design form')).toHaveCount(0);
  await expect(button('Export Excel')).toHaveCount(0);
  await button('Start checks').click();
  await expect(field('Width *')).toHaveValue('');
  await button('One check at a time').click();
  const side = page.getByRole('combobox', { name: 'Side *' });
  await expect(side).toBeFocused();
  await side.selectOption('Left');
  await button('Next check').click();
  await fill('Width *', '2,900');
  await button('Save draft').click();
  await visible('Check the answer for Width.');
  await fill('Width *', '2.900');
  await button('Next check').click();
  await button('Fail').tap();
  assert.ok((await button('Fail').boundingBox()).height >= 44);
  await expect(button('Fail')).toHaveAttribute('aria-pressed', 'true');
  await page.setViewportSize({ width: 740, height: 800 });
  await button('Expand record').click();
  await expect(records).toBeHidden();
  await expect(button('Show list')).toBeFocused();
  await expect(button('Fail')).toHaveAttribute('aria-pressed', 'true');
  await snapshot('operator-narrow');
  await page.keyboard.press('Escape');
  await expect(records).toBeVisible();
  await expect(button('Expand record')).toBeFocused();
  await button('Next check').click();
  await field('Inspection complete *').check();
  await button('Review answers').click();
  await page.evaluate(() => window.show('member', false));
  await expect(button('Save draft')).toBeHidden();
  await page.evaluate(() => window.show('member'));
  await expect(field('Width *')).toHaveValue('2.900');
  await expect(button('Fail')).toHaveAttribute('aria-pressed', 'true');
  await button('Save draft').click();
  await visible('Response saved. Version 1 is retained.');
  await page.reload();
  await page.evaluate(() => window.show('member'));
  await button('Continue draft').click();
  await expect(field('Width *')).toHaveValue('2.900');
  await expect(field('Inspection complete *')).not.toBeChecked();
  await expect(button('Fail')).toHaveAttribute('aria-pressed', 'true');
  await field('Inspection complete *').check();
  await confirm.check();
  await button('Complete and sign').click();
  await expect(field('Notes *')).toBeFocused();
  await field('Notes *').fill('Hold for supervisor. Check the gauge and surface.');
  await expect(confirm).not.toBeChecked();
  await confirm.check();
  await button('Complete and sign').click();
  await visible('Response saved. Version 2 is retained.');
  await expect(button('Correct evidence')).toHaveCount(0);
  await page.evaluate(() => window.show('supervisor'));
  await page.setViewportSize({ width: 1260, height: 835 });
  await button('Exceptions').click();
  await button('Correct evidence').click();
  await fill('Width *', '3.500');
  await button('Pass').click();
  await fill('Notes', 'Confirmed after rereading the gauge.');
  await fill('Reason for correction *', 'Rechecked on the master gauge.');
  await field('Inspection complete *').check();
  await confirm.check();
  const [history, answers] = await exportBook(evidence, books);
  assert.equal(history.rows.length, 2);
  assert.ok(answers.rows.some((row) => row.includes('2.900')));
  assert.ok(!answers.rows.some((row) => row.includes('3.500')));
  await button('Sign correction').click();
  await visible('Response saved. Version 3 is retained.');
  await button('Compare earlier response').click();
  await expect(dialog.getByRole('table')).toContainText('2.900');
  await expect(dialog.getByRole('table')).toContainText('3.500');
  await snapshot('compare-correction');
  await page.keyboard.press('Escape');
  await button('Earlier response').click();
  await printPage(ui, 'Print filled form', 'evidence');
  const [versions, saved] = await exportBook(evidence, books);
  assert.equal(versions.rows.length, 3);
  assert.ok(versions.rows[2].includes('Signed correction'));
  assert.equal(saved.rows.length, 12);
  assert.ok(saved.rows.some((row) => row.includes('3.500')));
  await button('Latest revision').click();
  await button('New revision').click();
  await fill('Reason for approval *', 'Use the master gauge');
  await fill('Instructions', 'Use the master gauge on both sides.');
  await fill('Minimum', '3.100');
  await approve();
  await button('Issued forms').click();
  await button('Review rev B for this work').click();
  await dialog.getByRole('button', { name: 'Confirm issue' }).click();
  await visible('Form issued to this operation.');
  await expect(field('Width *')).toHaveValue('');
  await button('Filters').click();
  await page.getByRole('combobox', { name: 'Response stage' }).selectOption('correct');
  await button('Apply filters').click();
  await visible('3.500 mm');
  const [issues] = await exportBook(records, books);
  assert.equal(issues.rows.length, 1);
  assert.ok(issues.rows[0].includes('Needs review') && issues.rows[0].includes('WO-15'));
  await button('Compare revisions').click();
  await expect(dialog.getByRole('table')).toContainText('3.100');
  await page.evaluate(() => window.show('off'));
  await visible('This system is unavailable for the signed-in employee.');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByText('3.500 mm')).toHaveCount(0);
  await page.goto(url + '?forms&job');
  await page.evaluate(() => window.show('member'));
  await expect(button('Choose a template')).toHaveCount(0);
  await page.getByRole('button', { name: /FI-24 · Rev A.*Needs review/ }).click();
  await visible('3.500 mm');
  await expect(button('Correct evidence')).toHaveCount(0);
  console.log(
    'Verified template trial, issue, operator draft, signoff, saved history, correction and blank reissue.',
  );
}
