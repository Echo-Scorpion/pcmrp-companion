import { expect, test } from '@playwright/test';
import type { ProcedureResponse, SopMyFeedbackItem } from '../../src/service/generated/types.gen';
import { button, home, nav } from './guideMovie';
import { leanGuideHandler } from './leanGuideFixture';
import { pilotFor } from './pilotFixture';
import { feedbackGrid } from './procedureFeedbackGrid';

export function procedureFeedbackCases() {
  test('Procedure feedback · supervisor changes the default, existing procedures and one signed procedure @unattended', async ({
    page,
  }) => {
    const base = leanGuideHandler();
    const writes: unknown[] = [];
    let enabled = true;
    let future = true;
    await pilotFor(page, ['procedures']);
    await page.exposeFunction('__leanService', (path: string, raw: string, command?: string) => {
      const { expected_context, ...query } = JSON.parse(raw);
      const reply = (data: object) => ({
        status: 200,
        data: { contract: 'companion-v1', context: expected_context, ...data },
      });
      if (path === '/lean/sop-feedback-policy')
        return reply({
          procedure_id: query.procedure_id ?? null,
          enabled: query.procedure_id ? enabled : null,
          revision: String(writes.length),
          existing_total: 1,
          existing_enabled: Number(enabled),
          future_enabled: future,
        });
      if (path === '/lean/sop-set-feedback' && command) {
        writes.push(query);
        if (query.scope !== 'future') enabled = query.enabled;
        if (['future', 'all'].includes(query.scope)) future = query.enabled;
        return reply({
          revision: String(writes.length),
          outcome: 'sop_configured',
          reference: query.procedure_id ?? 'Feedback',
        });
      }
      if (path === '/lean/procedure')
        return reply({
          ...(base(path, raw).data as ProcedureResponse),
          feedback_enabled: enabled,
          // An old cached grid must stay hidden when the current setting is off.
          feedback_grid: feedbackGrid,
        });
      if (path === '/lean/sop-my-feedback') return reply({ items: [], next_offset: null });
      return base(path, raw, command);
    });
    await home(page);
    await nav(page, 'Procedures').click();
    const area = page.locator('.lean-area');
    const save = button(area, 'Save feedback settings');
    const choose = async (value: 'on' | 'off', reason: string) => {
      await area.getByLabel('Accept new feedback').selectOption(value);
      await area.getByLabel('Reason for changing feedback').fill(reason);
      await expect(save).toBeDisabled();
      await area.getByRole('checkbox', { name: /Turn feedback (on|off) for/ }).check();
      await save.click();
    };
    await button(area, 'Feedback settings').click();
    await choose('off', 'Pause new IDs');
    await expect(area).toContainText('Feedback for future procedures is off.');
    await area.getByLabel('Apply to').selectOption('existing');
    await expect(area).toContainText('replaces individual choices');
    await choose('off', 'Check issued sheets');
    await expect(area).toContainText('Feedback is on for 0 of 1 existing procedure');
    await button(area, 'Back').click();
    const scan = area.getByLabel('Scan station code or enter procedure ID');
    await scan.fill('FEEDBACK/INS-10/3');
    await scan.press('Enter');
    await expect(area).toContainText('Feedback is off for this procedure.');
    await expect(area).toContainText('My feedback on this revision');
    await expect(area.getByRole('textbox')).toHaveCount(0);
    await expect(button(area, 'Submit feedback')).toHaveCount(0);
    await button(area, 'Back').click();
    await scan.fill('SOP/INS-10');
    await scan.press('Enter');
    await expect(area).toContainText('Feedback is off for this procedure.');
    await expect(area.getByText('Report a problem', { exact: true })).toHaveCount(0);
    await button(area, 'Print preview').click();
    const preview = area.locator('.sop-sheet:visible').first();
    await expect(preview.getByRole('img', { name: 'SOP/INS-10', exact: true })).toBeVisible();
    await expect(preview.getByRole('img', { name: 'FEEDBACK/INS-10/3', exact: true })).toHaveCount(
      0,
    );
    await button(area, 'Back to steps').click();
    await button(area, 'Procedure feedback').click();
    await choose('on', 'Review complete');
    await expect(area).toContainText('INS-10 · Feedback is on');
    await button(area, 'Back').click();
    await expect(area.getByText('Report a problem', { exact: true })).toBeVisible();
    await button(area, 'All steps').click();
    await expect(area.getByRole('img', { name: 'FEEDBACK/INS-10/3', exact: true })).toBeVisible();
    expect(future).toBe(false);
    expect(writes).toEqual([
      { scope: 'future', enabled: false, note: 'Pause new IDs', expected_revision: '0' },
      {
        scope: 'existing',
        enabled: false,
        note: 'Check issued sheets',
        expected_revision: '1',
        expected_total: 1,
      },
      {
        scope: 'procedure',
        enabled: true,
        note: 'Review complete',
        expected_revision: '2',
        procedure_id: 'INS-10',
      },
    ]);
  });

  test('Procedure feedback · reader sees earlier feedback controls without supervisor settings @unattended', async ({
    page,
  }) => {
    const base = leanGuideHandler();
    const accesses: string[] = [];
    await pilotFor(page, ['procedures']);
    await page.addInitScript(() => {
      document.addEventListener(
        'readystatechange',
        () => {
          window.__inventoryScenario.role = 'Operator';
          window.__inventoryScenario.permissions = {
            assign_part_types: false,
            manage_part_types: false,
            manage_users: false,
            submit_suggestions: false,
            purchasing: false,
          };
          for (const setting of window.__pilotSettings!.settings) setting.supervisors = [];
        },
        { once: true },
      );
    });
    await page.exposeFunction('__leanService', (path: string, raw: string, command?: string) => {
      if (command || path === '/lean/sop-feedback-policy') accesses.push(path);
      if (path === '/lean/procedure') {
        const result = base(path, raw);
        return {
          ...result,
          data: { ...(result.data as ProcedureResponse), feedback_enabled: false },
        };
      }
      return base(path, raw, command);
    });
    await home(page);
    await nav(page, 'Procedures').click();
    const area = page.locator('.lean-area');
    await expect(button(area, 'My feedback')).toBeVisible();
    await expect(button(area, 'Feedback settings')).toHaveCount(0);
    const scan = area.getByLabel('Scan station code or enter procedure ID');
    await scan.fill('SOP/INS-10');
    await scan.press('Enter');
    await expect(area).toContainText('Feedback is off for this procedure.');
    await expect(area).toContainText('My feedback on this revision');
    await expect(button(area, 'Procedure feedback')).toHaveCount(0);
    expect(accesses).toEqual([]);
  });

  test('Procedure feedback · scan approved paper, answer the earlier revision and clear lost access @unattended', async ({
    page,
  }, info) => {
    const base = leanGuideHandler();
    const writes: unknown[] = [];
    const reads: string[] = [];
    const sheet = { procedure_id: 'INS-10', revision: '2' };
    const note = 'Please show both edges of the clip.';
    let report: SopMyFeedbackItem | undefined;
    let denied = false;
    let currentRevision = '3';
    await pilotFor(page, ['procedures']);
    await page.exposeFunction('__leanService', (path: string, raw: string, command?: string) => {
      const { expected_context, ...query } = JSON.parse(raw);
      const reply = (data: object) => ({
        status: 200,
        data: { contract: 'companion-v1', context: expected_context, ...data },
      });
      if (command) writes.push({ path, query });
      else reads.push(path);
      if (path === '/lean/procedure') {
        const seed = base(path, raw).data as ProcedureResponse;
        if (query.revision !== '2') return reply({ ...seed, feedback_grid: feedbackGrid });
        const selected = { ...seed.selected, revision: '2', title: 'Measure the old clip' };
        const current = { ...seed.selected, revision: currentRevision };
        return reply({
          ...seed,
          selected,
          current,
          latest: current,
          content: { ...seed.content, title: selected.title },
        });
      }
      if (path === '/lean/record-procedure' && command && query.action === 'feedback') {
        report = {
          ...sheet,
          title: 'Measure the old clip',
          record_id: 'R-98',
          station: 'Bay 4',
          job: null,
          step: query.step,
          language: query.language,
          note: query.note,
          recorded_at: '2026-12-24T08:00:00Z',
          resolved_at: null,
          resolution: null,
        };
        return reply({ revision: '2', reference: report.record_id, outcome: 'recorded' });
      }
      if (path === '/lean/sop-my-feedback') {
        if (denied) return { status: 403, data: { error: 'forbidden' } };
        const visible =
          report &&
          !(query.open_only && report.resolution) &&
          (!query.revision ||
            (query.revision === report.revision && query.procedure_id === report.procedure_id));
        return reply({ items: visible ? [report] : [], next_offset: null });
      }
      return base(path, raw, command);
    });
    await home(page);
    await nav(page, 'Procedures').click();
    const area = page.locator('.lean-area');
    const scan = area.getByLabel('Scan station code or enter procedure ID');
    await scan.fill('SOP/INS-10');
    await scan.press('Enter');
    await button(area, 'Print preview').click();
    const preview = area.locator('.sop-sheet:visible').first();
    await expect(preview.getByRole('img', { name: 'SOP/INS-10', exact: true })).toBeVisible();
    const code = preview.getByRole('img', { name: 'FEEDBACK/INS-10/3', exact: true });
    await expect(code).toBeVisible();
    const qr = await code.screenshot();
    await preview
      .locator('.sop-sheet-title')
      .first()
      .screenshot({ path: info.outputPath('procedure-paper-codes.png') });
    await button(area, 'Back to steps').click();
    await button(area, 'Back').click();
    await button(area, 'Scan code').click();
    const dialog = area.getByRole('dialog', { name: 'Scan code' });
    await dialog
      .getByLabel('QR photo')
      .setInputFiles({ name: 'sheet.png', mimeType: 'image/png', buffer: qr });
    await expect(dialog).toContainText('FEEDBACK/INS-10/3');
    await expect(dialog).toContainText('Open feedback');
    const count = reads.length;
    await button(dialog, 'Use code').click();
    await expect(scan).toHaveValue('FEEDBACK/INS-10/3');
    expect(reads).toHaveLength(count);
    await button(area, 'Open feedback').click();
    await expect(area.getByRole('heading', { name: 'Feedback only' })).toBeVisible();
    await expect(area).toContainText('This form only sends feedback');
    await button(area, 'Back').click();
    await scan.fill('FEEDBACK/INS-10/1');
    await scan.press('Enter');
    await expect(area.getByRole('alert')).toContainText(
      'This exact approved revision is unavailable',
    );
    await expect(area.getByRole('textbox')).toHaveCount(0);
    await button(area, 'Back').click();
    await scan.fill('FEEDBACK/INS-10/2');
    await scan.press('Enter');
    await expect(area.getByRole('alert')).toContainText('Earlier sheet. Revision 3 is current.');
    await expect(area).toContainText('Measure the old clip');
    await expect(
      area.getByRole('button', {
        name: /Start timer|Record checks|Print preview|Acknowledge|Open linked/,
      }),
    ).toHaveCount(0);
    // A restored textarea also has its default text under the enclosing label.
    // Locate the named control independently of its current or default value.
    const step = area.getByRole('combobox', { name: 'Feedback for', exact: true });
    const comment = area.getByRole('textbox', { name: 'Comment', exact: true });
    await step.selectOption('2');
    await comment.fill(note);
    currentRevision = '4';
    await button(area, 'Refresh sheet').click();
    await expect(area.getByRole('alert')).toContainText('Earlier sheet. Revision 4 is current.');
    await expect(comment).toHaveValue(note);
    await expect(step).toHaveValue('2');
    expect(writes).toEqual([]);
    await button(area, 'Submit feedback').click();
    await expect(area).toContainText('Feedback recorded · Revision 2 · R-98');
    await expect(area).toContainText('Awaiting review');
    expect(writes).toEqual([
      {
        path: '/lean/record-procedure',
        query: {
          ...sheet,
          expected_current: '4',
          language: 'en',
          step: 2,
          note,
          answers: [],
          action: 'feedback',
        },
      },
    ]);
    await expect(comment).toHaveValue('');
    await button(area, 'Back').click();
    await button(area, 'My feedback').click();
    const history = area.getByRole('region', { name: 'Feedback I submitted' });
    await expect(history).toContainText(note);
    if (!report) throw new Error('Missing signed feedback receipt');
    report = { ...report, resolution: 'Added two arrows.', resolved_at: '2026-12-25T11:00:00Z' };
    await button(history, 'Refresh feedback').click();
    await expect(history).toContainText('Supervisor resolution');
    await expect(history).toContainText('Added two arrows.');
    await page.setViewportSize({ width: 680, height: 700 });
    expect(
      await history.evaluate((node) => node.scrollWidth - node.clientWidth),
    ).toBeLessThanOrEqual(1);
    await history.screenshot({ path: info.outputPath('procedure-feedback-answer.png') });
    await history.getByLabel('Awaiting review only').check();
    await expect(history).toContainText('No feedback is awaiting review');
    await history.getByLabel('Awaiting review only').uncheck();
    await expect(history).toContainText('Added two arrows.');
    denied = true;
    await button(history, 'Refresh feedback').click();
    await expect(area).toContainText('Access changed. This view has been cleared.');
    await expect(area).not.toContainText(note);
    await expect(area).not.toContainText('Added two arrows.');
    await expect(history).toHaveCount(0);
    expect(reads).not.toContain('/lean/procedure-log');
    expect(writes).toHaveLength(1);
  });

  test('Procedure feedback · clear an unsent note and its step after sheet access is lost @unattended', async ({
    page,
  }) => {
    const base = leanGuideHandler();
    const writes: string[] = [];
    let denied = false;
    await pilotFor(page, ['procedures']);
    await page.exposeFunction('__leanService', (path: string, raw: string, command?: string) => {
      if (command) writes.push(path);
      if (denied && path === '/lean/procedure')
        return { status: 403, data: { error: 'forbidden' } };
      return base(path, raw, command);
    });
    await home(page);
    await nav(page, 'Procedures').click();
    const area = page.locator('.lean-area');
    const scan = area.getByLabel('Scan station code or enter procedure ID');
    const comment = area.getByRole('textbox', { name: 'Comment', exact: true });
    const step = area.getByRole('combobox', { name: 'Feedback for', exact: true });
    await scan.fill('FEEDBACK/INS-10/3');
    await scan.press('Enter');
    await step.selectOption('2');
    await comment.fill('Private unfinished report.');
    denied = true;
    await button(area, 'Refresh sheet').click();
    await expect(area).toContainText('Access changed. This view has been cleared.');
    await expect(comment).toHaveCount(0);
    await expect(step).toHaveCount(0);
    denied = false;
    await button(area, 'Recheck access').click();
    await scan.fill('FEEDBACK/INS-10/3');
    await scan.press('Enter');
    await expect(comment).toHaveValue('');
    await expect(step).toHaveValue('0');
    await expect(button(area, 'Submit feedback')).toBeDisabled();
    expect(writes).toEqual([]);
  });
}
