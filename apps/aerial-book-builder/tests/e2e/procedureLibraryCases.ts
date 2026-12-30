import { createHash } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import type {
  ProcedureResponse,
  SaveProcedure,
  SopRouteScope,
} from '../../src/service/generated/types.gen';
import { button, home, nav } from './guideMovie';
import { leanGuideHandler, registerLeanFixture, attachPracticeDiagram } from './leanGuideFixture';
import { pilotFor } from './pilotFixture';
import { folderGrid, requestGrid } from './procedureDirectoryGrids';

const code = 'FOLDER/1234567890ABCDEF1234';

type BatchTrace = {
  reads: string[];
  scopes: SopRouteScope[];
  attempts: SaveProcedure[];
  recovery?: string[];
  copy?: boolean;
};

async function directory(page: Page, batch?: BatchTrace) {
  await pilotFor(page, ['procedures']);
  const base = leanGuideHandler();
  const drafts: SaveProcedure[] = [];
  const sites = batch?.copy ? ['Production', 'Stores'] : undefined;
  const people = ['Pat Ellis', 'Alex Bell', 'Sam Lee'].map((name, i) => ({
    name,
    sid: 'S-1-5-21-1-2-3-20' + (11 + i),
  }));
  await page.exposeFunction('__leanService', (path: string, raw: string, command?: string) => {
    const request = JSON.parse(raw);
    const seed = base('/lean/procedure', JSON.stringify({ ...request, procedure_id: 'INS-10' }))
      .data as unknown as ProcedureResponse;
    const records = ['INS-10', 'INS-11', 'INS-12', 'PREP-3'].map((procedure_id, n) => ({
      ...seed.selected,
      procedure_id,
      title: ['Verify clip spacing', 'Read the scale', 'Inspect the fixture', 'Stage the plugs'][n],
      tags: n < 2 ? ['Gauge'] : ['Fixture'],
      languages: n === 3 ? ['en'] : seed.selected.languages,
      step_count: 2,
      folder: n < 3 ? 'Production / Weld' : 'Stores',
    }));
    const response = (body: object) => ({
      status: 200,
      data: { contract: 'companion-v1', context: request.expected_context, ...body },
    });
    if (path === '/lean/procedures') {
      if (request.archive_check !== undefined) {
        if (
          !Array.isArray(request.archive_check) ||
          request.archive_check.length !== 1 ||
          request.archive_check[0] !== 0
        )
          throw Error('Only INS-10 was selected.');
        const snapshot = createHash('sha256').update(
          'INS-10\t' + records[0].revision + '\t' + (seed.held ? '1' : '0') + '\t\t\n',
        );
        return response({ items: [], next_offset: null, archive_snapshot: snapshot.digest('hex') });
      }
      return response({
        items: records,
        ...(sites ? { sites } : {}),
        next_offset: null,
        ...(request.directory
          ? {
              folder_codes: { [code]: 'Production / Weld' },
              ...(request.label_code
                ? { label_grid: request.label_code === 'REQUEST/SOP' ? requestGrid : folderGrid }
                : {}),
            }
          : {}),
      });
    }
    if (path === '/lean/sop-requests') return response({ items: [], next_offset: null });
    if (path === '/lean/sop-request' && command)
      return response({ outcome: 'requested', reference: 'REQUEST-18', revision: '1' });
    if (batch && path === '/lean/sop-reviewers') {
      const scope = request.scope as SopRouteScope;
      if (sites && !scope?.copy_from) return response({ sites, people });
      batch.scopes.push(scope);
      const original = records.find(
        (record) => record.procedure_id === scope.copy_from?.procedure_id,
      );
      return response({
        people,
        ...(sites && original
          ? {
              sites,
              copy_preview: {
                title: original.title,
                source_site: 'Production',
                destination_site: 'Stores',
                source: scope.copy_from,
                digest: (original.procedure_id === 'INS-10' ? 'a' : 'b').repeat(64),
                readers: 6,
                supervisors: 3,
                attachments: 0,
                policy_revision: '5',
              },
            }
          : {}),
        route: {
          rules: ['Stores review'],
          independent: true,
          unavailable: [],
          required:
            scope.procedure_id === 'INS-11' ? [people[1].sid, people[2].sid] : [people[1].sid],
        },
      });
    }
    const row = records.find((item) => item.procedure_id === request.procedure_id);
    if (row && path === '/lean/procedure') {
      const { procedure_id, folder, tags, title } = row;
      if (batch && request.check_library_holds === true) batch.reads.push(procedure_id);
      const latest =
        !batch && procedure_id === 'INS-12' ? { ...row, status: 'draft', revision: '4' } : row;
      const selected =
        request.revision === '4' && procedure_id === 'INS-12'
          ? latest
          : request.revision === '2'
            ? { ...row, revision: '2' }
            : row;
      return response({
        ...seed,
        ...(sites ? { sites, held: false } : {}),
        ...(batch && procedure_id !== 'INS-12' ? { approvers: [people[0]] } : {}),
        current: row,
        latest,
        selected,
        history: selected === row ? [row] : [row, selected],
        content: {
          ...seed.content,
          procedure_id,
          folder,
          tags,
          title,
          translations: row.languages.length === 1 ? [] : seed.content.translations,
        },
      });
    }
    if (row && path === '/lean/sop-word')
      return response({
        procedure_id: row.procedure_id,
        revision: row.revision,
        language: request.language,
        data: 'UEsDBA==',
      });
    if (path === '/lean/save-procedure' && command) {
      if (batch) {
        batch.attempts.push(request);
        if (batch.copy) {
          const reference = request.content.procedure_id;
          if (batch.recovery && reference === 'S-INS-10') {
            batch.recovery.push(command);
            if (batch.recovery.length === 1) {
              drafts.push(request);
              return { status: 503, data: { error: 'unavailable' } };
            }
          } else drafts.push(request);
          return response({ outcome: 'draft', revision: '1', reference });
        }
        if (batch.recovery && request.content.procedure_id === 'INS-10') {
          batch.recovery.push(command);
          if (batch.recovery.length === 1) {
            drafts.push(request);
            return { status: 503, data: { error: 'unavailable' } };
          }
          return response({ outcome: 'draft', revision: '4', reference: 'INS-10' });
        }
        if (request.content.procedure_id === 'INS-10')
          return { status: 409, data: { error: 'lean_hold' } };
      }
      drafts.push(request);
      return response({ outcome: 'draft', revision: '4', reference: request.content.procedure_id });
    }
    return base(path, raw, command);
  });
  await page.addInitScript(() => {
    if (window !== window.top) return;
    window.addEventListener(
      'DOMContentLoaded',
      () => {
        type Request = {
          method: string;
          params: { command: { action: string; language?: string } };
        };
        const desktop = window as unknown as {
          __TAURI_INTERNALS__: { invoke: (cmd: string, r: Request) => Promise<unknown> };
          exportPhases: string[];
        };
        desktop.exportPhases = [];
        const ipc = desktop.__TAURI_INTERNALS__,
          call = ipc.invoke.bind(ipc);
        ipc.invoke = async (cmd, r) => {
          if (cmd !== 'sidecar_call' || r?.method !== 'service.procedure.archive')
            return call(cmd, r);
          const { action, language } = r.params.command;
          desktop.exportPhases.push(language ? action + '-' + language : action);
          if (action === 'begin') return { id: 'a133d701-4c9c-42d3-9d12-eb812768d910' };
          if (action === 'choose') return { chosen: true };
          if (action === 'finish') return { saved: true };
          return { ok: true };
        };
      },
      { once: true },
    );
  });
  await home(page);
  await nav(page, 'Procedures').click();
  return drafts;
}

