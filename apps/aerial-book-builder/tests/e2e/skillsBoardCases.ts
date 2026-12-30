import { expect, test } from '@playwright/test';
import { button, home, nav } from './guideMovie';
import { leanGuideHandler } from './leanGuideFixture';
import { pilotFor } from './pilotFixture';
import { renderedPages } from './purchasingMrpCases';

export function skillsBoardCases() {
  test('station display keeps the wall and verified paper private through refresh and access loss @skills-walkthrough', async ({
    page,
  }, info) => {
    const matrix = leanGuideHandler();
    const reports: Record<string, unknown>[] = [];
    const today = '2026-12-25';
    const privateData =
      /Sample Trainee|E-18|Hidden station|Secret|TEST-PERSON|S-1-5-21|666AAABBB000/;
    let minimum = 2;
    let revoked = false;
    const area = page.locator('.lean-area');
    const display = page.getByRole('dialog', { name: 'Skills station display' });
    await page.clock.install();
    await pilotFor(page, ['skills']);
    await page.exposeFunction('__leanService', (path: string, raw: string, id?: string) => {
      if (path !== '/lean/skills-report') return matrix(path, raw, id);
      const { expected_context, ...scope } = JSON.parse(raw);
      reports.push(scope);
      if (revoked) return { status: 403, data: { error: 'forbidden' } };
      const team = { station: 'Bay 4', shift: 'Day' };
      const skill = { ...team, skill_id: 'GAUGE', skill: 'Inspect clip' };
      const target = { ...skill, employee: 'Sample Trainee', employee_id: 'E-18', level: 3 };
      const row = { target, level: 3, gaps: [], expires_on: '2027-01-23' };
      return {
        status: 200,
        data: {
          contract: 'companion-v1',
          context: expected_context,
          today,
          goals: [
            { ...skill, minimum, level: 3, revision: '1' },
            {
              ...team,
              skill: 'Set up fixture',
              skill_id: 'FIX',
              minimum: 1,
              level: 2,
              revision: '1',
            },
          ],
          targets: [
            row,
            {
              ...row,
              target: { ...target, employee_id: 'TEST-PERSON', station: 'Hidden station' },
            },
            {
              ...row,
              target: { ...target, employee_id: 'TEST-PERSON-2' },
              level: null,
              gaps: ['unassessed'],
              planned_on: today,
              expires_on: null,
            },
            {
              ...row,
              target: { ...target, skill_id: 'FIX', skill: 'Set up fixture' },
              expires_on: null,
            },
          ],
          assignments: [
            {
              ...team,
              code: '666AAABBB000',
              total: 2,
              done: 1,
              waiting: 1,
              archived: false,
              cancelled: false,
            },
          ],
          history: [{ recorded_by_name: 'Secret' }],
          activity: [{ signed_name: 'Secret', score: 2 }],
        },
      };
    });
    await home(page);
    await nav(page, 'Skills').click();
    await area.getByLabel('Employee, skill or SOP').fill('Sample Trainee');
    await area.getByLabel('Station', { exact: true }).fill('Bay 4');
    await button(area, 'Station display').click();
    await expect(display.getByText('1 more needed')).toBeVisible();
    await expect(area).not.toContainText(privateData);
    await expect(area.getByLabel('Employee, skill or SOP')).toHaveCount(0);
    expect(reports[0]).toEqual({ station: 'Bay 4' });
    await button(display, 'Station & shift').click();
    await expect(display.locator('option[value="Bay 4"]')).toHaveCount(1);
    await expect(display.locator('option[value="Hidden station"]')).toHaveCount(0);
    await display.getByLabel('Shift', { exact: true }).fill('Day');
    await button(display, 'Apply filters').click();
    await expect(display.getByText('1 more needed')).toBeVisible();
    expect(reports.at(-1)).toEqual({ station: 'Bay 4', shift: 'Day' });
    await expect(display).toContainText('Pending trainer checks 1');
    await page.screenshot({ path: info.outputPath('station-display.png') });
    await page.setViewportSize({ width: 700, height: 680 });
    await button(display, 'Light view').click();
    const body = display.locator('.lean-body');
    expect(await body.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(
      1,
    );
    await page.screenshot({ path: info.outputPath('station-narrow.png') });

    await page.evaluate(() => {
      window.print = () => {
        const source = document.querySelector('body > .lean-paper');
        if (!source) throw new Error('Missing verified board');
        const copy = source.cloneNode(true) as HTMLElement;
        copy.id = 'station-print';
        document.body.append(copy);
      };
    });
    await button(display, 'Print or save PDF').click();
    await expect(page.locator('#station-print')).toHaveCount(1);
    const pages = await renderedPages(
      await page.pdf({ preferCSSPageSize: true, format: 'Letter' }),
    );
    expect(pages.join(' ')).toContain(today);
    expect(pages.join(' ')).toContain('Inspect clip');
    expect(pages.join(' ')).not.toMatch(privateData);
    await page.evaluate(() => document.getElementById('station-print')?.remove());
    minimum = 3;
    await button(display, 'Print or save PDF').click();
    await expect(display.getByRole('alert')).toContainText('Coverage changed');
    await expect(page.locator('#station-print')).toHaveCount(0);
    await button(display, 'Refresh').click();
    await expect(display.getByText('2 more needed')).toBeVisible();
    minimum = 4;
    await page.clock.fastForward(31_000);
    await button(display, 'Dark view').click();
    await page.clock.fastForward(31_000);
    await expect(display.getByText('3 more needed')).toBeVisible();
    async function visibility(state: 'hidden' | 'visible') {
      await page.evaluate((value) => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, value });
        document.dispatchEvent(new Event('visibilitychange'));
      }, state);
    }
    await visibility('hidden');
    await expect(display.getByText('Station display paused.')).toBeVisible();
    const paused = reports.length;
    await page.clock.fastForward(121_000);
    expect(reports).toHaveLength(paused);
    await visibility('visible');
    await expect(display.getByText('3 more needed')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(display).toContainText('Stop sharing');
    await button(display, 'Return to matrix').click();
    await expect(area.getByLabel('Employee, skill or SOP')).toHaveValue('Sample Trainee');
    const closed = reports.length;
    await page.clock.fastForward(61_000);
    expect(reports).toHaveLength(closed);

    await button(area, 'Station display').click();
    await expect(display.getByText('3 more needed')).toBeVisible();
    revoked = true;
    await button(display, 'Refresh').click();
    await expect(area.getByText(/Access changed. This view has been cleared/)).toBeVisible();
    await expect(display).toHaveCount(0);
    await expect(area).not.toContainText('Inspect clip');
    await page.evaluate(() => {
      const settings = window.__pilotSettings!;
      settings.settings[0].supervisors = [];
      settings.revision = '2';
    });
    await page.clock.fastForward(31_000);
    await expect(display.getByText('Station display cleared')).toBeVisible();
    await expect(area).not.toContainText('My training');
    await expect(area).not.toContainText(privateData);
  });
}
