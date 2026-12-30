import { expect, test, type Locator, type Page } from '@playwright/test';
import { openServiceWorkflow } from './serviceNavigation';

declare global {
  interface Window {
    __vaultFixture?: (params: Record<string, string>) => unknown;
    __closedVault?: boolean;
    __legacyVault?: boolean;
    __assignedOnly?: boolean;
    __directChildren?: 'linked' | 'missing';
    __finishVaultSignIn?: () => void;
  }
}

async function visit(page: Page) {
  await page.goto('/');
  await expect(page.getByRole('status')).toHaveText('Connected');
  await openServiceWorkflow(page, 'Vault');
}

async function waitForCancellation(page: Page) {
  const packets = () =>
    page.evaluate(() =>
      window.__inventoryRequests
        .filter((request) => request.method === 'service.engineering.vault')
        .map((request) => request.params),
    );
  await expect.poll(async () => (await packets()).at(-1)?.action).toBe('cancel_direct');
  return packets();
}

export async function practiceVault(page: Page, childNumber = 'DEMO-010') {
  await page.addInitScript((partNumber) => {
    const session = 'b'.repeat(32);
    const file = {
      id: '9007199254740993',
      master: '301',
      name: 'CAB VALVE.ipt',
      folderId: '2',
      folder: '$/Controls',
      version: 7,
      revision: 'B',
      state: 'Work in Progress',
      author: 'Alex Operator',
      size: 1048576,
      checkedIn: '2026-11-10T14:00:00Z',
      checkedOut: false,
      description: 'Check mounting clearance',
    };
    const root = { id: '1', name: '$' },
      sub = { id: '2', name: 'Controls' };
    const oldFile = {
      ...file,
      id: '4',
      version: 6,
      revision: 'A',
      state: 'Released',
      description: 'First production issue',
    };
    const drawing = { ...file, id: '9', master: '309', name: 'CAB VALVE.idw', state: 'Released' };
    const duplicate = { ...file, id: '42', master: '19', folder: '$/Service', state: '' };
    const history = [file, oldFile, drawing, duplicate];
    const files = history.map(({ id, master, name, version, revision, state, description }) => ({
      kind: 'file',
      id,
      master,
      name,
      version,
      revision,
      state,
      description,
    }));
    const assembly = {
      kind: 'item',
      id: '9223372036854775807',
      master: '91',
      name: 'DEMO-300',
      title: 'Valve assembly',
      description: 'Synthetic assembly description',
      version: 3,
      revision: 'C',
      state: 'In review',
      unit: 'ea',
    };
    const oldAssembly = { ...assembly, id: '92', version: 2, revision: 'B', state: 'Released' };
    const child = { ...assembly, id: '94', master: '93', name: partNumber, title: 'Seal' };
    const standalone = {
      ...assembly,
      id: '9007199254740995',
      master: '95',
      name: 'DEMO-500',
      title: 'Blue valve body',
      version: 4,
      revision: 'D',
      modified: '2026-12-01T10:00:00Z',
    };
    const prior = { ...standalone, id: '96', version: 3, revision: 'C', state: 'Released' };
    const items = [assembly, oldAssembly, child, standalone, prior];
    const material = {
      id: '1',
      name: 'Material',
      type: 'text',
      system: false,
      status: 'value',
      value: 'Brass',
    };
    const component = {
      subject: child,
      relation: 'BOM component',
      position: '10',
      quantity: '0',
      unit: 'ea',
      included: false,
      reference: 'Left',
      properties: [{ ...material, name: 'Finish', value: 'Matte' }],
    };
    const fieldsCursor = 'e'.repeat(32);
    const linksCursor = 'f'.repeat(32);
    const itemsCursor = 'c'.repeat(32);
    window.__vaultFixture = async (req) => {
      if (window.__closedVault) return { status: 'closed' };
      const ready = { status: 'ready', session };
      if (req.action === 'cancel_direct') return { status: 'closed' };
      if (req.action === 'connect_direct' && !/^[a-f0-9]{32}$/.test(req.attempt))
        return { status: 'unverified' };
      if (req.action === 'connect' || req.action === 'connect_direct')
        return {
          ...ready,
          ...(window.__legacyVault ? {} : { detailVersion: window.__assignedOnly ? 1 : 2 }),
          ...(!window.__legacyVault && !window.__assignedOnly && { bomViews: true }),
          identity: { server: 'Practice', vault: 'Training', user: 'Alex Operator' },
          path: [root],
          folders: [sub],
          files: [],
        };
      if (req.session !== session) return { status: 'changed' };
      if (req.action === 'folder')
        return req.id === '1'
          ? { ...ready, path: [root], folders: [sub], files: [] }
          : { ...ready, path: [root, sub], folders: [], files: [file], more: 'd'.repeat(32) };
      if (req.action === 'more' && req.cursor === 'd'.repeat(32))
        return { ...ready, files: [drawing] };
      if (req.action === 'item_search') {
        const terms = req.text
          .toLowerCase()
          .split('&')
          .map((term) => term.replaceAll('*', '').trim());
        if (terms.includes('limited')) return { status: 'items_unavailable', message: 'raw fault' };
        const visible = [standalone, assembly, child].filter((row) => {
          const values = [row.name, row.title, row.state, 'Steel'].join(' ').toLowerCase();
          return terms.every((term) => values.includes(term));
        });
        if (terms.length === 1 && terms[0] === 'valve')
          return { ...ready, items: [standalone], more: itemsCursor };
        return { ...ready, items: visible };
      }
      if (req.action === 'more' && req.cursor === itemsCursor)
        return { ...ready, items: [assembly] };
      if (req.action === 'versions') {
        const entries = history.filter((entry) => entry.master === req.id);
        const valid = window.__legacyVault
          ? !('iteration' in req)
          : entries.some((entry) => entry.id === req.iteration);
        if (!valid) return { status: 'changed' };
        return { ...ready, files: entries };
      }
      if (req.action === 'file_detail' || req.action === 'item_detail') {
        const { id, section, cursor } = req;
        const forFile = req.action === 'file_detail';
        const subject = (forFile ? files : items).find((row) => row.id === id);
        if (!subject) return { status: 'restricted' };
        const result = (extra: Record<string, unknown> = {}) => ({
          ...ready,
          detail: {
            subject,
            section,
            properties: [],
            links: [],
            coverage: 'complete',
            ...(req.view &&
              extra.coverage !== 'unavailable' &&
              extra.coverage !== 'withheld' && {
                view: req.view === 'current' && id === prior.id ? 'earlier' : req.view,
              }),
            ...extra,
          },
        });
        if (cursor) {
          if (cursor === fieldsCursor && section === 'properties' && id === file.id)
            return result({
              properties: [
                {
                  ...material,
                  id: '5',
                  name: 'Marking',
                  status: 'truncated',
                  value: '<b>Test</b>',
                },
              ],
            });
          if (cursor === linksCursor && section === 'uses' && id === assembly.id)
            return result({
              links: [
                { ...component, position: '20', quantity: '2', included: true, reference: 'Right' },
              ],
            });
          return { status: 'changed' };
        }
        if (section === 'properties' && id === file.id)
          return result({
            more: fieldsCursor,
            properties: [
              material,
              { ...material, id: '2', name: 'Offset', type: 'number', value: '0' },
              { id: '3', name: 'Notes', type: 'text', status: 'empty', system: false },
              { id: '4', name: 'Preview', type: 'image', status: 'unsupported', system: true },
            ],
          });
        if (section === 'properties')
          return result({
            properties: [{ ...material, value: id === oldFile.id ? 'Bronze' : 'Steel' }],
          });
        if (section === 'items' && forFile)
          return result({
            links: [{ subject: id === oldFile.id ? oldAssembly : assembly, relation: 'Primary' }],
          });
        if (section === 'files' && (id === standalone.id || id === prior.id)) return result();
        if (section === 'versions' && id === standalone.id)
          return result({ links: [{ subject: prior, relation: 'Revision' }] });
        if (section === 'uses' && id === standalone.id) {
          if (req.view === 'saved') return result();
          if (window.__directChildren === 'missing') return result();
          if (window.__directChildren === 'linked')
            return result({
              coverage: 'partial',
              links: [{ ...component, relation: 'Direct BOM link', quantity: '3', included: true }],
            });
          const unassigned = {
            componentName: 'Cab decal',
            relation: 'Unassigned component',
            position: '002',
            quantity: '0.125',
            unit: 'ea',
            reference: 'C4',
            properties: [{ ...material, name: 'Surface', value: 'Reflective' }],
            included: false,
          };
          return result({
            links: [
              ...(!window.__assignedOnly ? [unassigned] : []),
              { ...component, quantity: '3', included: true },
            ],
          });
        }
        if (section === 'parents' && id === standalone.id)
          return result({ links: [{ subject: assembly, relation: 'Parent item' }] });
        if (section === 'parents' && id === child.id)
          return result({
            links: [
              {
                subject: standalone,
                relation: 'Parent item',
                position: '10',
                quantity: '3',
                unit: 'ea',
                included: true,
              },
            ],
          });
        if (section === 'files' && !forFile)
          return result({
            links: [{ subject: files[id === oldAssembly.id ? 1 : 0], relation: 'Primary' }],
          });
        if (section === 'versions' && id === assembly.id)
          return result({ links: [{ subject: oldAssembly, relation: 'Revision' }] });
        if (section === 'uses' && id === assembly.id)
          return result({ links: [component], coverage: 'partial', more: linksCursor });
        if (section === 'uses' && id === oldAssembly.id) return result({ coverage: 'withheld' });
        if (section === 'parents' && id === assembly.id) return result({ coverage: 'unavailable' });
        if (section === 'parents' && id === file.id)
          return result({ links: [{ subject: files[2], relation: 'Parent file' }] });
        if (section === 'uses' && id === drawing.id)
          return result({
            links: [
              { subject: files[1], relation: 'Dependency' },
              { subject: files[3], relation: 'Attachment' },
            ],
          });
        return result();
      }
      if (req.action === 'search') {
        if (req.text === 'valve scroll') {
          const files = Array.from({ length: 100 }, (_, index) => ({
            ...file,
            id: String(1000 + index),
            master: String(2000 + index),
            name: `Valve ${index}.ipt`,
          }));
          files[60] = file;
          return { ...ready, files };
        }
        if (req.text === 'slow') await new Promise((r) => setTimeout(r, 640));
        return {
          ...ready,
          files: req.text.toLowerCase().includes('valve') ? [file, duplicate] : [],
        };
      }
      return req.action === 'check' ? ready : { status: 'closed' };
    };
  }, childNumber);
}

