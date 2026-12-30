import { expect, test, type Locator, type Page } from '@playwright/test';
import type { ProcedureResponse, ProceduresQuery } from '../../src/service/generated/types.gen';
import { button, home, nav } from './guideMovie';
import { leanGuideHandler } from './leanGuideFixture';
import { pilotFor } from './pilotFixture';

async function finder(page: Page, { reviewQueue = false, photo = true } = {}) {
  await pilotFor(page, ['procedures']);
  const base = leanGuideHandler();
  const reads: ProceduresQuery[] = [];
  const writes: string[] = [];
  await page.exposeFunction('__leanService', (path: string, raw: string, command?: string) => {
    if (command) writes.push(path);
    if (path !== '/lean/procedures') return base(path, raw, command);
    const query: ProceduresQuery = JSON.parse(raw);
    reads.push(query);
    const seed = base('/lean/procedure', JSON.stringify({ ...query, procedure_id: 'INS-10' }))
      .data as unknown as ProcedureResponse;
    const item = {
      ...seed.selected,
      station: 'Assembly',
      tags: ['Clip'],
      folder: 'Shop / Line',
      review_on: '2031-04-02',
      step_count: 2,
      requires_reverification: true,
      ...(reviewQueue && query.show === 'due' ? { review_on: '2025-01-08' } : {}),
      ...(reviewQueue && query.show === 'mine'
        ? { revision: '4', status: 'reviewing', signoffs: 2, approvals: 1 }
        : {}),
      ...(reviewQueue && query.show === 'approved'
        ? { revision: '4', status: 'approved', signoffs: 2, approvals: 2 }
        : {}),
      ...(query.finder
        ? {
            creator: 'Sam Rowan',
            writer: 'Pat Ellis',
            owner_name: 'Taylor West',
            header_colour: '#aabbcc',
          }
        : {}),
      ...(photo && query.thumbnails
        ? {
            thumbnail: {
              alt: 'Blue mark on fixture',
              mime: 'image/png',
              data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
            },
          }
        : {}),
    };
    return {
      status: 200,
      data: {
        contract: 'companion-v1',
        context: query.expected_context,
        items: query.search === 'no such step' ? [] : [item],
        next_offset: null,
        ...(query.directory ? { folder_codes: { 'FOLDER/1234567890ABCDEF1234': 'Shop' } } : {}),
      },
    };
  });
  await home(page);
  await nav(page, 'Procedures').click();
  const area = page.locator('.lean-area');
  await expect(button(area, 'Verify clip spacing')).toBeVisible();
  const menu = (name: string) => area.getByRole('combobox', { name, exact: true });
  return { area, menu, reads, writes };
}

async function checkApprovedTile(page: Page, tile: Locator) {
  await expect(tile).toContainText('Shop / Line');
  await expect(tile.getByText(/2 steps/)).toBeVisible();
  await expect(tile.getByText(/Training reassessment required/)).toBeVisible();
  await expect(tile).toHaveAccessibleDescription(
    /Shop \/ Line · Clip · 2 steps[\s\S]*Training reassessment required/,
  );
  for (const width of [961, 1440]) {
    await page.setViewportSize({ width, height: 680 });
    await expect(tile).toBeVisible();
    await expect
      .poll(() =>
        tile.evaluate(
          (b) => b.scrollWidth <= b.clientWidth + 1 && b.scrollHeight <= b.clientHeight + 1,
        ),
      )
      .toBe(true);
  }
}

test('Procedure finder · a card without a photo keeps its step count and training impact at both widths @unattended', async ({
  page,
}) => {
  const { area, menu, writes } = await finder(page, { photo: false });
  await menu('Show').selectOption('approved');
  await button(area, 'Pictures').click();
  const tile = button(area, 'Verify clip spacing');
  await expect(tile.locator('.sop-finder-preview')).toHaveText('INS-10');
  await expect(tile.locator('img')).toHaveCount(0);
  await expect(tile).toContainText(/Revision 3 · approved/i);
  await checkApprovedTile(page, tile);
  expect(writes).toEqual([]);
});

test('Procedure finder · distinguish a due edition, my partial review and the final approval @unattended', async ({
  page,
}) => {
  const { area, menu, reads, writes } = await finder(page, { reviewQueue: true });
  const active = menu('Show');
  const table = area.locator('.sop-catalog');
  await active.selectOption('due');
  await expect(table).toContainText('Review by 2025-01-08');
  await expect(table).toContainText(/3 · approved/i);
  await active.selectOption('mine');
  await expect(table).toContainText('1 of 2 signed');
  await expect(table).not.toContainText('2025-01-08');
  await active.selectOption('approved');
  await expect(table).toContainText(/4 · approved/i);
  await expect(table).toContainText('Review by 2031-04-02');
  await expect(table).not.toContainText('1 of 2 signed');
  expect(
    reads
      .filter(({ show }) => show === 'due' || show === 'mine' || show === 'approved')
      .map(({ show }) => show),
  ).toEqual(['due', 'mine', 'approved']);
  expect(writes).toEqual([]);
});

