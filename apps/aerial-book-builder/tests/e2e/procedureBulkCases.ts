import { expect, test, type Page } from '@playwright/test';
import type { ProcedureResponse, SaveProcedure } from '../../src/service/generated/types.gen';
import { button, home, nav } from './guideMovie';
import { leanGuideHandler } from './leanGuideFixture';
import { pilotFor } from './pilotFixture';

type BatchProbe = {
  pages: number[];
  reads: Record<string, number>;
  drafts: string[];
  attempts: string[];
  violations: string[];
  release?: () => void;
};

declare global {
  interface Window {
    __bulkProbe: BatchProbe;
  }
}

async function directory(page: Page, count: number, pause = false, ownerOnly = false) {
  await pilotFor(page, ['procedures']);
  const seed = leanGuideHandler()('/lean/procedure', JSON.stringify({ procedure_id: 'INS-10' }))
    .data as ProcedureResponse;
  // Keep 2,500+ synthetic signed reads and saves inside the browser fixture.
  // The UI still sends one normal IPC request per authorization and draft.
  await page.addInitScript(
    ({ seed, count, pause, ownerOnly }) => {
      const state: BatchProbe = { pages: [], reads: {}, drafts: [], attempts: [], violations: [] };
      window.__bulkProbe = state;
      const people = [{ name: 'Alex Bell', sid: 'S-1-5-21-1-2-3-2012' }];
      const responsible = { name: 'Taylor West', sid: 'S-1-5-21-1-2-3-2015' };
      if (ownerOnly) people.push(responsible);
      const rows = Array.from({ length: count }, (_, i) => ({
        ...seed.selected,
        procedure_id: 'WI-' + String(i + 1).padStart(3, '0'),
        title: 'Fixture ' + (i + 1),
        folder: 'Plant / Packing',
        tags: ['Day team'],
        step_count: 2,
      }));
      const byId = new Map(rows.map((row) => [row.procedure_id, row]));
      const changes = new Map<string, string>();
      window.__leanService = async (path, raw, command) => {
        const body = JSON.parse(raw);
        const ok = (detail: object) => ({
          status: 200,
          data: { ...detail, contract: 'companion-v1', context: body.expected_context },
        });
        if (path === '/lean/procedures') {
          const offset = body.offset ?? 0;
          const items = rows.slice(offset, offset + 20);
          if (body.directory) state.pages.push(offset);
          return ok({ items, next_offset: offset + 20 < rows.length ? offset + 20 : null });
        }
        if (path === '/lean/sop-reviewers')
          return ok({
            people,
            restricted_tags: ['Night team'],
            route: {
              rules: ['Night inspection'],
              independent: true,
              unavailable: [],
              required: [people[0].sid],
            },
          });
        if (path === '/lean/procedure') {
          const row = byId.get(body.procedure_id)!;
          if (body.revision !== '3' || !body.check_library_holds)
            state.violations.push('unverified read');
          const id = row.procedure_id;
          state.reads[id] = (state.reads[id] ?? 0) + 1;
          if (pause && id === 'WI-002' && state.reads[id] === 1)
            await new Promise<void>((resolve) => {
              state.release = resolve;
            });
          const held = id === 'WI-487' && state.reads[id] === 3;
          return ok({
            ...seed,
            current: row,
            latest: row,
            selected: row,
            history: [row],
            approvers: [people[0]],
            ...(ownerOnly ? { accountable_owner: people[0], owner_action: 'set' } : {}),
            held,
            content: {
              ...seed.content,
              procedure_id: id,
              title: row.title,
              folder: row.folder,
              tags: row.tags,
            },
          });
        }
        if (path === '/lean/save-procedure' && command) {
          const save = body as SaveProcedure;
          const id = save.content.procedure_id;
          if (
            !byId.has(id) ||
            save.expected_status !== 'approved' ||
            save.expected_revision !== '3' ||
            !save.expect_no_holds ||
            save.content.tags?.join(',') !== (ownerOnly ? 'Day team' : 'Night team') ||
            save.content.folder !== (ownerOnly ? 'Plant / Packing' : 'Plant / Reviewed') ||
            (ownerOnly
              ? save.accountable_owner?.sid !== responsible.sid
              : !!save.accountable_owner) ||
            save.content.requires_reverification ||
            save.approvers?.join(',') !== people[0].sid ||
            save.content.revision_note !== 'Review the reading team.'
          )
            state.violations.push(id);
          const prior = changes.get(id);
          if (prior && prior !== command) state.violations.push('new key for ' + id);
          if (!prior) {
            changes.set(id, command);
            state.drafts.push(id);
          }
          if (id === 'WI-250') {
            state.attempts.push(command);
            if (!prior) return { status: 503, data: { error: 'unavailable' } };
          }
          return ok({ outcome: 'draft', reference: id, revision: '4' });
        }
        state.violations.push(path);
        return { status: 409, data: { error: 'lean_missing' } };
      };
    },
    { seed, count, pause, ownerOnly },
  );
  await home(page);
  await nav(page, 'Procedures').click();
  const area = page.locator('.lean-area');
  await button(area, 'Browse folders').click();
  await button(area, count > 500 ? 'Select first 500' : 'Select all shown').click();
  await button(area, 'Revise selected').click();
  if (ownerOnly) return area;
  await area.getByRole('combobox', { name: 'Folder', exact: true }).selectOption('set');
  await area.getByLabel('New folder').fill('Plant / Reviewed');
  await button(area, 'Choose restricted tags').click();
  await area.getByRole('combobox', { name: 'Add a restricted tag' }).selectOption('Night team');
  await area.getByLabel('Remove tags').fill('Day team');
  return area;
}

