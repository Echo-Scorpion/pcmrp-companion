import { expect, type Page } from '@playwright/test';
import type { vaultTasksCaptions } from '../../src/service/guides/vaultTasks';
import { drawingReviewExample, vaultDrawingExample } from './drawingReviewCases';
import { button, home, nav, type GuideStories } from './guideMovie';
import { practiceVault } from './vaultCases';

const vault = (page: Page) => page.getByRole('region', { name: 'Vault files' });

async function renderedSheet(page: Page, revision: 'B' | 'C') {
  const sheet = page.getByRole('img', { name: `FAB-001 ${revision}.pdf, page 1`, exact: true });
  await expect(sheet).toHaveAttribute('data-rendered-page', '1');
}

export const vaultTasksStories: GuideStories<typeof vaultTasksCaptions> = {
  async 'vault-task-publish-drawing'(film, page) {
    await drawingReviewExample(page, 'none');
    await nav(page, 'Drawings').click();
    const results = page.getByRole('region', { name: 'Drawing results' });
    const review = page.locator('.drawing-review-summary');
    const summary = review.locator('summary');
    await film.fill(page.getByRole('textbox', { name: 'Search drawing filenames' }), 'FAB-001');
    await expect(results.getByText('1–2 of 2', { exact: true })).toBeVisible();
    await film.click(results.getByRole('button', { name: /FAB-001 B\.pdf/ }));
    await renderedSheet(page, 'B');
    await film.fill(page.getByRole('textbox', { name: 'Check part' }), 'FAB-001');
    await film.click(button(page, 'Check revision'));
    await expect(summary).toContainText('No visible approval');
    await film.click(summary);
    await film.show(review.getByText(/Mounting bracket.*Serials 500-525/));
    const reason = review.getByRole('textbox', { name: 'Reason' });
    const consent = review.getByRole('checkbox', { name: /I checked the part/ });
    await film.click(button(review, 'Review selected PDF'));
    await film.fill(review.getByRole('textbox', { name: 'Drawing number' }), 'D-07');
    await film.fill(review.getByRole('textbox', { name: 'Drawing revision' }), 'B');
    await film.fill(reason, 'Verified the original for FAB-001 against approved BOM R1.1');
    await film.click(consent);
    await film.click(button(review, 'Approve drawing'));
    await expect(reason).toHaveCount(0);
    await expect(summary).toContainText('Approved original · Rev B');
    await film.click(summary);
    await film.show(review.getByText('Approved · unpublished · D-07 · Rev B', { exact: true }));

    const candidate = results.getByRole('button', { name: /FAB-001 C\.pdf.*Filename candidate/ });
    await film.click(candidate);
    await renderedSheet(page, 'C');
    await expect(summary).toContainText('Selected PDF is a candidate');
    await film.click(button(review, 'View approved PDF'));
    await renderedSheet(page, 'B');
    await expect(summary).toContainText('Approved original · Rev B');
    await film.show(review.getByText(/Several files match the part number/));

    await film.click(button(review, 'Review publication'));
    await film.fill(reason, 'Share D-07 revision B with the shop for serials 500–525');
    await film.click(consent);
    await film.click(button(review, 'Publish drawing'));
    await expect(reason).toHaveCount(0);
    await expect(summary).toContainText('Approved original · Rev B');
    await film.click(summary);
    await film.show(review.getByText('Published · D-07 · Rev B', { exact: true }));
    await expect(candidate).toBeVisible();
  },

  async 'vault-task-saved-copies'(film, page) {
    await drawingReviewExample(page);
    await nav(page, 'Vault').click();
    await film.click(button(vault(page), 'Published drawings'));
    await film.fill(page.getByRole('textbox', { name: 'Part number', exact: true }), 'FAB-001');
    await film.click(button(page, 'Find publication'));
    const pdf = page.getByRole('region', { name: 'Published PDF' });
    await expect(pdf.getByText('Published · D-07 · Rev B', { exact: true })).toBeVisible();
    await film.show(pdf.getByText(/Mounting bracket.*Serials 500-525/));
    await film.click(button(pdf, 'View published PDF'));
    await renderedSheet(page, 'B');
    await film.click(button(pdf, 'Keep offline'));
    await expect(button(pdf, 'Saved offline')).toBeVisible();
    expect(
      await page.evaluate(() =>
        window.__inventoryRequests.some(({ method }) => method === 'service.engineering.vault'),
      ),
    ).toBe(false);

    // Simulate a later publication in the same enrolled library. Only the reader's
    // explicit Keep action below may add a second original to this device.
    await page.evaluate(() => {
      window.__libraryScenario.generation = 'e'.repeat(64);
      window.__drawingPublication = 'superseded';
    });
    await film.click(button(page, 'Shared library'));
    await expect(page.getByRole('region', { name: 'Drawing results' })).toBeVisible();
    await film.click(button(page, 'Saved copies'));
    const copies = page.getByRole('region', { name: 'Saved drawing review' });
    const previous = copies.getByRole('article').filter({ hasText: 'New publication' });
    await film.show(copies.getByText(/Last successful check/));
    await film.show(previous.getByText('D-07 · Rev B', { exact: true }));
    await film.show(previous.getByText('D-07 · Rev C', { exact: true }));
    await film.click(button(previous, 'Keep revision C'));
    await expect(button(copies, 'Open saved original')).toHaveCount(2);
    await film.show(previous.getByText('Already saved on this device'));
    await expect(previous.getByText('D-07 · Rev B', { exact: true })).toBeVisible();
  },

  async 'vault-task-match-file'(film, page) {
    await vaultDrawingExample(page);
    await nav(page, 'Vault').click();
    const view = vault(page);
    await button(view, 'Use open Vault').click();
    await button(view, 'Controls').click();
    await film.click(button(view, 'CAB VALVE.idw'));
    const panel = view.getByRole('complementary', { name: 'File details' });
    const tab = (name: string) => panel.getByRole('tab', { name, exact: true });
    await expect(button(panel, 'Inspect version 7')).toBeVisible();
    await film.click(tab('Uses'));
    await expect(panel.getByText(/Attachment/)).toBeVisible();
    await film.show(panel.getByText(/Dependency · Revision B · Version 8/));
    await film.click(button(panel, 'CAB VALVE.ipt, Revision B, Version 8'));
    await expect(panel.getByText('Version 8', { exact: true })).toBeVisible();
    await film.click(tab('Properties'));

    const compare = panel.getByText('Compare with Companion', { exact: true });
    const part = panel.getByRole('textbox', { name: 'Companion part number' });
    const result = panel.getByRole('status').filter({ hasText: 'Companion · FAB-001' });
    await film.click(compare);
    await film.fill(part, 'FAB-001');
    await film.click(button(panel, 'Compare'));
    await expect(result).toContainText('Revision matches the Companion drawing');
    await expect(result).toContainText('Rev B · Released');
    await film.show(result);

    await film.click(tab('Versions'));
    await film.click(button(panel, 'Inspect version 9'));
    await expect(panel.getByText('Version 9', { exact: true })).toBeVisible();
    await film.click(compare);
    await film.fill(part, 'FAB-001');
    await film.click(button(panel, 'Compare'));
    await expect(result).toContainText('Different revision');
    await expect(result).toContainText('Rev C · Work in Progress');
    await expect(result).toContainText('D-07 · Rev B · Published');
    await film.show(result);
  },

  async 'vault-task-repeat-search'(film, page) {
    await practiceVault(page);
    await home(page);
    await nav(page, 'Vault').click();
    const view = vault(page);
    await button(view, 'Use open Vault').click();
    const input = view.getByRole('searchbox', { name: 'Search Vault', exact: true });
    const matches = button(view, 'CAB VALVE.ipt');
    const query = '*valve* & *cab*';
    await film.fill(input, query);
    await expect(matches).toHaveCount(2);
    await film.show(view.getByRole('table', { name: 'Vault folders and files' }));

    await page.evaluate(() => {
      window.__closedVault = true;
    });
    await film.click(button(view, 'Refresh Vault'));
    await expect(matches).toHaveCount(0);
    await film.show(view.getByRole('heading', { name: 'Vault is disconnected' }));
    await page.evaluate(() => {
      window.__closedVault = false;
    });
    await film.click(button(view, 'Sign in with Autodesk'));
    const offer = view.getByRole('group', { name: 'Interrupted search' });
    await expect(offer).toBeVisible();
    await expect(input).toHaveValue('');
    await expect(matches).toHaveCount(0);
    await film.show(view.getByText('Training · Practice · Alex Operator', { exact: true }));
    await film.click(button(offer, 'Repeat file search'));
    await expect(input).toHaveValue(query);
    await expect(matches).toHaveCount(2);
    await film.show(view.getByRole('row').filter({ hasText: '$/Controls' }));
    await film.click(button(view, 'Disconnect'));
    await expect(button(view, 'Use open Vault')).toBeVisible();
    await expect(offer).toHaveCount(0);
  },
};