async function fit(page: Page, label: string) {
  const workspace = page.locator('.lean-area').first();
  await expect
    .poll(() => workspace.evaluate((node) => node.scrollWidth - node.clientWidth))
    .toBeLessThanOrEqual(1);
  if (process.env.COMPANION_LEAN_VISUAL === '1')
    await page.screenshot({ path: test.info().outputPath(label + '.png') });
}

test('Procedure site copies · review both sites and recover only the first new draft before continuing @unattended', async ({
  page,
}) => {
  const recovery: string[] = [];
  const batch: BatchTrace = { reads: [], scopes: [], attempts: [], recovery, copy: true };
  const drafts = await directory(page, batch);
  const area = page.locator('.lean-area');
  await button(area, 'Browse folders').click();
  for (const id of ['INS-10', 'INS-12', 'PREP-3'])
    await area.getByRole('checkbox', { name: new RegExp('Select ' + id) }).check();
  await button(area, 'Copy selected to another site').click();
  await expect(button(area, 'Preview site copies')).toBeDisabled();
  await area
    .getByRole('combobox', { name: 'Destination site', exact: true })
    .selectOption('Stores');
  await area.getByLabel('Subfolder (optional)').fill('Bench');
  await area.getByLabel('New ID prefix').fill('S-');
  await area.getByLabel('New procedure ID · INS-12').fill('ST-FIXTURE');
  await button(area, 'Preview site copies').click();
  await expect(area).toContainText('2 ready to copy · 1 skipped');
  const table = area.getByRole('table', { name: /Site copies/ });
  await expect(table).toContainText('Alex Bell');
  await expect(table).toContainText('6 eligible readers after approval');
  await expect(table).toContainText('ST-FIXTURE');
  await expect(table).toContainText('Check both sites, the destination folder and the new ID.');
  expect(batch.scopes.map((scope) => scope.procedure_id)).toEqual(['S-INS-10', 'ST-FIXTURE']);
  expect(batch.reads).toHaveLength(0);
  expect(batch.attempts).toHaveLength(0);
  await area.getByLabel('Reason for these revisions').fill('Start at the stores bench.');
  const send = button(area, 'Create destination drafts (2)');
  await expect(send).toBeDisabled();
  await area.getByRole('checkbox', { name: /I checked each new ID/ }).check();
  await fit(page, 'site-copy-review');
  await send.click();
  await button(area, 'Verify original save').click();
  await expect(area.getByText('Save confirmed')).toBeVisible();
  await button(area, 'Continue').click();
  await expect(area.getByRole('table', { name: 'Previous results' })).toContainText('S-INS-10');
  expect(recovery).toHaveLength(2);
  expect(recovery[1]).toBe(recovery[0]);
  expect(batch.attempts[1]).toEqual(batch.attempts[0]);
  expect(drafts).toHaveLength(1);
  await button(area, 'Review remaining procedures (1)').click();
  await button(area, 'Preview site copies').click();
  await expect(area.getByLabel('Reason for these revisions')).toHaveValue(
    'Start at the stores bench.',
  );
  await area.getByRole('checkbox', { name: /I checked each new ID/ }).check();
  await button(area, 'Create destination drafts (1)').click();
  await expect(area).toContainText('2 drafts created');
  expect(batch.reads).toEqual(['INS-10', 'INS-12']);
  expect(batch.scopes.map((scope) => scope.procedure_id)).toEqual([
    'S-INS-10',
    'ST-FIXTURE',
    'ST-FIXTURE',
  ]);
  expect(drafts.map((draft) => draft.content.procedure_id)).toEqual(['S-INS-10', 'ST-FIXTURE']);
  expect(drafts[0]).toMatchObject({
    expected_revision: '0',
    expected_status: null,
    site_copy: { source: { procedure_id: 'INS-10', revision: '3' }, reviewed: 'a'.repeat(64) },
    content: {
      folder: 'Stores / Bench',
      title: 'Verify clip spacing',
      tags: ['Gauge'],
      requires_reverification: true,
    },
    approvers: ['S-1-5-21-1-2-3-2012'],
  });
  expect(drafts[0].content.translations).toHaveLength(1);
  expect(drafts[1].site_copy?.reviewed).toBe('b'.repeat(64));
});

