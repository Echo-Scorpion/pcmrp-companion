import { expect, type Page } from '@playwright/test';
import { handoverPractice, type PracticeRequest } from '../fixtures/courseLinkedLibrary';
import { installDocumentLessonFixture } from './guideDocumentsFixture';
import { button, home, nav, type GuideStory } from './guideMovie';

// The shell fixture supplies sign-in. All linked-folder operations, including
// link and unlink, terminate at this private in-memory practice library.
async function installHandover(page: Page) {
  const practice = handoverPractice();
  await installDocumentLessonFixture(page);
  await page.exposeFunction('__practiceHandover', (params: PracticeRequest) => {
    try {
      return { result: practice.run(params) };
    } catch (error) {
      return { error: error instanceof Error ? error.message : 'library-denied' };
    }
  });
  await page.addInitScript(() => {
    if (window !== window.top) return;
    window.addEventListener(
      'DOMContentLoaded',
      () => {
        type Request = { method: string; params: PracticeRequest };
        const shell = window as unknown as {
          __TAURI_INTERNALS__: { invoke: (command: string, request: Request) => Promise<unknown> };
          __practiceHandover: (
            params: PracticeRequest,
          ) => Promise<{ result?: unknown; error?: string }>;
        };
        const ipc = shell.__TAURI_INTERNALS__;
        const other = ipc.invoke.bind(ipc);
        ipc.invoke = async (command, request) => {
          if (command !== 'sidecar_call' || request?.method !== 'service.document-library')
            return other(command, request);
          const reply = await shell.__practiceHandover(request.params);
          if (reply.error) throw new Error(reply.error);
          return reply.result;
        };
      },
      { once: true },
    );
  });
  return practice;
}