test('Vault uses only the local session for folders, search, versions and disconnect @unattended', async ({
  page,
}) => {
  await practiceVault(page);
  await page.setViewportSize({ width: 1280, height: 760 });
  await visit(page);
  const view = page.getByRole('region', { name: 'Vault files' });
  await expect(view.getByRole('heading', { name: 'Autodesk Vault' })).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          window.__inventoryRequests.filter((r) => r.method === 'service.engineering.vault').length,
      ),
    )
    .toBe(0);
  await view.getByRole('button', { name: 'Use open Vault' }).click();
  await view.getByRole('button', { name: 'Controls', exact: true }).click();
  await expect(view.getByText('CAB VALVE.idw', { exact: true })).toBeVisible();
  await view.getByRole('button', { name: 'CAB VALVE.ipt', exact: true }).click();
  const details = view.getByRole('complementary', { name: 'File details' });
  await expect(details.getByText('First production issue')).toBeVisible();
  await expect(details.getByText('Revision B', { exact: true })).toBeVisible();
  await expect(details.getByText('Version 7', { exact: true })).toBeVisible();
  await expect(
    view.getByRole('button', { name: /check out|download|edit file|send to/ }),
  ).toHaveCount(0);
  await details.getByRole('button', { name: 'Close file details' }).click();
  await expect(details).toHaveCount(0);
  const search = view.getByRole('searchbox');
  await search.fill('slow');
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          window.__inventoryRequests.filter(
            (r) => r.method === 'service.engineering.vault' && r.params.text === 'slow',
          ).length,
      ),
    )
    .toBe(1);
  await search.fill('*valve* & *cab*');
  await expect(view.getByRole('button', { name: 'CAB VALVE.ipt', exact: true })).toHaveCount(2);
  await expect(view.getByText('$/Service', { exact: true })).toBeVisible();
  await page.setViewportSize({ width: 940, height: 650 });
  await view.getByRole('button', { name: 'CAB VALVE.ipt', exact: true }).first().click();
  await expect(details).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    .toBe(true);
  await page.keyboard.press('Escape');
  await expect(details).not.toBeVisible();
  await expect(search).toHaveValue('*valve* & *cab*');
  await view.getByRole('button', { name: 'Clear Vault search' }).click();
  await expect(search).toBeFocused();
  await expect(search).toHaveValue('');
  await expect(view.getByText('$/Service', { exact: true })).toHaveCount(0);
  await expect(view.getByRole('button', { name: 'CAB VALVE.idw', exact: true })).toBeVisible();
  await expect(view.getByRole('button', { name: 'Controls', exact: true })).toBeVisible();
  await expect(view.getByRole('button', { name: 'Use open Vault' })).toHaveCount(0);
  await view.getByRole('button', { name: 'Disconnect' }).click();
  await expect(view.getByRole('button', { name: 'Use open Vault' })).toBeVisible();
  await expect(view.getByText(/CAB VALVE|Alex Operator/)).toHaveCount(0);
  expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toContain(
    'CAB VALVE',
  );
});

