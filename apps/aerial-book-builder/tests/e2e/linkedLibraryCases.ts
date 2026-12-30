import { expect, test } from '@playwright/test';
import { button, home, nav } from './guideMovie';
import { pilotFor } from './pilotFixture';
import { linkLessonFixture } from './linkedLibraryFixture';

test(
  'Navigate a large linked folder by keyboard and keep focus while narrowing results @unattended',
  { annotation: [{ type: 'purchasing-enabled' }] },
  async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await pilotFor(page);
    await linkLessonFixture(page, { extraFiles: 201 });
    await home(page);
    await nav(page, 'Documents').click();
    await button(page, 'SharePoint').click();
    const area = page.getByRole('region', { name: 'SharePoint libraries' });
    await button(area, 'Link a folder').click();
    const query = area.getByRole('searchbox');
    await query.fill('Record');
    await expect(area.getByText('1–100 of 201')).toBeVisible();
    await query.press('ArrowDown');
    await expect(button(area, 'Record 1.txt')).toBeFocused();
    await page.keyboard.press('PageDown');
    await expect(button(area, 'Record 101.txt')).toBeFocused();
    await page.keyboard.press('ArrowUp');
    await expect(button(area, 'Record 100.txt')).toBeFocused();
    await page.keyboard.press('End');
    const last = button(area, 'Record 201.txt');
    await expect(last).toBeFocused();
    await expect(area.getByText('201–201 of 201')).toBeVisible();
    await last.press('Enter');
    await expect(area.getByText('Check the weld fixtures.')).toBeVisible();
    await page.keyboard.press('Control+f');
    await query.pressSequentially('Record 12');
    await expect(query).toBeFocused();
    await expect(query).toHaveValue('Record 12');
    await expect(area.getByText('Check the weld fixtures.')).toHaveCount(0);
    await query.press('Enter');
    await expect(button(area, 'Record 12.txt')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(area.getByText('Check the weld fixtures.')).toBeVisible();
    const type = area.getByRole('combobox', { name: 'File type' });
    await type.focus();
    await type.selectOption('office');
    await expect(type).toBeFocused();
    await expect(area.getByText('No matches in this folder')).toBeVisible();
    await button(area, 'Clear filters').click();
    await expect(query).toBeFocused();
    await expect(area.getByText('1–100 of 203')).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(() => (window as unknown as { libraryOpens: string[] }).libraryOpens),
      )
      .toEqual([]);
  },
);

test(
  'Search linked subfolders on demand and open the right copy of a repeated filename @unattended',
  { annotation: [{ type: 'purchasing-enabled' }] },
  async ({ page }) => {
    await pilotFor(page);
    await linkLessonFixture(page, { practice: false });
    await home(page);
    await nav(page, 'Documents').click();
    await button(page, 'SharePoint').click();
    const area = page.getByRole('region', { name: 'SharePoint libraries' });
    await button(area, 'Link a folder').click();
    const query = area.getByRole('searchbox');
    await query.fill('weld & Excel');
    await expect(area.getByText('No matches in this folder')).toBeVisible();
    await button(area, 'Search subfolders').click();
    const weld = button(area, 'Weld checklist.xlsx in Production engineering / Fixtures');
    const press = button(
      area,
      'Weld checklist.xlsx in Production engineering / Fixtures / Press 2',
    );
    await expect(weld).toBeVisible();
    await expect(press).toBeVisible();
    await weld.click();
    await expect(area.getByText('PL-001')).toBeVisible();
    await press.click();
    await expect(area.getByText('PL-001')).toHaveCount(0);
    await expect(area.getByText('PL-208')).toBeVisible();
    await button(area, 'Open in Excel').click();
    await expect
      .poll(() =>
        page.evaluate(() => (window as unknown as { libraryPaths: string[] }).libraryPaths),
      )
      .toEqual(['Fixtures/Press 2/Weld checklist.xlsx']);
    await button(area, 'Close preview').click();
    await query.fill('Press 2 & Excel');
    await expect(weld).toHaveCount(0);
    await press.click();
    await button(area, 'Show folder').click();
    await expect(area.getByRole('navigation', { name: 'Folder path' })).toContainText('Press 2');
    await expect(
      area.getByRole('searchbox', { name: 'Search this folder', exact: true }),
    ).toHaveValue('');
    await expect(button(area, 'Press 2 notes.txt')).toBeVisible();
  },
);

test(
  'Cancel a subfolder scan and clear the results if Documents access changes @unattended',
  { annotation: [{ type: 'purchasing-enabled' }] },
  async ({ page }) => {
    await pilotFor(page);
    await linkLessonFixture(page);
    await home(page);
    await nav(page, 'Documents').click();
    await button(page, 'SharePoint').click();
    const area = page.getByRole('region', { name: 'SharePoint libraries' });
    await button(area, 'Link a folder').click();
    await page.evaluate(() => {
      (window as unknown as { pauseLibrary: boolean }).pauseLibrary = true;
    });
    await button(area, 'Search subfolders').click();
    await button(area, 'Cancel search').click();
    await page.evaluate(() => {
      const fixture = window as unknown as { pauseLibrary: boolean; resumeLibrary: () => void };
      fixture.pauseLibrary = false;
      fixture.resumeLibrary();
    });
    await expect(button(area, 'Handover notes.txt')).toBeVisible();
    await expect(area.getByText('Weld checklist.xlsx')).toHaveCount(0);
    await page.evaluate(() => {
      (window as unknown as { denyLibrary: boolean }).denyLibrary = true;
    });
    await button(area, 'Search subfolders').click();
    await expect(area.getByRole('alert')).toContainText('Access changed');
    await expect(area.getByText('Handover notes.txt')).toHaveCount(0);
  },
);