test('Procedure bulk · 500 reviewed revisions, a missing reply at 250 and a later hold @unattended', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const area = await directory(page, 501);
  const count = () => page.evaluate(() => window.__bulkProbe.drafts.length);
  await button(area, 'Preview changes').click();
  const changes = area.locator('.pl-changes li');
  await expect(changes).toHaveCount(25, { timeout: 30_000 });
  await expect(changes.first()).toContainText('WI-001');
  await expect(changes.first()).toContainText('Day team');
  await expect(changes.first()).toContainText('Night team');
  await expect(changes.first()).toContainText('Alex Bell');
  await area.getByLabel('Revisions to display').selectOption('475');
  await expect(changes.last()).toContainText('WI-500');
  await expect(changes.last()).toContainText('Plant / Reviewed');
  expect(await count()).toBe(0);
  await area.getByLabel('Reason for these revisions').fill('Review the reading team.');
  await button(area, 'Send 500 for review').click();
  const verify = button(area, 'Verify original save');
  await expect(verify).toBeVisible({ timeout: 30_000 });
  expect(await count()).toBe(250);
  await verify.click();
  await expect(area.getByText('Save confirmed')).toBeVisible();
  await button(area, 'Continue').click();
  await expect(area.getByRole('table', { name: 'Previous results' })).toContainText('WI-250');
  await button(area, 'Review remaining procedures (250)').click();
  await button(area, 'Preview changes').click();
  await expect(changes.first()).toContainText('WI-251', { timeout: 25_000 });
  await button(area, 'Send 250 for review').click();
  await expect(area.locator('.pl-review-count')).toContainText('499 sent for review', {
    timeout: 30_000,
  });
  await area.getByLabel('Show skipped revisions only').check();
  await expect(changes).toHaveCount(1);
  await expect(changes).toContainText('WI-487');
  await expect(changes).toContainText(/hold/i);
  const { drafts, attempts, pages, violations, reads } = await page.evaluate(
    () => window.__bulkProbe,
  );
  expect(violations).toEqual([]);
  expect(pages).toContain(500);
  expect(reads['WI-501']).toBeUndefined();
  expect(new Set(drafts).size).toBe(499);
  expect(drafts).toHaveLength(499);
  expect(drafts).not.toContain('WI-487');
  expect(attempts).toHaveLength(2);
  expect(attempts[0]).toBe(attempts[1]);
});

test('Procedure bulk · replace an accountable owner without changing tags or reviewers @unattended', async ({
  page,
}) => {
  const area = await directory(page, 2, false, true);
  await button(area, 'Change accountable owner').click();
  await area
    .getByRole('combobox', { name: 'Accountable owner', exact: true })
    .selectOption({ label: 'Taylor West' });
  await button(area, 'Preview changes').click();
  const changes = area.locator('.pl-changes li');
  await expect(changes).toHaveCount(2);
  for (const name of ['Accountable owner', 'Alex Bell', 'Taylor West'])
    await expect(changes.first()).toContainText(name);
  expect(await page.evaluate(() => window.__bulkProbe.drafts)).toEqual([]);
  await area.getByLabel('Reason for these revisions').fill('Review the reading team.');
  await button(area, 'Send 2 for review').click();
  await expect(area.locator('.pl-review-count')).toContainText('2 sent for review');
  const { drafts, violations } = await page.evaluate(() => window.__bulkProbe);
  expect(drafts).toEqual(['WI-001', 'WI-002']);
  expect(violations).toEqual([]);
});