test('Procedure batch · review names, stations and paper settings without silently renaming translations @unattended', async ({
  page,
}) => {
  const drafts = await directory(page);
  const area = page.locator('.lean-area');
  await button(area, 'Browse folders').click();
  await area.getByRole('checkbox', { name: /Select INS-10/ }).check();
  await area.getByRole('checkbox', { name: /Select PREP-3/ }).check();
  await expect(button(area, 'Copy selected to another site')).toHaveCount(0);
  await button(area, 'Revise selected').click();
  await area.getByText('Titles, station and paper settings', { exact: true }).click();
  await area.getByLabel('Procedure titles').selectOption('individual');
  await area.getByLabel('Title · INS-10').fill('Check spacing');
  await area.getByLabel('Title · PREP-3').fill('Stage plugs 0041');
  await area.getByLabel('Station', { exact: true }).fill('Cell 6');
  await area.getByLabel('Cover sheet').selectOption('on');
  await area.getByLabel('Steps per page').selectOption('2');
  await area.getByLabel('Photo size').selectOption('full');
  await area.getByLabel('Header, footer and border').selectOption('teal');
  await button(area, 'Preview changes').click();
  await expect(area.locator('.pl-changes')).toContainText('Review the translated titles');
  await expect(area.locator('.pl-changes')).toContainText('Stage plugs 0041');
  await expect(area.locator('.pl-changes')).toContainText('Training reassessment required');
  expect(drafts).toHaveLength(0);
  await area.getByLabel('Reason for these revisions').fill('Move preparation to Cell 6.');
  await button(area, 'Send 1 for review').click();
  await expect(area.locator('.pl-review-count')).toContainText('1 sent for review');
  expect(drafts).toMatchObject([
    {
      expected_revision: '3',
      expected_status: 'approved',
      expect_no_holds: true,
      content: {
        procedure_id: 'PREP-3',
        title: 'Stage plugs 0041',
        station: 'Cell 6',
        requires_reverification: true,
        paper: { colour: 'teal', cover: true, steps_per_page: 2, full_images: true },
      },
    },
  ]);
});