// Minimize and restore are different from using a second visible window.
async function setVaultHidden(page: Page, hidden: boolean) {
  await page.evaluate((hidden) => {
    if (hidden) Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    else Reflect.deleteProperty(document, 'hidden');
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);
}

test('Vault hides consent on blur and protects details while hidden @unattended', async ({
  page,
}) => {
  await practiceVault(page);
  await visit(page);
  const view = page.getByRole('region', { name: 'Vault files' });
  await page.evaluate(() => {
    const vault = window.__vaultFixture;
    if (!vault) throw new Error('Missing synthetic Vault');
    window.__vaultFixture = (request) => {
      if (request.action === 'connect') window.dispatchEvent(new Event('blur'));
      return vault(request);
    };
  });
  await view.getByRole('button', { name: 'Use open Vault' }).click();
  await expect(view.getByRole('status')).toHaveText('Checking your Vault session…');
  await expect(view.getByText(/Alex Operator|Controls/)).toHaveCount(0);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await view.getByRole('button', { name: 'Controls', exact: true }).click();
  await expect(view.getByText('CAB VALVE.idw', { exact: true })).toBeVisible();
  await view.getByRole('button', { name: 'CAB VALVE.ipt', exact: true }).click();
  await expect(view.getByText('First production issue')).toBeVisible();
  await setVaultHidden(page, true);
  await expect(view.getByRole('status')).toHaveText('Checking your Vault session…');
  await expect(view.getByText(/Alex Operator|CAB VALVE|First production issue/)).toHaveCount(0);
  await page.evaluate(() => {
    window.__closedVault = true;
    window.dispatchEvent(new Event('focus'));
  });
  await expect(view.getByRole('status')).toHaveText('Checking your Vault session…');
  await setVaultHidden(page, false);
  await expect(view.getByText(/Open Vault Client 2027/)).toBeVisible();
  await expect(view.getByText(/Alex Operator|CAB VALVE|First production issue/)).toHaveCount(0);
});

test('Vault clears inaccessible data and leaves other screens usable @unattended', async ({
  page,
}) => {
  await practiceVault(page);
  await visit(page);
  const view = page.getByRole('region', { name: 'Vault files' });
  await view.getByRole('button', { name: 'Use open Vault' }).click();
  await view.getByRole('searchbox').fill('missing');
  await expect(view.getByText('No matching files')).toBeVisible();
  await page.evaluate(() => {
    window.__closedVault = true;
  });
  await view.getByRole('button', { name: 'Refresh Vault' }).click();
  await expect(view.getByText(/Open Vault Client 2027/)).toBeVisible();
  await expect(view.getByText(/Alex Operator/)).toHaveCount(0);
  await openServiceWorkflow(page, 'Inventory');
  await expect(page.getByRole('heading', { name: /Inventory/ }).first()).toBeVisible();
});

async function inspectSearchResult(page: Page, width: number) {
  await practiceVault(page);
  await page.setViewportSize({ width, height: width === 780 ? 600 : 768 });
  await visit(page);
  const view = page.getByRole('region', { name: 'Vault files' });
  await view.getByRole('button', { name: 'Sign in with Autodesk' }).click();
  const search = view.getByRole('searchbox', { name: 'Search Vault' });
  await search.fill('*valve* & *cab*');
  const matches = view.getByRole('button', { name: 'CAB VALVE.ipt', exact: true });
  await expect(matches).toHaveCount(2);
  await matches.first().press('Enter');
  const panel = view.getByRole('complementary');
  await expect(panel.getByRole('tab', { name: 'Versions' })).toBeFocused();
  await expect(panel.getByText('First production issue')).toBeVisible();
  return { view, panel, search, matches };
}

for (const width of [780, 1366]) {
  test(
    'Vault item search opens an unlinked item at ' + width + 'px @unattended',
    async ({ page }) => {
      await practiceVault(page);
      await page.setViewportSize({ width, height: width === 780 ? 600 : 768 });
      await visit(page);
      const view = page.getByRole('region', { name: 'Vault files' });
      const connection = width === 780 ? 'Use open Vault' : 'Sign in with Autodesk';
      await view.getByRole('button', { name: connection }).click();
      const modes = view.getByRole('group', { name: 'Search type' });
      const files = modes.getByRole('button', { name: 'Files' });
      const items = modes.getByRole('button', { name: 'Items' });
      await expect(files).toHaveAttribute('aria-pressed', 'true');
      const fileSearch = view.getByRole('searchbox', { name: 'Search Vault', exact: true });
      await fileSearch.fill('*cab* & *valve*');
      const matches = view.getByRole('button', { name: 'CAB VALVE.ipt', exact: true });
      await expect(matches).toHaveCount(2);
      await items.click();
      await expect(items).toHaveAttribute('aria-pressed', 'true');
      const search = view.getByRole('searchbox', { name: 'Search Vault items' });
      await expect(search).toBeFocused();
      await expect(search).toHaveValue('');
      await expect(view.getByText('Find a Vault item')).toBeVisible();
      await expect(view.getByText(/CAB VALVE|No matching/)).toHaveCount(0);
      await expect(items).toBeInViewport();
      await expect(search).toBeInViewport();
      expect(
        await view.evaluate((node) => {
          const mode = node.querySelector('.vault-mode')!.getBoundingClientRect();
          const field = node.querySelector('.vault-tools .vault-search')!.getBoundingClientRect();
          return (
            mode.right <= field.left &&
            Math.abs(mode.top - field.top) < 4 &&
            field.width >= 230 &&
            document.documentElement.scrollWidth <= innerWidth
          );
        }),
      ).toBe(true);
      await search.fill('*valve* & *blue*');
      const table = view.getByRole('table', { name: 'Vault items' });
      const item = table.getByRole('button', { name: 'DEMO-500' });
      await expect(table.getByText('Blue valve body')).toBeVisible();
      await expect(table.getByRole('button')).toHaveCount(1);
      await expect(table.getByText('D', { exact: true })).toBeVisible();
      await item.press('Enter');
      const panel = view.getByRole('complementary', { name: 'Item details' });
      await expect(panel.getByRole('tab', { name: 'Properties' })).toBeFocused();
      await expect(panel.getByText('Steel')).toBeVisible();
      await expect(panel.getByText('Version 4', { exact: true })).toBeVisible();
      if (width === 780) await expect(table).toBeHidden();
      else await expect(table).toBeVisible();
      await panel.getByRole('tab', { name: 'Files' }).click();
      await expect(panel.getByText('No linked files visible for this sign-in.')).toBeVisible();
      await panel.getByRole('tab', { name: 'Versions' }).click();
      await panel.getByRole('button', { name: /DEMO-500, Revision C/ }).click();
      await expect(panel.getByText('Version 3', { exact: true })).toBeVisible();
      await panel.getByRole('button', { name: 'Back' }).click();
      await expect(panel.getByText('Version 4', { exact: true })).toBeVisible();
      await panel.getByRole('tab', { name: 'Where used' }).click();
      await expect(panel.getByText(/Parent item/)).toBeVisible();
      await panel.getByRole('tab', { name: 'Uses (BOM)' }).click();
      await expect(panel.getByText('Qty 3 ea')).toBeVisible();
      const row = panel.getByRole('listitem').filter({ hasText: 'Cab decal' });
      await expect(row.getByText('No Vault Item assigned')).toBeVisible();
      await expect(row.getByRole('button')).toHaveCount(0);
      await expect(row.getByText(/Version|Revision|Unknown lifecycle/)).toHaveCount(0);
      await expect(row.getByText('Position 002')).toBeVisible();
      await expect(row.getByText('Qty 0.125 ea')).toBeVisible();
      await expect(row.getByText('Excluded')).toBeVisible();
      await expect(row.getByText('Reference C4')).toBeVisible();
      await expect(row.getByText('Reflective')).toBeVisible();
      expect(await row.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      await row.scrollIntoViewIfNeeded();
      await page.screenshot({ path: test.info().outputPath('vault-components-' + width + '.png') });
      const filter = panel.getByRole('searchbox', { name: 'Filter loaded components' });
      await filter.fill('unassigned');
      await expect(panel.getByText('1 of 2 loaded')).toBeVisible();
      await expect(panel.getByRole('button', { name: /DEMO-010/ })).toHaveCount(0);
      await filter.fill('reflective');
      await expect(row).toBeVisible();
      await filter.clear();
      await panel.getByRole('button', { name: /DEMO-010/ }).click();
      await expect(panel.getByRole('heading', { name: 'DEMO-010' })).toBeVisible();
      await page.keyboard.press('Alt+ArrowLeft');
      await expect(panel.getByText('Qty 3 ea')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(item).toBeFocused();
      await expect(search).toHaveValue('*valve* & *blue*');
      await search.fill('valve');
      await expect(table.getByRole('button')).toHaveCount(2);
      await expect(table.getByText('DEMO-300')).toBeVisible();
      await view.getByRole('button', { name: 'Clear Vault search' }).click();
      await expect(view.getByText('Find a Vault item')).toBeVisible();
      await expect(table.getByRole('button')).toHaveCount(0);
      await files.click();
      await expect(fileSearch).toHaveValue('*cab* & *valve*');
      await expect(matches).toHaveCount(2);
      await expect(view.getByText('Blue valve body')).toHaveCount(0);
    },
  );
}

test('Vault item search distinguishes limited access from no results and keeps the folder @unattended', async ({
  page,
}) => {
  await practiceVault(page);
  await visit(page);
  const view = page.getByRole('region', { name: 'Vault files' });
  await view.getByRole('button', { name: 'Use open Vault' }).click();
  await view.getByRole('button', { name: 'Controls', exact: true }).click();
  await expect(view.getByText('CAB VALVE.idw')).toBeVisible();
  const modes = view.getByRole('group', { name: 'Search type' });
  await modes.getByRole('button', { name: 'Items' }).click();
  const search = view.getByRole('searchbox', { name: 'Search Vault items' });
  await search.fill('missing');
  await expect(view.getByText('No matching items visible for this sign-in')).toBeVisible();
  await search.fill('DEMO-500 & steel');
  await expect(view.getByText('Blue valve body')).toBeVisible();
  await search.fill('limited');
  await expect(view.getByText('Item search is unavailable')).toBeVisible();
  await expect(view.getByText(/older connector/)).toBeVisible();
  await expect(view.getByText(/Blue valve body|No matching|0 items|raw fault/)).toHaveCount(0);
  await expect(view.getByRole('button', { name: 'Disconnect' })).toBeVisible();
  await modes.getByRole('button', { name: 'Files' }).click();
  await expect(view.getByText('CAB VALVE.idw')).toBeVisible();
  await expect(view.getByRole('button', { name: 'Controls', exact: true })).toBeVisible();
  expect(
    await page.evaluate(() =>
      window.__inventoryRequests
        .filter(
          (r) => r.method === 'service.engineering.vault' && r.params.action.startsWith('connect'),
        )
        .map((r) => r.params.action),
    ),
  ).toEqual(['connect']);
});

test('Vault distinguishes an older reader from an empty BOM @unattended', async ({ page }) => {
  await practiceVault(page);
  await page.addInitScript(() => {
    window.__assignedOnly = true;
  });
  await page.setViewportSize({ width: 960, height: 668 });
  await visit(page);
  const view = page.getByRole('region', { name: 'Vault files' });
  await view.getByRole('button', { name: 'Use open Vault' }).click();
  await view
    .getByRole('group', { name: 'Search type' })
    .getByRole('button', { name: 'Items' })
    .click();
  await view.getByRole('searchbox', { name: 'Search Vault items' }).fill('DEMO-500');
  await view.getByRole('button', { name: 'DEMO-500', exact: true }).click();
  const panel = view.getByRole('complementary', { name: 'Item details' });
  await panel.getByRole('tab', { name: 'Uses (BOM)' }).click();
  await expect(panel.getByText(/older reader shows only components linked/)).toBeVisible();
  await expect(panel.getByText('Qty 3 ea')).toBeVisible();
  await panel.getByRole('button', { name: /DEMO-010/ }).click();
  await expect(panel.getByText('No assigned child Items visible for this sign-in.')).toBeVisible();
  await expect(panel.getByText(/No direct BOM components/)).toHaveCount(0);
});

for (const width of [960, 1366]) {
  test(`Vault restores a scrolled filtered detail at ${width}px after minimize @unattended`, async ({
    page,
  }) => {
    const { view, panel } = await inspectSearchResult(page, width);
    await panel.getByRole('tab', { name: 'Properties' }).click();
    await panel.getByRole('button', { name: 'Show more properties' }).click();
    const filter = panel.getByRole('searchbox', { name: 'Filter loaded properties' });
    await filter.fill('a');
    // Even a short property list must overflow at the test height.
    await page.setViewportSize({ width, height: 522 });
    const area = panel.locator('.vault-scroll');
    const top = await area.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
      return el.scrollTop;
    });
    expect(top).toBeGreaterThan(0);
    await expect.poll(() => area.evaluate((el) => el.scrollTop)).toBe(top);
    await setVaultHidden(page, true);
    await expect(view.getByRole('status')).toHaveText('Checking your Vault session…');
    await expect(view.getByText(/Alex Operator|CAB VALVE|First production issue/)).toHaveCount(0);
    await expect(panel).toHaveCount(0);
    await setVaultHidden(page, false);
    await expect(filter).toHaveValue('a');
    await expect.poll(() => area.evaluate((el) => el.scrollTop)).toBe(top);
    await panel.getByRole('tab', { name: 'Versions' }).click();
    await panel.getByRole('tab', { name: 'Properties' }).click();
    await expect(filter).toHaveValue('');
    await expect.poll(() => area.evaluate((el) => el.scrollTop)).toBe(0);
  });
}

async function expectFullyInViewport(locator: Locator) {
  // Allow subpixel rounding at the edge of the scroll area.
  await expect(locator).toBeInViewport({ ratio: 0.99 });
}

async function openShortVault(page: Page, childNumber?: string) {
  await page.addInitScript(() => {
    window.__detachedPreview = true;
  });
  await practiceVault(page, childNumber);
  await page.setViewportSize({ width: 560, height: 390 });
  await visit(page);
  await expect(page.getByText(/Local preview · Changes stay/)).toBeInViewport();
  return page.getByRole('region', { name: 'Vault files' });
}

async function findShortWindowItem(page: Page, childNumber?: string) {
  const vault = await openShortVault(page, childNumber);
  await vault.getByRole('button', { name: 'Sign in with Autodesk' }).click();
  await vault.getByRole('button', { name: 'Items', exact: true }).click();
  const search = vault.getByRole('searchbox', { name: 'Search Vault items' });
  await search.fill('DEMO-010');
  return { vault, search };
}

test('Vault distinguishes duplicate names through keyboard search and result descriptions @unattended', async ({
  page,
}) => {
  const vault = await openShortVault(page);
  await vault.getByRole('button', { name: 'Use open Vault' }).click();
  const search = vault.getByRole('searchbox', { name: 'Search Vault', exact: true });
  await expect(search).toBeFocused();
  await search.fill('valve');
  const matches = vault.getByRole('button', { name: 'CAB VALVE.ipt', exact: true });
  await expect(matches).toHaveCount(2);
  await expect(matches.first()).toHaveAccessibleDescription('$/Controls');
  await expect(matches.last()).toHaveAccessibleDescription('$/Service');
  await search.press('ArrowDown');
  await expect(matches.first()).toBeFocused();
  await page.keyboard.press('End');
  await expect(matches.last()).toBeFocused();
  await expectFullyInViewport(matches.last());
  await page.keyboard.press('Home');
  await expect(matches.first()).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(search).toBeFocused();
  await search.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(vault.getByRole('button', { name: 'Inspect version 7' })).toBeVisible();
  expect(
    await page.evaluate(() =>
      window.__inventoryRequests
        .filter((r) => r.method === 'service.engineering.vault' && r.params.action === 'versions')
        .map((r) => r.params.id),
    ),
  ).toEqual(['19']);
  await page.keyboard.press('Escape');
  await expect(matches.last()).toBeFocused();
  await page.keyboard.press('Control+f');
  await expect(search).toBeFocused();
  await expect(search).toHaveValue('valve');
});

test('Vault keeps the source and filtered placement clear of sticky tabs across restored sizes @unattended', async ({
  page,
}) => {
  const number = 'DEMO-010-SEAL-ACTUATOR-SUBASSEMBLY-REPLACEMENT-KIT-LEFT-HAND';
  const { vault, search } = await findShortWindowItem(page, number);
  const row = vault.getByRole('button', { name: number, exact: true });
  const panel = vault.getByRole('complementary', { name: 'Item details' });
  const heading = panel.getByRole('heading', { name: number, exact: true });
  const tabs = panel.getByRole('tablist');
  const filter = panel.getByRole('searchbox', { name: 'Filter loaded links' });
  const link = panel.getByRole('button', { name: /DEMO-500/ });
  for (const [width, height] of [
    [560, 390],
    [480, 426],
    [640, 426],
    [780, 466],
  ]) {
    await page.setViewportSize({ width, height });
    await expect(row).toBeEnabled();
    await search.press('ArrowDown');
    await expect(row).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(panel.getByRole('tab', { name: 'Properties' })).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await expect(link).toBeVisible();
    await page.keyboard.press('Control+f');
    await expect(filter).toBeFocused();
    await filter.fill('Qty 3 ea');
    await panel.getByRole('listitem').scrollIntoViewIfNeeded();
    await setVaultHidden(page, true);
    await expect(panel).toHaveCount(0);
    await setVaultHidden(page, false);
    await expect(filter).toHaveValue('Qty 3 ea');
    for (const control of [
      heading,
      tabs,
      link,
      panel.getByText('Qty 3 ea'),
      panel.getByText('Included'),
    ]) {
      await expectFullyInViewport(control);
      expect(
        await control.evaluate((el) => {
          const rect = el.getBoundingClientRect();
          return el.contains(
            document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2),
          );
        }),
      ).toBe(true);
    }
    const sticky = await tabs.boundingBox();
    expect((await link.boundingBox())!.y).toBeGreaterThanOrEqual(sticky!.y + sticky!.height - 1);
    await page.keyboard.press('Control+f');
    await page.keyboard.press('Escape');
    await expect(filter).toHaveValue('');
    await page.keyboard.press('Escape');
    await expect(row).toBeFocused();
    await expect(search).toHaveValue('DEMO-010');
  }
});

