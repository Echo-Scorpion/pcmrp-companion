import { expect, test, type Page } from '@playwright/test';
import type {
  SopReadPolicy,
  SopSiteSelection,
  SopSiteTeamChange,
} from '../../src/service/generated/types.gen';
import { button, home, nav } from './guideMovie';
import { leanGuideHandler } from './leanGuideFixture';
import { pilotFor } from './pilotFixture';

const first = { sid: 'S-1-5-21-1-2-3-2301', name: 'Drew Chan' };
const second = { sid: 'S-1-5-21-1-2-3-2302', name: 'Drew Chan' };
const required = { sid: 'S-1-5-21-1-2-3-2303', name: 'Kim Park' };
const lead = { sid: 'S-1-5-21-1-2-3-2304', name: 'Alex West' };
const digest = 'f'.repeat(64);

async function open(page: Page, mode: 'central' | 'local' | 'retry' | 'stale') {
  const base = leanGuideHandler();
  const state = {
    requests: [] as string[],
    saves: [] as { command: string; raw: string }[],
    policy: { sites: [{ name: 'North', supervisors: [lead.sid] }] } as SopReadPolicy,
    current: { members: [first.sid, required.sid], tags: ['West'] } as SopSiteSelection,
    revision: '7',
  };
  await pilotFor(page, ['procedures']);
  await page.exposeFunction('__leanService', (path: string, raw: string, command?: string) => {
    const body = JSON.parse(raw);
    const reply = (data: object) => ({
      status: 200,
      data: { ...data, context: body.expected_context, contract: 'companion-v1' },
    });
    state.requests.push(path);
    if (command) state.saves.push({ command, raw });
    if (path === '/lean/procedures')
      return reply({
        ...(base(path, raw).data as object),
        sites: ['North', 'South', 'East'],
        ...(mode === 'central' ? { manage_access: true } : { managed_sites: ['North', 'South'] }),
      });
    if (mode === 'central') {
      if (path === '/lean/sop-access')
        return reply({
          people: [first, second],
          reviewers: [lead],
          site_admins: [body.expected_context.actor_sid],
          policy: state.policy,
          revision: state.revision,
          folders: ['North'],
          tags: ['West'],
          reason: null,
          changed_by: null,
          changed_at: null,
          preview: body.proposed
            ? {
                sites_changed: true,
                digest,
                restricted: 1,
                linked: 0,
                outstanding: 0,
                unmatched: [],
                examples: [],
              }
            : null,
        });
      if (path === '/lean/sop-set-access') {
        state.policy = body.proposed;
        state.revision = '8';
        return reply({ outcome: 'sop_configured', reference: 'Procedures', revision: '8' });
      }
    }
    if (mode !== 'central' && path === '/lean/sop-site-team' && body.site === 'North') {
      const proposed: SopSiteSelection | undefined = body.proposed;
      return reply({
        site: body.site,
        revision: mode === 'stale' && proposed ? '8' : state.revision,
        candidates: [first, second, required],
        current: state.current,
        fixed_readers: 2,
        protected: [required.sid],
        preview: proposed
          ? {
              added: proposed.members.filter((id) => !state.current.members.includes(id)).length,
              removed: state.current.members.filter((id) => !proposed.members.includes(id)).length,
              instructions: 3,
              outstanding: 1,
              digest,
            }
          : null,
      });
    }
    if (mode !== 'central' && path === '/lean/sop-set-site-team') {
      const { proposed, confirmed, site, reviewed, expected_revision } = body as SopSiteTeamChange;
      if (
        !command ||
        site !== 'North' ||
        !confirmed ||
        reviewed !== digest ||
        expected_revision !== '7'
      )
        throw new Error('Wrong site submission');
      state.revision = '8';
      state.current = proposed;
      if (mode === 'retry' && state.saves.length === 1)
        return { status: 503, data: { error: 'interrupted' } };
      return reply({ outcome: 'sop_configured', reference: 'Site team', revision: '8' });
    }
    throw new Error('Unexpected site action ' + path);
  });
  await home(page);
  await nav(page, 'Procedures').click();
  const area = page.locator('.lean-area');
  if (mode !== 'central') {
    await button(area, 'Manage site team').click();
    await expect(button(area, 'Access and approval')).toHaveCount(0);
    const sites = area.getByRole('combobox', { name: 'Site', exact: true });
    await expect(sites.locator('option')).toHaveText(['Choose a site', 'North', 'South']);
    await sites.selectOption('North');
    await expect(area.getByText(/Reading groups require these readers/)).toContainText('Kim Park');
    await expect(area.getByRole('checkbox', { name: /Kim Park/ })).toHaveCount(0);
  }
  return { area, state };
}

