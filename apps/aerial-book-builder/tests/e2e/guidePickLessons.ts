import { expect } from '@playwright/test';
import type { pickCaptions } from '../../src/service/guides/pickLessons';
import { button, home, nav, type GuideStories } from './guideMovie';
import { registerExcessPickFixture, registerPickFixture } from './guidePickFixture';

export const pickStories: GuideStories<typeof pickCaptions> = {
  async 'overview-picking'(film, page) {
    await registerPickFixture(page);
    await home(page);
    await film.click(nav(page, 'Pick Lists'));
    await film.click(page.getByRole('checkbox', { name: 'WO-0000000000001042', exact: true }));
    await film.click(button(page, 'Build pick sheet'));
    const lines = page.getByRole('region', { name: 'Pick sheet lines' });
    await film.show(button(lines, 'Select CLIP-010 for WO-0000000000001042 line 010 in Stores'));
    await film.show(lines.getByRole('cell', { name: '2', exact: true }));
    await film.fill(page.getByLabel('Find a line', { exact: true }), 'A-12');
    await expect(lines.getByText('A-12', { exact: true })).toBeVisible();
    await expect(button(page, 'Print pick sheet')).toBeEnabled();
    await film.show(button(page, 'Print pick sheet'));
  },
  async 'use-picking'(film, page) {
    await registerPickFixture(page);
    await home(page);
    await film.click(nav(page, 'Pick Lists'));
    await film.click(page.getByRole('checkbox', { name: 'WO-0000000000001042', exact: true }));
    await film.click(button(page, 'Build pick sheet'));
    const entry = page.getByRole('region', { name: 'Record a movement' });
    await film.fill(entry.getByLabel('Quantity (EA)', { exact: true }), '3');
    await film.fill(entry.getByLabel('Lot', { exact: true }), 'L-7');
    await film.fill(entry.getByLabel('Unique ticket', { exact: true }), 'T-1042');
    await film.click(button(entry, 'Record gather'));
    await film.show(page.getByText('Recorded #1 for WO-0000000000001042.', { exact: true }));
    await expect(entry.getByText(/3 held · 0 staged/)).toBeVisible();
    await film.click(button(entry, 'Record stage'));
    await expect(entry.getByText(/0 held · 3 staged/)).toBeVisible();
    await film.click(button(entry, 'Record issue to WIP'));
    await film.show(
      entry.getByText('2 EA to gather · 0 held · 0 staged · 3 in WIP', { exact: true }),
    );
    const journal = page.getByRole('region', { name: 'Recorded movements' });
    await expect(journal.getByText('Issue to WIP #2', { exact: true })).toBeVisible();
    await expect(journal.getByText('Stage #1', { exact: true })).toBeVisible();
    await expect(journal.getByText('Casey Stone', { exact: true })).toHaveCount(3);
    await expect(journal).not.toContainText('S-1-5-21-');
    await film.show(journal);
  },
  async 'paper-picking'(film, page) {
    await registerPickFixture(page);
    await home(page);
    await film.click(nav(page, 'Pick Lists'));
    const orders = page.getByRole('region', { name: 'Choose orders' });
    await film.click(button(orders, 'Work Orders'));
    await film.fill(orders.getByLabel('Work Order reference', { exact: true }), 'P-17');
    await film.fill(orders.getByLabel('Assembly number', { exact: true }), 'ARM-35');
    await film.fill(orders.getByLabel('Build quantity', { exact: true }), '5');
    await film.click(button(orders, 'Add Work Order'));
    await expect(button(orders, 'Remove P-17')).toBeVisible();
    await film.click(button(orders, 'Build pick sheet'));
    await film.show(page.getByText(/^Paper instructions only\./));
    await expect(page.getByRole('region', { name: 'Record a movement' })).toHaveCount(0);
    await expect(button(page, 'Print pick sheet')).toBeEnabled();
    await film.show(button(page, 'Print pick sheet'));
  },
  async 'return-picked-parts'(film, page) {
    await registerExcessPickFixture(page);
    await home(page);
    const job = 'WO-0000000000001042';
    await film.click(nav(page, 'Pick Lists'));
    await film.click(page.getByRole('checkbox', { name: job, exact: true }));
    await film.click(button(page, 'Build pick sheet'));

    const lines = page.getByRole('region', { name: 'Pick sheet lines' });
    const entry = page.getByRole('region', { name: 'Record a movement' });
    const movement = entry.getByRole('combobox', { name: 'Movement', exact: true });
    const quantity = entry.getByLabel('Quantity (EA)', { exact: true });
    const reason = entry.getByLabel('Reason', { exact: true });
    await expect(button(lines, 'Select CLIP-010 for ' + job + ' line 010 in Stores')).toBeVisible();
    await expect(lines.getByText('A-12', { exact: true })).toBeVisible();
    await film.show(
      entry.getByText('2 EA to gather · 0 held · 1 staged · 2 in WIP', { exact: true }),
    );

    await movement.selectOption({ label: 'Put back #2 · 1 EA · Lot L-7' });
    await expect(quantity).toHaveValue('1');
    await film.show(movement);
    await film.fill(reason, 'Unused staged clip');
    await film.click(button(entry, 'Record put back'));
    await expect(page.getByText('Recorded #4 for ' + job + '.', { exact: true })).toBeVisible();
    await expect(
      entry.getByText('3 EA to gather · 0 held · 0 staged · 2 in WIP', { exact: true }),
    ).toBeVisible();

    await movement.selectOption({ label: 'Return from WIP #3 · 2 EA · Lot L-7' });
    await expect(quantity).toHaveValue('2');
    await film.show(movement);
    await film.fill(quantity, '1');
    await film.fill(reason, 'Unused issued clip');
    await film.click(button(entry, 'Record return from WIP'));

    await expect(page.getByText('Recorded #5 for ' + job + '.', { exact: true })).toBeVisible();
    await expect(
      entry.getByText('4 EA to gather · 0 held · 0 staged · 1 in WIP', { exact: true }),
    ).toBeVisible();
    const journal = page.getByRole('region', { name: 'Recorded movements' });
    await expect(journal.getByText('Put back #2', { exact: true })).toBeVisible();
    await expect(journal.getByText('Return from WIP #3', { exact: true })).toBeVisible();
    await expect(journal.getByText('Casey Stone', { exact: true })).toHaveCount(5);
    await expect(journal).not.toContainText('S-1-5-21-');
    await expect(lines.getByText('1 returned', { exact: true })).toBeVisible();
    await expect(lines.getByRole('cell', { name: '2', exact: true })).toHaveCount(3);
    await film.show(lines);
  },
};