test('Vault sign-in fits a short restored practice window without scrolling @unattended', async ({
  page,
}) => {
  const vault = await openShortVault(page);
  for (const size of [
    { width: 560, height: 390 },
    { width: 640, height: 426 },
  ]) {
    await page.setViewportSize(size);
    await expectFullyInViewport(vault.getByRole('button', { name: 'Sign in with Autodesk' }));
    await expectFullyInViewport(vault.getByRole('button', { name: 'Use open Vault' }));
  }
});

test('Vault keeps Help and session actions together in a short restored window @unattended', async ({
  page,
}) => {
  const vault = await openShortVault(page);
  await vault.getByRole('button', { name: 'Use open Vault' }).click();
  const help = vault.getByRole('button', { name: 'Help for Vault' });
  const refresh = vault.getByRole('button', { name: 'Refresh Vault' });
  const disconnect = vault.getByRole('button', { name: 'Disconnect' });
  const controls = [help, vault.getByText('Read only', { exact: true }), refresh, disconnect];
  for (const width of [560, 480]) {
    await page.setViewportSize({ width, height: 390 });
    await expectFullyInViewport(vault.getByText('Training · Practice · Alex Operator'));
    for (const control of controls) await expectFullyInViewport(control);
    // Check for a shared row without relying on platform-specific font metrics.
    const boxes = await Promise.all(controls.map((control) => control.boundingBox()));
    const top = Math.max(...boxes.map((box) => box!.y));
    const bottom = Math.min(...boxes.map((box) => box!.y + box!.height));
    expect(top).toBeLessThan(bottom);
  }
  await help.press('Tab');
  await expect(refresh).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(disconnect).toBeFocused();
});

