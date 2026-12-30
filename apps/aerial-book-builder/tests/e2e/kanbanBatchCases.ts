import { expect, test, type Page } from '@playwright/test';
import type { CardPage } from '../../src/service/kanbanClient';
import type { KanbanBulk } from '../../src/service/generated/types.gen';
import { button, home, nav } from './guideMovie';
import { leanGuideHandler } from './leanGuideFixture';
import { pilotFor } from './pilotFixture';

async function selectHundred(page: Page, loseGrantOnLookup?: number, buying = false) {
  await pilotFor(page, ['kanban']);
  const base = leanGuideHandler();
  const writes: KanbanBulk[] = [];
  const lookups: number[] = [];
  const ids = Array.from({ length: 100 }, (_, i) => 'BIN-' + String(i + 1).padStart(3, '0'));
  await page.exposeFunction('__leanService', (path: string, raw: string, command?: string) => {
    const body = JSON.parse(raw);
    const reply = (data: object) => ({
      status: 200,
      data: { contract: 'companion-v1', context: body.expected_context, ...data },
    });
    if (path === '/lean/kanban-bulk' && command) {
      writes.push(body);
      return reply({
        reference: '100',
        outcome: 'saved',
        revision: '0',
        card_results: ids.map((key) => ({ key, previous: '2', version: '3' })),
      });
    }
    if (path !== '/lean/cards') throw Error('Unexpected request');
    const seed = base(path, JSON.stringify({ expected_context: body.expected_context }))
      .data as unknown as CardPage;
    const row = seed.items[0];
    const requested: string[] = body.card_ids ?? [];
    const offset = body.offset ?? 0;
    if (requested.length) {
      if (requested.length > 50 || !body.summary_only) throw Error('Invalid selection read');
      lookups.push(requested.length);
    }
    const group = requested.length ? requested : ids.slice(offset, offset + 20);
    const items = group.map((id) => ({
      ...row,
      has_supplier: buying,
      card: {
        ...row.card,
        card_id: id,
        order_quantity: '4',
        order_unit: buying && id === 'BIN-100' ? 'CASE' : 'BOX',
        ...(buying && {
          supplier: { email: 'old@example.invalid', currency: 'USD', price: '22' },
          design: { item_code: 'OLD-9', qr_target: 'supplier' },
        }),
      },
    }));
    const access =
      requested.length && lookups.length === loseGrantOnLookup
        ? { ...seed.access, policy: null }
        : seed.access;
    return reply({
      items,
      access,
      history: [],
      total: requested.length || 100,
      next_offset: requested.length || offset === 80 ? null : offset + 20,
    });
  });
  await home(page);
  await nav(page, 'Kanban').click();
  const area = page.locator('.kb-workspace');
  await button(area, 'Select all matching cards').click();
  await expect(area).toContainText('100 of 100 selected');
  await expect(button(area, 'Add to print queue')).toBeDisabled();
  await expect(button(area, 'Preview selected (100)')).toBeDisabled();
  await button(area, 'Edit selected').click();
  return { area, writes, lookups, ids };
}

