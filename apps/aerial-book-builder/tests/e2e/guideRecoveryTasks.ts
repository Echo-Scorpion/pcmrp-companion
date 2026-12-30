import { expect, type Page } from '@playwright/test';
import type { recoveryTasksCaptions } from '../../src/service/guides/recoveryTasks';
import { printQueue } from '../../src/service/reportPrintTestFixtures';
import { button, home, nav, type GuideStories } from './guideMovie';
import { interruptedReceipt, recoveryFixture } from './recoveryTaskFixture';
import { mockQuoteService } from './supplierQuoteCases';
import { catalog, loadCatalog } from './supplierTermsFixture';

const review = (page: Page) => page.getByRole('dialog', { name: 'Review my work' });

async function interruptedGroup(page: Page) {
  await home(page);
  await recoveryFixture(page, 'binder');
  await nav(page, 'Work Orders').click();
  for (const [part, quantity] of [
    ['UTLN-TEST', '3'],
    ['COMP-TEST', '2'],
  ]) {
    await button(page, 'Search assemblies').click();
    await page.getByRole('option', { name: new RegExp(part) }).click();
    await page.getByRole('spinbutton', { name: 'Manual quantity', exact: true }).fill(quantity);
    await button(page, 'Add').click();
  }
  await button(page, 'Generate retained PDFs').click();
  await button(page, 'Print packet group').click();
  const panel = page.getByRole('region', { name: 'Print Work Order packet group', exact: true });
  await expect(
    panel.getByText('Retained group history loaded. Nothing was submitted or resumed.'),
  ).toBeVisible();
  await button(panel, 'Load Windows printers').click();
  await panel
    .getByRole('combobox', { name: 'Work Order printer', exact: true })
    .selectOption(printQueue);
  await panel.getByRole('checkbox', { name: /This queue accepts direct PDF/ }).check();
  // This is the local IndividualFixture only. Stop after one simulated attempt.
  await page.evaluate(() => {
    window.__individualScenario.groupFailure = 'uncertain';
  });
  await button(panel, 'Print 2 packets').click();
  await expect(panel.getByText('Submission uncertain', { exact: true })).toBeVisible();
  return panel;
}

