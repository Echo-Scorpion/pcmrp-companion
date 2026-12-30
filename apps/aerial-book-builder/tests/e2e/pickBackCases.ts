import { expect, test } from '@playwright/test';
import type {
  PickCommand,
  PickHistory,
  PickSheetQuery,
  PickSheetResponse,
} from '../../src/service/generated/types.gen';
import { guideJobId, registerDispatchFixture } from './dispatchFixture';
import { createExcessPickFixture, createPickFixture } from './guidePickFixture';
import { pilotFor } from './pilotFixture';

const first = 'WO-0000000000001042';

// A staged lot on the second page, behind 25 small setup charges.
function stagedSheet(sheet: PickSheetResponse, page: number, issued: boolean) {
  const [job] = sheet.plan.jobs;
  const [row] = sheet.plan.rows;
  const total = issued ? 28 : 27;
  const events = Array.from({ length: total }, (_, index): PickHistory => {
    const n = index + 1;
    const charge = n > 2 && n < 28;
    return {
      revision: String(n),
      generation_id: sheet.generation_id,
      actor: sheet.context.actor_sid,
      recorded_at: '2026-12-24T13:' + (10 + n) + ':00Z',
      open_quantity: n === (issued ? 28 : 2) ? '3' : '0',
      reversible: n === total,
      reversed_by: null,
      movement: {
        action: charge ? 'charge' : n === 1 ? 'gather' : n === 2 ? 'stage' : 'issue',
        job_id: job.job_id,
        job_digest: job.job_digest,
        part_number: charge ? job.part_number : row.part_number,
        quantity: charge ? '0' : '3',
        unit: charge ? '' : row.unit,
        line_id: charge ? null : row.line_id,
        area: charge ? null : row.area,
        bin: charge ? '' : row.bin,
        lot: charge ? null : 'L-7',
        serial: null,
        scan_id: null,
        stock_change: n === 1 ? '-3' : '0',
        reference: n === 2 ? '1' : n === 28 ? '2' : null,
        reason: charge ? 'Setup' : null,
        charge_type: charge ? 'overhead' : null,
        value: charge ? '0.01' : null,
      },
    };
  }).reverse();
  sheet.revision = String(total);
  sheet.plan.journal = { page, pages: 2, total, view: 'all' };
  sheet.plan.history = events.slice((page - 1) * 25, page * 25);
  job.wip_value = '0.25';
  job.unpriced = issued;
  job.receivable = issued ? '3' : '0';
  Object.assign(row, {
    free: '0',
    remaining: '2',
    suggested: '0',
    staged: issued ? '0' : '3',
    issued: job.receivable,
    wip: job.receivable,
    trace: [issued ? 'Lot L-7 / #28 · 3 EA' : 'Lot L-7 / #2 · 3 EA'],
  });
  return sheet;
}