test('Vault results show an Item number and title together in a short restored window @unattended', async ({
  page,
}) => {
  const { vault } = await findShortWindowItem(page);
  const results = vault.getByRole('table', { name: 'Vault items' });
  await expectFullyInViewport(results.getByRole('button', { name: 'DEMO-010' }));
  await expectFullyInViewport(results.getByText('Seal', { exact: true }));
  for (const width of [560, 480, 640]) {
    await page.setViewportSize({ width, height: 426 });
    await expectFullyInViewport(results.getByRole('columnheader', { name: 'Modified' }));
    await expectFullyInViewport(results.getByRole('columnheader', { name: 'Item number' }));
  }
});

test('Vault keeps results reachable at the minimum window size @unattended', async ({ page }) => {
  const { vault } = await findShortWindowItem(page);
  await page.setViewportSize({ width: 480, height: 320 });
  const result = vault.getByRole('button', { name: 'DEMO-010', exact: true });
  await result.scrollIntoViewIfNeeded();
  await expectFullyInViewport(result);
  const header = vault.getByRole('columnheader', { name: 'Item number' });
  const box = await header.boundingBox();
  expect((await result.boundingBox())!.y).toBeGreaterThanOrEqual(box!.y + box!.height - 1);
  await result.click();
  const panel = vault.getByRole('complementary', { name: 'Item details' });
  await panel.getByRole('tab', { name: 'Where used' }).click();
  const link = panel.getByRole('button', { name: /DEMO-500/ });
  await link.scrollIntoViewIfNeeded();
  await expectFullyInViewport(link);
  await link.click();
  await expectFullyInViewport(panel.getByRole('heading', { name: 'DEMO-500' }));
  await page.keyboard.press('Escape');
  await expect(result).toBeFocused();
  await expectFullyInViewport(result);
});

test('Vault shows the linked parent with its quantity in a short restored window @unattended', async ({
  page,
}) => {
  const { vault, search } = await findShortWindowItem(page);
  await vault.getByRole('button', { name: 'DEMO-010', exact: true }).click();
  const panel = vault.getByRole('complementary', { name: 'Item details' });
  await panel.getByRole('tab', { name: 'Where used' }).click();
  const link = panel.getByRole('button', { name: /DEMO-500/ });
  const placement = panel.getByRole('listitem').filter({ hasText: 'DEMO-500' });
  const filter = panel.getByRole('searchbox', { name: 'Filter loaded links' });
  await filter.fill('DEMO-500');
  await placement.scrollIntoViewIfNeeded();
  await setVaultHidden(page, true);
  await expect(vault.getByRole('status')).toHaveText('Checking your Vault session…');
  await expect(panel).toHaveCount(0);
  await setVaultHidden(page, false);
  await expect(filter).toHaveValue('DEMO-500');
  // The result rows are replaced by the inspector in a short window.
  // Keep the source Item in view while reading a different parent number.
  await expectFullyInViewport(panel.getByRole('heading', { name: 'DEMO-010' }));
  await expectFullyInViewport(link);
  await expectFullyInViewport(placement.getByText('Position 10'));
  await expectFullyInViewport(placement.getByText('Qty 3 ea'));
  await expectFullyInViewport(placement.getByText('Included'));
  // Intersection alone doesn't catch a sticky tab covering the button.
  const tabs = await panel.getByRole('tablist').boundingBox();
  const button = await link.boundingBox();
  expect(button!.y).toBeGreaterThanOrEqual(tabs!.y + tabs!.height - 1);
  await link.click();
  await expect(panel.getByRole('heading', { name: 'DEMO-500' })).toBeVisible();
  await panel.getByRole('button', { name: 'Close item details' }).click();
  await expect(search).toHaveValue('DEMO-010');
});

