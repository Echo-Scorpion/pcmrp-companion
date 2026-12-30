import { expect, test, type Page } from '@playwright/test';
import type { ProcedureResponse, SopOrganize } from '../../src/service/generated/types.gen';
import { button, home, nav } from './guideMovie';
import { leanGuideHandler } from './leanGuideFixture';
import { pilotFor } from './pilotFixture';

const bay = 'FOLDER/AAAAAAAAAAAAAAAAAAAA';
const line = 'FOLDER/1234567890ABCDEF1234';
const drill = 'FOLDER/BBBBBBBBBBBBBBBBBBBB';
const tools = 'FOLDER/CCCCCCCCCCCCCCCCCCCC';
const rack = 'Mill / Rack';
const child = rack + ' / Gauge';
const codes = { [bay]: 'Mill', [line]: rack, [drill]: child, [tools]: 'Mill / Tools' };

async function fixture(page: Page, conflict = false) {
  await pilotFor(page, ['procedures']);
  const base = leanGuideHandler();
  const changes: SopOrganize[] = [];
  let folders = [line, tools];
  let docs = ['A1', 'B2'];
  let promoted = false;
  let version = 1;
  const snapshot = () => version.toString(16).repeat(64);
  await page.exposeFunction('__leanService', (path: string, raw: string, command?: string) => {
    const request = JSON.parse(raw);
    const respond = (body: object) => ({
      status: 200,
      data: { contract: 'companion-v1', context: request.expected_context, ...body },
    });
    if (path === '/lean/sop-organize' && command) {
      changes.push(request);
      if (conflict || request.snapshot !== snapshot())
        return { status: 409, data: { error: 'sop_order_conflict' } };
      if (request.action === 'promote' && request.item === line) {
        folders = folders.filter((code) => code !== line);
        promoted = true;
      } else if (request.item === tools) folders = [tools, line];
      else if (request.item === 'B2') docs = ['B2', 'A1'];
      version++;
      return respond({
        outcome: 'reordered',
        reference: request.item,
        revision: String(version - 1),
      });
    }
    if (command) throw Error('An order change cannot revise a procedure.');
    if (path !== '/lean/procedures' || !request.directory) return base(path, raw, command);
    const seed = base('/lean/procedure', JSON.stringify({ ...request, procedure_id: 'INS-10' }))
      .data as unknown as ProcedureResponse;
    const records = [
      ['A1', 'Square fixture', rack],
      ['B2', 'Stop pin', rack],
      ['U3', 'Right edge', child],
      ['T5', 'Wheel check', 'Mill / Tools'],
    ].map(([procedure_id, title, folder]) => ({
      ...seed.selected,
      procedure_id,
      title,
      folder,
      revision: '3',
      approvals: 2,
      signoffs: 2,
      revision_note: 'Use the blue gauge.',
      changed_at: '2026-12-14T10:00:00Z',
    }));
    const layout = [bay, ...folders, ...(promoted ? [line] : [])].flatMap((id) =>
      id === line ? [line, ...docs, drill, 'U3'] : id === tools ? [id, 'T5'] : [id],
    );
    return respond({
      items: records,
      next_offset: null,
      folder_codes: codes,
      directory_order: {
        snapshot: snapshot(),
        paths: promoted ? { ...codes, [line]: 'Rack', [drill]: 'Rack / Gauge' } : codes,
        positions: Object.fromEntries(layout.map((key, i) => [key, i])),
      },
    });
  });
  await home(page);
  await nav(page, 'Procedures').click();
  const area = page.locator('.lean-area');
  await button(area, 'Browse folders').click();
  return { area, changes };
}

test('Procedure team order · keyboard, drag, nested promotion and refreshed release details @unattended', async ({
  page,
}) => {
  const { area, changes } = await fixture(page);
  const tree = area.getByRole('navigation', { name: 'Folder list' });
  const arrange = button(area, 'Arrange library');
  await arrange.click();
  await button(area, 'Mill').click();
  const earlier = button(area, 'Move earlier · Tools');
  await earlier.focus();
  await earlier.press('Enter');
  const list = area.getByRole('list', { name: 'Folders', exact: true }).getByRole('listitem');
  await expect(list.first()).toContainText('Tools');
  await expect(button(area, 'Move later · Tools')).toBeEnabled();
  await button(area, 'Rack').click();
  const documents = area
    .getByRole('list', { name: 'Procedures', exact: true })
    .getByRole('listitem');
  await expect(documents.first()).toContainText('Square fixture');
  await documents.nth(1).dragTo(documents.first());
  await expect(documents.first()).toContainText('Stop pin');
  await button(tree, 'Mill').click();
  await button(area, 'Move up one level · Rack').click();
  await expect(button(area, 'Move up one level · Rack')).toHaveCount(0);
  await expect(button(area, 'Rack')).toBeVisible();
  await button(area, 'Done').click();
  await expect(button(tree, 'Rack / Gauge')).toBeVisible();
  await expect(button(tree, rack)).toHaveCount(0);
  await button(area, 'Refresh').click();
  await button(tree, 'Rack').click();
  const entries = area.getByRole('list', { name: 'Approved instructions' }).getByRole('listitem');
  await expect(entries).toHaveCount(3);
  await expect(entries.first()).toContainText('Stop pin');
  await expect(entries.first()).toContainText('Revision note · Use the blue gauge.');
  await expect(entries.first()).toContainText('Approvals 2/2');
  await expect(entries.first()).toContainText('Saved folder · Mill / Rack');
  await expect(entries.last()).toContainText('Rack / Gauge');
  await area.getByRole('combobox', { name: 'Sort by' }).selectOption('number');
  await expect(entries.first()).toContainText('Square fixture');
  await area.getByRole('combobox', { name: 'Sort by' }).selectOption('team');
  await expect(entries.first()).toContainText('Stop pin');
  expect(changes).toMatchObject([
    { snapshot: '1'.repeat(64), action: 'before', item: tools, anchor: line },
    { snapshot: '2'.repeat(64), action: 'before', item: 'B2', anchor: 'A1' },
    { snapshot: '3'.repeat(64), action: 'promote', item: line },
  ]);
});

test('Procedure team order · conflict keeps both original branches and exposes refresh @unattended', async ({
  page,
}) => {
  const { area, changes } = await fixture(page, true);
  await button(area, 'Arrange library').click();
  await button(area, 'Mill').click();
  await button(area, 'Move up one level · Rack').click();
  await expect(area.getByRole('alert')).toContainText('A folder with that name is already there.');
  await button(area, 'Refresh').click();
  await expect(button(area, 'Rack')).toBeVisible();
  await expect(button(area, 'Tools')).toBeVisible();
  await button(area, 'Done').click();
  await expect(button(area, child)).toBeVisible();
  expect(changes).toHaveLength(1);
});
