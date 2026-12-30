import { expect } from '@playwright/test';
import type { mrpTasksCaptions } from '../../src/service/guides/mrpTasks';
import { button, home, nav, type GuideStories } from './guideMovie';
import {
  openMinimumsExample,
  openPriorityExample,
  revisedPromiseExample,
  splitArrivalExample,
} from './planningReviewCases';

export const mrpTasksStories: GuideStories<typeof mrpTasksCaptions> = {
  async 'mrp-task-priority'(film, page) {
    const { part_number, later, reduceDemand, commands, link } = await openPriorityExample(page);
    await nav(page, 'Shortages').click();
    const board = page.getByRole('table', { name: 'Production shortages' });
    const parts = board.getByRole('rowheader');
    await expect(parts).toHaveText([later, part_number]);
    await film.click(button(page, 'Sort by latest start'));
    await expect(parts).toHaveText([part_number, later]);
    await film.fill(page.getByLabel('Start by', { exact: true }), '2026-12-18');
    await expect(parts).toHaveText([part_number]);
    const start = board.getByRole('cell').filter({ hasText: 'Start by 2026-12-18' });
    await expect(start).toContainText('2026-12-28');
    await expect(start).toContainText('10 d · pc/MRP');
    await film.show(start);

    const review = page.getByRole('dialog', { name: /Plan review/ });
    await film.click(button(page, 'Plan review'));
    await expect(button(review, later)).toBeVisible();
    await film.click(button(review, 'Mark plan reviewed'));
    await expect(review).toContainText('Plan saved for comparison.');
    await film.click(button(review, part_number));
    const need = review.getByRole('combobox', { name: 'Demand and supply' });
    await expect(need).toContainText('Short 7 EA · 2026-12-28');
    await film.show(need);
    const owner = review.getByRole('combobox', { name: 'Responsible role' });
    await expect(owner).toHaveValue('Purchasing');
    await expect(review.getByRole('combobox', { name: 'Next step' })).toHaveValue('revised_date');
    await film.show(owner);
    await film.fill(review.getByLabel('Next check (local)'), '2026-12-16T14:00');
    await film.fill(review.getByLabel('Shift note'), 'Ask when the remaining units can arrive.');
    await film.click(button(review, 'Save follow-up'));
    await expect(review).toContainText('Follow-up saved for both shifts.');
    await expect(review).toContainText('Purchasing · Waiting for revised date');
    await film.click(button(review, 'Close plan review'));

    await reduceDemand();
    await film.click(button(page, 'Refresh Inventory'));
    await expect(page.getByRole('group', { name: 'Planning source' })).toContainText('cccccccccc');
    await film.click(nav(page, 'Purchasing MRP'));
    await expect(page.getByRole('table', { name: 'Material requirements' })).toContainText(
      part_number,
    );
    await film.click(button(page, 'Plan review'));
    const scope = review.getByRole('combobox', { name: 'Show', exact: true });
    await scope.selectOption({ label: 'Team follow-ups' });
    await film.show(scope);
    await film.click(button(review, part_number));
    await film.show(review.getByText('3.5 EA less order demand', { exact: true }));
    await expect(review).toContainText('Plan changed · review needed');
    await expect(review).toContainText('Ask when the remaining units can arrive.');
    await film.show(review.getByText('Short at assignment 7 EA · Now 3.5 EA', { exact: true }));
    expect(commands.map((command) => command.action)).toEqual(['review', 'assign']);
    expect(commands[1].link_key).toBe(link.key);
  },

  async 'mrp-task-minimums'(film, page) {
    const { table, part } = await openMinimumsExample(page);
    const suppliers = button(table, 'Suppliers for ' + part.partno);
    const dialog = page.getByRole('dialog', { name: 'Supplier terms' });
    const comparison = dialog.getByRole('region', { name: 'Supplier comparison' });
    // Begin with an existing local choice, saved through the same controls as the buyer.
    await suppliers.click();
    await button(dialog, 'Use this supplier').click();
    await expect(comparison).toContainText('First Supply · V1 · Saved here');
    await button(dialog, 'Close supplier terms').click();
    await expect(dialog).toBeHidden();

    await film.click(suppliers);
    await expect(comparison).toContainText('For this shortage · 7 EA');
    await film.show(comparison.getByText('Plan to buy 1 BOX for 12 EA', { exact: true }));
    await film.click(comparison.getByText(/Compare other suppliers/));
    await expect(comparison.getByText(/Second Supply/)).toBeVisible();
    const panel = dialog.getByRole('region', { name: 'Quoted minimums' });
    await film.click(button(panel, 'Check quoted minimums'));
    const request = panel.getByRole('combobox', { name: 'Quote request for ' + part.partno });
    await request.selectOption('103');
    await expect(panel).toContainText('Request 103 · 7 EA');
    await film.show(request);

    const offer = (supplier: string) => panel.getByRole('listitem').filter({ hasText: supplier });
    const first = offer('First Supply');
    await expect(first).toContainText('Saved here');
    await expect(first).toContainText('Below minimum');
    await expect(first).toContainText('Minimum 2 × 12 EA');
    await film.show(first);
    const second = offer('Second Supply');
    await expect(second).toContainText('Meets minimum');
    await expect(second).toContainText('Minimum 1 × 12 EA');
    await film.show(second);
    const third = offer('Third Supply');
    await expect(third).toContainText('Check the quoted pack conversion');
    await expect(third).toContainText('Minimum 1 × 10 EA');
    await film.show(third);
    await film.show(
      offer('Changed spec').filter({ hasText: 'Specification changed · award blocked.' }),
    );
    await film.show(offer('Declined source').filter({ hasText: 'Supplier declined' }));
    await expect(panel).toContainText('Agreement eligibility is unverified');
  },

  async 'mrp-task-arrival'(film, page) {
    await splitArrivalExample(page);
    await home(page);
    await nav(page, 'Purchase orders').click();
    await film.click(button(page, 'Buyer report'));
    const grid = page.getByRole('table', { name: 'pc/MRP purchase activity' });
    const arrivals = grid.getByRole('button', {
      name: /Builds and proposed changes for PO 100 · line 1/,
    });
    await expect(arrivals).toHaveCount(2);
    await film.click(arrivals.filter({ hasText: '2026-10-23 · 6 EA' }));
    const preview = page.getByRole('dialog', { name: /Build coverage/ });
    await film.show(preview.getByText(/^MRP Date Lock · pc\/MRP/));
    const order = preview.getByRole('listitem').filter({ hasText: 'SO 101 · FRAME' });
    await expect(order).toContainText('2026-10-20 · 10 EA');
    await expect(order).toContainText('6 EA from this PO');
    await film.show(order);
    await film.show(order.getByText('All supply · No shortage · 10 EA late', { exact: true }));

    await film.click(button(preview, 'Use 6 EA by 2026-10-20'));
    await expect(preview.getByLabel('New open quantity')).toHaveValue('6');
    await expect(preview.getByLabel('Move quantity')).toHaveValue('6');
    await expect(preview.getByLabel('To date')).toHaveValue('2026-10-20');
    await film.show(preview.getByLabel('Move quantity'));
    await film.click(button(preview, 'Preview change'));
    await expect(order).toContainText('6 EA on the new date');
    await film.show(order.getByText('All supply · No shortage · 4 EA late', { exact: true }));
    await film.click(button(preview, 'Close build coverage'));
    await expect(preview).toBeHidden();
    await film.show(arrivals.filter({ hasText: '2026-10-25 · 4 EA' }));
  },

  async 'mrp-task-promises'(film, page) {
    await revisedPromiseExample(page);
    await home(page);
    await nav(page, 'Purchase orders').click();
    await film.click(button(page, 'Buyer report'));
    await film.click(button(page, 'Supplier delivery'));
    await film.click(button(page, 'Supplier promises'));
    const scores = page.getByRole('table', { name: 'Supplier promise performance' });
    await expect(scores).toContainText('Small sample');
    await film.show(scores.getByRole('cell', { name: '1 of 2 · 50%' }));
    await film.show(scores.getByRole('cell', { name: '2 of 2 · 100%' }));
    await film.click(button(scores, 'Changed promises for Sample supply'));
    const evidence = page.getByRole('table', { name: 'Delivery against recorded promises' });
    const seal = evidence.getByRole('row').filter({ hasText: '002071 · SEAL' });
    await expect(seal).toContainText('ACK-A');
    await expect(seal).toContainText('ACK-B');
    await expect(seal).toContainText('2026-10-18');
    await expect(seal).toContainText('2026-10-20');
    await film.show(seal);
    await film.show(
      seal.getByRole('cell').filter({ hasText: 'Missed first' }).filter({ hasText: 'Met latest' }),
    );

    await film.click(button(page, 'Back to supplier scores'));
    await film.click(button(scores, 'Excluded lines for Sample supply'));
    const pin = evidence.getByRole('row').filter({ hasText: '002071 · PIN' });
    await expect(pin).toContainText('Missing commitment');
    await film.show(pin);
  },
};