test('Vault shows the full selected name in a short restored window without hovering @unattended', async ({
  page,
}) => {
  const number = 'DEMO-010-SEAL-ACTUATOR-SUBASSEMBLY-REPLACEMENT-KIT-LEFT-HAND';
  const { vault } = await findShortWindowItem(page, number);
  await vault.getByRole('button', { name: number }).press('Enter');
  const panel = vault.getByRole('complementary', { name: 'Item details' });
  const heading = panel.getByRole('heading', { name: number, exact: true });
  for (const width of [560, 1000, 480]) {
    await page.setViewportSize({ width, height: 426 });
    await expectFullyInViewport(heading);
    await expect(panel.getByText(number, { exact: true }).filter({ visible: true })).toHaveCount(1);
    expect(
      await heading.evaluate(
        (el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight,
      ),
    ).toBe(true);
  }
});

test('Vault keeps unusually long names keyboard readable in a short restored window @unattended', async ({
  page,
}) => {
  const number = 'DEMO-010-' + 'ASSEMBLY-NUMBER-'.repeat(8) + 'RIGHT-HAND';
  const { vault } = await findShortWindowItem(page, number);
  await vault.getByRole('button', { name: number }).press('Enter');
  const panel = vault.getByRole('complementary', { name: 'Item details' });
  const heading = panel.getByRole('heading', { name: number });
  await expect(panel.getByRole('tab', { name: 'Properties' })).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(panel.getByRole('button', { name: 'Close item details' })).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(heading).toBeFocused();
  await page.keyboard.press('End');
  await expect
    .poll(() =>
      heading.evaluate(
        (el) => el.scrollTop > 0 && el.scrollTop + el.clientHeight >= el.scrollHeight - 1,
      ),
    )
    .toBe(true);
  await expectFullyInViewport(panel.getByRole('tab', { name: 'Uses (BOM)' }));
});

test('Vault supports keyboard review of both BOM views in a short restored window @unattended', async ({
  page,
}) => {
  const vault = await openShortVault(page);
  await page.evaluate(() => {
    window.__directChildren = 'linked';
  });
  await vault.getByRole('button', { name: 'Sign in with Autodesk' }).press('Enter');
  await vault.getByRole('button', { name: 'Items', exact: true }).press('Enter');
  const search = vault.getByRole('searchbox', { name: 'Search Vault items' });
  await search.fill('DEMO-500');
  const result = vault.getByRole('button', { name: 'DEMO-500', exact: true });
  await result.press('Enter');
  const panel = vault.getByRole('complementary', { name: 'Item details' });
  await expectFullyInViewport(panel.getByText('Revision D', { exact: true }));
  await expect(panel.getByRole('tab', { name: 'Properties' })).toBeFocused();
  await page.keyboard.press('ArrowRight');
  const views = panel.getByRole('group', { name: 'Vault BOM view' });
  const current = views.getByRole('button', { name: 'Current' });
  const saved = views.getByRole('button', { name: 'As saved' });
  const warning = panel.getByText(/Vault returned direct Item links only/);
  await expect(warning).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(current).toBeFocused();
  await expect(current).toHaveAttribute('aria-pressed', 'true');
  await expectFullyInViewport(views);
  await warning.scrollIntoViewIfNeeded();
  await expectFullyInViewport(warning);
  await page.keyboard.press('Tab');
  await expect(saved).toBeFocused();
  await expectFullyInViewport(saved);
  await page.keyboard.press('Enter');
  await expect(saved).toHaveAttribute('aria-pressed', 'true');
  await expect(panel.getByText(/As saved when this revision/)).toBeVisible();
  await expect(warning).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(result).toBeFocused();
  await expect(search).toHaveValue('DEMO-500');
});

test('Vault round-trips a current placement and keeps earlier Item revisions separate @unattended', async ({
  page,
}) => {
  await practiceVault(page);
  await page.setViewportSize({ width: 960, height: 668 });
  await visit(page);
  const view = page.getByRole('region', { name: 'Vault files' });
  await view.getByRole('button', { name: 'Sign in with Autodesk' }).click();
  await view
    .getByRole('group', { name: 'Search type' })
    .getByRole('button', { name: 'Items' })
    .click();
  await view.getByRole('searchbox', { name: 'Search Vault items' }).fill('DEMO-010');
  await view.getByRole('button', { name: 'DEMO-010', exact: true }).click();
  const panel = view.getByRole('complementary', { name: 'Item details' });
  await panel.getByRole('tab', { name: 'Where used' }).click();
  await expect(panel.getByText('Qty 3 ea')).toBeVisible();
  await panel.getByRole('button', { name: /DEMO-500/ }).click();
  await page.evaluate(() => {
    window.__directChildren = 'linked';
  });
  await panel.getByRole('tab', { name: 'Uses (BOM)' }).click();
  await expect(panel.getByText(/Vault returned direct Item links only/)).toBeVisible();
  const views = panel.getByRole('group', { name: 'Vault BOM view' });
  await expect(views.getByRole('button', { name: 'Current' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(views).toBeInViewport();
  const row = panel.getByRole('listitem').filter({ hasText: 'DEMO-010' });
  await expect(row.getByText('Position 10')).toBeVisible();
  const filter = panel.getByRole('searchbox', { name: 'Filter loaded components' });
  await filter.fill('DEMO-010');
  const scroll = panel.locator('.vault-scroll');
  // Hide in the same task as the scroll, before any queued scroll event.
  const position = await scroll.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
    const top = el.scrollTop;
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    document.dispatchEvent(new Event('visibilitychange'));
    return top;
  });
  expect(position).toBeGreaterThan(0);
  await expect(panel).toHaveCount(0);
  await setVaultHidden(page, false);
  await expect(filter).toHaveValue('DEMO-010');
  await expect.poll(() => scroll.evaluate((el) => el.scrollTop)).toBe(position);
  await expect(row.getByText('Qty 3 ea')).toBeVisible();
  await expect(row.getByText('Included')).toBeVisible();
  await views.getByRole('button', { name: 'As saved' }).click();
  await expect(panel.getByText(/As saved when this revision/)).toBeVisible();
  await expect(panel.getByText(/No direct BOM components/)).toBeVisible();
  await expect(panel.getByText(/link from Where used/)).toHaveCount(0);
  await expect(row).toHaveCount(0);
  await views.getByRole('button', { name: 'Current' }).click();
  await expect(filter).toHaveValue('');
  await expect(row.getByText('Qty 3 ea')).toBeVisible();
  await views.getByRole('button', { name: 'As saved' }).click();
  await expect(row).toHaveCount(0);
  await page.evaluate(() => {
    window.__directChildren = 'missing';
  });
  await views.getByRole('button', { name: 'Current' }).click();
  await expect(panel.getByText(/link from Where used/)).toBeVisible();
  await expect(panel.getByText(/No direct BOM components/)).toHaveCount(0);
  await expect(row).toHaveCount(0);
  await panel.getByRole('tab', { name: 'Versions' }).click();
  await panel.getByRole('button', { name: /DEMO-500/ }).click();
  await panel.getByRole('tab', { name: 'Uses (BOM)' }).click();
  await expect(panel.getByText(/Earlier version · Showing relationships as saved/)).toBeVisible();
  await expect(views).toHaveCount(0);
  await expect(row).toHaveCount(0);
});

test('Vault inspects properties and a saved item BOM at 1366px @unattended', async ({ page }) => {
  const { view, panel, search, matches } = await inspectSearchResult(page, 1366);
  await expect(view.getByRole('table', { name: 'Vault folders and files' })).toBeVisible();
  await page.keyboard.press('ArrowRight');
  const properties = panel.getByRole('tab', { name: 'Properties' });
  await expect(properties).toBeFocused();
  await expect(panel.getByText('Brass')).toBeVisible();
  await expect(panel.getByText('0', { exact: true })).toBeVisible();
  await expect(panel.getByText('Empty', { exact: true })).toBeVisible();
  await expect(panel.getByText('Unsupported format')).toBeVisible();
  const filter = panel.getByRole('searchbox', { name: 'Filter loaded properties' });
  await filter.fill('marking');
  await expect(panel.getByText('No matches in loaded properties.')).toBeVisible();
  await expect(panel.getByText(/More available/)).toBeVisible();
  await panel.getByRole('button', { name: 'Show more properties' }).click();
  await expect(filter).toHaveValue('marking');
  await expect(panel.getByText('<b>Test</b>')).toBeVisible();
  await expect(panel.locator('b')).toHaveCount(0);
  await expect(panel.getByText('Truncated')).toBeVisible();
  await filter.press('Escape');
  await expect(filter).toHaveValue('');
  await expect(panel.getByText('Brass')).toBeVisible();
  await properties.press('End');
  await panel.getByRole('button', { name: 'DEMO-300' }).click();
  await expect(panel.getByRole('heading', { name: 'DEMO-300' })).toBeVisible();
  await expect(panel.getByText('Revision C', { exact: true })).toBeVisible();
  await expect(panel.getByText('Description', { exact: true })).toBeVisible();
  await panel.getByRole('tab', { name: 'Uses' }).click();
  await expect(panel.getByText(/Partial results/)).toBeVisible();
  await expect(panel.getByText('Qty 0 ea')).toBeVisible();
  await expect(panel.getByText('Excluded')).toBeVisible();
  await expect(panel.getByText('Matte')).toBeVisible();
  await panel.getByRole('button', { name: 'Show more components' }).click();
  await expect(panel.getByText(/Partial results/)).toBeVisible();
  const components = panel.getByRole('button', { name: 'DEMO-010' });
  await expect(components).toHaveCount(2);
  await panel.getByRole('searchbox', { name: 'Filter loaded components' }).fill('right');
  await expect(components).toHaveCount(1);
  await expect(panel.getByText('Qty 2 ea')).toBeVisible();
  await components.click();
  await expect(panel.getByText('No direct BOM components visible for this sign-in.')).toBeVisible();
  await expect(panel.getByText(/For CAD references, open Files/)).toBeVisible();
  await page.keyboard.press('Alt+ArrowLeft');
  await expect(components).toHaveCount(1);
  await expect(panel.getByText('Excluded')).toBeVisible();
  await panel.getByRole('tab', { name: 'Where used' }).click();
  await expect(panel.getByText(/could not load this section/)).toBeVisible();
  await expect(components).toHaveCount(0);
  await panel.getByRole('tab', { name: 'Versions' }).click();
  await panel.getByRole('button', { name: 'DEMO-300' }).click();
  await expect(panel.getByText('Revision B', { exact: true })).toBeVisible();
  await panel.getByRole('tab', { name: 'Uses' }).click();
  await expect(panel.getByText(/Access to this section is restricted/)).toBeVisible();
  await expect(panel.getByText(/Direct BOM components of this saved revision/)).toHaveCount(0);
  await expect(panel.getByText(/No direct BOM|Qty|DEMO-010/)).toHaveCount(0);
  await expect(view.getByRole('button', { name: /edit|download|check out|import/i })).toHaveCount(
    0,
  );
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await expect(search).toHaveValue('*valve* & *cab*');
  await expect(matches.first()).toBeFocused();
  await view.getByRole('button', { name: 'Disconnect' }).click();
  await expect(view.getByText(/Alex Operator|DEMO-300|CAB VALVE/)).toHaveCount(0);
  expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toMatch(
    /Alex Operator|CAB VALVE|DEMO-300|Matte|Brass/,
  );
});

test('Vault follows version-specific file links and returns to search at 780px @unattended', async ({
  page,
}) => {
  const { view, panel, search, matches } = await inspectSearchResult(page, 780);
  await expect(view.getByRole('table', { name: 'Vault folders and files' })).toBeHidden();
  await panel.getByRole('tab', { name: 'Where used' }).click();
  await panel.getByRole('button', { name: 'CAB VALVE.idw' }).click();
  await expect(panel.getByRole('heading', { name: 'CAB VALVE.idw' })).toBeVisible();
  await panel.getByRole('tab', { name: 'Uses' }).click();
  await expect(panel.getByText(/Attachment/)).toBeVisible();
  await expect(panel.getByText(/Dependency/)).toBeVisible();
  await panel.getByRole('button', { name: 'CAB VALVE.ipt' }).first().click();
  await expect(panel.getByText('Version 6', { exact: true })).toBeVisible();
  await expect(panel.getByRole('tab', { name: 'Uses' })).toHaveAttribute('aria-selected', 'true');
  await panel.getByRole('tab', { name: 'Properties' }).click();
  await expect(panel.getByText('Bronze')).toBeVisible();
  await expect(panel.getByText('Check-in comment', { exact: true })).toBeVisible();
  await expect(panel.getByText('Description', { exact: true })).toHaveCount(0);
  await panel.getByRole('tab', { name: 'Items' }).click();
  await panel.getByRole('button', { name: 'DEMO-300' }).click();
  await panel.getByRole('tab', { name: 'Files' }).click();
  await expect(panel.getByText(/Check-in comment.*First production issue/)).toBeVisible();
  await panel.getByRole('button', { name: 'CAB VALVE.ipt' }).click();
  await expect(panel.getByText('Version 6', { exact: true })).toBeVisible();
  expect(
    await panel.evaluate((node) => {
      const scroll = node.querySelector('.vault-scroll')!;
      return (
        scroll.scrollWidth <= scroll.clientWidth &&
        document.documentElement.scrollWidth <= innerWidth
      );
    }),
  ).toBe(true);
  await panel.getByRole('tab', { name: 'Versions' }).click();
  await expect(panel.getByRole('button', { name: 'Inspect version 6' })).toBeVisible();
  await expect(panel.getByText('Version 6', { exact: true })).toBeVisible();
  expect(
    await page.evaluate(
      () =>
        window.__inventoryRequests
          .filter((r) => r.method === 'service.engineering.vault' && r.params.action === 'versions')
          .at(-1)?.params,
    ),
  ).toEqual({ action: 'versions', session: 'b'.repeat(32), id: '301', iteration: '4' });
  await panel.getByRole('button', { name: 'Back' }).click();
  await expect(panel.getByRole('heading', { name: 'DEMO-300' })).toBeVisible();
  await panel.getByRole('button', { name: 'Close item details' }).click();
  await expect(search).toHaveValue('*valve* & *cab*');
  await expect(matches).toHaveCount(2);
  await expect(matches.first()).toBeFocused();
});

test('Vault explains incomplete Item links without guessing a newer association @unattended', async ({
  page,
}) => {
  const { panel } = await inspectSearchResult(page, 1366);
  await page.evaluate(() => {
    const source = window.__vaultFixture!;
    window.__vaultFixture = async (request) => {
      const result = (await source(request)) as { detail?: Record<string, unknown> };
      if (request.action === 'file_detail' && request.section === 'items' && result.detail) {
        result.detail.coverage = 'partial';
        result.detail.links = [];
      }
      return result;
    };
  });
  await panel.getByRole('tab', { name: 'Items' }).click();
  await expect(panel.getByRole('status')).toContainText('file version 7');
  await expect(panel.getByRole('status')).toContainText('Search Items by number');
  await expect(panel.getByText(/No linked items|restricted for this sign-in|DEMO-300/)).toHaveCount(
    0,
  );
  await expect(panel.getByRole('heading', { name: 'CAB VALVE.ipt' })).toBeVisible();
});

test('Vault keeps visible work in place across app switches @unattended', async ({ page }) => {
  const { view, panel, search } = await inspectSearchResult(page, 1366);
  await panel.getByRole('tab', { name: 'Properties' }).click();
  const filter = panel.getByRole('searchbox', { name: 'Filter loaded properties' });
  await filter.fill('marking');
  await panel.getByRole('button', { name: 'Show more properties' }).click();
  await expect(panel.getByText('<b>Test</b>')).toBeVisible();
  const before = await filter.elementHandle();
  if (!before) throw new Error('Expected the active Vault filter');
  const actions = () =>
    page.evaluate(() =>
      window.__inventoryRequests
        .filter((r) => r.method === 'service.engineering.vault')
        .map((r) => r.params.action),
    );
  const start = (await actions()).length;
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await expect(view.getByText('Checking your Vault session…')).toHaveCount(0);
  await expect(filter).toHaveValue('marking');
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect.poll(async () => (await actions()).slice(start)).toEqual(['check']);
  await expect(search).toHaveValue('*valve* & *cab*');
  await expect(filter).toHaveValue('marking');
  expect(await before.evaluate((element) => element.isConnected)).toBe(true);
  await expect(panel.getByText('<b>Test</b>')).toBeVisible();
  await page.evaluate(() => {
    window.dispatchEvent(new Event('blur'));
    window.__closedVault = true;
    window.dispatchEvent(new Event('focus'));
  });
  await expect(view.getByText(/Open Vault Client 2027/)).toBeVisible();
  await expect(view.getByText(/Alex Operator|CAB VALVE|<b>Test/)).toHaveCount(0);
});

test('Vault finishes the current search while another app has focus @unattended', async ({
  page,
}) => {
  await practiceVault(page);
  await visit(page);
  const view = page.getByRole('region', { name: 'Vault files' });
  await view.getByRole('button', { name: 'Sign in with Autodesk' }).click();
  const search = view.getByRole('searchbox', { name: 'Search Vault' });
  await search.fill('*valve* & *cab*');
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await expect(view.getByRole('button', { name: 'CAB VALVE.ipt', exact: true })).toHaveCount(2);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(search).toHaveValue('*valve* & *cab*');
  const requests = await page.evaluate(() =>
    window.__inventoryRequests
      .filter((r) => r.method === 'service.engineering.vault')
      .map((r) => r.params.action),
  );
  expect(requests.filter((action) => action !== 'check')).toEqual(['connect_direct', 'search']);
});

test('Vault retains list scroll and selection across real focus transfers @unattended', async ({
  page,
}) => {
  await practiceVault(page);
  await page.setViewportSize({ width: 1800, height: 900 });
  await visit(page);
  const view = page.getByRole('region', { name: 'Vault files' });
  await view.getByRole('button', { name: 'Sign in with Autodesk' }).click();
  const search = view.getByRole('searchbox', { name: 'Search Vault' });
  await search.fill('valve scroll');
  await view.getByRole('button', { name: 'CAB VALVE.ipt', exact: true }).click();
  await expect(view.getByText('First production issue')).toBeVisible();
  const list = view.locator('.vault-list .vault-scroll');
  const position = await list.evaluate((el) => el.scrollTop);
  expect(position).toBeGreaterThan(0);
  // Move input focus into a separate browsing context without hiding the document.
  const transfer = await page.evaluate(() => {
    const other = document.createElement('iframe');
    other.id = 'second-context';
    other.style.cssText = 'position:fixed;right:0;bottom:0;width:1px;height:1px';
    document.body.appendChild(other);
    let blurred = false;
    window.addEventListener(
      'blur',
      () => {
        blurred = true;
      },
      { once: true },
    );
    other.contentWindow!.focus();
    return { blurred, hidden: document.hidden };
  });
  expect(transfer).toEqual({ blurred: true, hidden: false });
  await expect(view.getByText('First production issue')).toBeVisible();
  await expect(list).toHaveJSProperty('scrollTop', position);
  await search.focus();
  await page.evaluate(() => document.getElementById('second-context')?.remove());
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.__inventoryRequests
          .filter((r) => r.method === 'service.engineering.vault')
          .map((r) => r.params.action)
          .at(-1),
      ),
    )
    .toBe('check');
  await expect(list).toHaveJSProperty('scrollTop', position);
  await expect(list.locator('tr[data-selected="true"]')).toContainText('CAB VALVE.ipt');
  await expect(view.getByText('First production issue')).toBeVisible();
});