test('Procedure batch · verify a lost reply and resume only eligible unsent drafts @unattended', async ({
  page,
}) => {
  const recovery: string[] = [];
  const batch: BatchTrace = { reads: [], scopes: [], attempts: [], recovery };
  const drafts = await directory(page, batch);
  const area = page.locator('.lean-area');
  await button(area, 'Browse folders').click();
  await area.getByRole('checkbox', { name: /Select INS-10/ }).check();
  await area.getByRole('checkbox', { name: /Select INS-12/ }).check();
  await button(area, 'Revise selected').click();
  await area.getByText('Titles, station and paper settings', { exact: true }).click();
  await area.getByLabel('Header, footer and border').selectOption('individual');
  await area.getByRole('checkbox', { name: 'Page border' }).check();
  await area.locator('input[type="color"][aria-label="Page border"]').fill('#123456');
  await button(area, 'Preview changes').click();
  await expect(area.locator('.pl-before').first()).toContainText('#123456');
  await area.getByLabel('Reason for these revisions').fill('Standardize the page border.');
  await button(area, 'Send 2 for review').click();
  await button(area, 'Verify original save').click();
  await expect(area.getByText('Save confirmed')).toBeVisible();
  await button(area, 'Continue').click();
  await expect(area.getByRole('table', { name: 'Previous results' })).toContainText('INS-10');
  expect(recovery).toHaveLength(2);
  expect(recovery[1]).toBe(recovery[0]);
  expect(batch.attempts[1]).toEqual(batch.attempts[0]);
  expect(drafts).toHaveLength(1);
  await button(area, 'Review remaining procedures (1)').click();
  await button(area, 'Preview changes').click();
  await expect(area.getByLabel('Reason for these revisions')).toHaveValue(
    'Standardize the page border.',
  );
  await expect(area.locator('.pl-changes li')).toHaveCount(1);
  await button(area, 'Send 1 for review').click();
  await expect(area.locator('.pl-review-count')).toContainText('2 sent for review');
  expect(drafts.map((row) => row.content.procedure_id)).toEqual(['INS-10', 'INS-12']);
  expect(drafts.every((row) => row.content.paper?.border_colour === '#123456')).toBe(true);
});

test('Approved folders · scan, shift select and review only eligible revisions @unattended', async ({
  page,
}) => {
  const drafts = await directory(page);
  const area = page.locator('.lean-area');
  await area.getByLabel('Scan station code or enter procedure ID').fill(code);
  await button(area, 'Open procedure').click();
  const weld = area.getByRole('button', { name: 'Production / Weld', exact: true });
  await expect(weld).toHaveAttribute('aria-pressed', 'true');
  await expect(area.getByRole('listitem')).toHaveCount(3);
  for (const width of [1440, 930, 700]) {
    await page.setViewportSize({ width, height: 850 });
    await fit(page, 'folders-' + width);
  }
  const folder = area.getByRole('combobox', { name: 'Folder', exact: true });
  await expect(weld).toBeHidden();
  await expect(folder).toHaveValue('Production / Weld');
  await folder.selectOption('Stores');
  await expect(area.getByRole('listitem')).toHaveCount(1);
  await folder.selectOption('Production / Weld');
  await expect(area.getByText('3 instructions', { exact: true })).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(folder).toBeHidden();
  await button(area, 'Folder QR label').click();
  await expect(area.getByText(code, { exact: true })).toBeVisible();
  await expect(area.locator('.pl-label svg')).toBeVisible();
  await button(area, 'Back').click();
  await area.getByRole('checkbox', { name: /Select INS-10/ }).check();
  await area.getByRole('checkbox', { name: /Select INS-12/ }).click({ modifiers: ['Shift'] });
  await expect(area.getByText('3 selected')).toBeVisible();
  await button(area, 'Revise selected').click();
  await area.getByLabel('Add tags').fill('Monthly');
  await area.getByLabel('Review date').selectOption('set');
  await area.getByLabel('Review by').fill('2027-02-03');
  await button(area, 'Preview changes').click();
  await expect(area.getByText(/A newer revision already exists/)).toBeVisible();
  await expect(button(area, 'Send 2 for review')).toBeDisabled();
  expect(drafts).toHaveLength(0);
  await area.getByLabel('Reason for these revisions').fill('Add to monthly review.');
  await expect(area.getByText('Reviewers · One supervisor', { exact: true })).toHaveCount(2);
  await fit(page, 'batch-review');
  await button(area, 'Send 2 for review').click();
  await expect(area.getByText('2 sent for review')).toBeVisible();
  expect(drafts.map((item) => item.content.procedure_id)).toEqual(['INS-10', 'INS-11']);
  for (const draft of drafts) {
    expect(draft.content.tags).toEqual(['Gauge', 'Monthly']);
    expect(draft.content.translations?.[0].language).toBe('es');
    expect(draft.content.requires_reverification).toBe(false);
    expect(draft.expect_no_holds).toBe(true);
    expect(draft.expected_revision).toBe('3');
    expect(draft.content.review_on).toBe('2027-02-03');
  }
});