export function kanbanBatchCases() {
  test('Kanban batch · 100 exact versions in one save with a type and description change @unattended', async ({
    page,
  }) => {
    const { area, writes, lookups, ids } = await selectHundred(page);
    await area.getByRole('combobox', { name: 'Card type', exact: true }).selectOption('make');
    await area.getByLabel('Description', { exact: true }).fill('Turned insert');
    await area.getByLabel('Source', { exact: true }).fill('Cell 4');
    await area.getByLabel('Change note').fill('Make inserts in the cell.');
    await expect(area.locator('.kb-batch section')).toHaveCount(100);
    await expect(area.locator('.kb-batch section').last()).toContainText('Turned insert');
    expect(writes).toHaveLength(0);
    await area
      .getByRole('checkbox', { name: /I checked all 100 · 100 cards with changes/ })
      .check();
    await button(area, 'Save selected versions').click();
    await expect(area).toContainText('Saved 100 versions');
    const results = area.getByRole('table', { name: 'Batch results' });
    await expect(results.getByRole('row')).toHaveCount(101);
    await expect(results.getByRole('row').last()).toContainText('BIN-100');
    await expect(results.getByRole('row').last().getByRole('cell')).toHaveText(['2', '3']);
    expect(lookups).toEqual([50, 50, 50, 50]);
    expect(writes).toHaveLength(1);
    expect(writes[0].expected_review).toBe(false);
    expect(writes[0].cards).toEqual(ids.map((key) => ({ key, version: '2' })));
    expect(writes[0].patch).toEqual({
      source_kind: 'make',
      description: 'Turned insert',
      source: 'Cell 4',
    });
  });

  test(
    'Kanban batch · change supplier, purchase packs, refill, area and both bins on 100 reviewed cards @unattended',
    { annotation: { type: 'purchasing-enabled' } },
    async ({ page }) => {
      test.slow();
      const { area, writes, lookups, ids } = await selectHundred(page, undefined, true);
      const field = (name: string) => area.getByLabel(name, { exact: true });
      const confirm = area.getByRole('checkbox', {
        name: /I checked all 100 · 100 cards with changes/,
      });
      await field('Source').fill('Supply West');
      await field('Purchase quantity').fill('3');
      await field('Change note').fill('Transfer to Bay 7');
      await expect(confirm).toBeDisabled();
      await expect(area.getByRole('alert')).toContainText('purchase unit');
      await field('Purchase unit').fill('PACK');
      await field('Trigger quantity · EA').fill('6');
      await field('Refill quantity · EA').fill('18');
      await field('Destination area').fill('Bay 7');
      await field('First bin').fill('B1');
      await field('Second bin').fill('b1');
      await expect(area.getByRole('alert')).toContainText('two different bin locations');
      await expect(confirm).toBeDisabled();
      await field('Second bin').fill('B2');
      await field('Lead days').fill('4');
      await area
        .getByRole('combobox', { name: 'Supplier contacts and prices' })
        .selectOption('replace');
      await field('Supplier email').fill('west@example.invalid');
      await field('Quoted price').fill('8.75');
      await field('Freight').fill('3.00');
      await expect(field('Currency')).toHaveValue('USD');
      const preview = area.locator('.kb-batch section');
      await expect(preview).toHaveCount(100);
      for (const index of [0, 49, 50, 99]) {
        const section = preview.nth(index);
        await expect(section).toContainText(ids[index] + ' · V2');
        await expect(section).toContainText('Supply West');
        await expect(section).toContainText('west@example.invalid');
        await expect(
          section.getByRole('row').filter({ hasText: 'Purchase unit' }).getByRole('cell'),
        ).toHaveText([index === 99 ? 'CASE' : 'BOX', 'PACK']);
        await expect(
          section.getByRole('row').filter({ hasText: 'Supplier item' }).getByRole('cell'),
        ).toHaveText(['OLD-9', '—']);
        await expect(
          section.getByRole('row').filter({ hasText: 'Second bin' }).getByRole('cell'),
        ).toHaveText(['A2', 'B2']);
      }
      await confirm.check();
      await field('Lead days').fill('5');
      await expect(confirm).not.toBeChecked();
      await field('Lead days').fill('4');
      expect(writes).toHaveLength(0);
      await confirm.check();
      await button(area, 'Save selected versions').click();
      await expect(area.getByRole('table', { name: 'Batch results' }).getByRole('row')).toHaveCount(
        101,
      );
      expect(lookups).toEqual([50, 50, 50, 50]);
      expect(writes).toHaveLength(1);
      expect(writes[0].cards).toEqual(ids.map((key) => ({ key, version: '2' })));
      expect(writes[0].patch).toEqual({
        source: 'Supply West',
        order_quantity: '3',
        order_unit: 'PACK',
        refill: '18',
        trigger: '6',
        lead_days: 4,
        area: 'Bay 7',
        bin: 'B1',
        second_bin: 'B2',
        supplier: {
          email: 'west@example.invalid',
          cc: [],
          bcc: [],
          links: [],
          price: '8.75',
          carriage: '3.00',
          currency: 'USD',
        },
      });
    },
  );

  test('Kanban batch · a lost policy on the second group prevents review and save @unattended', async ({
    page,
  }) => {
    const { area, writes } = await selectHundred(page, 2);
    await expect(area).toContainText('Your access or the Kanban policy changed.');
    await expect(button(area, 'Save selected versions')).toHaveCount(0);
    expect(writes).toHaveLength(0);
  });

  test('Kanban batch · access loss after review stops the full change before writing @unattended', async ({
    page,
  }) => {
    const { area, writes, lookups } = await selectHundred(page, 4);
    await area.getByLabel('Description', { exact: true }).fill('Turned insert');
    await area.getByLabel('Change note').fill('Review descriptions.');
    const confirmation = area.getByRole('checkbox', {
      name: /I checked all 100 · 100 cards with changes/,
    });
    await confirmation.check();
    await button(area, 'Save selected versions').click();
    await expect(area).toContainText('Your access or the Kanban policy changed.');
    await expect(confirmation).not.toBeChecked();
    expect(lookups).toEqual([50, 50, 50, 50]);
    expect(writes).toHaveLength(0);
  });
}
