import { expect, test } from '@playwright/test';
import type {
  ProcedureResponse,
  SopAccessChange,
  SopReadPolicy,
  SaveProcedure,
} from '../../src/service/generated/types.gen';
import { button, home, nav } from './guideMovie';
import { leanGuideHandler } from './leanGuideFixture';
import { pilotFor } from './pilotFixture';

const reader = { sid: 'S-1-5-21-1-2-3-2210', name: 'Jess Vale' };
const reviewer = { sid: 'S-1-5-21-1-2-3-2212', name: 'Dana West' };
const source = { procedure_id: 'INS-10', revision: '3' };
const digest = 'c'.repeat(64);
const inventory = {
  central_only: 1,
  central_examples: ['FILE-20'],
  visitor_links: 2,
  linked_passes: 1,
  sites: [
    { name: 'North', instructions: 1, released: 1, pending: 0, examples: ['INS-10'] },
    { name: 'South', instructions: 0, released: 0, pending: 0, examples: [] },
  ],
};

test('Procedure sites · choose site members and explicitly review the affected work @unattended', async ({
  page,
}) => {
  const base = leanGuideHandler();
  const changes: SopAccessChange[] = [];
  let policy: SopReadPolicy = {};
  const writes: string[] = [];
  await pilotFor(page, ['procedures']);
  await page.exposeFunction('__leanService', (path: string, raw: string, command?: string) => {
    const body = JSON.parse(raw);
    if (command) writes.push(path);
    const reply = (value: object) => ({
      status: 200,
      data: { contract: 'companion-v1', context: body.expected_context, ...value },
    });
    if (path === '/lean/procedures')
      return reply({ ...(base(path, raw).data as object), manage_access: true });
    if (path === '/lean/sop-access')
      return reply({
        people: [reader],
        reviewers: [reviewer],
        site_admins: [body.expected_context.actor_sid],
        policy,
        folders: ['North', 'South'],
        tags: ['Inspection'],
        revision: String(changes.length),
        reason: null,
        changed_at: null,
        changed_by: null,
        preview: body.proposed
          ? {
              restricted: 1,
              linked: 0,
              outstanding: 0,
              unmatched: [],
              examples: ['INS-10'],
              digest,
              sites_changed: true,
              site_inventory: inventory,
            }
          : null,
      });
    if (path === '/lean/sop-set-access') {
      changes.push(body);
      policy = body.proposed;
      return reply({ outcome: 'sop_configured', reference: 'Procedures', revision: '1' });
    }
    return base(path, raw, command);
  });
  await home(page);
  await nav(page, 'Procedures').click();
  const area = page.locator('.lean-area');
  await button(area, 'Access and approval').click();
  await button(area, 'Sites').click();
  await button(area, 'Add site').click();
  await area.getByLabel('Site name', { exact: true }).fill('North');
  await area.getByRole('checkbox', { name: reader.name }).check();
  await area.getByRole('checkbox', { name: 'Inspection' }).check();
  await area.getByText('Reader limits · 0').click();
  const limits = area.locator('details').filter({ hasText: 'Reader limits' });
  await limits.getByRole('checkbox', { name: 'Inspection' }).check();
  await expect(limits).toContainText('Reader limits · 1');
  await limits.getByRole('checkbox', { name: 'Inspection' }).uncheck();
  await expect(area).toContainText('Check each reader’s selected tags.');
  await button(limits, 'Clear tag limit').click();
  await expect(limits).toContainText('All permitted tags');
  await limits.getByRole('checkbox', { name: 'Inspection' }).check();
  await button(area, 'Add site').click();
  await area.getByLabel('Site name', { exact: true }).fill('South');
  await area.getByRole('checkbox', { name: reviewer.name }).check();
  await button(area, 'Review changes').click();
  await expect(area.getByText(/FILE-20/)).toBeVisible();
  await expect(area.getByText(/2 visitor links/)).toBeVisible();
  await area
    .getByLabel('Reason for this change')
    .fill('Separate the north and south inspection teams.');
  await expect(button(area, 'Save rules')).toBeDisabled();
  await area.getByLabel(/I checked the site memberships/).check();
  await button(area, 'Save rules').click();
  await expect(area.getByText('Procedure rules saved.')).toBeVisible();
  expect(changes[0]).toMatchObject({
    reviewed: digest,
    reviewed_sites: true,
    proposed: {
      sites: [
        {
          name: 'North',
          members: [reader.sid],
          tags: ['Inspection'],
          reader_tags: [{ sid: reader.sid, tags: ['Inspection'] }],
        },
        { name: 'South', supervisors: [reviewer.sid] },
      ],
    },
  });
  expect(writes).toEqual(['/lean/sop-set-access']);
});

