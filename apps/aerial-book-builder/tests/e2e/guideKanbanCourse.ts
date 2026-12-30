import { expect } from '@playwright/test';
import { clipRefillScenario } from '../fixtures/courseKanban';
import { button, home, nav, type GuideStory } from './guideMovie';
import { capturePracticeLabels } from './leanGuideFixture';

export const filmKanbanCourse: GuideStory = async (film, page) => {
  const { reply, writes, placements } = clipRefillScenario({ losePlacementReply: true });
  await page.clock.setFixedTime(new Date('2026-12-24T17:00:00Z'));
  await page.exposeFunction('__leanService', reply);
  await capturePracticeLabels(page);
  await home(page);
  const printedSheets = () => page.evaluate(() => window.__leanPrintedSheets);
  expect(await printedSheets()).toEqual([]);

  const area = page.locator('.lean-area');
  const field = (name: string) => area.getByLabel(name, { exact: true });
  const choice = (name: string) => area.getByRole('combobox', { name, exact: true });
  const heading = (name: string) => area.getByRole('heading', { name, exact: true });
  const back = button(area, 'Back');
  const open = button(area, 'Open card');
  const scanner = area.getByLabel('Scan code or enter card ID');
  const save = button(area, 'Save card');
  const draft = area.locator('.kb-proof .kb-ticket');
  const code = 'KB/PAIR-7/1';
  const firstRequest = area.getByText('PAIR-7/1/1', { exact: true });
  const destination = area.locator('.kb-facts dd').filter({ hasText: 'Assembly · B3 + B4' });
  const counts = area.locator('.kb-levels > div');
  const ask = button(area, 'Request refill · 20 EA');
  const confirm = button(area, 'Confirm bin refilled');

  film.chapter('Check the part before using a label');
  await film.click(nav(page, 'Kanban'));
  await film.show(area.getByRole('article').filter({ hasText: 'CLIP-24' }));
  await film.fill(scanner, 'KB/BIN-24/1');
  await film.click(open);
  await film.show(
    area.getByRole('alert').filter({ hasText: 'Scanned version 1 has been replaced by version 2' }),
  );
  await expect(area.getByRole('button', { name: /^Request refill/ })).toHaveCount(0);
  await film.show(heading('CLIP-24'));
  await film.click(back);
  await film.fill(area.getByLabel('Find cards'), 'CLIP-25');
  await film.show(heading('No matching cards'));
  await film.click(button(area, 'New card'));

  film.chapter('Decide when to ask and how many to bring');
  await film.fill(field('Card ID'), 'PAIR-7');
  await film.fill(field('Part number'), 'CLIP-25');
  await film.fill(field('Description (optional)'), 'Spring clip');
  await choice('Setup').selectOption('two');
  await film.show(choice('Setup'));
  await film.fill(field('Destination area'), 'Assembly');
  await film.fill(field('First bin'), 'B3');
  await film.fill(field('Second bin'), 'B3');
  await expect(field('Stock unit')).toHaveValue('EA');
  await film.show(field('Stock unit'));
  await film.fill(field('When this many remain'), '20');
  await film.fill(field('Replenish this many'), '20');
  await expect(choice('Supply action')).toHaveValue('move');
  await film.show(choice('Supply action'));
  await film.fill(field('Source area'), 'Stores');
  await film.fill(field('Lead days (optional)'), '2');
  await film.show(draft.locator('.kb-counts'));

  film.chapter('Check the design and fix the repeated bin');
  await choice('Card template').selectOption('write_on');
  await film.show(choice('Card template'));
  await choice('Band color').selectOption('violet');
  await film.show(choice('Band color'));
  await expect(choice('Pull card QR')).toHaveValue('refill');
  await film.show(choice('Pull card QR'));
  await film.show(draft.locator('.kb-place').filter({ hasText: 'B3 + B3' }));
  await film.fill(field('Change note (optional)'), 'Assembly B3 and B4 each hold 20 spring clips.');
  await film.click(save);
  await film.show(
    area.getByRole('alert').filter({ hasText: 'Choose two different bin locations.' }),
  );
  expect(writes).toEqual([]);
  await film.fill(field('Second bin'), 'B4');
  await choice('Preview side').selectOption('second');
  await film.show(choice('Preview side'));
  await expect(draft).toContainText('Assembly · B4');
  await expect(draft).toContainText('2 of 2');
  await film.show(draft.filter({ hasText: 'QR after release' }));
  await film.show(area.getByText(/^Saving creates a new version/));
  await film.click(save);
  await film.show(area.getByText(/^Version 1 saved\./));
  await film.show(area.locator('.kb-code').filter({ hasText: code }));

  film.chapter('Fit one pull card and two labels on a sheet');
  await film.click(button(area, 'Preview labels'));
  const template = choice('Template');
  const size = choice('Cut size');
  const totals = area.locator('.kb-totals');
  const tickets = area.locator('.kb-print-preview .kb-ticket');
  await expect(template).toHaveValue('both');
  await film.show(template);
  await size.selectOption('large');
  await film.show(size);
  await film.show(totals.filter({ hasText: '1 card ID · 3 pieces · 2 sheets' }));
  await size.selectOption('standard');
  await film.show(size);
  await expect(field('Copies')).toHaveValue('1');
  await film.show(totals.filter({ hasText: '1 card ID · 3 pieces · 1 sheet' }));
  await expect(choice('Paper')).toHaveValue('letter');
  await film.show(choice('Paper'));
  await expect(tickets).toHaveCount(3);
  await expect(tickets.locator('.kb-part')).toHaveText(['CLIP-25', 'CLIP-25', 'CLIP-25']);
  await expect(tickets.locator('.kb-place')).toHaveText([
    'Assembly · B3 + B4',
    'Assembly · B3',
    'Assembly · B4',
  ]);
  await expect(tickets.locator('.kb-bottom b')).toHaveText([code, code, code]);
  await expect(tickets.getByRole('img', { name: code, exact: true })).toHaveCount(3);
  const pull = tickets.first();
  await expect(pull.locator('.kb-counts strong')).toHaveText(['20 EA', '20 EA']);
  await expect(pull.locator('.kb-order').first()).toContainText('Stores · 2 days');
  await expect(pull.locator('.kb-pencil')).toContainText('Job or move');
  await film.show(pull);
  await film.show(tickets.nth(1).filter({ hasText: '1 of 2' }));
  await film.show(tickets.nth(2).filter({ hasText: '2 of 2' }));
  // Use the actual text on each of the two released labels as the scanner input.
  const fromB3 = await tickets.nth(1).locator('.kb-bottom b').innerText();
  const fromB4 = await tickets.nth(2).locator('.kb-bottom b').innerText();
  await template.selectOption('second');
  await film.show(template);
  await expect(tickets).toHaveCount(1);
  await film.show(tickets.filter({ hasText: 'Assembly · B4' }));
  await template.selectOption('both');
  await expect(tickets).toHaveCount(3);
  await film.show(template);
  await film.show(totals.getByText(/Letter portrait · 100% actual size/));
  await film.click(button(area, 'Print or save PDF'));
  await expect
    .poll(printedSheets)
    .toEqual([
      [
        'Pull card · Two bins · ' + code,
        'Bin label · Two bins · ' + code,
        'Bin label · Two bins · ' + code,
      ],
    ]);
  expect(writes).toEqual(['saved']);
  const printState = area.locator('.kb-print-state');
  await film.show(printState.getByText('Print due', { exact: true }));
  await film.click(button(area, 'Confirm printed'));
  await expect(printState.getByText('Printed', { exact: true })).toBeVisible();
  await film.show(area.getByText(/^Printing confirmed\./));
  await film.click(button(area, 'Confirm labels placed'));
  await expect(area.getByText('Label placement confirmed.', { exact: true })).toBeVisible();
  await film.show(area.locator('.kb-facts').getByText('Placed', { exact: true }));

  film.chapter('Request 20 clips when B3 runs out');
  await page.clock.setFixedTime(new Date('2026-12-28T15:00:00Z'));
  await film.click(back);
  await film.fill(scanner, fromB3);
  await film.click(open);
  await expect(area.getByText('Move · Version 1 · Two bins', { exact: true })).toBeVisible();
  await film.show(heading('CLIP-25'));
  await film.show(destination);
  await expect(counts.locator('b')).toHaveText(['20 EA', '20 EA']);
  await film.show(counts.filter({ hasText: 'When this many remain' }));
  await film.show(counts.filter({ hasText: 'Replenish this many' }));
  await film.show(area.getByText(/^This signal only tracks the refill/));
  await film.click(ask);
  await film.show(heading('Requested'));
  await film.show(firstRequest);

  film.chapter('Follow the same request from B4');
  await film.click(back);
  await film.fill(scanner, fromB4);
  await film.click(open);
  await film.show(firstRequest);
  await expect(ask).toHaveCount(0);
  await expect(button(area, 'Revise card')).toBeDisabled();
  expect(writes).toEqual(['saved', 'kanban_printed', 'labels_confirmed', 'requested']);
  await film.show(area.getByText(/^One open request covers both bins/));
  const cancel = area.getByText('Cancel this request', { exact: true });
  await film.click(cancel);
  await expect(button(area, 'Cancel request')).toBeDisabled();
  await film.show(field('Reason'));
  await film.click(cancel);
  await film.show(area.locator('.kb-facts').getByText('Stores · 2 days', { exact: true }));
  await film.click(button(area, 'Mark move arranged'));
  await film.show(heading('Move arranged'));

  film.chapter('Put away 18 clips and track the missing two');
  await page.clock.setFixedTime(new Date('2026-12-30T15:00:00Z'));
  const amount = field('Amount placed now (EA)');
  const place = button(area, 'Record placement');
  const balance = area.locator('.kb-balance');
  const result = area.getByRole('article').filter({ hasText: 'PAIR-7' });
  await expect(heading('CLIP-25')).toBeVisible();
  await expect(destination).toBeVisible();
  await expect(counts.filter({ hasText: 'Replenish this many' })).toContainText('20 EA');
  await film.show(firstRequest);
  await film.fill(amount, '18');
  await expect(confirm).toBeDisabled();
  await film.show(area.getByText('After placement · 2 EA still needed', { exact: true }));
  await film.click(place);
  await expect(heading('Verify the original save')).toBeVisible();
  expect(placements).toHaveLength(1);
  expect(writes.at(-1)).toBe('partly_refilled');
  const submitted = area.getByRole('heading', {
    level: 3,
    name: /^Refill · PAIR-7 · Version 1 · 18 EA$/i,
  });
  const requestId = area.getByText('Request ID · ' + placements[0].id, { exact: true });
  await expect(requestId).toBeVisible();
  await expect(place).toHaveCount(0);
  await film.show(submitted);
  await film.click(button(area, 'Verify original save'));
  await expect(heading('Save confirmed')).toBeVisible();
  await expect(area.getByRole('status')).toHaveText('Partial refill recorded · PAIR-7/1/1');
  await expect(submitted).toBeVisible();
  await expect(requestId).toBeVisible();
  expect(placements).toEqual([placements[0], placements[0]]);
  expect(writes.filter((outcome) => outcome === 'partly_refilled')).toHaveLength(1);
  await film.click(button(area, 'Continue'));
  await expect(firstRequest).toBeVisible();
  await expect(amount).toHaveValue('');
  await expect(button(area, 'Discard old entry')).toHaveCount(0);
  await expect(confirm).toBeEnabled();
  await expect(balance).toContainText('18 of 20 EA placed');
  await expect(heading('Move arranged')).toBeVisible();
  await film.show(balance.filter({ hasText: '2 EA still needed' }));
  await film.click(back);
  await film.click(button(area, 'Open refills'));
  await expect(result).toHaveCount(1);
  await expect(result).toContainText('Assembly · B3 + B4');
  await expect(result).toContainText('18 of 20 EA placed');
  await film.show(result.filter({ hasText: '2 EA still needed' }));
  await film.click(button(area, 'PAIR-7'));

  film.chapter('Finish the same request and check both placements');
  await page.clock.setFixedTime(new Date('2026-12-30T17:00:00Z'));
  await film.show(firstRequest);
  await expect(amount).toHaveValue('');
  await expect(confirm).toBeEnabled();
  await film.show(balance.filter({ hasText: '2 EA still needed' }));
  await film.fill(amount, '20');
  await expect(place).toBeDisabled();
  await expect(confirm).toBeDisabled();
  await film.show(area.getByText('Only 2 EA still needed. Check the count.', { exact: true }));
  await film.fill(amount, '2');
  await film.show(area.getByText('This amount completes the refill.', { exact: true }));
  await film.click(place);
  await film.show(heading('Refilled'));
  await film.show(balance.filter({ hasText: '20 of 20 EA placed' }));
  await film.click(area.getByText('Recent refill activity · 4', { exact: true }));
  const events = area.getByRole('table');
  await expect(events.locator('tbody tr td:nth-child(3)')).toHaveText(['1', '1', '1', '1']);
  await expect(events.locator('tbody tr td:nth-child(4)')).toHaveText([
    'Refilled',
    'Partly refilled',
    'Reordered',
    'Requested',
  ]);
  await film.show(events.getByText('+18 EA', { exact: true }));
  await film.show(events.getByText('+2 EA', { exact: true }));
  await film.show(events);
  await film.click(back);
  await film.click(button(area, 'Open refills'));
  await expect(result).toHaveCount(0);
  await film.show(heading('No open refills'));
  await film.click(button(area, 'Cards'));
  await expect(result).toContainText('Refilled');
  await expect(result).toContainText('Assembly · B3 + B4');
  await film.show(result);
  expect(placements).toHaveLength(3);
  expect(placements[2].id).not.toBe(placements[0].id);
  expect(writes).toEqual([
    'saved',
    'kanban_printed',
    'labels_confirmed',
    'requested',
    'reordered',
    'partly_refilled',
    'refilled',
  ]);
};
