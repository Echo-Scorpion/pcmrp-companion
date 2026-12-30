import { expect, type Locator } from '@playwright/test';
import { documentLessonFile } from './guideDocumentsFixture';
import { button, home, nav, type GuideStory } from './guideMovie';
import { linkLessonFixture } from './linkedLibraryFixture';

const field = (area: Locator, name: string) => area.getByRole('textbox', { name, exact: true });
const pageOne = (area: Locator, title: string) =>
  area.getByRole('img', { name: title + ', page 1', exact: true });
const painted = (drawing: Locator) =>
  expect(drawing).toHaveAttribute('data-rendered-page', '1', { timeout: 20_000 });

export const filmDocumentCourse: GuideStory = async (film, page) => {
  await page.clock.setFixedTime(new Date('2026-12-21T15:00:00Z'));
  await linkLessonFixture(page, { practice: true });
  await home(page);
  const opened = () =>
    page.evaluate(() => (window as unknown as { libraryOpens: string[] }).libraryOpens);
  expect(await opened()).toEqual([]);

  const source = page.getByRole('group', { name: 'Document source' });
  const controlled = button(source, 'Controlled documents');
  const desk = page.locator('.cd-workspace');
  const library = button(desk, 'Library');
  const pins = button(desk, 'Pinned to work');
  const search = desk.getByRole('searchbox', { name: 'Search records' });
  const find = button(desk, 'Search');
  const selection = desk.getByRole('region', { name: 'Selection', exact: true });
  const facts = selection.locator('dl.cd-scope');
  const approved = selection.getByText('Approved', { exact: true });
  const plateLabel = selection.getByText('Drawing · DW-26 · Rev A', { exact: true });
  const title = 'Four-hole mounting plate';

  film.chapter('Find the drawing on the earlier job');
  await film.click(nav(page, 'Documents'));
  await expect(controlled).toHaveAttribute('aria-pressed', 'true');
  await film.show(controlled);
  await expect(library).toHaveAttribute('aria-pressed', 'true');
  await film.show(library);
  await film.fill(search, 'FAB-001');
  await film.click(find);
  await expect(
    selection.getByRole('heading', { name: 'Bracket orientation', exact: true }),
  ).toBeVisible();
  await film.show(selection.getByText('Drawing · DW-15 · Rev B', { exact: true }));
  await film.show(approved);
  await film.click(pins);
  await expect(facts.locator('dd')).toHaveText(['FAB-001', 'WO-15', '23', '20 WELD']);
  await film.show(facts);
  await expect(selection.getByText('Drawing · DW-15 · Rev A', { exact: true })).toBeVisible();
  await film.show(selection.getByText(/This work keeps the pinned revision/));

  film.chapter('See what changed between A and B');
  await film.click(button(selection, 'Compare revisions'));
  const dialog = page.getByRole('dialog', { name: 'Compare revisions · DW-15' });
  const compare = dialog.getByRole('combobox', { name: 'Compare rev A with' });
  await expect(compare).toHaveValue('2');
  await film.show(compare);
  await film.show(dialog.getByText('Pinned to this work', { exact: true }));
  await film.show(dialog.getByText('Latest revision', { exact: true }));
  const reason = dialog.getByRole('row').filter({ hasText: 'Reason for approval' });
  await expect(reason).toContainText('Identify the index notch on the left flange.');
  await film.show(reason);
  await expect(dialog.getByText('Different original files', { exact: true })).toBeVisible();
  await film.click(button(dialog, 'Compare originals'));
  const a = pageOne(dialog, 'DW-15 · Rev A');
  const b = pageOne(dialog, 'DW-15 · Rev B');
  await painted(a);
  await painted(b);
  await film.show(a);
  await film.show(b);
  await film.click(button(dialog, 'Close Compare revisions · DW-15'));

  film.chapter('Link the team folder on this computer');
  await film.click(button(source, 'SharePoint'));
  const shared = page.getByRole('region', { name: 'SharePoint libraries' });
  const folder = shared.getByRole('combobox', { name: 'Linked folder' });
  const query = shared.getByRole('searchbox', { name: 'Search this folder' });
  const preview = shared.locator('aside[aria-label="File preview"]');
  await film.show(
    shared.getByText(/Choose a SharePoint folder that already shows in File Explorer/),
  );
  await film.click(shared.getByText(/My folder isn't in File Explorer/));
  await film.show(
    shared.getByRole('listitem').filter({ hasText: 'allow Microsoft OneDrive to open' }),
  );
  await film.show(shared.getByText(/Links are yours on this computer/));
  await film.click(button(shared, 'Link a folder'));
  await expect(folder.locator('option:checked')).toHaveText(
    'Production engineering · Training company',
  );
  await film.show(folder);
  await film.fill(query, 'weld');
  await film.show(shared.getByRole('heading', { name: 'No matches in this folder' }));
  await film.click(button(shared, 'Clear filters'));
  await film.click(button(shared, 'Fixtures'));

  film.chapter('Find PL-001 without editing the workbook');
  await expect(shared.getByRole('navigation', { name: 'Folder path' })).toContainText('Fixtures');
  await film.fill(query, 'weld');
  await film.show(shared.getByText('2 of 4 items', { exact: true }));
  await film.fill(query, 'weld & Excel');
  await expect(button(shared, 'Weld jig instructions.docx')).toHaveCount(0);
  await film.click(button(shared, 'Weld checklist.xlsx'));
  const log = preview.getByRole('table', { name: 'Fixture log' });
  const first = log.getByRole('row').filter({ hasText: 'PL-001' });
  await expect(first.getByRole('cell')).toHaveText(['PL-001', 'Station 4', 'Dec 10']);
  await film.show(first);
  await film.show(log.getByRole('row').filter({ hasText: 'Station 5' }));
  const worksheet = preview.getByRole('combobox', { name: 'Worksheet' });
  await worksheet.selectOption({ label: 'Replacements' });
  await film.show(worksheet);
  const parts = preview
    .getByRole('table', { name: 'Replacements' })
    .getByRole('row')
    .filter({ hasText: '001510' });
  await expect(parts.getByRole('cell')).toHaveText(['001510', '3']);
  await film.show(parts);
  await film.show(preview.getByText(/Text and saved values only/));
  // Exercise only the practice warning. The linked-library fixture records
  // any attempt to send a file to a desktop application instead of launching it.
  await film.show(preview.getByText(/You're in practice\. This file is real\./));
  expect(await opened()).toEqual([]);
  await film.click(button(preview, 'Open in Excel'));
  const warning = page.getByRole('dialog', { name: 'Open the original file?' });
  await expect(warning.getByText('Weld checklist.xlsx', { exact: true })).toBeVisible();
  await film.show(warning.getByText(/OneDrive may share them with your team/));
  await film.click(button(warning, 'Cancel'));
  expect(await opened()).toEqual([]);
  await film.click(button(preview, 'Close preview'));

  film.chapter('Recover when a file changes');
  await film.fill(query, '');
  await film.click(button(shared, 'Dated tooling list.xlsx'));
  const changed = preview.getByRole('alert');
  await expect(changed).toContainText('Refresh the list and choose it again.');
  await expect(button(preview, 'Open in Excel')).toBeDisabled();
  await film.show(changed);
  await film.click(button(shared, 'Refresh'));
  await expect(preview).toHaveCount(0);
  await film.click(button(shared, 'Weld jig instructions.docx'));
  await film.show(
    preview.getByText('OneDrive can download the file to show a preview.', { exact: true }),
  );
  await film.click(button(preview, 'Load preview'));
  await film.show(preview.getByText('Align the top edge of the plate.', { exact: true }));
  await film.click(button(shared, 'Original.xlsm'));
  await expect(preview.getByRole('button', { name: /^Open in / })).toHaveCount(0);
  await film.show(preview.getByText(/Companion does not open macros/));
  await film.click(controlled);
  expect(await opened()).toEqual([]);

  film.chapter('Prepare the four-hole plate drawing');
  await film.click(library);
  await film.fill(search, 'DW-26');
  await film.click(find);
  await film.show(selection.getByRole('heading', { name: 'No matching records', exact: true }));
  await film.click(button(desk, 'New document'));
  const editor = desk.getByRole('form', { name: 'Document approval' });
  const origin = editor.getByRole('combobox', { name: 'Source', exact: true });
  await film.fill(field(editor, 'Document number *'), 'DW-26');
  const label = field(editor, 'Revision label *');
  await expect(label).toHaveValue('A');
  await film.show(label);
  await film.fill(field(editor, 'Title *'), title);
  await expect(editor.getByRole('combobox', { name: 'Document type' })).toHaveValue('drawing');
  await origin.selectOption('SharePoint');
  await film.show(origin);
  await expect(field(editor, 'Source reference *')).toHaveJSProperty('required', true);
  await expect(field(editor, 'Source version *')).toHaveJSProperty('required', true);
  await film.show(
    editor.locator('p').filter({ hasText: 'Enter the SharePoint item and the exact version' }),
  );
  await origin.selectOption('Engineering');
  await film.show(origin);
  const file = editor.locator('input[type=file]');
  await file.setInputFiles(documentLessonFile());
  await expect(editor.getByText(/bytes · SHA-256/)).toBeVisible();
  await film.show(file);
  await film.fill(field(editor, 'Instructions'), 'Match the four holes to the plate drawing.');
  await film.click(editor.getByText('Limit this document to specific work', { exact: true }));
  await film.fill(field(editor, 'Part number'), 'FAB-001');
  const approvalReason = 'Checked the four mounting holes against the Engineering original.';
  await film.fill(field(editor, 'Reason for approval *'), approvalReason);

  film.chapter('Review the file before making it available');
  await film.click(button(editor, 'Review revision'));
  await expect(editor.locator('.cd-scope dd')).toHaveText('FAB-001');
  await film.show(editor.getByRole('heading', { name: 'DW-26 · Rev A · ' + title, exact: true }));
  const review = pageOne(editor, title);
  await painted(review);
  await film.show(review);
  await film.show(editor.locator('p').filter({ hasText: approvalReason }));
  const approve = button(editor, 'Approve revision');
  await expect(approve).toBeDisabled();
  await film.show(button(editor, 'Back to editing'));
  await film.click(editor.getByRole('checkbox', { name: /I have reviewed revision A/ }));
  await film.click(approve);
  await expect(
    desk.getByText('Revision approved. New work can use this revision.', { exact: true }),
  ).toBeVisible();
  await expect(plateLabel).toBeVisible();
  await film.show(approved);

  film.chapter('Pin the sheet to WO-16 and verify it');
  await film.click(button(selection, 'Pin revision'));
  const pin = selection.getByRole('form', { name: 'Pin to work' });
  const part = field(pin, 'Part number');
  await expect(part).toHaveValue('FAB-001');
  await expect(part).not.toBeEditable();
  await film.show(part);
  await film.fill(field(pin, 'Job'), 'WO-16');
  await film.fill(field(pin, 'Serial'), '24');
  await film.fill(field(pin, 'Operation'), '20 WELD');
  const note = 'Check the four-hole plate for serial 24 at operation 20 WELD.';
  await film.fill(field(pin, 'Work instructions for this issue'), note);
  await film.click(button(pin, 'Confirm pin'));
  await film.show(desk.getByText('Revision pinned to this work.', { exact: true }));
  const work = ['FAB-001', 'WO-16', '24', '20 WELD'];
  await expect(facts.locator('dd')).toHaveText(work);
  await film.show(facts);
  await expect(pins).toHaveAttribute('aria-pressed', 'true');
  const workList = desk.getByRole('region', { name: 'Work records' });
  const oldPin = workList.getByRole('listitem').filter({ hasText: 'WO-15' });
  await expect(oldPin).toContainText('DW-15 · Rev A');
  await expect(oldPin).toContainText('Serial 23');
  await film.fill(search, 'WO-16');
  await film.click(find);
  await expect(workList.getByRole('listitem')).toHaveCount(1);
  await expect(workList.getByRole('listitem')).toContainText('WO-16');
  await expect(facts.locator('dd')).toHaveText(work);
  await expect(selection.getByText(note, { exact: true })).toBeVisible();
  await film.show(plateLabel);
  await film.click(button(selection, 'Preview original'));
  const pinned = pageOne(selection, 'DW-26 · Rev A');
  await painted(pinned);
  await film.show(pinned);
  expect(await opened()).toEqual([]);
};