test('Vault clears a missing detail after checking the returning account @unattended', async ({
  page,
}) => {
  const { view, panel } = await inspectSearchResult(page, 1366);
  await panel.getByRole('tab', { name: 'Properties' }).click();
  await expect(panel.getByText('Brass')).toBeVisible();
  await page.evaluate(() => {
    const vault = window.__vaultFixture!;
    window.__vaultFixture = (request) =>
      request.action === 'file_detail'
        ? { status: 'restricted', message: 'raw fault' }
        : vault(request);
  });
  await setVaultHidden(page, true);
  await expect(view.getByText(/Alex Operator|CAB VALVE|Brass/)).toHaveCount(0);
  await setVaultHidden(page, false);
  await expect(view.getByText(/Vault access changed/)).toBeVisible();
  await expect(view.getByText(/Alex Operator|CAB VALVE|Brass|raw fault/)).toHaveCount(0);
  await expect(view.getByRole('searchbox')).toHaveCount(0);
});

test('Vault reports missing setup and never signs in after leaving @unattended', async ({
  page,
}) => {
  await practiceVault(page);
  await visit(page);
  const view = page.getByRole('region', { name: 'Vault files' });
  await page.evaluate(() => {
    const vault = window.__vaultFixture!;
    let first = true;
    window.__vaultFixture = async (request) => {
      if (request.action === 'connect_direct') {
        if (first) {
          first = false;
          return { status: 'setup_required', message: 'raw fault' };
        }
        await new Promise<void>((resolve) => {
          window.__finishVaultSignIn = resolve;
        });
      }
      return vault(request);
    };
  });
  const signIn = view.getByRole('button', { name: 'Sign in with Autodesk' });
  await signIn.click();
  await expect(view.getByText(/signed connector/)).toBeVisible();
  await expect(view.getByText('raw fault')).toHaveCount(0);
  await expect(view.locator('input')).toHaveCount(0);
  await signIn.click();
  await expect(view.getByText(/three minutes/)).toBeVisible();
  await expect(view.getByRole('button', { name: 'Cancel' })).toBeVisible();
  await openServiceWorkflow(page, 'Inventory');
  const waiting = await waitForCancellation(page);
  expect(waiting[1]).toEqual({
    action: 'connect_direct',
    attempt: expect.stringMatching(/^[a-f0-9]{32}$/),
  });
  expect(waiting[2]).toEqual({ action: 'cancel_direct', attempt: waiting[1].attempt });
  await page.evaluate(() => window.__finishVaultSignIn?.());
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.__inventoryRequests
          .filter((request) => request.method === 'service.engineering.vault')
          .map((request) => request.params.action),
      ),
    )
    .toEqual(['connect_direct', 'connect_direct', 'cancel_direct', 'disconnect']);
  await openServiceWorkflow(page, 'Vault');
  await expect(signIn).toBeVisible();
  await expect(view.getByText(/Alex Operator|Controls/)).toHaveCount(0);
});

