import { expect, test, type Page } from '@playwright/test';
import { button, home, nav } from './guideMovie';
import { pilotFor } from './pilotFixture';
import {
  documentLessonFile,
  installDocumentLessonFixture,
  documentLessonService,
} from './guideDocumentsFixture';

async function deskFixture(page: Page, race?: { uploads: number; attempted: boolean }) {
  await pilotFor(page, ['documents', 'forms']);
  const lesson = documentLessonService();
  await installDocumentLessonFixture(page, (path, raw, command) => {
    if (race && path === '/documents/upload') race.uploads++;
    if (race && path === '/documents/approve' && !race.attempted) {
      race.attempted = true;
      return {
        status: 409,
        headers: { 'content-type': 'application/json' },
        bodyBase64: Buffer.from(JSON.stringify({ error: 'stale_publication' })).toString('base64'),
      };
    }
    const response = lesson(path, raw, command);
    if (!path.endsWith('/list')) return response;
    const result = JSON.parse(Buffer.from(response.bodyBase64, 'base64').toString('utf8'));
    result.summary = {
      total: result.items.length,
      counts: { all: result.items.length, current: result.items.length },
      tags: [],
      more_tags: false,
      folders: ['Weld › Fixtures', 'Shop › Mill', 'Shop › Tools'],
      more_folders: false,
      snapshot: '1',
      folder_browse: true,
      allow_blank_reason: path.startsWith('/documents/'),
      ...(path.startsWith('/documents/')
        ? { next_code: race?.attempted ? 'DOC-000030' : 'DOC-000029' }
        : {}),
    };
    return { ...response, bodyBase64: Buffer.from(JSON.stringify(result)).toString('base64') };
  });
  await home(page);
  await nav(page, 'Documents').click();
  return page.locator('.cd-workspace:visible');
}

test('Document filing · Back stays in Dynamic Forms and asks before losing edits @unattended', async ({
  page,
}) => {
  const desk = await deskFixture(page);
  await nav(page, 'Dynamic Forms').click();
  await button(desk, 'Design form').click();
  const form = desk.getByRole('form', { name: 'Form designer' });
  await expect(form).toBeVisible();
  await nav(page, 'Back').click();
  await expect(button(desk, 'Design form')).toBeVisible();
  await button(desk, 'Design form').click();
  await form.getByLabel('Title *', { exact: true }).fill('Shift checks');
  await button(form, 'Browse folders').click();
  const picker = form.getByRole('group', { name: 'Choose folder' });
  await picker.getByRole('searchbox').fill('fixture');
  await button(picker, 'Weld › Fixtures').click();
  page.once('dialog', (dialog) => dialog.dismiss());
  await nav(page, 'Back').click();
  await expect(form.getByLabel('Title *', { exact: true })).toHaveValue('Shift checks');
  await expect(form.getByLabel('Folder', { exact: true })).toHaveValue('Weld › Fixtures');
  page.once('dialog', (dialog) => dialog.accept());
  await nav(page, 'Back').click();
  await button(desk, 'Templates').click();
  await nav(page, 'Back').click();
  await expect(button(desk, 'Templates')).toBeVisible();
  await nav(page, 'Back').click();
  await expect(button(desk, 'New document')).toBeVisible();
});

test('Document filing · suggest a number, add a folder, then review without a reason @unattended', async ({
  page,
}) => {
  const desk = await deskFixture(page);
  await button(desk, 'New document').click();
  const form = desk.getByRole('form', { name: 'Document approval' });
  const number = form.getByLabel('Document number *', { exact: true });
  await expect(number).toHaveValue('DOC-000029');
  await number.fill('DW-26');
  await form.getByLabel('Title *', { exact: true }).fill('Four-hole mounting plate');
  await button(form, 'Browse folders').click();
  const picker = form.getByRole('group', { name: 'Choose folder' });
  await page.setViewportSize({ width: 1360, height: 910 });
  await button(picker, 'Open Shop').click();
  await picker.getByLabel('New folder name').fill('Coating');
  await page.screenshot({ path: test.info().outputPath('document-folders.png') });
  await button(picker, 'Create folder').click();
  await expect(form.getByLabel('Folder', { exact: true })).toHaveValue('Shop › Coating');
  await expect(form.getByLabel('Reason for approval (optional)')).toHaveValue('');
  await form.locator('input[type=file]').setInputFiles(documentLessonFile());
  await expect(form.getByText(/bytes · SHA-256/)).toBeVisible();
  await button(form, 'Review revision').click();
  await expect(button(form, 'Back to editing')).toBeVisible();
  await nav(page, 'Back').click();
  await expect(number).toHaveValue('DW-26');
  await expect(form.getByLabel('Folder', { exact: true })).toHaveValue('Shop › Coating');
  await button(form, 'Review revision').click();
  await form.getByRole('checkbox', { name: /I have reviewed revision A/ }).check();
  await button(form, 'Approve revision').click();
  await expect(desk.getByText('Revision approved. New work can use this revision.')).toBeVisible();
});