test('Procedure sites · filter a location and preview a separately approved destination draft @unattended', async ({
  page,
}) => {
  const base = leanGuideHandler();
  const sites = ['North', 'South'];
  const saves: SaveProcedure[] = [];
  const writes: string[] = [];
  const filters: string[] = [];
  const checked: unknown[] = [];
  await pilotFor(page, ['procedures']);
  await page.exposeFunction('__leanService', (path: string, raw: string, command?: string) => {
    const body = JSON.parse(raw);
    if (command) writes.push(path);
    const reply = (value: object) => ({
      status: 200,
      data: { contract: 'companion-v1', context: body.expected_context, ...value },
    });
    if (path === '/lean/procedures') {
      if (body.site) filters.push(body.site);
      const item = (base(path, raw).data as { items: ProcedureResponse['selected'][] }).items[0];
      return reply({
        sites,
        items: body.site === 'South' ? [] : [{ ...item, folder: 'North / Bench' }],
        next_offset: null,
      });
    }
    if (path === '/lean/procedure') {
      const detail = base(path, JSON.stringify({ ...body, ...source })).data as ProcedureResponse;
      if (body.procedure_id === 'JIG-2' && saves.length) {
        const selected = {
          ...detail.selected,
          ...saves[0].content,
          revision: '1',
          status: 'draft',
          approvals: 0,
        };
        return reply({
          ...detail,
          sites,
          content: saves[0].content,
          selected,
          current: null,
          latest: selected,
          history: [selected],
          approvers: [reviewer],
          site_copy: {
            source,
            source_site: 'North',
            destination_site: 'South',
            policy_revision: '1',
          },
        });
      }
      const selected = { ...detail.selected, folder: 'North / Bench' };
      return reply({
        ...detail,
        sites,
        selected,
        latest: selected,
        current: selected,
        history: [selected],
        content: { ...detail.content, folder: selected.folder },
      });
    }
    if (path === '/lean/sop-reviewers' && body.scope?.copy_from) {
      checked.push(body.scope);
      return reply({
        sites,
        people: [reviewer],
        route: {
          independent: true,
          required: [],
          rules: ['Independent destination review'],
          unavailable: [],
        },
        copy_preview: {
          source,
          source_site: 'North',
          destination_site: 'South',
          policy_revision: '1',
          readers: 6,
          supervisors: 2,
          attachments: 0,
          digest,
          title: 'Verify clip spacing',
        },
      });
    }
    if (path === '/lean/save-procedure') {
      saves.push(body);
      return reply({ outcome: 'draft', reference: body.content.procedure_id, revision: '1' });
    }
    return base(path, raw, command);
  });
  await home(page);
  await nav(page, 'Procedures').click();
  const area = page.locator('.lean-area');
  const filter = area.getByRole('combobox', { name: 'Site', exact: true });
  await filter.selectOption('South');
  await expect(filter).toHaveValue('South');
  await expect(button(area, 'Verify clip spacing')).toHaveCount(0);
  await filter.selectOption('North');
  await button(area, 'Verify clip spacing').click();
  await button(area, 'Copy to another site').click();
  const dialog = page.getByRole('dialog', { name: 'Copy to another site' });
  await dialog.getByLabel('New procedure ID').fill('JIG-2');
  await dialog.getByLabel('Subfolder (optional)').fill('Inspection');
  await button(dialog, 'Review copy').click();
  await expect(dialog.getByText(/6 eligible readers/)).toBeVisible();
  await expect(button(dialog, 'Create destination draft')).toBeDisabled();
  expect(writes).toEqual([]);
  await dialog.getByLabel('Reviewer 1').selectOption(reviewer.sid);
  await dialog
    .getByLabel('Reason for this copy')
    .fill('Train the south bench on the same measurement.');
  await dialog.getByRole('checkbox').check();
  await button(dialog, 'Create destination draft').click();
  await expect(area.getByText(/^Private draft revision/)).toBeVisible();
  expect(filters).toEqual(expect.arrayContaining(sites));
  expect(checked).toContainEqual(
    expect.objectContaining({
      procedure_id: 'JIG-2',
      copy_from: source,
      folder: 'South / Inspection',
    }),
  );
  expect(saves[0]).toMatchObject({
    site_copy: { source, reviewed: digest },
    expected_revision: '0',
    expected_status: null,
    approvers: [reviewer.sid],
    content: { folder: 'South / Inspection', requires_reverification: true },
  });
  expect(writes).toEqual(['/lean/save-procedure']);
});
