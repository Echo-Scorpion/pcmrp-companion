import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import type {
  ControlledDocumentApproval,
  ControlledUpload,
} from '../../src/service/generated/types.gen';
import {
  documentLessonFile,
  documentLessonService,
  installDocumentLessonFixture,
} from './guideDocumentsFixture';
import { button, home, nav } from './guideMovie';
import { pilotFor } from './pilotFixture';

const folder = 'Engineering / Fixtures / Press 2';
const file = documentLessonFile();
const image = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=',
  'base64',
);
const sha256 = createHash('sha256').update(file.buffer).digest('hex');
const metadata = { media_type: file.mimeType, byte_length: file.buffer.length, sha256 };

async function fixture(page: Page) {
  await pilotFor(page);
  const desk = documentLessonService();
  const writes: string[] = [];
  let upload: ControlledUpload | undefined;
  let approval: ControlledDocumentApproval | undefined;
  await installDocumentLessonFixture(page, (path, raw, commandId) => {
    if (commandId) writes.push(path);
    if (path === '/documents/upload') upload = JSON.parse(raw);
    if (path === '/documents/approve') approval = JSON.parse(raw);
    if (!approval) return desk(path, raw, commandId);
    const {
      expected_context: context,
      code,
      label,
      title,
      kind,
      reason,
      scope,
      source,
      reference,
    } = approval;
    const revision = '1';
    const publication = {
      code,
      title,
      kind,
      scope,
      label,
      revision,
      latest_label: label,
      latest_revision: revision,
      status: 'current',
      reason,
      approved: { name: 'Taylor', at: '2026-12-25T08:00:00Z', sid: context.actor_sid },
    };
    const reply = (data: object) => ({
      status: 200,
      headers: { 'content-type': 'application/json' },
      bodyBase64: Buffer.from(
        JSON.stringify({ contract: 'companion-v1', context, ...data }),
      ).toString('base64'),
    });
    if (path === '/documents/approve') return reply({ code, revision });
    if (path === '/documents/list')
      return reply({ items: [{ publication, link: null }], next_offset: null });
    if (path === '/documents/detail')
      return reply({
        publication,
        link: null,
        entry: null,
        definition: { file: metadata, fields: [], instructions: '', source, reference, pages: 1 },
      });
    if (path === '/documents/content')
      return reply({ code, revision, file: metadata, data_base64: file.buffer.toString('base64') });
    throw new Error('Unexpected synthetic document command');
  });

  // Replace every linked-folder command, including unexpected open or link calls.
  // Neither a native file chooser nor any file on disk is used.
  const state = { touched: false, reads: 0, opens: 0 };
  const root = {
    id: '882a60dd-f3e2-4b84-b453-2c0b21326595',
    name: 'Engineering',
    parent: 'Training',
  };
  const selected = {
    name: file.name,
    bytes: file.buffer.length,
    version: '650-1',
    folder: false,
    modified: 1797085200000,
    onlineOnly: false,
  };
  const picture = {
    ...selected,
    name: 'CHK-31.png',
    bytes: image.length,
    version: '52-68',
    onlineOnly: true,
  };
  await page.exposeFunction(
    '__copyFixture',
    (request: { action: string; id: string; folders: string[]; item: typeof selected }) => {
      const { action, id, folders, item } = request;
      if (action === 'list') return { links: [root], practice: false };
      if (action === 'open') state.opens++;
      if (id !== root.id) throw new Error('Wrong linked folder');
      if (action === 'browse') return { items: [picture], limited: false, skipped: 0 };
      if (
        action === 'preview' &&
        !folders.length &&
        item.name === picture.name &&
        item.version === picture.version
      ) {
        state.reads++;
        return { kind: 'png', data: image.toString('base64') };
      }
      if (action === 'search')
        return {
          items: [
            { ...selected, folders: ['Fixtures'] },
            { ...selected, folders: ['Fixtures', 'Press 2'] },
          ],
          limited: false,
          scannedFolders: 3,
          skipped: 0,
        };
      if (
        action !== 'preview' ||
        folders.join('/') !== 'Fixtures/Press 2' ||
        item.name !== file.name ||
        item.version !== selected.version
      )
        throw new Error('Wrong original');
      state.reads++;
      if (state.touched) return { changed: true };
      return { kind: 'pdf', data: file.buffer.toString('base64') };
    },
  );
  await page.addInitScript(() => {
    if (window !== window.top) return;
    window.addEventListener(
      'DOMContentLoaded',
      () => {
        type Request = { method: string; params: { command: object } };
        const host = window as unknown as {
          __TAURI_INTERNALS__: { invoke: (cmd: string, req: Request) => Promise<unknown> };
          __copyFixture: (command: object) => Promise<{ changed?: boolean }>;
        };
        const ipc = host.__TAURI_INTERNALS__;
        const previous = ipc.invoke.bind(ipc);
        ipc.invoke = async (cmd, req) => {
          if (cmd !== 'sidecar_call' || req?.method !== 'service.document-library')
            return previous(cmd, req);
          const result = await host.__copyFixture(req.params.command);
          if (result.changed) throw 'library-changed';
          return result;
        };
      },
      { once: true },
    );
  });
  await home(page);
  await nav(page, 'Documents').click();
  const library = page.getByRole('region', { name: 'SharePoint libraries' });
  const editor = page.getByRole('form', { name: 'Document approval' });
  const dialog = page.getByRole('dialog', { name: 'Start a controlled copy?' });
  const start = button(library, 'Start controlled copy');
  const proceed = button(dialog, 'Continue to new document');
  async function choose() {
    await button(page, 'SharePoint').click();
    await button(library, 'Search subfolders').click();
    await button(library, file.name + ' in ' + folder).click();
    await expect(library.locator('canvas')).toHaveAttribute('data-rendered-page', '1');
  }
  async function confirm() {
    await dialog.getByRole('checkbox').check();
    await proceed.click();
  }
  async function review() {
    await editor.getByLabel('Reason for approval *').fill('Checked the mounting hole centres.');
    await button(editor, 'Review revision').click();
    await expect(button(editor, 'Approve revision')).toBeDisabled();
    await expect(editor.locator('canvas')).toHaveAttribute('data-rendered-page', '1');
    await editor.getByRole('checkbox', { name: /I have reviewed revision A/ }).check();
  }
  return {
    state,
    library,
    editor,
    dialog,
    start,
    proceed,
    choose,
    confirm,
    review,
    writes,
    upload: () => upload,
    approval: () => approval,
  };
}

