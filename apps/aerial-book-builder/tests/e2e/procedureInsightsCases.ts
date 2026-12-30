import { writeFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { day, record, snapshot, task } from '../../src/service/procedureInsights/testData';
import { button, home, nav } from './guideMovie';
import { leanGuideHandler } from './leanGuideFixture';
import { pilotFor } from './pilotFixture';

export function procedureInsightsCases() {
  test('Activity audit · run history, failures and missed checks share one verified Excel and CSV selection @unattended', async ({
    page,
  }, info) => {
    const base = leanGuideHandler();
    const failure = record({
      record_id: 'R-MISSED-PIN',
      job: 'J-17',
      serial: '00072',
      operator_name: 'Alex',
      failed: [2],
      critical_failed: [2],
      stopped: true,
      resolved_at: day + 'T18:00:00Z',
    });
    const done = record({ record_id: 'R-RETRY', job: 'J-17', serial: '00072' });
    const scheduled = task({ job: 'J-17', serial: '00072' });
    const records = [failure, done];
    const periods: { start_date?: string; end_date?: string }[] = [];
    const completionComment = '=SAMPLE(), "Check fixture"\nLoosened, then replaced';
    const audit = {
      started_at: day + 'T16:00:04Z',
      planned_seconds: 58,
      quantity: 2,
      comment: completionComment,
      passed: [1],
      resolution: 'Replaced',
    };
    let changed = false;
    await pilotFor(page, ['procedures']);
    await page.exposeFunction('__leanService', (path: string, raw: string, command?: string) => {
      const { expected_context, ...query } = JSON.parse(raw);
      const reply = (fields: object) => ({
        status: 200,
        data: { ...fields, contract: 'companion-v1', context: expected_context },
      });
      if (path === '/lean/sop-insights') {
        periods.push(query);
        const ids: string[] | undefined = query.audit_ids;
        if (ids) expect(ids).toEqual([failure.record_id]);
        return reply(
          snapshot({
            start_date: query.start_date ?? (query.full_history ? '2000-01-01' : '2026-11-03'),
            end_date: query.end_date ?? day,
            audit_ready: true,
            records: ids ? [{ ...failure, audit }] : changed ? [done] : records,
            dates: ids ? [] : [scheduled],
          }),
        );
      }
      if (path === '/lean/procedure-log' && query.search === failure.record_id)
        return reply({
          entries: [
            {
              ...failure,
              actor: failure.actor.sid,
              actor_name: failure.actor.name,
              answers: [
                { step: 1, value: 'pass' },
                { step: 2, value: '15' },
              ],
              language: 'en',
              note: completionComment,
              step: null,
              resolution: 'Replaced',
              resolved_by: expected_context.actor_sid,
            },
          ],
          next_offset: null,
        });
      return base(path, raw, command);
    });
    await home(page);
    await nav(page, 'Procedures').click();
    const area = page.locator('.lean-area');
    await button(area, 'Activity dashboard').click();
    await expect(area.getByText(/Activity uses UTC. Each scheduled check uses/)).toBeVisible();
    const firstDay = area.getByLabel('First day'),
      lastDay = area.getByLabel('Last day');
    await firstDay.fill('2026-12-03');
    await expect(button(area, 'Apply filters')).toBeDisabled();
    await firstDay.fill(day);
    await lastDay.fill(day);
    await button(area, 'Apply filters').click();
    await expect(button(area, 'Run history')).toBeVisible();
    await expect.poll(() => periods.at(-1)).toMatchObject({ start_date: day, end_date: day });
    await firstDay.fill('2026-12-01');
    await button(area, 'Apply filters').click();
    await expect(button(area, 'Run history')).toBeVisible();
    await expect
      .poll(() => periods.at(-1))
      .toMatchObject({ start_date: '2026-12-01', end_date: day });
    expect(periods.some((row) => row.start_date === '2026-12-03')).toBe(false);
    await button(area, 'Entire history').click();
    await expect(area.getByLabel('First day')).toHaveValue('2000-01-01');
    await button(area, 'Run history').click();
    await expect(area.getByText('R-RETRY', { exact: true })).toBeVisible();
    await button(area, 'Failed runs only').click();
    await expect(area.getByText('R-RETRY', { exact: true })).toHaveCount(0);
    await area.getByLabel('Find in these results').fill('00072');
    await expect(area.getByText('R-MISSED-PIN', { exact: true })).toBeVisible();
    await button(area, 'Export CSV').click();
    await expect(area.getByText('Audit CSV saved.')).toBeVisible();
    await button(area, 'Export Excel').click();
    await expect(area.getByText('Excel workbook saved.')).toBeVisible();
    const exported = async () =>
      page.evaluate(() =>
        window.__inventoryRequests
          .filter((r) =>
            ['service.procedure.export-csv', 'service.export-excel'].includes(r.method),
          )
          .map((r) => r.params),
      );
    const [flat, book] = await exported();
    const csv = (flat as { csv: string }).csv;
    expect(csv).toContain("'=SAMPLE()");
    expect(csv).toContain('"00072"');
    expect(csv).toContain('"60","58","2","No","1","2"');
    expect(JSON.stringify(book)).toContain('R-MISSED-PIN');
    expect(csv + JSON.stringify(book)).not.toMatch(/R-RETRY|T0000000000000001/);
    const csvPath = info.outputPath('procedure-audit.csv');
    const workbookPath = info.outputPath('activity-workbook.json');
    await writeFile(csvPath, csv, 'utf8');
    await writeFile(workbookPath, JSON.stringify(book), 'utf8');
    await info.attach('Procedure audit.csv', {
      path: csvPath,
      contentType: 'text/csv',
    });
    await info.attach('Activity workbook.json', {
      path: workbookPath,
      contentType: 'application/json',
    });
    await page.screenshot({ path: info.outputPath('activity-failure.png') });
    await button(area, 'Open record').click();
    await expect(area.getByText('Complied', { exact: true })).toBeVisible();
    await expect(area.locator('.audit-proof')).toContainText('58 s');
    await button(area, 'Back to results').click();
    await button(area, 'Missed checks').click();
    await expect(button(area, 'Open check')).toBeVisible();
    await expect(button(area, 'Open record')).toHaveCount(0);
    await button(area, 'Export CSV').click();
    await expect(area.getByText('Audit CSV saved.')).toBeVisible();
    const missed = ((await exported())[2] as { csv: string }).csv;
    expect(missed).toContain('T0000000000000001');
    expect(missed).not.toContain(failure.record_id);
    changed = true;
    await button(area, 'Failed runs only').click();
    await button(area, 'Export CSV').click();
    await expect(area.getByRole('alert').filter({ hasText: 'Activity changed' })).toBeVisible();
    expect(await exported()).toHaveLength(3);
  });
  test('Activity dashboard · trace a resolved critical failure and a missed check without a run @unattended', async ({
    page,
  }, info) => {
    const base = leanGuideHandler();
    const work = {
      procedure_id: 'INS-10',
      title: 'Verify clip spacing',
      revision: '3',
      operation: 'Inspect',
    };
    const failed = record({
      ...work,
      record_id: 'R-CRITICAL',
      failed: [2],
      critical_failed: [2],
      operator_name: 'Sample operator',
      resolved_at: day + 'T18:00:00Z',
    });
    const missed = task(work);
    const records = [
      failed,
      ...Array.from({ length: 21 }, (_, n) => record({ ...work, record_id: 'R-RETRY-' + n })),
      record({ action: 'read', record_id: 'R-READ', station: 'Bay 7' }),
    ];
    const scopes: Record<string, unknown>[] = [];
    let revoked = false;
    await pilotFor(page, ['procedures']);
    await page.exposeFunction('__leanService', (path: string, raw: string, command?: string) => {
      const { expected_context, ...query } = JSON.parse(raw);
      const reply = (body: object) => ({
        status: 200,
        data: { ...body, contract: 'companion-v1', context: expected_context },
      });
      if (path === '/lean/sop-insights') {
        if (revoked) return { status: 403, data: { error: 'forbidden' } };
        scopes.push(query);
        return reply(
          snapshot({
            start_date: query.start_date ?? '2026-11-03',
            end_date: query.end_date ?? day,
            records: records.filter((row) => !query.station || query.station === row.station),
            dates: [missed],
          }),
        );
      }
      if (path === '/lean/procedure-log' && query.search === failed.record_id)
        return reply({
          entries: [
            {
              ...failed,
              actor: failed.actor.sid,
              actor_name: failed.actor.name,
              language: 'en',
              answers: [{ step: 2, value: '14.2' }],
              step: null,
              note: 'Move the part to inspection.',
              resolution: 'Verified the replacement fixture',
              resolved_by: expected_context.actor_sid,
            },
          ],
          next_offset: null,
        });
      if (path === '/lean/task-detail' && query.task_id === missed.task_id && query.due_on === day)
        return reply({
          now: snapshot().now,
          next_offset: null,
          grid: [],
          series_grid: [],
          item: {
            ...missed,
            history: [],
            status: 'due',
            current: missed.revision,
            worker_enabled: true,
            assigned_by: { name: 'Sample lead', sid: expected_context.actor_sid },
            assigned_at: day + 'T08:00:00Z',
            original_worker: missed.worker,
            operation_held: false,
            schedule: {
              first_on: day,
              due_time: '16:00',
              zone: 'UTC',
              repeat: 'once',
              every: 1,
              through: null,
            },
          },
        });
      return base(path, raw, command);
    });
    await home(page);
    await nav(page, 'Procedures').click();
    const area = page.locator('.lean-area');
    await button(area, 'Activity dashboard').click();
    await expect(button(area, 'Bay 4 · Runs · 22')).toBeVisible();
    await expect(button(area, 'Bay 7 · Reads · 1')).toBeVisible();
    await expect(button(area, 'Total · Resolved holds · 1')).toBeVisible();
    await expect(
      area.locator('.insight-priorities').getByRole('button', { name: /Open holds/ }),
    ).toBeDisabled();
    await page.screenshot({ path: info.outputPath('procedure-insights.png') });
    await area.getByLabel('First day').fill(day);
    await area.getByLabel('Station', { exact: true }).fill('Bay 4');
    await button(area, 'Apply filters').click();
    await button(area, 'Bay 4 · Runs · 22').click();
    expect(scopes.at(-1)).toEqual({ start_date: day, end_date: day, station: 'Bay 4' });
    await button(area, 'Next').click();
    await expect(area.getByText('R-RETRY-20', { exact: true })).toBeVisible();
    await button(area, 'Back to summary').click();
    await area.getByLabel('Group by').selectOption('operator');
    await button(
      area,
      'Sample operator · Entered by Sample signer · Critical failures · 1',
    ).click();
    await button(area, 'Export Excel').click();
    await expect(area.getByText('Excel workbook saved.')).toBeVisible();
    const workbook = await page.evaluate(
      () =>
        window.__inventoryRequests.find((request) => request.method === 'service.export-excel')
          ?.params,
    );
    expect(JSON.stringify(workbook)).toContain(failed.record_id);
    expect(JSON.stringify(workbook)).not.toMatch(/R-RETRY|R-READ|T0000000000000001/);
    await button(area, 'Open record').click();
    await expect(area).toContainText('Verified the replacement fixture');
    await area.getByText('Recorded results (1)').click();
    await expect(area.getByText(/14.2 mm/)).toBeVisible();
    await button(area, 'Back to results').click();
    await button(area, 'Back to summary').click();
    await area.getByLabel('Group by').selectOption('station');
    await button(area, 'Scheduled checks').click();
    await page.setViewportSize({ width: 720, height: 650 });
    expect(await area.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(
      1,
    );
    await page.screenshot({ path: info.outputPath('procedure-insights-schedule.png') });
    await button(area, 'Bay 4 · Never started · 1').click();
    await button(area, 'Open check').click();
    await expect(area).toContainText('Task history');
    await expect(area).toContainText('Assigned to Sample signer');
    await button(area, 'Back to results').click();
    await expect(button(area, 'Open check')).toBeVisible();
    revoked = true;
    await button(area, 'Export Excel').click();
    await expect(area).toContainText('Access changed');
    await expect(area).not.toContainText('Sample signer');
    expect(
      await page.evaluate(
        () =>
          window.__inventoryRequests.filter((request) => request.method === 'service.export-excel')
            .length,
      ),
    ).toEqual(1);
  });
}
