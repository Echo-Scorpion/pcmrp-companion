import { expect } from '@playwright/test';
import type { salesCaptions } from '../../src/service/guides/salesLessons';
import { button, home, nav, type GuideStories } from './guideMovie';
import { registerSalesGuide } from './guideSalesFixture';

export const salesStories: GuideStories<typeof salesCaptions> = {
  async 'overview-sales'(film, page) {
    await registerSalesGuide(page);
    await home(page);
    await film.click(nav(page, 'Sales Orders'));
    const lookup = page.getByRole('region', { name: 'Open pc/MRP lines' });
    await film.show(lookup.getByRole('row').filter({ has: button(page, 'SO-10') }));
    await film.click(button(page, 'Companion orders'));
    await film.click(button(page, 'CS-000012'));
    const schedule = page.getByRole('region', { name: 'Delivery schedule' });
    await expect(schedule.getByText('7 to planning', { exact: true })).toBeVisible();
    await film.show(schedule.getByRole('row').filter({ hasText: 'FAB-001' }));
    await film.show(button(page, 'Print acknowledgment'));
    await film.click(button(page.getByRole('navigation', { name: 'Sales views' }), 'Reports'));
    const lines = page.getByRole('region', { name: 'Reported order lines' });
    await film.show(lines.getByRole('row').filter({ hasText: 'CS-000012' }));
    const totals = page.getByRole('region', { name: 'Sales totals by currency and unit' });
    await film.show(totals.getByText('USD 87.50', { exact: true }));
  },

  async 'new-sales'(film, page) {
    await registerSalesGuide(page);
    await home(page);
    await film.click(nav(page, 'Sales Orders'));
    await film.click(button(page, 'New draft'));

    const header = page.getByRole('group', { name: 'Customer and delivery' });
    await header.getByLabel('Account number').fill('DEMO-01');
    await header.getByLabel('Customer', { exact: true }).fill('Sample Equipment');
    await header.getByLabel('Payment terms').fill('Net 30');
    await header.getByLabel('Currency').fill('USD');
    await header.getByLabel('Bill to').fill('Sample Equipment, Accounts');
    await header.getByLabel('Ship to').fill('Sample Equipment, East dock');
    await film.fill(header.getByLabel('Customer PO'), 'PO-104');

    const line = page.getByRole('group', { name: 'Line 1', exact: true });
    await film.click(button(line, 'Find'));
    const picker = page.getByRole('dialog', { name: 'Select a pc/MRP part' });
    await picker.getByRole('searchbox', { name: 'Part number or description' }).fill('FAB-001');
    await film.click(button(picker, 'FAB-001'));
    await expect(line.getByLabel('Stock unit')).toHaveValue('EA');
    await line.getByLabel('Quantity', { exact: true }).fill('6');
    await line.getByLabel('Unit price').fill('12.50');
    await expect(line.getByLabel('Discount %')).toHaveValue('0');
    await film.fill(line.getByLabel('Tax %'), '0');
    await line.getByLabel('Requested').fill('2027-01-12');
    await line.getByLabel('Promised').fill('2027-01-14');
    await film.fill(line.getByLabel('Required'), '2027-01-08');
    await film.click(button(page, 'Review draft'));
    const save = page.getByRole('dialog', { name: 'Save draft' });
    await expect(save.getByText('USD 75.00', { exact: true })).toBeVisible();
    await film.click(button(save, 'Save draft'));

    const schedule = page.getByRole('region', { name: 'Delivery schedule' });
    const row = schedule.getByRole('row').filter({ hasText: 'FAB-001' });
    await expect(page.getByRole('heading', { name: 'CS-000014', exact: true })).toBeVisible();
    await expect(page.getByText(/Ready for a supervisor to confirm/)).toBeVisible();
    await expect(row.getByText('0 to planning', { exact: true })).toBeVisible();
    await expect(row.getByRole('cell')).toContainText([
      '6 EA',
      '0',
      '6',
      '2027-01-12',
      '2027-01-14',
      '2027-01-08',
    ]);
    await film.click(button(page, 'Confirm order'));
    const confirm = page.getByRole('dialog', { name: 'Confirm order' });
    await confirm
      .getByLabel('Reason for change')
      .fill('Customer accepted six brackets for January 14.');
    await film.click(button(confirm, 'Confirm order'));
    await expect(row.getByText('6 to planning', { exact: true })).toBeVisible();
    await film.show(row);
  },

  async 'blanket-sales'(film, page) {
    await registerSalesGuide(page, 'blanket');
    await home(page);
    await film.click(nav(page, 'Sales Orders'));
    await film.click(button(page, 'Companion orders'));
    await film.click(button(page, 'CS-000015'));
    const schedule = page.getByRole('region', { name: 'Delivery schedule' });
    await expect(schedule.getByText('Blanket · 40 unreleased', { exact: true })).toBeVisible();
    await film.click(button(page, 'Amend order'));
    const line = page.getByRole('group', { name: 'Line 2', exact: true });
    await expect(line.getByLabel('Blanket quantity')).toHaveValue('50');
    await film.click(button(line, 'Add release'));
    const next = line.getByRole('group', { name: 'Release 2', exact: true });
    await film.fill(next.getByLabel('Release quantity'), '15');
    await next.getByLabel('Requested').fill('2027-02-11');
    await next.getByLabel('Promised').fill('2027-02-12');
    await film.fill(next.getByLabel('Required'), '2027-02-09');
    await film.show(line.getByText('25 EA unreleased', { exact: true }));
    await film.click(button(page, 'Review amendment'));
    const review = page.getByRole('dialog', { name: 'Apply amendment' });
    await expect(review.getByText('USD 150.00', { exact: true })).toBeVisible();
    await film.fill(
      review.getByLabel('Reason for change'),
      'Customer requested 15 more plates for February.',
    );
    await film.click(button(review, 'Apply amendment'));
    const blanket = schedule.getByRole('row').filter({ hasText: 'FAB-002' });
    await expect(blanket.getByText('Blanket · 25 unreleased', { exact: true })).toBeVisible();
    await expect(blanket.getByText('25 to planning', { exact: true })).toBeVisible();
    await expect(schedule.getByRole('row').filter({ hasText: 'FAB-001' })).toContainText(
      '4 to planning',
    );
    await expect(schedule.getByRole('row').filter({ hasText: 'Release 1' })).toContainText(
      '10 to planning',
    );
    await expect(schedule.getByRole('row').filter({ hasText: 'Release 2' })).toContainText(
      '15 to planning',
    );
    await film.show(schedule);
  },

  async 'use-sales'(film, page) {
    await registerSalesGuide(page);
    await home(page);
    await film.click(nav(page, 'Sales Orders'));
    await film.fill(
      page.getByRole('searchbox', { name: 'Order, customer, PO, part or serial' }),
      'SO-10',
    );
    await film.click(button(page, 'SO-10'));
    await film.click(page.getByRole('checkbox', { name: 'Copy line 1 · FAB-001' }));
    await film.click(button(page, 'Copy selected (1) to draft'));
    const duplicate = page.getByRole('dialog', { name: 'Create duplicate draft' });
    await film.click(button(duplicate, 'Create duplicate draft'));
    await expect(page.getByRole('heading', { name: 'CS-000013', exact: true })).toBeVisible();
    await film.show(page.getByText(/^Copied from pc\/MRP SO-10/));
    await film.click(button(page, 'Edit draft'));
    await film.fill(page.getByRole('textbox', { name: 'Customer PO', exact: true }), 'PO-103');
    await film.click(button(page, 'Review draft'));
    const save = page.getByRole('dialog', { name: 'Save draft' });
    await expect(save.getByText(/Estimate unavailable/)).toBeVisible();
    await film.click(button(save, 'Save draft'));
    await expect(page.getByText('PO-103', { exact: true })).toBeVisible();
    await film.show(button(page.getByRole('region', { name: 'Revision history' }), 'Rev 2'));
  },

  async 'hold-sales'(film, page) {
    await registerSalesGuide(page);
    await home(page);
    await film.click(nav(page, 'Sales Orders'));
    await film.click(button(page, 'Companion orders'));
    await film.click(button(page, 'CS-000012'));
    await film.click(button(page, 'Place on hold'));
    const hold = page.getByRole('dialog', { name: 'Place on hold' });
    await film.fill(hold.getByLabel('Reason for change'), 'Customer is checking the dock address.');
    await film.click(button(hold, 'Place on hold'));
    const schedule = page.getByRole('region', { name: 'Delivery schedule' });
    await expect(schedule.getByText('0 to planning', { exact: true })).toBeVisible();
    await film.show(page.getByText(/^All remaining quantities are on hold/));
    await film.click(button(page, 'Release hold'));
    const release = page.getByRole('dialog', { name: 'Release hold' });
    await film.fill(
      release.getByLabel('Reason for change'),
      'Customer confirmed the east dock and original dates.',
    );
    await film.click(button(release, 'Release hold'));
    const history = page.getByRole('region', { name: 'Revision history' });
    await expect(history.getByText('Released hold', { exact: true })).toBeVisible();
    await film.show(history.getByRole('row').filter({ hasText: 'Released hold' }));
    await film.show(schedule.getByText('7 to planning', { exact: true }));
  },
};