export function controlledIntakeCases() {
  test('Controlled intake · wait for an explicit online-only image preview before making a draft @unattended', async ({
    page,
  }) => {
    const t = await fixture(page);
    await button(page, 'SharePoint').click();
    await button(t.library, 'CHK-31.png').click();
    await expect(button(t.library, 'Load preview')).toBeVisible();
    await expect(t.start).toHaveCount(0);
    expect(t.state.reads).toBe(0);
    await button(t.library, 'Load preview').click();
    await t.start.click();
    const digest = createHash('sha256').update(image).digest('hex');
    await t.dialog.getByText('Verify file details').click();
    await expect(t.dialog.locator('code')).toHaveText(digest);
    await t.confirm();
    await expect(t.editor).toContainText(digest);
    await expect(t.editor.getByLabel('Document type')).toHaveValue('checklist');
    await expect(t.editor.getByLabel('Source reference')).toHaveValue('CHK-31.png');
    expect(t.state).toMatchObject({ reads: 2, opens: 0 });
    expect(t.writes).toEqual([]);
  });

  test('Controlled intake · verify the selected subfolder file and keep review and approval separate @unattended', async ({
    page,
  }, info) => {
    const t = await fixture(page);
    await t.choose();
    await t.start.click();
    await expect(t.dialog).toContainText(folder);
    await expect(t.dialog).toContainText(file.name);
    const details = t.dialog.getByText('Verify file details', { exact: true });
    const digest = t.dialog.locator('code');
    await expect(details).toBeVisible();
    await expect(digest).toBeHidden();
    await expect(t.proceed).toBeDisabled();
    await t.dialog.screenshot({ path: info.outputPath('linked-copy-check.png') });
    await details.press('Enter');
    await expect(digest).toBeVisible();
    await expect(digest).toHaveText(sha256);
    await expect(t.dialog).toContainText('SHA-256');
    await t.dialog.screenshot({ path: info.outputPath('linked-copy-details.png') });
    await details.press('Space');
    await expect(digest).toBeHidden();
    await page.keyboard.press('Tab');
    await expect(t.dialog.getByRole('checkbox')).toBeFocused();
    await expect(t.proceed).toBeDisabled();
    await button(t.dialog, 'Cancel').click();
    await expect(t.start).toBeFocused();
    expect(t.writes).toEqual([]);
    expect(t.state.opens).toBe(0);
    expect(t.state.reads).toBe(1);
    await t.start.click();
    await t.confirm();
    await expect(t.editor.getByLabel('Document number *')).toHaveValue('DW-26');
    await expect(t.editor).toContainText(sha256);
    await expect(t.editor.locator('input[type=file]')).toHaveCount(0);
    const source = t.editor.getByRole('combobox', { name: 'Source', exact: true });
    await expect(source).toHaveValue('Other');
    await source.selectOption('SharePoint');
    await expect(t.editor.getByLabel('Source reference *')).toHaveValue('');
    await expect(t.editor.getByLabel('Source version *')).toHaveJSProperty('required', true);
    await source.selectOption('Other');
    await expect(t.editor.getByLabel('Source reference', { exact: true })).toHaveValue(file.name);
    expect(t.state.reads).toBe(2);
    expect(t.writes).toEqual([]);
    await t.review();
    expect(t.writes).toEqual(['/documents/upload']);
    expect(t.upload()?.data_base64).toBe(file.buffer.toString('base64'));
    await button(t.editor, 'Approve revision').click();
    await expect(
      page.getByText('Revision approved. New work can use this revision.'),
    ).toBeVisible();
    expect(t.approval()).toMatchObject({
      code: 'DW-26',
      source: 'Other',
      reference: file.name,
      confirmed: true,
      expected_revision: '0',
      sha256,
      upload_id: t.upload()?.upload_id,
    });
    expect(t.approval()?.source_version).toBeFalsy();
    expect(JSON.stringify(t.approval())).not.toContain('Press 2');
    expect(t.writes).toEqual(['/documents/upload', '/documents/approve']);
    expect(t.state).toMatchObject({ reads: 4, opens: 0 });
  });

  test('Controlled intake · stop when the original is touched after review @unattended', async ({
    page,
  }) => {
    const t = await fixture(page);
    await t.choose();
    await t.start.click();
    await t.confirm();
    await t.review();
    t.state.touched = true;
    await button(t.editor, 'Approve revision').click();
    await expect(t.editor.getByRole('alert')).toContainText(/changed/);
    await expect(button(t.editor, 'Approve revision')).toHaveCount(0);
    await expect(t.editor.getByLabel('Reason for approval *')).toHaveValue(
      'Checked the mounting hole centres.',
    );
    expect(t.writes).toEqual(['/documents/upload']);
    expect(t.state.opens).toBe(0);
  });

  test('Controlled intake · preserve an open draft and refuse a supervisor demotion at confirmation @unattended', async ({
    page,
  }) => {
    const t = await fixture(page);
    await button(page, 'New document').click();
    const title = t.editor.getByLabel('Title *');
    await title.fill('Keep the original draft');
    await t.choose();
    await expect(t.library).toContainText('Finish or cancel your work');
    await expect(t.start).toHaveCount(0);
    await button(page, 'Controlled documents').click();
    await expect(title).toHaveValue('Keep the original draft');
    page.once('dialog', (dialog) => void dialog.accept());
    await button(t.editor, 'Cancel').click();
    await t.choose();
    await t.start.click();
    await page.evaluate(() => {
      const rollout = window.__pilotSettings!;
      rollout.revision = '2';
      rollout.settings.find((setting) => setting.system === 'documents')!.supervisors = [];
    });
    await t.confirm();
    await expect(t.dialog).toHaveCount(0);
    await expect(t.editor).toHaveCount(0);
    await expect(button(page, 'SharePoint')).toHaveAttribute('aria-pressed', 'true');
    await t.choose();
    await expect(t.start).toHaveCount(0);
    expect(t.writes).toEqual([]);
  });
}