export const filmLinkedLibraryCourse: GuideStory = async (film, page) => {
  const practice = await installHandover(page);
  await page.clock.setFixedTime(new Date('2026-12-21T20:00:00Z'));
  await home(page);
  const source = page.getByRole('group', { name: 'Document source' });
  const controlled = button(source, 'Controlled documents');
  const shared = button(source, 'SharePoint');
  const desk = page.locator('.cd-workspace');
  const selection = desk.getByRole('region', { name: 'Selection', exact: true });
  const library = page.getByRole('region', { name: 'SharePoint libraries' });
  const folder = library.getByRole('combobox', { name: 'Linked folder' });
  const path = library.getByRole('navigation', { name: 'Folder path' });
  const query = library.getByRole('searchbox', { name: 'Search this folder', exact: true });
  const type = library.getByRole('combobox', { name: 'File type', exact: true });
  const preview = library.locator('aside[aria-label="File preview"]');
  const close = button(preview, 'Close preview');
  const second = button(library, 'Second shift');
  const book = button(library, 'WO-15 kit list.xlsx');
  const excel = button(preview, 'Open in Excel');
  const worksheet = preview.getByRole('combobox', { name: 'Worksheet' });
  const jobs = preview.getByRole('table', { name: 'Jobs' });
  const order = jobs.getByRole('row').filter({ hasText: 'WO-15' });
  const locations = preview.getByRole('table', { name: 'Tote locations' });
  const tote = locations.getByRole('row').filter({ hasText: '0042' });
  const heading = library.getByRole('heading', { name: "Open your team's files here" });
  const pinned = button(desk, 'Pinned to work');
  const drawing = selection.getByText('Drawing · DW-15 · Rev A', { exact: true });

  film.chapter('Decide where to look for the kit');
  await film.click(nav(page, 'Documents'));
  await expect(controlled).toHaveAttribute('aria-pressed', 'true');
  await film.show(controlled);
  await film.show(button(desk, 'Library'));
  await film.fill(desk.getByRole('searchbox', { name: 'Search records' }), 'FAB-001');
  await film.click(button(desk, 'Search'));
  await film.show(selection.getByText('Drawing · DW-15 · Rev B', { exact: true }));
  await film.show(selection.getByText('Approved', { exact: true }));
  await film.click(shared);
  await film.show(heading);
  expect(practice.actions).toContain('list');

  film.chapter('Link the synced folder on this computer');
  await film.show(
    library.getByText(/Choose a SharePoint folder that already shows in File Explorer/),
  );
  await film.click(library.getByText(/My folder isn't in File Explorer/));
  await film.show(
    library.getByRole('listitem').filter({ hasText: "open your team's document library" }),
  );
  await film.show(
    library.getByRole('listitem').filter({ hasText: 'allow Microsoft OneDrive to open' }),
  );
  await film.show(library.getByRole('listitem').filter({ hasText: 'Once the folder appears' }));
  await film.show(library.getByText(/Links are yours on this computer/));
  await film.click(button(library, 'Link a folder'));
  await expect(folder.locator('option:checked')).toHaveText(
    'Assembly handovers · Practice company',
  );
  await film.show(folder);
  await film.show(path.getByText('Assembly handovers', { exact: true }));
  await expect(button(path, 'Up one folder')).toBeDisabled();
  await film.show(button(path, 'Up one folder'));

  film.chapter('Find the second shift workbook');
  await film.click(button(library, 'Read me.txt'));
  await film.show(preview.getByText(/For the 14:30 handover/));
  await film.click(close);
  await film.fill(query, 'WO-15');
  await film.show(library.getByRole('heading', { name: 'No matches in this folder' }));
  await film.click(button(library, 'Clear filters'));
  await film.click(second);
  await film.show(path.getByText('Second shift', { exact: true }));
  await film.show(library.getByText('6 of 6 items', { exact: true }));
  await film.fill(query, 'WO-15');
  await film.show(library.getByText('4 of 6 items', { exact: true }));
  await type.selectOption('office');
  await film.show(type);
  await film.show(library.getByText('2 of 6 items', { exact: true }));
  await film.fill(query, 'WO-15 & Excel');
  await expect(library.getByText('1 of 6 items', { exact: true })).toBeVisible();
  await film.click(book);

  film.chapter('Match the job to the right tote');
  await film.show(preview.getByRole('heading', { name: 'WO-15 kit list.xlsx', exact: true }));
  await expect(worksheet.locator('option:checked')).toHaveText('Jobs');
  await film.show(worksheet);
  await film.show(jobs.getByRole('row').filter({ hasText: 'Serial' }));
  await film.show(jobs.getByRole('row').filter({ hasText: 'WO-51' }));
  await expect(order.getByRole('cell')).toHaveText(['WO-15', 'FAB-001', '23', '0042']);
  await film.show(order);
  await film.show(order.getByRole('cell', { name: '0042' }));
  await worksheet.selectOption({ label: 'Tote locations' });
  await film.show(worksheet);
  await expect(tote.getByRole('cell')).toHaveText(['0042', '12', 'E2', '14:30']);
  await film.show(tote);
  await film.show(tote.getByRole('cell', { name: 'E2' }));
  await film.show(tote.getByRole('cell', { name: '14:30' }));
  await film.show(preview.getByText(/Text and saved values only/));

  film.chapter('Decide whether to open Excel');
  await film.show(preview.getByText(/You're in practice\. This file is real\./));
  await film.click(excel);
  const warning = page.getByRole('dialog', { name: 'Open the original file?' });
  await film.show(warning.getByText('WO-15 kit list.xlsx', { exact: true }));
  await film.show(warning.getByText(/OneDrive may share them with your team/));
  await film.show(button(warning, 'Open original'));
  await film.click(button(warning, 'Cancel'));
  expect(practice.actions).not.toContain('open');
  await film.show(tote);
  await film.click(close);

  film.chapter('Read the online shift update');
  await film.fill(query, 'WO-15');
  await type.selectOption('any');
  await film.show(type);
  await film.click(button(library, 'WO-15 counts.xlsm'));
  await film.show(preview.getByText(/does not open macros/));
  await expect(preview.getByRole('button', { name: /Open in/ })).toHaveCount(0);
  const reads = () => practice.actions.filter((action) => action === 'preview').length;
  const localReads = reads();
  await film.click(button(library, 'WO-15 shift brief.pptx'));
  await film.show(preview.getByRole('heading', { name: 'Online only' }));
  await film.show(preview.getByText(/OneDrive can download the file/));
  expect(reads()).toBe(localReads);
  await film.click(button(preview, 'Load preview'));
  await film.show(preview.getByRole('alert').filter({ hasText: 'Check that OneDrive is running' }));
  practice.reconnect();
  await film.click(button(preview, 'Try preview again'));
  const slide = preview.getByRole('combobox', { name: 'Slide' });
  await expect(slide.locator('option:checked')).toHaveText('Slide 1');
  await film.show(slide);
  await film.show(preview.getByText('WO-15 • FAB-001 • Serial 23', { exact: true }));
  await slide.selectOption({ label: 'Slide 2' });
  await film.show(slide);
  await film.show(preview.getByText('Rack E2 is reserved for incoming parts.', { exact: true }));
  await film.show(preview.getByText('Tote 0042 has moved.', { exact: true }));
  await film.show(preview.getByText(/Check the updated kit list/));
  await film.show(button(preview, 'Open in PowerPoint'));
  await film.click(close);

  film.chapter('Refresh after a teammate moves the tote');
  await page.clock.setFixedTime(new Date('2026-12-21T20:06:00Z'));
  practice.moveTote();
  await film.click(book);
  await film.show(
    preview.getByRole('alert').filter({ hasText: 'Refresh the list and choose it again' }),
  );
  await expect(excel).toBeDisabled();
  await film.show(excel);
  await film.click(button(library, 'Refresh'));
  await expect(preview).toHaveCount(0);
  await film.show(path.getByText('Second shift', { exact: true }));
  const sort = library.getByRole('combobox', { name: 'Sort files', exact: true });
  await sort.selectOption('recent');
  await film.show(sort);
  await film.show(book);
  await film.click(book);
  await film.show(order);
  await worksheet.selectOption({ label: 'Tote locations' });
  await film.show(worksheet);
  await expect(tote.getByRole('cell')).toHaveText(['0042', '12', 'W4', '14:30']);
  await film.show(tote.getByRole('cell', { name: 'W4' }));
  await film.show(tote);
  await film.click(close);

  film.chapter('Check the drawing pinned to the job');
  await film.click(controlled);
  await film.click(button(desk, 'Library'));
  await film.show(selection.getByText('Drawing · DW-15 · Rev B', { exact: true }));
  await film.click(pinned);
  const scope = selection.locator('dl.cd-scope');
  await expect(scope.locator('dd')).toHaveText(['FAB-001', 'WO-15', '23', '20 WELD']);
  await film.show(scope);
  await film.show(drawing);
  await film.show(selection.getByText(/This work keeps the pinned revision/));
  await film.click(shared);

  film.chapter('Remove only the shortcut');
  await expect(folder.locator('option:checked')).toHaveText(
    'Assembly handovers · Practice company',
  );
  await film.show(folder);
  await film.click(second);
  await film.show(path.getByText('Second shift', { exact: true }));
  await film.click(button(path, 'Up one folder'));
  await film.show(path.getByText('Assembly handovers', { exact: true }));
  const remove = button(library, 'Remove link');
  await film.click(remove);
  const question = page.getByRole('dialog', { name: 'Remove this link?' });
  await film.show(question.getByText('Assembly handovers', { exact: true }));
  await film.show(question.getByText(/The folder, its files and approved copies stay/));
  await film.click(button(question, 'Remove link'));
  await film.show(library.getByText('Link removed. Your files are unchanged.', { exact: true }));
  await film.show(heading);
  await expect(folder).toHaveCount(0);
  await film.click(controlled);
  await film.click(pinned);
  await film.show(drawing);
  expect(practice.actions.filter((action) => ['link', 'unlink', 'open'].includes(action))).toEqual([
    'link',
    'unlink',
  ]);
};