test('Vault keeps a legacy add-in on file folders, search and version history @unattended', async ({
  page,
}) => {
  await practiceVault(page);
  await page.setViewportSize({ width: 780, height: 600 });
  await visit(page);
  await page.evaluate(() => {
    window.__legacyVault = true;
  });
  const view = page.getByRole('region', { name: 'Vault files' });
  await view.getByRole('button', { name: 'Use open Vault' }).click();
  await expect(view.getByRole('note')).toContainText('current signed connector');
  await expect(view.getByRole('group', { name: 'Search type' })).toHaveCount(0);
  await view.getByRole('button', { name: 'Controls', exact: true }).click();
  await expect(view.getByText('CAB VALVE.idw')).toBeVisible();
  await view.getByRole('button', { name: 'CAB VALVE.ipt', exact: true }).click();
  const panel = view.getByRole('complementary', { name: 'File details' });
  await expect(panel.getByText(/Check-in comment.*First production issue/)).toBeVisible();
  await expect(panel.getByRole('button', { name: /Inspect version/ })).toHaveCount(0);
  await expect(panel.getByRole('tab')).toHaveCount(1);
  await expect(panel.getByRole('tab', { name: 'Versions' })).toBeVisible();
  await page.keyboard.press('Escape');
  await view.getByRole('searchbox').fill('valve');
  const rows = view.getByRole('button', { name: 'CAB VALVE.ipt', exact: true });
  await expect(rows).toHaveCount(2);
  await rows.last().click();
  await expect(panel.getByText('Lifecycle · Unknown')).toBeVisible();
  await expect(panel.getByText('Not assigned')).toHaveCount(0);
  const reads = await page.evaluate(() =>
    window.__inventoryRequests
      .filter((request) => request.method === 'service.engineering.vault')
      .map((request) => request.params),
  );
  expect(reads.filter((packet) => packet.action === 'versions')).toEqual([
    { action: 'versions', session: 'b'.repeat(32), id: '301' },
    { action: 'versions', session: 'b'.repeat(32), id: '19' },
  ]);
  expect(reads.some((packet) => /_detail|item_search/.test(packet.action))).toBe(false);
});

test('Vault cancels an Autodesk prompt before it returns a ticket @unattended', async ({
  page,
}) => {
  await practiceVault(page);
  await visit(page);
  const view = page.getByRole('region', { name: 'Vault files' });
  await page.evaluate(() => {
    const vault = window.__vaultFixture!;
    window.__vaultFixture = async (request) => {
      if (request.action === 'connect_direct') {
        await new Promise<void>((resolve) => {
          window.__finishVaultSignIn = resolve;
        });
        return { status: 'declined' };
      }
      return vault(request);
    };
  });
  const signIn = view.getByRole('button', { name: 'Sign in with Autodesk' });
  await signIn.click();
  await view.getByRole('button', { name: 'Cancel' }).click();
  await expect(signIn).toBeVisible();
  const packets = await waitForCancellation(page);
  expect(packets[0].attempt).toMatch(/^[a-f0-9]{32}$/);
  expect(packets).toEqual([
    { action: 'connect_direct', attempt: packets[0].attempt },
    { action: 'cancel_direct', attempt: packets[0].attempt },
  ]);
  await view.getByRole('button', { name: 'Use open Vault' }).click();
  await expect(view.getByText('Controls', { exact: true })).toBeVisible();
  await page.evaluate(() => window.__finishVaultSignIn?.());
  await expect(view.getByRole('button', { name: 'Disconnect' })).toBeVisible();
});

test('Vault offers an interrupted search only after matching consent @unattended', async ({
  page,
}) => {
  await practiceVault(page);
  await page.setViewportSize({ width: 780, height: 620 });
  await visit(page);
  const view = page.getByRole('region', { name: 'Vault files' });
  await view.getByRole('button', { name: 'Use open Vault' }).click();
  const input = view.getByRole('searchbox', { name: 'Search Vault' });
  const query = '*valve* & *cab*';
  await input.fill(query);
  const files = view.getByRole('button', { name: 'CAB VALVE.ipt', exact: true });
  await expect(files).toHaveCount(2);
  const drop = async () => {
    await page.evaluate(() => {
      window.__closedVault = true;
    });
    await view.getByRole('button', { name: 'Refresh Vault' }).click();
    await expect(view.getByText('Vault is disconnected')).toBeVisible();
    await expect(view.getByText(/Alex Operator|CAB VALVE|interrupted/i)).toHaveCount(0);
    await page.evaluate(() => {
      window.__closedVault = false;
    });
  };
  await drop();
  await view.getByRole('button', { name: 'Sign in with Autodesk' }).click();
  const repeat = view.getByRole('button', { name: 'Repeat file search' });
  await expect(repeat).toBeVisible();
  await expect(input).toHaveValue('');
  await expect(files).toHaveCount(0);
  await repeat.press('Enter');
  await expect(files).toHaveCount(2);
  await expect(input).toHaveValue(query);
  await expect(repeat).toHaveCount(0);
  await drop();
  await page.evaluate(() => {
    const vault = window.__vaultFixture!;
    window.__vaultFixture = async (request) => {
      const result = await vault(request);
      if (request.action !== 'connect' || !result || typeof result !== 'object') return result;
      return { ...result, identity: { server: 'Practice', vault: 'Training', user: 'Other user' } };
    };
  });
  await view.getByRole('button', { name: 'Use open Vault' }).click();
  await expect(view.getByText(/Other user/)).toBeVisible();
  await expect(repeat).toHaveCount(0);
  await expect(input).toHaveValue('');
  await expect(files).toHaveCount(0);
  expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toContain(
    query,
  );
});

test('Vault removes a revoked search result before showing a hidden view @unattended', async ({
  page,
}) => {
  const { view, panel, search } = await inspectSearchResult(page, 1366);
  await page.evaluate(() => {
    const vault = window.__vaultFixture!;
    window.__vaultFixture = (request) =>
      request.action === 'search'
        ? { status: 'ready', session: request.session, files: [] }
        : vault(request);
  });
  await setVaultHidden(page, true);
  await expect(view.getByRole('status')).toHaveText('Checking your Vault session…');
  await setVaultHidden(page, false);
  await expect(view.getByText('No matching files')).toBeVisible();
  await expect(search).toHaveValue('*valve* & *cab*');
  await expect(panel).toHaveCount(0);
  await expect(view.getByText(/CAB VALVE|First production issue/)).toHaveCount(0);
});
