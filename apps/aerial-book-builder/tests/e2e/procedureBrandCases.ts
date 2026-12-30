import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { button, home, nav } from './guideMovie';
import { leanGuideHandler } from './leanGuideFixture';
import { pilotFor } from './pilotFixture';
import { grids } from './procedureVisitorCases';

declare global {
  interface Window {
    __brandFixture?: boolean;
  }
}

async function fixture(page: Page) {
  await pilotFor(page, ['procedures']);
  await page.addInitScript(() => {
    window.__brandFixture = true;
    document.addEventListener(
      'readystatechange',
      () => {
        window.__inventoryScenario.role = 'Administrator';
      },
      { once: true },
    );
  });
  const base = leanGuideHandler();
  const state = {
    version: 0,
    brand: null as { name?: string } | null,
    posts: 0,
    writes: [] as string[],
    revoke: false,
  };
  const origin = 'https://manuals.example:8443';
  const token = 'A'.repeat(32);
  const link = (kind: 'pdf' | 'steps') => ({
    url: origin + '/posted/#' + kind + '=' + token,
    grid: grids[kind],
  });
  await page.exposeFunction('__leanService', (path: string, raw: string, id?: string) => {
    const { expected_context: context, ...body } = JSON.parse(raw);
    const reply = (values: object) => ({
      status: 200,
      data: { contract: 'companion-v1', context, ...values },
    });
    if (id) state.writes.push(path);
    if (path === '/lean/sop-brand')
      return reply({ available: true, revision: String(state.version), brand: state.brand });
    if (path === '/lean/sop-set-brand') {
      expect(id).toBeTruthy();
      expect(body.expected_revision).toBe(String(state.version));
      expect(body.note).toBe('Practice only');
      state.brand = body.brand;
      return reply({
        outcome: 'sop_configured',
        revision: String(++state.version),
        reference: 'Brand',
      });
    }
    if (path === '/lean/sop-posts') {
      expect(body.procedure_id).toBe('INS-10');
      state.posts++;
      const active = !state.revoke || state.posts % 2 === 1;
      return reply({
        version: '2',
        available: true,
        active,
        origin,
        revision: '3',
        protected: true,
        expires_at: '2099-01-01T00:00:00Z',
        token: active ? token : null,
        links: active ? { steps: link('steps'), pdf: link('pdf') } : {},
      });
    }
    return base(path, raw, id);
  });
  await home(page);
  await nav(page, 'Procedures').click();
  return { state, area: page.locator('.lean-area') };
}

export function procedureBrandCases() {
  test('Procedure company mark · new drafts inherit a reviewed mark and edits are preserved @unattended', async ({
    page,
  }) => {
    const { state, area } = await fixture(page);
    await button(area, 'Company mark').click();
    await area.getByLabel('Use the UTEM badge').uncheck();
    await area.getByLabel('Company name (optional)').fill('Practice Works');
    await area.getByLabel('Reason for change').fill('Practice only');
    await expect(button(area, 'Save company mark')).toBeDisabled();
    await area.getByLabel('Use this company mark for new drafts').check();
    await button(area, 'Save company mark').click();
    await expect(area.getByText('Company mark saved for new drafts.')).toBeVisible();
    await button(area, 'Back').click();
    await button(area, 'New procedure').click();
    await area.locator('summary').filter({ hasText: 'Print settings for this revision' }).click();
    const name = area.getByLabel('Company name (optional)');
    await expect(name).toHaveValue('Practice Works');
    await name.fill('Local exception');
    state.brand = { name: 'Replacement' };
    state.version++;
    await button(area, 'Check the current company mark').click();
    await expect(area.getByText('Replacement', { exact: true })).toBeVisible();
    await expect(name).toHaveValue('Local exception');
    await button(area, 'Apply to this draft').click();
    await expect(name).toHaveValue('Replacement');
    expect(state.writes).toEqual(['/lean/sop-set-brand']);
  });
  test('Procedure company mark · live PDF export stays separate and refuses revoked links @unattended', async ({
    page,
  }) => {
    const { state, area } = await fixture(page);
    await button(area, 'Browse folders').click();
    await button(area, 'Export all').click();
    const downloads: string[] = [];
    page.on('download', (item) => downloads.push(item.suggestedFilename()));
    const csv = async (name: string) => {
      const [download] = await Promise.all([
        page.waitForEvent('download'),
        button(area, name).click(),
      ]);
      return readFile(await download.path(), 'utf8');
    };
    expect(await csv('Download CSV index')).not.toContain('/posted/');
    expect(state.posts).toBe(0);
    await area.locator('summary').filter({ hasText: 'Existing visitor PDF links' }).click();
    const check = area.getByLabel('I can keep this CSV and its visitor links private.');
    const action = 'Download CSV with live PDFs';
    await expect(button(area, action)).toBeDisabled();
    await check.check();
    const content = await csv(action);
    expect(content).toContain('https://manuals.example:8443/posted/#pdf=' + 'A'.repeat(32));
    expect(content).not.toContain('#steps=');
    expect(state.posts).toBe(2);
    await expect(check).not.toBeChecked();
    state.revoke = true;
    await check.check();
    await button(area, action).click();
    await expect(area.getByRole('alert')).toContainText(
      'A visitor link or print permission changed.',
    );
    await expect(area).not.toContainText('/posted/');
    expect(downloads).toHaveLength(2);
    expect(state.writes).toEqual([]);
  });
}