export const recoveryTasksStories: GuideStories<typeof recoveryTasksCaptions> = {
  async 'recovery-task-receipt'(film, page) {
    const receipt = await interruptedReceipt(page);
    await home(page);
    await nav(page, 'Purchase orders').click();
    await button(page, 'Receive 000071').click();
    const form = page.getByRole('dialog', { name: 'Receive 000071' });
    await form.getByLabel('Quantity received').fill('3');
    await form.getByLabel('Packing slip').fill('S-095');
    await form.getByLabel('Received date').fill('2026-12-14');
    await form.getByLabel('Hold for inspection').check();
    await button(form, 'Receive into inspection').click();
    await expect(form.getByRole('alert').filter({ hasText: 'Do not post it again' })).toBeVisible();
    await expect(button(form, 'Receive into inspection')).toHaveCount(0);
    await film.show(form.getByText('Shared Companion · Posting unconfirmed', { exact: true }));

    // Reopen the same browser profile. The form is gone and the real device
    // reminder is now the only source of the original command ID.
    await home(page);
    await recoveryFixture(page, 'receipt');
    const dialog = review(page);
    await film.click(button(page, 'Review my work'));
    const row = dialog
      .getByRole('listitem')
      .filter({ hasText: 'Receipt reply missing on this device' });
    await expect(row).toContainText('Order 93');
    await film.show(row);
    await film.click(button(row, 'Check receipt'));
    await film.show(row.getByText(/Receiver 000120 matches the original command/));
    receipt.retainRevision();
    await film.click(button(row, 'View revision 18'));
    const revision = page.getByRole('dialog', { name: 'Order revision 18' });
    const line = revision.getByRole('region', { name: 'Receipt review 000071' });
    await expect(line).not.toContainText('Incomplete evidence');
    await film.show(line.getByText(/Receiver 000120 · Slip S-095 · 3 EA on Hold/));
    await film.click(button(revision, 'Close revision'));
    await film.click(button(page, 'Review my work'));
    await film.click(button(row, 'Check receipt'));
    await film.click(button(row, 'Remove verified reminder'));
    await film.show(row.getByText('Device reminder removed.'));
    await button(dialog, 'Refresh list').click();
    await expect(button(dialog, 'Refresh list')).toBeEnabled();
    await expect(button(dialog, 'Check receipt')).toHaveCount(0);
    receipt.check();
  },

  async 'recovery-task-binder'(film, page) {
    const panel = await interruptedGroup(page);
    const uncertain = panel.getByText('Submission uncertain', { exact: true });
    const next = button(panel, 'Continue 1 unattempted packet');
    await film.show(uncertain);
    await expect(next).toBeDisabled();
    await film.show(next);
    await film.click(panel.getByText(/^Physical binder checks · /));
    await film.click(button(panel, 'Refresh checks'));
    const packet = panel.getByRole('combobox', { name: 'Packet', exact: true });
    await expect(packet).toHaveValue('1');
    await expect(packet.locator('option:checked')).toHaveText('1. UTLN-TEST · 2 pages');
    await film.show(packet);
    await film.fill(panel.getByLabel('Checked by (initials)'), 'JR');
    const finding = panel.getByLabel('What was in the binder?');
    await finding.selectOption({ label: 'Some pages missing' });
    await film.show(finding);
    await film.fill(panel.getByLabel('Missing pages', { exact: true }), '2');
    const reason = panel.getByLabel('Reason to request a reprint');
    await reason.selectOption({ label: 'Paper jam' });
    await film.show(reason);
    await film.click(button(panel, 'Record binder check'));
    await expect(
      panel.getByText('Binder check recorded. Nothing was sent to the printer.'),
    ).toBeVisible();
    await film.click(button(panel, 'Refresh checks'));
    const entry = panel.getByRole('list', { name: 'Recorded binder checks' }).getByRole('listitem');
    await expect(entry).toContainText('Missing pages 2');
    await expect(entry).toContainText('Checked by JR');
    await expect(entry).toContainText('Reprint requested · Paper jam');
    await film.show(entry);
    await film.show(uncertain);
    await expect(next).toBeDisabled();
    const stats = await page.evaluate(() =>
      window.__individualFixture(
        'fixture.print.stats',
        {},
        window.__individualScenario,
        window.__inventoryScenario,
      ),
    );
    expect(stats).toMatchObject({ packetAttempts: 1, continuations: 0 });
    expect(
      await page.evaluate(() =>
        window.__inventoryRequests
          .filter((r) => r.params.path?.startsWith('/operations/binder-'))
          .map((r) => r.params.path),
      ),
    ).toEqual([
      '/operations/binder-history',
      '/operations/binder-check',
      '/operations/binder-history',
    ]);
  },

  async 'recovery-task-part-history'(film, page) {
    await mockQuoteService(page);
    await page.addInitScript(() => {
      const checked = '2026-12-15T16:45:00Z';
      window.__sourceCheckFixture = {
        captured: '2026-12-15T13:00:00Z',
        stale: false,
        check: {
          outcome: 'unchanged',
          checked_at: checked,
          last_success_at: checked,
          overdue: false,
        },
      };
    });
    await home(page);
    await recoveryFixture(page, 'part');
    const part = 'FAB-001';
    await loadCatalog(page, { ...catalog(part), captured_at: '2026-12-14T12:00:00Z', stale: true });
    const dialog = review(page);
    await film.click(button(page, 'Review my work'));
    await film.click(button(dialog, 'Part history'));
    await film.fill(dialog.getByRole('textbox', { name: 'Part number' }), part);
    await film.click(button(dialog, 'Find history'));
    const events = dialog.getByRole('region', { name: 'History results' }).getByRole('listitem');
    await expect(events).toHaveCount(4);
    await expect(events.last()).toContainText('Part Type assigned · CNC Plasma');
    await film.show(events.filter({ hasText: 'Move the mounting slots' }));
    await film.show(button(dialog, 'Open revision · Order 42 · Revision 3'));
    await film.show(events.filter({ hasText: 'On hand 6 → -2' }));
    await film.click(button(dialog, 'Current inventory'));
    const details = page.getByRole('complementary', { name: 'Part details' });
    await film.click(button(details, 'Request quote for ' + part));
    await film.click(button(page, 'Check catalog'));
    const quote = page
      .locator('details')
      .filter({ has: page.getByText('Quote readiness', { exact: true }) });
    await expect(quote.locator('summary')).toContainText('1 stale');
    await film.click(quote.locator('summary'));
    await expect(quote).toContainText('PCMRP checked, data unchanged');
    await film.show(quote.getByRole('listitem').filter({ hasText: 'FAB-001 · Stale' }));

    await film.click(nav(page, 'Book Builder'));
    await film.click(page.getByRole('checkbox', { name: 'Select Sales Order SO1', exact: true }));
    const units = page.getByRole('region', { name: 'Reviewed units' });
    const drawings = button(units, 'Check drawings');
    await expect(drawings).toBeEnabled();
    await page.evaluate(() => {
      window.__libraryScenario.generation = 'e'.repeat(64);
    });
    await film.click(drawings);
    const result = units.getByRole('status').filter({ hasText: 'Different drawing set published' });
    await expect(result).toContainText('Missing 1');
    await film.show(result);
    await expect(units.getByLabel('I accept these warnings')).not.toBeChecked();
  },

  async 'recovery-task-handoff'(film, page) {
    await home(page);
    await page.evaluate(() => {
      window.__inventoryScenario.forbidden = true;
    });
    await button(page, 'Refresh').click();
    const advice = page.getByRole('complementary', { name: 'Shared data warning' });
    await expect(advice).toContainText('OP-ACCESS');
    await film.show(advice);

    // A new page resets the synthetic access refusal. No enrollment changes.
    await home(page);
    await recoveryFixture(page, 'handoff');
    const version = page.getByRole('button', { name: /^Companion version / });
    const running = (await version.getAttribute('aria-label'))!.split(' ')[2].split(',')[0];
    const [major, minor, patch] = running.split('.');
    const download = [major, minor, Number(patch) + 1].join('.');
    await page.evaluate((targetVersion) => {
      window.__desktopUpdateFixture = {
        channel: 'stable',
        state: 'waiting',
        checkedUtc: '2026-12-07T16:50:00.0000000Z',
        targetVersion,
      };
    }, download);
    await film.click(version);
    const updates = page.getByRole('dialog', { name: 'Companion updates' });
    await expect(updates).toContainText('Update downloaded');
    await expect(updates).toContainText(download);
    const windows = updates.getByRole('region', { name: 'Open windows for this Windows sign-in' });
    await expect(windows).toContainText('This window');
    await film.show(windows);
    await film.show(button(windows, 'Return to UTEM-Practice'));
    await film.click(button(updates, 'Close updates'));
    await film.click(button(page, 'Review my work'));
    const dialog = review(page);
    await film.click(button(dialog, 'Recovery readiness'));
    await film.show(dialog.locator('dd').filter({ hasText: 'Database base backup' }));
    const exercise = dialog.locator('dd').filter({ hasText: 'Isolated exercise' });
    await expect(exercise).toContainText('Database · Retained documents');
    await film.show(exercise);
    await expect(dialog.locator('dt').last()).toHaveText('Independent source restore');
    const source = dialog.locator('dd').last();
    await expect(source).toHaveText('Unknown');
    await film.show(source);
    await film.click(dialog.getByText('How to interpret these checks', { exact: true }));
    await film.show(dialog.getByText(/A single package can be recent/));
  },
};