export function pickBackCases() {
  test('Pick Lists follows keyboard focus and corrects the open balance before returning material @systems @unattended', async ({
    page,
  }) => {
    await pilotFor(page, ['dispatch', 'picking']);
    const fixture = createExcessPickFixture();
    const commands: PickCommand[] = [];
    await page.exposeFunction(
      '__pickFixture',
      (
        params: Record<string, string>,
        source: Pick<PickSheetResponse, 'generation_id' | 'context'>,
      ) => {
        if (params.path === '/picking/command')
          commands.push(JSON.parse(params.body) as PickCommand);
        return fixture(params, source);
      },
    );
    await page.goto('/');
    const menu = page.getByRole('navigation', { name: 'Workflows' });
    const nav = (name: string) => menu.getByRole('button', { name, exact: true });
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const orders = page.getByRole('region', { name: 'Choose orders' });
    const build = button('Build pick sheet');
    const sheet = page.getByRole('region', { name: 'Pick sheet', exact: true });
    const entry = sheet.getByRole('region', { name: 'Record a movement' });
    const movement = entry.getByRole('combobox', { name: 'Movement', exact: true });
    const quantity = entry.getByLabel('Quantity (EA)', { exact: true });
    await nav('Pick Lists').click();
    await expect(build).toBeDisabled();
    await expect(build).toHaveAccessibleDescription(/Check one or more jobs/);
    await orders.getByRole('checkbox', { name: first, exact: true }).check();
    await build.press('Enter');
    await expect(sheet).toBeFocused();
    await button('Select CLIP-010 for ' + first + ' line 010 in Stores').press('Enter');
    await expect(movement).toBeFocused();
    await expect(movement).toHaveAccessibleDescription(/Stage #2.*1 EA open of 3 EA/);
    await quantity.fill('1.000001');
    await quantity.press('Enter');
    await expect(quantity).toBeFocused();
    await button('Record issue to WIP').click();
    await expect(quantity).toBeFocused();
    await expect(quantity).toHaveAttribute('aria-invalid', 'true');
    await expect(quantity).toHaveAccessibleDescription(/no greater than 1/);
    await quantity.fill('1');
    await expect(entry.getByRole('alert')).toHaveCount(0);
    expect(commands).toHaveLength(0);
    await movement.selectOption({ label: 'Put back #2 · 1 EA · Lot L-7' });
    const reason = entry.getByLabel('Reason', { exact: true });
    await reason.fill('Unused staged clip');
    await nav('Inventory').click();
    await nav('Back').click();
    await expect(reason).toHaveValue('Unused staged clip');
    await expect(quantity).toHaveValue('1');
    await button('Record put back').press('Enter');
    await expect(page.getByText('Recorded #4 for ' + first + '.', { exact: true })).toBeVisible();
    await expect(movement).toBeFocused();
    await button('Go to movement').press('Enter');
    await expect(movement).toBeFocused();
    await movement.selectOption({ label: 'Return from WIP #3 · 2 EA · Lot L-7' });
    await expect(quantity).toHaveAccessibleDescription(/Issue to WIP #3.*2 EA open of 2 EA/);
    await quantity.fill('1');
    await reason.fill('Unused issued clip');
    await button('Record return from WIP').press('Enter');
    await expect(page.getByText('Recorded #5 for ' + first + '.', { exact: true })).toBeVisible();
    await expect(entry).toContainText('1 in WIP');
    await expect(movement).toBeFocused();
    expect(
      commands.map(({ job_id, move }) => [job_id, move.action, move.reference, move.quantity]),
    ).toEqual([
      [first, 'put_back', '2', '1'],
      [first, 'return', '3', '1'],
    ]);
    await button('Change orders').press('Enter');
    await expect(orders).toBeFocused();
    await expect(orders.getByRole('checkbox', { name: first, exact: true })).toBeChecked();
  });

  test('Pick Lists keeps staged material out of WIP after a refused issue, then confirms a single retry @systems @unattended', async ({
    page,
  }) => {
    await pilotFor(page, ['dispatch', 'picking']);
    const fixture = createPickFixture();
    const sent: PickCommand[] = [];
    let accepted = false;
    await page.exposeFunction(
      '__pickFixture',
      (
        params: Record<string, string>,
        source: Pick<PickSheetResponse, 'generation_id' | 'context'>,
      ) => {
        if (params.path === '/picking/command') {
          sent.push(JSON.parse(params.body) as PickCommand);
          if (sent.length === 1) return { error: 'stale_pick' };
          accepted = true;
          return { contract: 'companion-v1', context: source.context, revision: '28' };
        }
        const query = JSON.parse(params.body) as PickSheetQuery;
        const response = fixture(params, source);
        return 'plan' in response
          ? stagedSheet(response, query.journal?.page ?? 1, accepted)
          : response;
      },
    );
    await page.goto('/');
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const entry = page.getByRole('region', { name: 'Record a movement' });
    const history = page.getByRole('region', { name: 'Recorded movements' });
    const receipt = page.getByText('Recorded #28 for ' + first + '.', { exact: true });
    const pending = /3 staged · 0 in WIP/;
    await page
      .getByRole('navigation', { name: 'Workflows' })
      .getByRole('button', { name: 'Pick Lists', exact: true })
      .click();
    await page.getByRole('checkbox', { name: first, exact: true }).check();
    await button('Build pick sheet').click();
    await expect(entry).toContainText(pending);
    await button('Show older entries').click();
    await button('Record issue to WIP').click();
    await expect(page.getByText(/The job, source or stock changed/)).toBeVisible();
    await expect(receipt).toHaveCount(0);
    await expect(button('Retry same entry')).toHaveCount(0);
    await button('Refresh sheet').click();
    await expect(entry).toContainText(pending);
    await expect(receipt).toHaveCount(0);
    await expect(history.getByText('Issue to WIP #2', { exact: true })).toHaveCount(0);
    expect(sent).toHaveLength(1);
    await button('Show older entries').click();
    await button('Record issue to WIP').click();
    await expect(receipt).toBeVisible();
    await expect(entry).toContainText(/0 staged · 3 in WIP/);
    await expect(history.getByText('Issue to WIP #2', { exact: true })).toHaveCount(1);
    expect(sent).toHaveLength(2);
    for (const command of sent) {
      expect(command).toMatchObject({
        job_id: first,
        expected_revision: '27',
        move: { action: 'issue', quantity: '3', reference: '2' },
      });
    }
  });

  test('Pick Lists keeps a pending issue across Inventory and Back before opening a different My Work job @systems @unattended', async ({
    page,
  }) => {
    await page.clock.install();
    await pilotFor(page, ['dispatch', 'picking']);
    await registerDispatchFixture(page);
    const primary = createPickFixture();
    const other = createPickFixture({
      job_id: guideJobId,
      part_number: 'KIT-08',
      revision: 'C',
      quantity: '8',
      required_on: '2026-10-16',
      released_at: '2026-10-14T14:00:00Z',
      completed_at: null,
    });
    const requests: string[] = [];
    const issues: Record<string, string>[] = [];
    let canOpen = true;
    let checkGate: Promise<void> | undefined;
    await page.exposeFunction(
      '__pickFixture',
      async (
        params: Record<string, string>,
        source: Pick<PickSheetResponse, 'generation_id' | 'context'>,
      ) => {
        requests.push(params.path);
        if (params.path === '/picking/command') {
          issues.push(params);
          // The first issue posted, but its reply lost the receipt number.
          return {
            contract: 'companion-v1',
            context: source.context,
            revision: issues.length === 1 ? '' : '28',
          };
        }
        const query = JSON.parse(params.body) as PickSheetQuery;
        if (query.job_ids?.[0] === guideJobId) {
          const next = other(params, source);
          if ('plan' in next) {
            next.plan.jobs[0].remaining_output = '8';
            next.plan.jobs[0].can_open_work = canOpen;
            await checkGate;
          }
          return next;
        }
        const result = primary(params, source);
        return 'plan' in result
          ? stagedSheet(result, query.journal?.page ?? 1, issues.length > 0)
          : result;
      },
    );
    await page.addInitScript(() => {
      window.print = () => {
        document.documentElement.dataset.pickPrinted = 'yes';
      };
    });
    await page.goto('/');
    const menu = page.getByRole('navigation', { name: 'Workflows' });
    const nav = (name: string) => menu.getByRole('button', { name, exact: true });
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const sheet = page.getByRole('region', { name: 'Pick sheet', exact: true });
    const line = sheet.getByRole('searchbox', { name: 'Find a line', exact: true });
    const area = sheet.getByRole('combobox', { name: 'Area', exact: true });
    const outstanding = sheet.getByRole('checkbox', { name: 'Still to gather' });
    const older = page.getByRole('heading', { name: /Page 2 of 2/ });
    const retry = button('Retry same entry');
    await nav('Pick Lists').click();
    await page.getByRole('checkbox', { name: first, exact: true }).check();
    await button('Build pick sheet').click();
    await line.fill('A-12');
    await area.selectOption('STORES');
    await outstanding.check();
    await button('Show older entries').click();
    await expect(older).toBeVisible();
    await expect(button('Correct a picking error')).toBeVisible();
    await button('Record issue to WIP').click();
    await expect(retry).toBeEnabled();
    await expect(button('Change orders')).toBeDisabled();
    const count = requests.length;
    await nav('Inventory').click();
    await page.getByRole('textbox', { name: 'Search inventory' }).fill('FAB');
    await page.clock.fastForward(31_000);
    await expect(retry).toBeHidden();
    await nav('Back').click();
    await expect(line).toHaveValue('A-12');
    await expect(area).toHaveValue('STORES');
    await expect(outstanding).toBeChecked();
    await expect(older).toBeVisible();
    await expect(retry).toBeEnabled();
    await button('Correct a picking error').click();
    await expect(page.getByRole('dialog')).toContainText('Correct a mistake');
    await page.keyboard.press('Escape');
    await nav('My Work').click();
    await button(guideJobId).click();
    await button('Pick materials').click();
    await expect(
      page.getByText('Confirm the movement for ' + first + ' before opening ' + guideJobId + '.', {
        exact: true,
      }),
    ).toBeVisible();
    expect(requests).toHaveLength(count);
    await button('Refresh sheet').click();
    await expect(
      sheet
        .getByRole('region', { name: 'Recorded movements' })
        .getByText('Issue to WIP #2', { exact: true }),
    ).toBeVisible();
    await expect(button('Change orders')).toBeDisabled();
    await retry.click();
    await expect(page.getByText('Recorded #28 for ' + first + '.', { exact: true })).toBeVisible();
    expect(issues).toHaveLength(2);
    expect(issues[0].commandId).toBeTruthy();
    expect(issues[1].commandId).toBe(issues[0].commandId);
    expect(issues[1].body).toBe(issues[0].body);
    expect(JSON.parse(issues[0].body) as PickCommand).toMatchObject({
      job_id: first,
      expected_revision: '27',
      move: { action: 'issue', quantity: '3', reference: '2' },
    });
    await button('Open ' + guideJobId).click();
    const lines = page.getByRole('region', { name: 'Pick sheet lines' });
    await expect(lines).toContainText(guideJobId);
    await expect(line).toHaveValue('');
    await line.fill('CLIP');
    const open = button('Open ' + guideJobId + ' in My Work');
    const checking = sheet.getByText('Checking My Work access…', { exact: true });
    const quantity = sheet.getByLabel('Quantity (EA)', { exact: true });
    const lot = sheet.getByLabel('Lot', { exact: true });
    await quantity.fill('2');
    await lot.fill('Lot in progress');
    await expect(open).toBeEnabled();
    const linkedCount = requests.length;
    await nav('Inventory').click();
    canOpen = false;
    let releaseCheck!: () => void;
    checkGate = new Promise<void>((resolve) => {
      releaseCheck = resolve;
    });
    try {
      await nav('Back').click();
      await expect(checking).toBeVisible();
      await expect(open).toHaveCount(0);
      await expect(quantity).toHaveValue('2');
      await expect(lot).toHaveValue('Lot in progress');
    } finally {
      releaseCheck();
      checkGate = undefined;
    }
    await expect(checking).toHaveCount(0);
    await expect(open).toHaveCount(0);
    await expect(lines).toContainText(guideJobId);
    await expect(line).toHaveValue('CLIP');
    expect(requests.slice(linkedCount)).toEqual(['/picking/sheet']);

    await nav('Inventory').click();
    canOpen = true;
    await nav('Back').click();
    await expect(open).toBeEnabled();
    await expect(quantity).toHaveValue('2');
    await expect(lot).toHaveValue('Lot in progress');
    expect(requests.slice(linkedCount)).toEqual(['/picking/sheet', '/picking/sheet']);
    expect(issues).toHaveLength(2);
    expect(await page.evaluate(() => document.documentElement.dataset.pickPrinted)).toBeUndefined();

    // An access change while hidden retires this workspace even if re-enabled later.
    await nav('Inventory').click();
    const settings = await page.evaluate(() => {
      const rollout = window.__pilotSettings!;
      const original = rollout.settings;
      rollout.settings = original.filter((row) => row.system !== 'picking');
      rollout.revision = '2';
      return original;
    });
    await page.clock.fastForward(31_000);
    await expect(nav('Pick Lists')).toHaveCount(0);
    await page.evaluate((original) => {
      window.__pilotSettings = { settings: original, revision: '3' };
    }, settings);
    await page.clock.fastForward(31_000);
    await expect(nav('Pick Lists')).toBeVisible();
    expect(requests).toHaveLength(linkedCount + 2);
    await nav('Pick Lists').click();
    await expect(page.getByRole('checkbox', { name: first, exact: true })).not.toBeChecked();
    await expect(sheet).toHaveCount(0);
  });
}