test(
  'Link a synced SharePoint folder and distinguish a preview from opening the original @unattended',
  { annotation: [{ type: 'purchasing-enabled' }] },
  async ({ page }, info) => {
    await pilotFor(page);
    await linkLessonFixture(page);
    await home(page);
    await nav(page, 'Documents').click();
    await button(page, 'SharePoint').click();
    const area = page.getByRole('region', { name: 'SharePoint libraries' });
    await button(area, 'Link a folder').click();
    await button(area, 'Fixtures').click();
    const query = area.getByRole('searchbox', { name: 'Search this folder' });
    await query.fill('weld & Excel');
    await expect(area.getByText('Weld jig instructions.docx')).toHaveCount(0);
    await button(area, 'Weld checklist.xlsx').click();
    await expect(area.getByRole('cell', { name: 'PL-001' })).toBeVisible();
    await area.getByRole('combobox', { name: 'Worksheet' }).selectOption('1');
    await expect(area.getByRole('cell', { name: '001510' })).toBeVisible();
    const opened = () =>
      page.evaluate(() => (window as unknown as { libraryOpens: string[] }).libraryOpens);
    expect(await opened()).toEqual([]);
    await button(area, 'Open in Excel').click();
    const confirm = page.getByRole('dialog', { name: 'Open the original file?' });
    await expect(confirm).toBeVisible();
    await button(confirm, 'Cancel').click();
    expect(await opened()).toEqual([]);
    await button(area, 'Open in Excel').click();
    await button(confirm, 'Open original').click();
    await expect.poll(opened).toEqual(['Weld checklist.xlsx']);
    await query.clear();
    await button(area, 'Dated tooling list.xlsx').click();
    await expect(area.getByRole('alert')).toContainText('changed');
    await button(area, 'Weld jig instructions.docx').click();
    await expect(area.getByText('OneDrive can download the file to show a preview.')).toBeVisible();
    await button(area, 'Load preview').click();
    await expect(area.getByText('Align the top edge of the plate.')).toBeVisible();
    await button(area, 'Weld checklist.xlsx').click();
    await expect(area.getByRole('cell', { name: 'PL-001' })).toBeVisible();
    for (const [width, height] of [
      [1440, 900],
      [1000, 700],
      [800, 600],
      [540, 520],
    ]) {
      await page.setViewportSize({ width, height });
      await expect(button(area, 'Open in Excel')).toBeVisible();
      await expect.poll(() => area.evaluate((n) => n.scrollWidth <= n.clientWidth + 1)).toBe(true);
      if (process.env.COMPANION_LIBRARY_VISUAL === '1')
        await page.screenshot({
          path: info.outputPath('library-' + width + '.png'),
          animations: 'disabled',
        });
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await button(area, 'Remove link').click();
    const remove = page.getByRole('dialog', { name: 'Remove this link?' });
    await button(remove, 'Remove link').click();
    await expect(area.getByText('Production engineering', { exact: true })).toHaveCount(0);
    await button(page, 'Controlled documents').click();
    await expect(page.getByRole('button', { name: 'New document' })).toBeVisible();
  },
);

test(
  'Link a synced SharePoint library without losing a draft or showing a revoked file @unattended',
  { annotation: [{ type: 'purchasing-enabled' }] },
  async ({ page }) => {
    await pilotFor(page);
    await linkLessonFixture(page, { practice: false });
    await home(page);
    await nav(page, 'Documents').click();
    await button(page, 'New document').click();
    const title = page
      .getByRole('form', { name: 'Document approval' })
      .getByRole('textbox', { name: 'Title *' });
    await title.fill('Fixture check before the first shift');
    await button(page, 'SharePoint').click();
    const area = page.getByRole('region', { name: 'SharePoint libraries' });
    await button(area, 'Link a folder').click();
    await button(area, 'Fixtures').click();
    const row = button(area, 'Weld checklist.xlsx');
    await row.press('Enter');
    await expect(area.getByText('PL-001')).toBeVisible();
    await button(area, 'Open in Excel').click();
    await expect
      .poll(() =>
        page.evaluate(() => (window as unknown as { libraryOpens: string[] }).libraryOpens),
      )
      .toEqual(['Weld checklist.xlsx']);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(area.getByText('PL-001')).toHaveCount(0);
    await expect(row).toBeFocused();
    await page.setViewportSize({ width: 610, height: 650 });
    await row.press('Enter');
    await expect(button(area, 'Close preview')).toBeFocused();
    await page.keyboard.press('Control+f');
    await expect(area.getByRole('searchbox')).toBeFocused();
    await page.setViewportSize({ width: 1280, height: 750 });
    await button(area, 'Original.xlsm').click();
    await expect(area.getByText(/does not open macros/)).toBeVisible();
    await expect(area.getByRole('button', { name: /Open in/ })).toHaveCount(0);
    await row.click();
    await expect(area.getByText('PL-001')).toBeVisible();
    await page.evaluate(() => {
      (window as unknown as { denyLibrary: boolean }).denyLibrary = true;
    });
    await button(area, 'Open in Excel').click();
    await expect(area.getByRole('alert')).toContainText('Access changed');
    await expect(area.getByText('PL-001')).toHaveCount(0);
    await expect(area.getByText('Weld checklist.xlsx')).toHaveCount(0);
    await button(page, 'Controlled documents').click();
    await expect(title).toHaveValue('Fixture check before the first shift');
  },
);