test(
  'Document filing · administrators can add and rename types without changing file rules @unattended',
  { annotation: { type: 'signed-in-administrator' } },
  async ({ page }) => {
    await page.setViewportSize({ width: 1480, height: 1050 });
    await page.addInitScript(() => {
      window.__tagSettings = { revision: '0', choices: [], allow_new: true };
      window.__documentTypes = {
        revision: '0',
        choices: [
          { id: 'drawing', kind: 'drawing', name: 'Drawing' },
          { id: 'sop', kind: 'sop', name: 'SOP' },
          { id: 'checklist', kind: 'checklist', name: 'Checklist' },
        ],
      };
    });
    const desk = await deskFixture(page);
    await button(page, 'Settings').first().click();
    await button(
      page.getByRole('navigation', { name: 'Settings sections' }),
      'Document types',
    ).click();
    const panel = page.getByRole('region', { name: 'Document types' });
    await panel.getByLabel('Type name 1').fill('Engineering print');
    await panel.getByLabel('New type name').fill('CHECKLIST');
    await expect(button(panel, 'Add type')).toBeDisabled();
    await panel.getByLabel('New type name').fill('Quality record');
    await button(panel, 'Add type').click();
    await button(panel, 'Save document types').click();
    await expect(panel.getByText('Document types saved.')).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('document-types.png') });
    await nav(page, 'Documents').click();
    await button(desk, 'New document').click();
    const field = desk.getByRole('combobox', { name: 'Document type', exact: true });
    await expect(field.locator('option:checked')).toHaveText('Engineering print');
    await field.selectOption({ label: 'Quality record' });
    await expect(field.locator('option:checked')).toHaveText('Quality record');
    expect(await page.evaluate(() => window.__documentTypes?.choices.at(-1)?.kind)).toBe('drawing');
  },
);

test('Document filing · a taken suggestion keeps the file for review under a fresh number @unattended', async ({
  page,
}) => {
  const race = { uploads: 0, attempted: false };
  const desk = await deskFixture(page, race);
  await button(desk, 'New document').click();
  const form = desk.getByRole('form', { name: 'Document approval' });
  const number = form.getByLabel('Document number *', { exact: true });
  await expect(number).toHaveValue('DOC-000029');
  await form.getByLabel('Title *', { exact: true }).fill('Shop fixture');
  await form.locator('input[type=file]').setInputFiles(documentLessonFile());
  await expect(form.getByText(/bytes · SHA-256/)).toBeVisible();
  await button(form, 'Review revision').click();
  const reviewed = form.getByRole('checkbox', { name: /I have reviewed revision A/ });
  await reviewed.check();
  await button(form, 'Approve revision').click();
  await expect(form.getByRole('alert')).toContainText('already in use');
  await button(form, 'Use next number').click();
  await expect(number).toHaveValue('DOC-000030');
  await expect(form.getByLabel('Title *', { exact: true })).toHaveValue('Shop fixture');
  await button(form, 'Review revision').click();
  await expect(reviewed).not.toBeChecked();
  await expect(form.getByText(/DOC-000030 · Rev A/)).toBeVisible();
  expect(race.uploads).toBe(1);
});

test('Document filing · late numbering never inserts characters under the caret @unattended', async ({
  page,
}) => {
  const desk = await deskFixture(page);
  await expect(button(desk, 'Preview original')).toBeVisible();
  await page.evaluate(() => {
    const service = window as unknown as {
      __documentLesson: (path: string, raw: string, id?: string) => Promise<unknown>;
    };
    const original = service.__documentLesson;
    const ready = new Promise<void>((resolve) =>
      window.addEventListener('number-ready', () => resolve(), { once: true }),
    );
    service.__documentLesson = async (...args) => {
      if (args[0] === '/documents/list') await ready;
      return original(...args);
    };
  });
  await button(desk, 'New document').click();
  const form = desk.getByRole('form', { name: 'Document approval' });
  const number = form.getByLabel('Document number *', { exact: true });
  await number.focus();
  await expect(number).toHaveValue('');
  await page.evaluate(() => window.dispatchEvent(new Event('number-ready')));
  await expect(button(form, 'Use next number')).toBeVisible();
  await number.pressSequentially('DW-24');
  await expect(number).toHaveValue('DW-24');
  await button(form, 'Use next number').click();
  await expect(number).toHaveValue('DOC-000029');
});