test('Procedure site team · company admin delegates only the nominated supervisors and readers @unattended', async ({
  page,
}) => {
  const { area, state } = await open(page, 'central');
  await button(area, 'Access and approval').click();
  await button(area, 'Sites').click();
  await area.locator('summary').filter({ hasText: 'Delegate site management' }).click();
  const manager = area.getByRole('group', { name: 'Site managers', exact: true });
  const candidates = area.getByRole('group', { name: 'Eligible site readers', exact: true });
  await manager.getByRole('checkbox', { name: lead.name }).check();
  await candidates.getByRole('checkbox', { name: new RegExp(second.sid) }).check();
  await button(area, 'Review changes').click();
  await expect(area.getByText(/Site managers ·/)).toContainText(lead.name);
  await expect(area.getByText(/Eligible site readers ·/)).toContainText(second.sid);
  await area
    .getByLabel('Reason for this change')
    .fill('Let the supervisor manage the nominated reader.');
  await expect(button(area, 'Save rules')).toBeDisabled();
  await area.getByLabel(/I checked the site memberships/).check();
  await button(area, 'Save rules').click();
  await expect(area.getByText('Procedure rules saved.')).toBeVisible();
  expect(state.policy.sites).toEqual([
    {
      name: 'North',
      supervisors: [lead.sid],
      managers: [lead.sid],
      eligible_readers: [second.sid],
    },
  ]);
  expect(state.saves).toHaveLength(1);
});

test('Procedure site team · same-name readers, local tags, protected membership and task impacts @unattended', async ({
  page,
}) => {
  const { area, state } = await open(page, 'local');
  const reader = (sid: string) =>
    area.getByRole('checkbox', { name: 'Drew Chan · ' + sid, exact: true });
  await reader(first.sid).uncheck();
  await reader(second.sid).check();
  await area.getByRole('checkbox', { name: 'West', exact: true }).uncheck();
  await area.getByRole('searchbox', { name: 'Search site tags' }).fill('Bench');
  await area.getByRole('button', { name: /Use tag.*Bench/ }).click();
  await expect(area.getByRole('combobox', { name: 'Site', exact: true })).toBeDisabled();
  await button(area, 'Review changes').click();
  const rows = area.getByRole('paragraph');
  await expect(rows.filter({ hasText: 'Readers to add' })).toHaveText(
    'Readers to add · Drew Chan · ' + second.sid,
  );
  await expect(rows.filter({ hasText: 'Readers to remove' })).toHaveText(
    'Readers to remove · Drew Chan · ' + first.sid,
  );
  await expect(rows.filter({ hasText: 'Open task dates losing access' })).toHaveText(
    'Open task dates losing access · 1',
  );
  const save = button(area, 'Save site changes');
  await expect(save).toBeDisabled();
  await area.getByLabel('Reason for change').fill('Hand over the bench check.');
  await expect(save).toBeDisabled();
  await area.getByRole('checkbox', { name: /I checked the reader/ }).check();
  expect(state.saves).toEqual([]);
  await save.click();
  await expect(area.getByRole('status')).toContainText('Site changes saved.');
  await expect(reader(first.sid)).not.toBeChecked();
  await expect(reader(second.sid)).toBeChecked();
  await expect(area.getByRole('checkbox', { name: 'Bench', exact: true })).toBeChecked();
  expect(state.saves).toHaveLength(1);
  const { expected_context, ...action } = JSON.parse(state.saves[0].raw);
  expect(expected_context.actor_sid).toBeTruthy();
  expect(action).toEqual({
    site: 'North',
    expected_revision: '7',
    reviewed: digest,
    confirmed: true,
    reason: 'Hand over the bench check.',
    proposed: { members: [required.sid, second.sid], tags: ['Bench'] },
  });
  expect(state.requests).not.toContain('/lean/sop-access');
});

test('Procedure site team · a newer preview needs a fresh read and an explicit decision @unattended', async ({
  page,
}) => {
  const { area, state } = await open(page, 'stale');
  const reader = area.getByRole('checkbox', { name: new RegExp(second.sid) });
  await reader.check();
  await button(area, 'Review changes').click();
  await expect(area.getByRole('alert')).toContainText('The site team changed.');
  await expect(button(area, 'Save site changes')).toHaveCount(0);
  await button(area, 'Discard edits and refresh').click();
  await expect(reader).not.toBeChecked();
  expect(state.saves).toEqual([]);
});

test('Procedure site team · an interrupted change uses one receipt and hides the reader list on recovery @unattended', async ({
  page,
}) => {
  const { area, state } = await open(page, 'retry');
  await area.getByRole('checkbox', { name: new RegExp(second.sid) }).check();
  await button(area, 'Review changes').click();
  await area.getByLabel('Reason for change').fill('Add one reader.');
  await area.getByRole('checkbox', { name: /I checked the reader/ }).check();
  await button(area, 'Save site changes').click();
  const retry = button(area, 'Verify original save');
  await expect(retry).toBeVisible();
  await expect(area).not.toContainText('Drew Chan');
  await retry.click();
  await expect(area.getByRole('heading', { name: 'Save confirmed' })).toBeVisible();
  expect(state.saves).toHaveLength(2);
  expect(state.saves[0]).toEqual(state.saves[1]);
});