test('Approved folders · check final reviewers, skip an overlap and continue after a late hold @unattended', async ({
  page,
}) => {
  const batch: BatchTrace = { reads: [], scopes: [], attempts: [] };
  const drafts = await directory(page, batch);
  const area = page.locator('.lean-area');
  await button(area, 'Browse folders').click();
  await area.getByRole('checkbox', { name: /Select INS-10/ }).check();
  await area.getByRole('checkbox', { name: /Select INS-12/ }).click({ modifiers: ['Shift'] });
  await button(area, 'Revise selected').click();
  await area.getByRole('combobox', { name: 'Folder', exact: true }).selectOption('set');
  await area.getByLabel('New folder').fill('Stores');
  await area.getByLabel('Add tags').fill('Monthly');
  await button(area, 'Preview changes').click();
  const entry = (id: string) => area.locator('.pl-changes li').filter({ hasText: id });
  await expect(entry('INS-10')).toContainText('Reviewers · Pat Ellis and Alex Bell');
  await expect(entry('INS-10')).toContainText('Stores review');
  await expect(entry('INS-11')).toContainText('more than two signatures');
  await expect(entry('INS-12')).toContainText('Adds required reviewer');
  await expect(area).toContainText('keep existing training qualifications');
  expect(batch.attempts).toEqual([]);
  await area.getByLabel('Reason for these revisions').fill('Group the monthly checks in Stores.');
  await page.setViewportSize({ width: 690, height: 770 });
  await fit(page, 'batch-approval-rules');
  await button(area, 'Send 2 for review').click();
  await expect(entry('INS-10')).toContainText('open hold');
  await expect(entry('INS-12')).toContainText('Revision 4 sent for review');
  await expect(area.locator('.pl-review-count')).toContainText(
    '1 sent for review · 0 ready · 2 skipped',
  );
  const expected = ['INS-10', 'INS-11', 'INS-12', 'INS-10', 'INS-12'];
  expect(batch.reads).toEqual(expected);
  expect(batch.scopes).toEqual(
    expected.map((procedure_id) => ({
      procedure_id,
      folder: 'Stores',
      tags: [procedure_id === 'INS-12' ? 'Fixture' : 'Gauge', 'Monthly'],
    })),
  );
  expect(batch.attempts).toHaveLength(2);
  expect(batch.attempts[0]).toMatchObject({
    approvers: ['S-1-5-21-1-2-3-2011', 'S-1-5-21-1-2-3-2012'],
    expect_no_holds: true,
    content: { procedure_id: 'INS-10', signoffs: 2, requires_reverification: false },
  });
  expect(drafts).toHaveLength(1);
  expect(drafts[0]).toMatchObject({
    approvers: ['S-1-5-21-1-2-3-2012'],
    expect_no_holds: true,
    content: {
      procedure_id: 'INS-12',
      folder: 'Stores',
      signoffs: 1,
      requires_reverification: false,
    },
  });
});

test('Approved folders · move into a nested folder from List and Pictures through the same review @unattended', async ({
  page,
}) => {
  const drafts = await directory(page);
  const area = page.locator('.lean-area');
  await button(area, 'Move to folder · INS-10').click();
  await expect(area.getByLabel('New folder')).toHaveValue('Production / Weld');
  await area.getByLabel('New folder').fill('Shop / Team / Bench');
  await button(area, 'Preview changes').click();
  await expect(area.getByText(/Shop \/ Team \/ Bench/).first()).toBeVisible();
  await button(area, 'Cancel').click();
  expect(drafts).toHaveLength(0);
  await button(area, 'Pictures').click();
  const tile = area.locator('.sop-picture-list article').filter({ hasText: 'Verify clip spacing' });
  await expect(tile).toContainText('Production / Weld');
  await button(tile, 'Move to folder · INS-10').click();
  await expect(area.getByLabel('New folder')).toHaveValue('Production / Weld');
  await area.getByLabel('New folder').fill('Shop / Team / Bench');
  await button(area, 'Preview changes').click();
  await area.getByLabel('Reason for these revisions').fill('Move the standard beside the bench.');
  await button(area, 'Send 1 for review').click();
  await expect(area.getByText('1 sent for review')).toBeVisible();
  expect(drafts).toHaveLength(1);
  expect(drafts[0]).toMatchObject({
    expected_revision: '3',
    expected_status: 'approved',
    expect_no_holds: true,
    content: { procedure_id: 'INS-10', folder: 'Shop / Team / Bench' },
  });
  await button(area, 'Done').click();
  await expect(tile).toContainText('Production / Weld');
});