test('Procedure finder · combine revision, steps, types and color before changing layouts @unattended', async ({
  page,
}) => {
  const { area, menu, reads, writes } = await finder(page);
  await menu('Show').selectOption('approved');
  await area.getByRole('searchbox', { name: 'Find procedures' }).fill('blue & gauge');
  await area.locator('.sop-find summary').click();
  const controls = area.locator('.sop-criteria');
  const text = (name: string) => controls.getByRole('textbox', { name, exact: true });
  await menu('Sort by').selectOption('title_desc');
  await text('Folder').fill('Shop');
  await menu('Folder scope').selectOption('tree');
  await text('Tag').fill('Clip');
  await text('Station').fill('Assembly');
  await text('Created by').fill('Sam');
  await text('Revision writer').fill('Pat');
  await text('Accountable owner').fill('Taylor');
  for (const name of ['Advanced', 'Tracked', 'Checks', 'Videos', 'Search steps only'])
    await controls.getByRole('checkbox', { name, exact: true }).check();
  await menu('Filter dates by').selectOption('review');
  await controls.getByLabel('Start date', { exact: true }).fill('2031-04-02');
  await controls.getByLabel('End date', { exact: true }).fill('2031-04-01');
  await expect(area.getByRole('alert')).toContainText('Choose an end date');
  await expect(button(area, 'Verify clip spacing')).toHaveCount(0);
  await controls.getByLabel('End date', { exact: true }).fill('2031-04-02');
  await text('Exact header color').fill('#123');
  await expect(area.getByRole('alert')).toContainText('six hexadecimal digits');
  await text('Exact header color').fill('#aabbcc');
  await button(area, 'Pictures').click();
  const tile = button(area, 'Verify clip spacing');
  await expect(tile.getByAltText('Blue mark on fixture')).toBeVisible();
  await checkApprovedTile(page, tile);
  await expect(tile).toContainText('Pat Ellis');
  await expect(tile).toContainText('Accountable owner · Taylor West');
  const expected = {
    finder: true,
    show: 'approved',
    offset: 0,
    search: 'blue & gauge',
    steps_only: true,
    sort: 'title_desc',
    station: 'Assembly',
    folder: 'Shop',
    folder_scope: 'tree',
    tag: 'Clip',
    created_by: 'Sam',
    written_by: 'Pat',
    owned_by: 'Taylor',
    date_field: 'review',
    date_from: '2031-04-02',
    date_to: '2031-04-02',
    header_colour: '#aabbcc',
    kinds: ['advanced', 'tracked', 'checklist', 'video'],
  };
  expect(reads.at(-1)).toMatchObject({ ...expected, thumbnails: true });
  await button(area, 'List').click();
  await expect(area.locator('.sop-catalog')).toContainText('Sam Rowan');
  await expect(area.locator('.sop-catalog')).toContainText('Accountable owner · Taylor West');
  expect(reads.at(-1)).toMatchObject({ ...expected, thumbnails: false });
  await button(area, 'Reset filters').click();
  await expect.poll(() => reads.at(-1)?.header_colour).toBeUndefined();
  expect(reads.at(-1)?.owned_by).toBeUndefined();
  expect(
    reads.some((query) => query.date_to === '2031-04-01' || query.header_colour === '#123'),
  ).toBe(false);
  await area.getByRole('searchbox', { name: 'Find procedures' }).fill('no such step');
  await expect(area.getByText(/No matching procedures/)).toBeVisible();
  expect(writes).toEqual([]);
});

test('Procedure finder · transfer an approved parent folder to Pictures without losing its filters @unattended', async ({
  page,
}) => {
  const { area, reads, menu, writes } = await finder(page);
  await button(area, 'Browse folders').click();
  const folder = button(area.getByRole('navigation', { name: 'Folder list' }), 'Shop');
  await folder.click();
  await menu('Tag').selectOption('Clip');
  await menu('Station').selectOption('Assembly');
  await menu('Sort by').selectOption('changed');
  await area.getByRole('searchbox', { name: 'Search approved instructions' }).fill('clip');
  await button(area, 'Show approved results in Pictures').click();
  await expect(
    button(area, 'Verify clip spacing').getByAltText('Blue mark on fixture'),
  ).toBeVisible();
  expect(reads.at(-1)).toMatchObject({
    finder: true,
    show: 'approved',
    folder: 'Shop',
    folder_scope: 'tree',
    tag: 'Clip',
    station: 'Assembly',
    sort: 'recent',
    search: 'clip',
    thumbnails: true,
    offset: 0,
  });
  await button(area, 'List').click();
  await expect(area.locator('.sop-catalog')).toContainText('Shop / Line');
  await button(area, 'Browse folders').click();
  await expect(folder).toHaveAttribute('aria-pressed', 'true');
  await expect(menu('Station')).toHaveValue('Assembly');
  expect(writes).toEqual([]);
});
