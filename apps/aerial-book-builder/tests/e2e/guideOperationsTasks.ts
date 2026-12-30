import type { operationsCaptions } from '../../src/service/guides/operationsTutorials';
import { expect, type Page } from '@playwright/test';
import { button, home, nav, type GuideStories } from './guideMovie';
import { printQueue } from '../../src/service/reportPrintTestFixtures';
import { openRetainedBook } from './bookChecklistCases';

async function workSelection(page: Page) {
  await home(page);
  await nav(page, 'Work Orders').click();
  await button(page, 'Search assemblies').click();
  await page.getByRole('option', { name: /UTLN-TEST/ }).click();
  await page.getByRole('spinbutton', { name: 'Manual quantity', exact: true }).fill('3');
  await button(page, 'Add').click();
}

export const operationsStories: GuideStories<typeof operationsCaptions> = {
  async 'learn-help'(film, page) {
    await home(page);
    const help = page.getByRole('dialog', { name: 'Documentation & Tutorials' });
    await film.click(button(page, 'Help for Inventory Lookup'));
    await film.click(button(help, 'Handbook'));
    await film.fill(help.getByRole('searchbox'), 'narrow a long list');
    await film.click(help.getByRole('button', { name: /Narrow a long list to the right part/ }));
    await film.show(help.getByText(/Many parts contain/));
    await film.click(help.getByText('Words in this example'));
    await film.show(help.getByText(/Each star allows extra letters/));
    await film.click(button(help, 'Mark complete'));
    await film.click(button(help, 'Back to guides'));
    await film.click(help.getByRole('button', { name: /^Completed/ }));
    await expect(help.getByRole('listitem')).toHaveCount(1);
  },
  async 'checklist-match'(film, page) {
    const list = await openRetainedBook(page, 'pdf');
    await film.click(list.getByRole('button', { name: /Preview.*TEST_002/ }));
    const preview = page.getByRole('dialog', { name: 'Production checklist preview' });
    const pageImage = preview.getByRole('img');
    await expect(pageImage).toHaveAccessibleName('Book, page 5 of 5');
    await film.show(preview.getByText(/Text match/).first());
    const select = preview.getByLabel('Checklist serial');
    await select.selectOption({ label: 'UTLN-TEST' });
    await expect(pageImage).toHaveAccessibleName('Book, page 2 of 5');
    await film.show(select);
    const number = preview.getByLabel('Page number');
    await film.fill(number, '3');
    await number.press('Enter');
    await expect(pageImage).toHaveAccessibleName('Book, page 3 of 5');
    await film.click(button(preview, 'Find checklist'));
    await expect(pageImage).toHaveAccessibleName('Book, page 2 of 5');
  },
  async 'packet-components'(film, page) {
    await workSelection(page);
    await film.click(button(page, 'Components for UTLN-TEST'));
    const rows = page.getByRole('table', {
      name: 'Direct components · required for manual quantity 3',
    });
    await film.show(rows.getByRole('cell', { name: '30', exact: true }));
    await film.click(button(rows, 'Add component COMP-TEST'));
    const review = page.getByRole('region', { name: 'Review captured Work Orders' });
    await expect(
      review.getByRole('heading', { name: 'COMP-TEST · quantity 30', exact: true }),
    ).toBeVisible();
    await film.show(review);
    await film.click(button(page, 'Generate retained PDFs'));
    await film.show(button(page, 'View combined PDF'));
  },
  async 'packet-print'(film, page) {
    await workSelection(page);
    await button(page, 'Generate retained PDFs').click();
    await film.click(button(page, 'Print packet group'));
    const panel = page.getByRole('region', { name: 'Print Work Order packet group', exact: true });
    await film.show(
      panel.getByText('Retained group history loaded. Nothing was submitted or resumed.'),
    );
    await film.click(button(panel, 'Load Windows printers'));
    const printer = panel.getByRole('combobox', { name: 'Work Order printer', exact: true });
    await printer.selectOption(printQueue);
    await film.show(printer);
    await film.fill(panel.getByRole('spinbutton', { name: 'Work Order copies per packet' }), '2');
    await film.show(panel.getByRole('checkbox', { name: /This queue accepts direct PDF/ }));
  },
  async 'suggestion-review'(film, page) {
    await home(page);
    await film.click(nav(page, 'Settings'));
    await film.click(button(page, 'Suggestions'));
    const inbox = page.getByRole('region', { name: 'Suggestions inbox' });
    await film.show(inbox.getByRole('listitem').first());
    await film.show(button(inbox, 'Copy suggestion 26'));
    await film.click(button(inbox, 'Older'));
    await film.click(button(inbox, 'Newer'));
  },
};