test('Approved folders · review drag, archive all languages and keep selection on Back @unattended', async ({
  page,
}) => {
  const drafts = await directory(page);
  const area = page.locator('.lean-area');
  await button(area, 'Browse folders').click();
  const entry = area.getByRole('listitem').filter({ hasText: 'Verify clip spacing' });
  await entry.dragTo(area.getByRole('button', { name: 'Stores', exact: true }));
  await expect(area.getByLabel('New folder')).toHaveValue('Stores');
  await button(area, 'Cancel').click();
  expect(drafts).toHaveLength(0);
  await area.getByRole('checkbox', { name: /Select INS-10/ }).check();
  await area.getByRole('button', { name: /Open INS-10/ }).click();
  await expect(area.getByRole('heading', { name: 'Work instruction' })).toBeVisible();
  await button(area, 'Back').click();
  await expect(area.getByRole('checkbox', { name: /Select INS-10/ })).toBeChecked();
  await button(area, 'Export ZIP').click();
  await expect(area.getByText(/Saved the ZIP/)).toBeVisible();
  expect(
    await page.evaluate(() => (window as unknown as { exportPhases: string[] }).exportPhases),
  ).toEqual(['begin', 'content', 'word-en', 'word-es', 'choose', 'finish']);
  await area.getByRole('combobox', { name: 'Tag', exact: true }).selectOption('Fixture');
  await expect(area.getByRole('listitem')).toHaveCount(2);
  await expect(button(area, 'Export ZIP')).toHaveCount(0);
});

test('Approved folders · request label opens the missing-instruction form without a revision @unattended', async ({
  page,
}) => {
  await directory(page);
  const area = page.locator('.lean-area');
  await button(area, 'Browse folders').click();
  await button(area, 'Request QR label').click();
  await expect(area.getByText('REQUEST/SOP', { exact: true })).toBeVisible();
  await expect(area.locator('.pl-label svg')).toBeVisible();
  await button(area, 'Back').click();
  await button(area, 'Back').click();
  const scan = area.getByLabel('Scan station code or enter procedure ID');
  const requests = () =>
    page.evaluate(() =>
      window.__inventoryRequests
        .filter((row) => row.params.path === '/lean/sop-request')
        .map((row) => JSON.parse(String(row.params.body))),
    );
  await scan.fill('REQUEST/SOP');
  await scan.press('Enter');
  await expect(area.getByRole('heading', { name: 'Ask for a procedure' })).toBeVisible();
  await expect(button(area, 'Save request')).toBeDisabled();
  expect(await requests()).toEqual([]);
  await area.getByLabel('What do you need to do?').fill('Sort clips');
  await area.getByLabel('Station', { exact: true }).fill('Bench 8');
  await area.getByLabel('Why is this needed?').fill('Show how to identify the new pin.');
  await button(area, 'Save request').click();
  await expect(area.getByRole('status').filter({ hasText: 'REQUEST-18' })).toBeVisible();
  const submitted = await requests();
  expect(submitted).toHaveLength(1);
  expect(submitted[0]).toMatchObject({
    title: 'Sort clips',
    station: 'Bench 8',
    reason: 'Show how to identify the new pin.',
  });
  expect(submitted[0]).not.toHaveProperty('revision');
  expect(submitted[0]).not.toHaveProperty('procedure_id');
  await button(area, 'Back').click();
  await scan.fill('REQUEST/SOP');
  await scan.press('Enter');
  await expect(area.getByLabel('What do you need to do?')).toHaveValue('');
  expect(await requests()).toHaveLength(1);
});

