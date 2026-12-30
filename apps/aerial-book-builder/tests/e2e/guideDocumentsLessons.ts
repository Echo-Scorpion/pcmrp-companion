import { expect, type Locator, type Page } from '@playwright/test';
import type { documentsCaptions } from '../../src/service/guides/documentsLessons';
import {
  documentLessonFile,
  installDocumentLessonFixture,
  plateChecks,
} from './guideDocumentsFixture';
import { button, home, nav, type GuideStories } from './guideMovie';

const workspace = (page: Page) => page.locator('.cd-workspace');
const selection = (page: Page) =>
  workspace(page).getByRole('region', { name: 'Selection', exact: true });
const field = (page: Page, name: string) =>
  selection(page).getByRole('textbox', { name, exact: true });
const input = (area: Locator, name: string) => area.getByRole('textbox', { name, exact: true });

async function measurement(group: Locator, check: (typeof plateChecks)[number]) {
  await input(group, 'Field label *').fill(check.label);
  await group.getByRole('combobox', { name: 'Field type' }).selectOption('measurement');
  await input(group, 'Unit *').fill('mm');
  await input(group, 'Minimum').fill(check.minimum);
  await input(group, 'Maximum').fill(check.maximum);
  await expect(group.getByRole('checkbox', { name: 'Required', exact: true })).toBeChecked();
}