test('Procedure bulk · cancel a pending check without losing the reviewed tag selection @unattended', async ({
  page,
}) => {
  const area = await directory(page, 3, true);
  await button(area, 'Preview changes').click();
  await expect.poll(() => page.evaluate(() => !!window.__bulkProbe.release)).toBe(true);
  await button(area, 'Cancel preview').click();
  await page.evaluate(() => window.__bulkProbe.release?.());
  await expect(button(area, 'Preview changes')).toBeEnabled();
  await expect(area.getByLabel('Add tags')).toHaveValue('Night team');
  await expect(area.locator('.pl-changes')).toHaveCount(0);
  await button(area, 'Preview changes').click();
  await expect(button(area, 'Send 3 for review')).toBeVisible();
  expect(await page.evaluate(() => window.__bulkProbe.drafts)).toEqual([]);
});

test('Procedure bulk · opening current work from history resolves a newer approval again @unattended', async ({
  page,
}) => {
  await pilotFor(page, ['procedures']);
  let published = false;
  const revisions: (string | null)[] = [];
  const base = leanGuideHandler();
  await page.exposeFunction('__leanService', (path: string, raw: string, command?: string) => {
    if (path !== '/lean/procedure' || !published) return base(path, raw, command);
    const request = JSON.parse(raw);
    revisions.push(request.revision ?? null);
    const seed = base(path, raw).data as ProcedureResponse;
    const current = { ...seed.selected, revision: '4', title: 'Current gauge setup' };
    return {
      status: 200,
      data: {
        ...seed,
        selected: current,
        current,
        latest: current,
        history: [current, seed.selected],
        content: { ...seed.content, title: current.title },
      },
    };
  });
  await home(page);
  await nav(page, 'Procedures').click();
  const area = page.locator('.lean-area');
  await area.getByLabel('Scan station code or enter procedure ID').fill('HISTORY/INS-10');
  await button(area, 'Open procedure').click();
  await expect(area.getByRole('heading', { name: 'INS-10 · Verify clip spacing' })).toBeVisible();
  published = true;
  await button(area, 'Open current station instruction').click();
  await expect(area.getByRole('heading', { name: 'Current gauge setup' })).toBeVisible();
  await expect(area.getByText('INS-10 · Revision 4 · approved', { exact: true })).toBeVisible();
  expect([...new Set(revisions)]).toEqual([null]);
});

test('Procedure bulk · scan a cover history code and lose access before refreshing @unattended', async ({
  page,
}) => {
  await pilotFor(page, ['procedures']);
  const base = leanGuideHandler();
  let denied = false;
  const reads: string[] = [];
  const commands: string[] = [];
  await page.exposeFunction('__leanService', (path: string, raw: string, command?: string) => {
    if (command) commands.push(path);
    if (path !== '/lean/procedure') return base(path, raw, command);
    const body = JSON.parse(raw);
    reads.push(body.procedure_id);
    if (denied) return { status: 409, data: { error: 'lean_missing' } };
    const seed = base(path, raw).data as ProcedureResponse;
    return {
      status: 200,
      data: {
        ...seed,
        history: [
          seed.selected,
          { ...seed.selected, revision: '2', revision_note: 'First width check.' },
        ],
      },
    };
  });
  await home(page);
  await nav(page, 'Procedures').click();
  const area = page.locator('.lean-area');
  await area.getByLabel('Scan station code or enter procedure ID').fill('HISTORY/INS-10');
  await button(area, 'Open procedure').click();
  const comparisons = area
    .locator('details')
    .filter({ hasText: 'Revision history and comparison' });
  await expect(comparisons).toHaveAttribute('open', '');
  await expect(comparisons.getByText('First width check.')).toBeVisible();
  await expect(button(comparisons, 'Compare with 2')).toBeVisible();
  await expect(button(area, 'Open current station instruction')).toBeVisible();
  await expect(area.getByLabel('Job', { exact: true })).toHaveCount(0);
  denied = true;
  await button(area, 'Refresh').click();
  await expect(area).toContainText('This record is unavailable');
  await expect(area).not.toContainText('First width check.');
  expect(reads.length).toBeGreaterThanOrEqual(2);
  expect([...new Set(reads)]).toEqual(['INS-10']);
  expect(commands).toEqual([]);
});