test('Printed revision · read a specific reference without silently starting new work @unattended', async ({
  page,
}) => {
  await directory(page);
  const area = page.locator('.lean-area');
  const scan = area.getByLabel('Scan station code or enter procedure ID');
  await scan.fill('REV/INS-10/3');
  await scan.press('Enter');
  await expect(area.getByText('Printed reference · INS-10 · Revision 3')).toBeVisible();
  await expect(button(area, 'Return to job revision')).toHaveCount(0);
  await expect(button(area, 'Create revision')).toHaveCount(0);
  await expect(button(area, 'Assign task')).toHaveCount(0);
  await expect(area.getByRole('button', { name: 'Record checks' })).toHaveCount(0);
  await expect(area.getByRole('button', { name: 'Start checks' })).toHaveCount(0);
  await expect(area.getByRole('textbox', { name: 'Job', exact: true })).toHaveCount(0);
  await button(area, 'Open current station instruction').click();
  await expect(area.getByRole('textbox', { name: 'Job', exact: true })).toBeVisible();
  const lookups = await page.evaluate(() =>
    window.__inventoryRequests
      .filter((r) => r.params.path === '/lean/procedure')
      .map((x) => JSON.parse(String(x.params.body))),
  );
  expect(lookups[0]).toMatchObject({ procedure_id: 'INS-10', revision: '3', job: null });
  expect(lookups.length).toBeGreaterThan(1);
  expect(lookups.at(-1)).toMatchObject({ procedure_id: 'INS-10' });
  expect(lookups.at(-1)).not.toHaveProperty('revision');
});

test('Printed revision · keep a superseded child on paper and reject a draft code @unattended', async ({
  page,
}) => {
  await directory(page);
  const area = page.locator('.lean-area');
  const scan = area.getByLabel('Scan station code or enter procedure ID');
  await scan.fill('REV/INS-12/4');
  await scan.press('Enter');
  await expect(area.getByText(/This code does not point to an approved instruction/)).toBeVisible();
  await button(area, 'Back').click();
  await scan.fill('REV/INS-12/2');
  await scan.press('Enter');
  await expect(area.getByText('Printed reference · INS-12 · Revision 2')).toBeVisible();
  await expect(area.getByText(/Revision 3 is current at the station/)).toBeVisible();
  await expect(button(area, 'Return to job revision')).toHaveCount(0);
  await expect(button(area, 'Open latest draft')).toHaveCount(0);
  await expect(area.getByRole('textbox', { name: 'Job', exact: true })).toHaveCount(0);
  await area.getByText('Revision history and comparison', { exact: true }).click();
  await button(area, 'Open revision 3').click();
  await expect(area.getByText('Printed reference · INS-12 · Revision 3')).toBeVisible();
  await expect(area.getByRole('textbox', { name: 'Job', exact: true })).toHaveCount(0);
  await button(area, 'Open current station instruction').click();
  await expect(area.getByRole('textbox', { name: 'Job', exact: true })).toBeVisible();
});

test('Instruction language · remember Spanish only when available in this approval @unattended', async ({
  page,
}) => {
  await directory(page);
  const area = page.locator('.lean-area');
  const choice = area.getByRole('combobox', { name: 'Language', exact: true });
  await button(area, 'Browse folders').click();
  await area.getByRole('button', { name: /Open INS-10/ }).click();
  await choice.selectOption('es');
  await button(area, 'Remember this language').click();
  await button(area, 'Back').click();
  await area.getByRole('button', { name: /Open INS-11/ }).click();
  await expect(choice).toHaveValue('es');
  await expect(
    area.getByRole('heading', { name: 'Verificar la separación del clip' }),
  ).toBeVisible();
  await button(area, 'Back').click();
  await area.getByRole('button', { name: /Open PREP-3/ }).click();
  await expect(choice).toHaveValue('en');
  await expect(
    area.getByText(/Spanish.*(unavailable|not available|isn.t available|missing|not included)/i),
  ).toBeVisible();
  await fit(page, 'language-fallback');
  await button(area, 'Forget preference').click();
  await expect(area.getByRole('button', { name: 'Remember this language' })).toBeVisible();
});

async function newProcedure(page: Page) {
  await pilotFor(page, ['procedures']);
  await registerLeanFixture(page);
  await home(page);
  await nav(page, 'Procedures').click();
  const area = page.locator('.lean-area').first();
  await button(area, 'New procedure').click();
  return area;
}

