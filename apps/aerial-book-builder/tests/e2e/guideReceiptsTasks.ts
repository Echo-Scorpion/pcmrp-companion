import { expect, type Page } from '@playwright/test';
import type { receiptsTasksCaptions } from '../../src/service/guides/receiptsTasks';
import { button, home, nav, type GuideStories } from './guideMovie';
import { inspectedLot, labeledBoxes, partlyAssigned, shortDelivery } from './guideReceiptsFixtures';

async function receiving(page: Page) {
  await home(page);
  await nav(page, 'Purchase orders').click();
  const area = page.getByRole('region', { name: 'Receiving', exact: true });
  await expect(area.getByRole('table', { name: 'Receipt balances' })).toContainText('000071');
  return area;
}

export const receiptsTasksStories: GuideStories<typeof receiptsTasksCaptions> = {
  async 'receipts-task-short-delivery'(film, page) {
    const service = await shortDelivery(page);
    const area = await receiving(page);
    const receive = button(area, 'Receive 000071');
    const dialog = page.getByRole('dialog', { name: 'Receive 000071' });
    const count = dialog.getByLabel('Quantity received');
    const freight = dialog.locator('.po-freight');
    await film.click(receive);
    await expect(count).toHaveValue('12');
    await dialog.getByLabel('Received date').fill('2026-12-14');
    await film.fill(dialog.getByLabel('Packing slip', { exact: true }), 'PS-848');
    await film.fill(count, '9');
    await film.fill(dialog.getByLabel(/Slip quantity/), '10');
    await film.show(dialog.getByRole('status').filter({ hasText: /1 EA short.*3 EA left/ }));
    await expect(freight.locator('[aria-live]')).toHaveText('8.00 USD');
    await film.show(freight);
    await film.click(button(dialog, 'Receive into stock'));
    await film.show(dialog.getByRole('alert').filter({ hasText: 'Do not post it again' }));
    await expect(count).toBeDisabled();
    await film.click(button(dialog, 'Check order'));
    await expect(dialog).toHaveCount(0);
    await film.show(area.getByText(/Receiver 000117 · Slip PS-848 · Count 9 EA/));
    await film.click(area.getByText('Receipt history · 1', { exact: true }));
    const posted = area.getByText(/Receiver 000117 · Slip PS-848 · Stores/);
    await expect(posted).toContainText('Freight 8.00 USD');
    await film.show(posted);
    await film.click(receive);
    await expect(count).toHaveValue('3');
    await expect(freight.locator('[aria-live]')).toHaveText('0.00 USD');
    await film.show(freight);
    await film.click(button(dialog, 'Cancel'));
    expect(service.actions.map((command) => command.action)).toEqual(['receive_po']);
    expect(service.order()?.receipts).toHaveLength(1);
  },

  async 'receipts-task-label-recount'(film, page) {
    const { service, inspectionChanged } = await labeledBoxes(page);
    const area = await receiving(page);
    const documents = area.getByRole('region', { name: 'Receiver documents' });
    const preview = page.getByRole('dialog', { name: /Receiving labels/ });
    await film.click(button(documents, 'Print saved labels'));
    const box = preview
      .getByRole('region', { name: 'Label preview' })
      .locator('.receiver-box-label')
      .filter({ hasText: 'Check label B93-7-1' });
    await expect(box).toContainText('4 EA');
    await film.show(box);
    await film.click(button(preview, 'Cancel'));
    await expect(preview).toHaveCount(0);

    inspectionChanged();
    await film.click(documents.getByText('Check a box label', { exact: true }));
    await film.fill(documents.getByLabel('Box reference from this PO'), 'B93-7-1');
    await film.click(button(documents, 'Check label'));
    const stale = documents.getByRole('status').filter({ hasText: 'Set aside · Recount required' });
    await expect(stale).toContainText('Hold · Box 1 of 2 · 4 EA');
    await film.show(stale);
    await film.click(button(page.locator('.po-workspace'), 'Refresh'));
    await film.show(
      area.getByText('Correction unavailable. A newer receipt exists for this part.'),
    );
    await expect(button(area, 'Correct 000071 from receiver 000117')).toBeDisabled();
    await expect(button(documents, 'Print saved labels')).toHaveCount(0);
    await film.click(button(documents, 'Refer count'));
    const dialog = page.getByRole('dialog', { name: 'Refer count' });
    await film.fill(dialog.getByLabel(/Actual quantity that arrived/), '9');
    await expect(dialog).toContainText('Proposed change · -1 EA');
    await film.fill(
      dialog.getByLabel(/Why is correction blocked/),
      'Notes and recount agree on 9. Newer receipt.',
    );
    await film.click(button(dialog, 'Refer count'));
    await film.click(area.getByText('Receiver reviews · 3', { exact: true }));
    await film.show(area.getByText(/PO 002104 · Receiver 000123 · Rev 6.*Later Companion posting/));
    expect(service.actions.map((command) => command.receipt_review?.kind)).toEqual([
      'count_review',
    ]);
    expect(service.order()?.balances[0].held_quantity).toBe('10');
  },

  async 'receipts-task-lot-pickup'(film, page) {
    const service = await inspectedLot(page);
    const area = await receiving(page);
    const decision = page.getByRole('dialog', { name: 'Record inspection' });
    await film.click(button(area, 'Record inspection'));
    await decision.getByLabel('Lot', { exact: true }).fill('ZN-20');
    await decision.getByLabel(/Approved plan/).fill('QC-2 Rev A');
    await decision.getByLabel(/Lot quantity/).fill('20');
    await decision.getByLabel(/Sample inspected/).fill('5');
    await film.show(decision.locator('.po-pair').filter({ hasText: 'Approved plan' }));
    await film.fill(
      decision.getByLabel('Inspection result'),
      'Two pieces failed the coating check',
    );
    await decision.getByLabel(/Approved for release/).fill('12');
    await decision.getByLabel(/Rejected/).fill('2');
    await film.show(decision.locator('.po-pair').filter({ hasText: 'Approved for release' }));
    await film.show(decision.getByRole('status').filter({ hasText: '6 EA undecided' }));
    const save = button(decision, 'Record inspection');
    await expect(save).toBeDisabled();
    await decision.getByRole('checkbox').check();
    await film.click(save);
    const balances = area.getByRole('table', { name: 'Receipt balances' });
    await expect(area).toContainText('Release 12 · Return 2 · Undecided 6 EA');
    await film.show(balances);

    await film.click(button(area, 'Return to vendor 000071 from receiver 000117'));
    const send = page.getByRole('dialog', { name: 'Return to vendor 000071' });
    await expect(send.getByLabel(/Quantity from inspection/)).toHaveValue('2');
    await send.getByLabel('Inspection date').fill('2026-12-14');
    await send.getByLabel('Reason').fill('Coating check failed on two pieces');
    await film.show(send.getByRole('status').filter({ hasText: /18 EA on Hold.*0 EA due/ }));
    await film.click(button(send, 'Return to vendor'));
    const review = area.getByRole('region', { name: 'Receipt review 000071' });
    await expect(review).toContainText('Debit 000984');
    await film.show(review.getByText(/Pickup unconfirmed/));
    await film.click(button(review, 'Record pickup'));
    const pickup = page.getByRole('dialog', { name: 'Record pickup' });
    await pickup.getByLabel('Carrier', { exact: true }).fill('Practice Freight');
    await pickup.getByLabel(/Carrier receipt/).fill('PICK-104');
    await pickup.getByLabel('Pickup date').fill('2026-12-15');
    await pickup.getByLabel(/Picked up/).fill('1');
    await film.show(pickup.locator('.po-pair'));
    await film.click(button(pickup, 'Record pickup'));
    await expect(review).toContainText('PICK-104');
    await film.show(review.getByText(/1 EA awaiting pickup proof/));
    expect(
      service.actions.map((command) => command.receipt_review?.kind ?? command.action),
    ).toEqual(['inspection', 'reject_receipt', 'pickup']);
    expect(service.order()?.balances[0]).toMatchObject({
      usable_quantity: '0',
      held_quantity: '18',
      rejected_quantity: '2',
      open_quantity: '0',
    });
  },

  async 'receipts-task-replacement-split'(film, page) {
    const service = await partlyAssigned(page);
    const area = await receiving(page);
    const review = area.getByRole('region', { name: 'Receipt review 000071' });
    await expect(review).toContainText('Credit received · 1 EA · CN-101');
    await expect(review).toContainText('No-charge replacement · 2 EA · RMA-5');
    await film.show(review.getByText(/1 EA awaiting reply/));
    await film.click(button(review, 'Assign follow-up'));
    const owner = page.getByRole('dialog', { name: 'Assign follow-up' });
    await owner.getByLabel('Follow-up owner').fill('Purchasing desk');
    await owner.getByLabel('Follow-up due').fill('2027-01-08');
    await film.show(owner.locator('.po-pair'));
    await film.click(button(owner, 'Assign follow-up'));
    await expect(review).toContainText('Purchasing desk');

    await film.click(button(review, 'Record supplier response'));
    const response = page.getByRole('dialog', { name: 'Resolve debit 000984' });
    await expect(response.getByLabel(/Quantity covered/)).toHaveValue('1');
    await film.fill(response.getByLabel('Supplier credit reference'), 'CN-102');
    await film.click(button(response, 'Record supplier response'));
    await expect(review).toContainText('Credit received · 1 EA · CN-102');
    await expect(review).not.toContainText('awaiting reply');
    await film.show(review.getByText(/1 EA still due/));

    await film.click(button(review, 'Link delivery'));
    const link = page.getByRole('dialog', { name: 'Link replacement delivery' });
    const choices = link.getByLabel('Matching deliveries');
    await choices.selectOption('002090-000710');
    await expect(link.getByLabel('Packing slip')).toHaveValue('S-710');
    await film.show(choices);
    await film.show(link.getByText('5 EA accepted · 1 EA unassigned', { exact: true }));
    await film.fill(link.getByLabel(/Assign to this debit/), '1');
    await film.show(
      link.getByRole('status').filter({ hasText: /0 EA unassigned.*0 EA still due/ }),
    );
    await film.click(button(link, 'Link verified delivery'));
    await expect(review).toContainText('Replacement complete');
    const total = '5 EA total · 0 EA unassigned';
    await film.click(review.getByText(total, { exact: true }));
    const split = review.locator('details').filter({ hasText: total });
    await expect(split.locator('small')).toHaveCount(3);
    await film.show(split);
    expect(
      service.actions.map((command) => command.receipt_review?.kind ?? command.action),
    ).toEqual(['assignment', 'resolve_credit', 'link_replacement']);
    expect(service.actions.some((command) => command.receipt)).toBe(false);
  },
};