export const documentsStories: GuideStories<typeof documentsCaptions> = {
  async 'overview-documents'(film, page) {
    await installDocumentLessonFixture(page);
    await home(page);
    await film.click(nav(page, 'Documents'));
    const detail = selection(page);
    await film.show(detail.getByRole('heading', { name: 'Bracket orientation', exact: true }));
    await film.click(button(detail, 'Preview original'));
    const drawing = detail.getByRole('img', { name: 'DW-15 · Rev B, page 1', exact: true });
    await expect(drawing).toHaveAttribute('data-rendered-page', '1', { timeout: 20000 });
    await film.show(drawing);
    await film.click(button(detail, 'Revision history'));
    await film.click(workspace(page).getByRole('button', { name: /DW-15 · Rev A/ }));
    await film.show(detail.getByText(/Rev B supersedes DW-15/));
    await film.click(button(workspace(page), 'Pinned to work'));
    await expect(detail.getByText(/This work keeps the pinned revision/)).toBeVisible();
    await film.show(detail.getByText('WO-15', { exact: true }));
  },

  async 'upload-document'(film, page) {
    await installDocumentLessonFixture(page);
    await home(page);
    await film.click(nav(page, 'Documents'));
    const desk = workspace(page);
    await film.click(button(desk, 'New document'));
    const editor = desk.getByRole('form', { name: 'Document approval' });
    await film.fill(input(editor, 'Document number *'), 'DW-26');
    await film.fill(input(editor, 'Revision label *'), 'A');
    await film.fill(input(editor, 'Title *'), 'Four-hole mounting plate');
    await expect(editor.getByRole('combobox', { name: 'Document type' })).toHaveValue('drawing');
    await expect(editor.getByRole('combobox', { name: 'Source', exact: true })).toHaveValue(
      'Engineering',
    );
    const file = editor.locator('input[type=file]');
    await file.setInputFiles(documentLessonFile());
    await expect(editor.getByText(/bytes · SHA-256/)).toBeVisible();
    await film.show(file);
    await film.fill(
      input(editor, 'Reason for approval *'),
      'Identify the plate by its four mounting holes.',
    );
    await film.click(button(editor, 'Review revision'));
    const preview = editor.getByRole('img', {
      name: 'Four-hole mounting plate, page 1',
      exact: true,
    });
    await expect(preview).toHaveAttribute('data-rendered-page', '1', { timeout: 20000 });
    await film.show(preview);
    await film.click(editor.getByRole('checkbox', { name: /I have reviewed revision A/ }));
    await film.click(button(editor, 'Approve revision'));
    const detail = selection(page);
    await expect(detail.getByText('Drawing · DW-26 · Rev A', { exact: true })).toBeVisible();
    await expect(
      detail.getByRole('heading', { name: 'Four-hole mounting plate', exact: true }),
    ).toBeVisible();
    await film.show(detail.getByText('Approved', { exact: true }));
  },

  async 'use-documents'(film, page) {
    await installDocumentLessonFixture(page);
    await home(page);
    await film.click(nav(page, 'Documents'));
    const desk = workspace(page);
    const detail = selection(page);
    await film.fill(desk.getByRole('searchbox', { name: 'Search records' }), 'FAB-001');
    await film.click(button(desk, 'Search'));
    await film.show(detail.getByText('Drawing · DW-15 · Rev B', { exact: true }));
    await film.click(button(detail, 'Pin revision'));
    await film.fill(field(page, 'Job'), 'WO-16');
    await film.fill(field(page, 'Serial'), '24');
    await film.fill(field(page, 'Operation'), '20 WELD');
    await film.click(button(detail, 'Confirm pin'));
    await film.show(desk.getByText('Revision pinned to this work.', { exact: true }));
    await film.show(detail.getByText('WO-16', { exact: true }));
  },

  async 'overview-forms'(film, page) {
    await installDocumentLessonFixture(page);
    await home(page);
    await film.click(nav(page, 'Dynamic Forms'));
    const detail = selection(page);
    await film.show(detail.getByText('WO-15', { exact: true }));
    await film.click(button(workspace(page), 'Templates'));
    await film.show(detail.getByRole('heading', { name: '2 response fields', exact: true }));
    await film.click(button(detail, 'Issue form'));
    await film.fill(field(page, 'Job *'), 'WO-16');
    await film.fill(field(page, 'Serial *'), '24');
    await film.fill(field(page, 'Operation *'), '20 WELD');
    await film.click(button(detail, 'Confirm issue'));
    await expect(workspace(page).getByText('Form issued to this operation.')).toBeVisible();
    await expect(field(page, 'Width *')).toHaveValue('');
    await film.show(detail.getByText('WO-16', { exact: true }));
  },

  async 'design-form'(film, page) {
    await installDocumentLessonFixture(page);
    await home(page);
    await film.click(nav(page, 'Dynamic Forms'));
    const desk = workspace(page);
    await film.click(button(desk, 'Design form'));
    const editor = desk.getByRole('form', { name: 'Form designer' });
    await input(editor, 'Form number *').fill('FI-26');
    await input(editor, 'Revision label *').fill('A');
    await film.fill(input(editor, 'Title *'), 'Mounting plate inspection');
    const width = editor.getByRole('group', { name: 'Field 1', exact: true });
    await measurement(width, plateChecks[0]);
    await film.show(width);
    await film.click(button(editor, 'Add field'));
    const thickness = editor.getByRole('group', { name: 'Field 2', exact: true });
    await measurement(thickness, plateChecks[1]);
    await film.show(thickness);
    await input(editor, 'Reason for approval *').fill(
      'Check both plate dimensions before assembly.',
    );
    await film.click(button(editor, 'Review revision'));
    for (const check of plateChecks) {
      const row = editor.getByRole('listitem').filter({ hasText: check.label });
      await expect(row).toContainText(
        'Measurement · mm · ' + check.minimum + ' to ' + check.maximum + ' · Required',
      );
    }
    await film.click(editor.getByRole('checkbox', { name: /I have reviewed revision A/ }));
    await film.click(button(editor, 'Approve revision'));
    const detail = selection(page);
    await expect(detail.getByText('Form · FI-26 · Rev A', { exact: true })).toBeVisible();
    await film.click(button(detail, 'Issue form'));
    await field(page, 'Job *').fill('WO-26');
    await field(page, 'Serial *').fill('31');
    await field(page, 'Operation *').fill('1 · Finish');
    await film.click(button(detail, 'Confirm issue'));
    await expect(desk.getByText('Form issued to this operation.', { exact: true })).toBeVisible();
    for (const value of ['WO-26', '31', '1 · Finish'])
      await expect(detail.getByText(value, { exact: true })).toBeVisible();
    for (const check of plateChecks) await expect(field(page, check.label + ' *')).toHaveValue('');
    await film.show(detail.getByRole('form', { name: 'Record responses', exact: true }));
  },

  async 'use-forms'(film, page) {
    await installDocumentLessonFixture(page);
    await home(page);
    await film.click(nav(page, 'Dynamic Forms'));
    const detail = selection(page);
    await film.show(detail.getByText('WO-15', { exact: true }));
    await film.fill(field(page, 'Width *'), '3.250');
    await film.click(button(detail, 'Save draft'));
    await film.show(
      workspace(page).getByText('Response saved. Version 1 is retained.', { exact: true }),
    );
    await expect(field(page, 'Width *')).toHaveValue('3.250');
    await film.click(detail.getByRole('checkbox', { name: 'Inspection complete *', exact: true }));
    await film.click(detail.getByRole('checkbox', { name: /I confirm these responses/ }));
    await film.click(button(detail, 'Complete and sign'));
    await film.show(detail.getByText('3.250 mm', { exact: true }));
    await film.show(button(detail, 'Print filled form'));
    await film.click(button(detail, 'Earlier response'));
    await film.show(detail.getByRole('heading', { name: 'Draft · Response 1 of 2', exact: true }));
  },
};