test('Procedure author · compare wording and reuse only checked approved translation text @unattended', async ({
  page,
}) => {
  const area = await newProcedure(page);
  await button(area, 'Writing assistant').click();
  const editor = page.getByRole('dialog');
  await editor
    .getByLabel('Rough notes')
    .fill('Please utilize gauge G-2 at 12.50 mm and then record the reading.\nInspect seal A-17.');
  await button(editor, 'Review steps').click();
  await editor.getByRole('radio', { name: /Direct wording/ }).check();
  await fit(page, 'writing-assistant');
  await button(editor, 'Add 2 steps to draft').click();
  const step = area.getByRole('region', { name: 'Step 1', exact: true });
  await expect(step.getByRole('textbox', { name: 'Instruction', exact: true })).toHaveValue(
    /G-2.*12.50 mm/,
  );
  await step
    .getByRole('textbox', { name: 'Instruction', exact: true })
    .fill('Check the part number on the bin label.');
  await step.getByRole('textbox', { name: 'Step title', exact: true }).fill('Match the clip');
  await button(area, 'Add language').click();
  const language = area.getByRole('combobox', { name: 'Translation language', exact: true });
  await language.fill('Espanol');
  await language.press('Enter');
  await expect(area.getByLabel('Translation code')).toHaveValue('es');
  await button(area, 'Reuse approved translations').click();
  await area.getByRole('button', { name: /INS-10 · Verify clip spacing/ }).click();
  const all = area.getByRole('checkbox', { name: 'Select all 2 suggestions', exact: true });
  const instruction = area.getByRole('checkbox', { name: /Step 1 · Instruction/ });
  const title = area.getByRole('checkbox', { name: /Step 1 · Title/ });
  await expect(all).not.toBeChecked();
  await expect(all).toHaveJSProperty('indeterminate', false);
  await instruction.check();
  await expect(all).toHaveJSProperty('indeterminate', true);
  await all.press('Space');
  await expect(all).toBeChecked();
  await expect(all).toHaveJSProperty('indeterminate', false);
  await expect(title).toBeChecked();
  await expect(instruction).toBeChecked();
  await all.press('Space');
  await expect(all).not.toBeChecked();
  await expect(all).toHaveJSProperty('indeterminate', false);
  await expect(title).not.toBeChecked();
  await expect(instruction).not.toBeChecked();
  await instruction.check();
  await expect(all).toHaveJSProperty('indeterminate', true);
  await fit(page, 'approved-translation');
  await button(area, 'Add selected text to draft').click();
  const translatedValues = () =>
    area
      .locator('textarea,input')
      .evaluateAll((nodes) => nodes.map((node) => (node as HTMLInputElement).value));
  await expect
    .poll(translatedValues)
    .toContain('Verifique el número de pieza en la etiqueta del contenedor.');
  expect(await translatedValues()).not.toContain('Identificar el clip');
  expect(
    await page.evaluate(
      () =>
        window.__inventoryRequests.filter((r) => r.params.path === '/lean/save-procedure').length,
    ),
  ).toBe(0);
});

test('Procedure author · review a file and mark up a local picture before saving @unattended', async ({
  page,
}) => {
  const area = await newProcedure(page);
  await button(area, 'Import files').click();
  const dialog = page.getByRole('dialog');
  await dialog.locator('input[type=file]').setInputFiles({
    name: 'clip.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('Check the bin label.'),
  });
  await dialog.getByLabel('Step title', { exact: true }).fill('Inspect the label');
  await dialog.getByLabel('Instruction', { exact: true }).fill('Find CLIP-24 on the label.');
  await dialog.getByLabel('Expected result', { exact: true }).fill('CLIP-24 is visible.');
  await button(dialog, 'Review 1 step').click();
  await expect(button(dialog, 'Add 1 step to draft')).toBeDisabled();
  await dialog.getByLabel(/I checked/).check();
  await fit(page, 'review-file');
  await button(dialog, 'Add 1 step to draft').click();
  await expect(dialog).toHaveCount(0);
  const step = area.getByRole('region', { name: 'Step 1', exact: true });
  await expect(step.getByRole('textbox', { name: 'Instruction', exact: true })).toHaveValue(
    'Find CLIP-24 on the label.',
  );
  await button(step, 'Edit photo or video').click();
  await attachPracticeDiagram(dialog.getByLabel('Local file'));
  await button(dialog, 'Arrow').click();
  const rect = (await dialog.getByLabel('Media preview').boundingBox())!;
  await page.mouse.move(rect.x + rect.width * 0.15, rect.y + rect.height * 0.32);
  await page.mouse.down();
  await page.mouse.move(rect.x + rect.width * 0.49, rect.y + rect.height * 0.41);
  await page.mouse.up();
  await fit(page, 'annotated-photo');
  await button(dialog, 'Attach image').click();
  await expect(dialog).toHaveCount(0);
  await expect(step.locator('img')).toHaveCount(1);
  expect(
    await page.evaluate(
      () =>
        window.__inventoryRequests.filter((r) => r.params.path === '/lean/save-procedure').length,
    ),
  ).toBe(0);
});
