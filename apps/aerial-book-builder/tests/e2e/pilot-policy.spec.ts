import { expect, test } from '@playwright/test';
import type { AreaView, ReportView } from '../../src/pilot/generated/types.gen';

declare global {
  interface Window {
    __pilotRequests: { method: string; params: Record<string, string> }[];
    __pilotScenario: {
      days: number;
      revision: string;
      cursor: string;
      offline: boolean;
      loseWrite: boolean;
      loseReport: boolean;
      failReportRead: boolean;
      reportState: 'completed' | 'uncertain';
      reconcileReport: boolean;
      enrollment: boolean;
      badContext: boolean;
    };
    __pilotNotice: (payload: unknown) => void;
  }
}

// The actual built React/SDK path, with only native IPC supplied by this fixture.
// This does not claim Windows authentication or service/socket acceptance.
test.beforeEach(async ({ page }, info) => {
  await page.addInitScript(
    ({ enrollment, badContext, retryAreas, readDecline }) => {
      Object.defineProperty(window, 'isTauri', { value: true });
      window.__pilotRequests = [];
      window.__pilotScenario = {
        days: 15,
        revision: '1',
        cursor: '0',
        offline: sessionStorage.getItem('pilot-fixture-offline') === 'true',
        loseWrite: false,
        loseReport: false,
        failReportRead: false,
        reportState: 'completed',
        reconcileReport: false,
        enrollment,
        badContext,
      };
      const waits = new Map<string, (value: unknown) => void>();
      const outcomes = new Map<string, unknown>();
      const reports = new Map<string, ReportView>();
      let areaReadFailed = false;
      const context = {
        instance_id: '11111111-1111-4111-8111-111111111111',
        actor_sid: 'S-1-5-21-1-2-3-1001',
      };
      const policy = () => {
        const { days, revision, cursor } = window.__pilotScenario;
        return { classification: 'PILOT_FAB', days, revision, cursor };
      };
      const reply = (data: unknown, status = 200) => ({
        status,
        headers: { 'Content-Type': 'application/json' },
        bodyBase64: btoa(JSON.stringify(data)),
      });
      window.__pilotNotice = (payload) => {
        for (const [id, resolve] of waits) {
          waits.delete(id);
          resolve({ bodyBase64: btoa(`data: ${JSON.stringify(payload)}\n\n`), done: false });
        }
      };
      Object.defineProperty(window, '__TAURI_INTERNALS__', {
        value: {
          invoke: async (
            command: string,
            args: { method: string; params: Record<string, string> },
          ) => {
            if (command !== 'sidecar_call') throw new Error('Unexpected native command');
            const { method, params } = args;
            window.__pilotRequests.push({ method, params });
            const scenario = window.__pilotScenario;
            if (method === 'runtime.context') {
              if (scenario.badContext) throw new Error('Context unavailable');
              return {
                mode: 'pilot',
                enrolled: scenario.enrollment,
                instanceId: scenario.enrollment ? '11111111-1111-4111-8111-111111111111' : null,
              };
            }
            if (method === 'pilot.stream.close') {
              waits.get(params.streamId)?.({ bodyBase64: '', done: true });
              waits.delete(params.streamId);
              return null;
            }
            if (method.startsWith('pilot.artifact.')) {
              const local = JSON.parse(
                localStorage.getItem(`fixturePdf:${params.reportId}`) ?? 'null',
              );
              if (method === 'pilot.artifact.status') return local;
              if (!local) throw new Error('Missing local PDF');
              if (method === 'pilot.artifact.open') return { launched: true };
              if (method === 'pilot.artifact.save') return { saved: false };
              throw new Error('Unexpected artifact operation');
            }
            if (scenario.offline) throw new Error('Offline');
            if (method === 'pilot.stream.open') return { streamId: crypto.randomUUID() };
            if (method === 'pilot.stream.read')
              return new Promise((resolve) => waits.set(params.streamId, resolve));
            if (method !== 'pilot.http') throw new Error('Unexpected domain operation');
            if (params.path === '/inventory-areas' && params.method === 'GET') {
              if (!retryAreas && !readDecline) return reply({ error: 'not_found' }, 404);
              if (retryAreas && !areaReadFailed) {
                areaReadFailed = true;
                return reply({ error: 'unavailable' }, 503);
              }
              const snapshot: AreaView = {
                contract: 'pilot-v2',
                context,
                part_number: 'PILOT-STOCK-1',
                role: 'Operator',
                revision: '1',
                position: {
                  stores: '8',
                  paint: '2',
                  inspection: '3',
                  total_on_hand: '13',
                  planning_eligible_on_hand: '10',
                  planning_available: '4',
                  to_make: '0',
                },
                count: null,
                entries_checked: '0',
                history: [],
                next_before: null,
              };
              if (readDecline) {
                snapshot.entries_checked = '1';
                snapshot.history.push({
                  command_id: crypto.randomUUID(),
                  assertion_id: crypto.randomUUID(),
                  at: '2026-12-17T00:00:00+00:00',
                  role: 'Administrator',
                  actor_sid: 'S-1-5-21-1-2-3-1002',
                  part_number: snapshot.part_number,
                  expected_revision: '1',
                  revision: '1',
                  operation: {
                    action: 'approve',
                    count_id: '00000000-0000-0000-0000-000000000000',
                    reason: 'Earlier review attempt',
                  },
                  before: snapshot.position,
                  after: snapshot.position,
                  status: 'unknown_count',
                });
              }
              return reply(snapshot);
            }
            if (params.method === 'POST' && outcomes.has(params.commandId))
              return outcomes.get(params.commandId);
            if (params.path === '/reports' && params.method === 'POST') {
              const report: ReportView = {
                report_id: crypto.randomUUID(),
                policy_revision: JSON.parse(params.body).policy_revision,
                state: scenario.reportState,
                state_revision: '3',
                error: scenario.reportState === 'uncertain' ? 'cleanup_unverified' : null,
              };
              reports.set(report.report_id, report);
              const prepared = reply({ contract: 'pilot-v2', context, report }, 202);
              outcomes.set(params.commandId, prepared);
              if (scenario.loseReport) {
                scenario.loseReport = false;
                throw new Error('Report response lost');
              }
              return prepared;
            }
            if (params.method === 'POST' && params.path.endsWith('/retry')) {
              const report = reports.get(params.path.split('/')[2]);
              if (!report || report.state !== 'failed')
                return reply({ error: 'cleanup_required' }, 409);
              Object.assign(report, { state: 'completed', state_revision: '6', error: null });
              const retried = reply({ contract: 'pilot-v2', context, report }, 202);
              outcomes.set(params.commandId, retried);
              return retried;
            }
            if (params.method === 'GET' && params.path.startsWith('/reports/')) {
              if (scenario.failReportRead) throw new Error('Report status unavailable');
              const report = reports.get(params.path.split('/')[2]);
              if (!report) return reply({ error: 'not_found' }, 404);
              if (scenario.reconcileReport && report.state === 'uncertain') {
                Object.assign(report, { state: 'failed', state_revision: '4' });
              }
              if (params.path.endsWith('/artifact')) {
                const bytes = '%PDF-fixture';
                localStorage.setItem(
                  `fixturePdf:${report.report_id}`,
                  JSON.stringify({
                    reportId: report.report_id,
                    sha256: 'ab'.repeat(32),
                    length: bytes.length,
                    pages: 1,
                  }),
                );
                return {
                  status: 200,
                  bodyBase64: btoa(bytes),
                  headers: {
                    'Content-Type': 'application/pdf',
                    'X-PCMRP-Local-Artifact': report.report_id,
                  },
                };
              }
              return reply({ contract: 'pilot-v2', context, report });
            }
            if (params.path !== '/policy') throw new Error('Unexpected domain operation');
            if (params.method === 'GET')
              return reply({ contract: 'pilot-v2', context, policy: policy() });
            if (outcomes.has(params.commandId)) return outcomes.get(params.commandId);
            const body = JSON.parse(params.body);
            const stale = body.expected_revision !== scenario.revision;
            if (!stale) {
              scenario.days = body.days;
              scenario.revision = String(BigInt(scenario.revision) + 1n);
              scenario.cursor = String(BigInt(scenario.cursor) + 1n);
            }
            const outcome = reply(
              {
                contract: 'pilot-v2',
                context,
                policy: policy(),
                status: stale ? 'stale_revision' : 'applied',
              },
              stale ? 409 : 200,
            );
            outcomes.set(params.commandId, outcome);
            if (scenario.loseWrite) {
              scenario.loseWrite = false;
              throw new Error('Response lost');
            }
            return outcome;
          },
        },
      });
    },
    {
      enrollment: !info.title.startsWith('missing enrollment'),
      badContext: info.title.startsWith('startup failure'),
      retryAreas: info.title.startsWith('Inventory Areas recovers'),
      readDecline: info.title.startsWith('Inventory Areas reads'),
    },
  );
});

test('Inventory Areas reads a prior nil-ID decline as history only', async ({ page }) => {
  await page.goto('/');
  const panel = page.getByRole('region', { name: 'Inventory Areas' });
  await expect(panel.getByLabel('Physical count')).toBeEnabled();
  await panel
    .locator('summary')
    .filter({ hasText: 'This count is no longer awaiting review.' })
    .click();
  await expect(panel.getByText('Earlier review attempt')).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Retry original request' })).toHaveCount(0);
  await expect(panel.getByRole('alert')).toHaveCount(0);
  expect(
    await page.evaluate(() =>
      window.__pilotRequests
        .filter(({ params }) => params.path === '/inventory-areas')
        .map(({ params }) => params.method),
    ),
  ).toEqual(['GET']);
});

test('Inventory Areas recovers from an unavailable first read without a write', async ({ page }) => {
  await page.goto('/');
  const panel = page.getByRole('region', { name: 'Inventory Areas' });
  await expect(panel.getByRole('alert')).toContainText('Refresh');
  await expect(panel.getByRole('button')).toHaveCount(1);
  await expect(panel.getByRole('textbox')).toHaveCount(0);
  await panel.getByRole('button', { name: 'Refresh balances and history' }).click();
  await expect(panel.getByLabel('Physical count')).toBeEnabled();
  await expect(panel.getByRole('alert')).toHaveCount(0);
  expect(
    await page.evaluate(() =>
      window.__pilotRequests
        .filter(({ params }) => params.path === '/inventory-areas')
        .map(({ params }) => params.method),
    ),
  ).toEqual(['GET', 'GET']);
});

test('pilot keeps a draft through another instance update and explicit conflict', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.getByTestId('current-days')).toHaveText('15');
  await page.getByLabel('Lead time in days').fill('19');
  await expect
    .poll(() =>
      page.evaluate(() => window.__pilotRequests.some((r) => r.method === 'pilot.stream.read')),
    )
    .toBe(true);
  await page.evaluate(() => {
    Object.assign(window.__pilotScenario, { days: 16, revision: '2', cursor: '1' });
    window.__pilotNotice({ cursor: '1', revision: '2' });
  });
  await expect(page.getByTestId('current-days')).toHaveText('16');
  await expect(page.getByLabel('Lead time in days')).toHaveValue('19');
  await page.getByRole('button', { name: 'Apply change', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('entered value is preserved');
  await expect(page.getByLabel('Lead time in days')).toHaveValue('19');
  await expect(page.getByTestId('current-revision')).toHaveText('2');
  await page.screenshot({
    path: '../../tmp/service-foundation-plan/pilot-conflict.png',
    fullPage: true,
  });
  await page.getByRole('button', { name: 'Use current revision with my draft' }).click();
  await page.getByRole('button', { name: 'Apply change', exact: true }).click();
  await expect(page.getByRole('status')).toHaveText('Change confirmed.');
  await expect(page.getByTestId('current-days')).toHaveText('19');
  expect(
    await page.evaluate(() =>
      window.__pilotRequests.every(
        (r) => r.method === 'runtime.context' || r.method.startsWith('pilot.'),
      ),
    ),
  ).toBe(true);
});

test('lost response requires an explicit retry and an outage stays read only', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByTestId('current-days')).toHaveText('15');
  await page.getByLabel('Lead time in days').fill('16');
  await page.evaluate(() => {
    window.__pilotScenario.loseWrite = true;
  });
  await page.getByRole('button', { name: 'Apply change', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Unconfirmed changes' })).toBeVisible();
  await page.getByRole('button', { name: 'Refresh connection' }).click();
  await expect(page.getByTestId('current-days')).toHaveText('16');
  const before = await page.evaluate(() =>
    window.__pilotRequests.filter((r) => r.params.method === 'POST'),
  );
  expect(before).toHaveLength(1);
  await page.getByRole('button', { name: 'Retry original command' }).click();
  await expect(page.getByRole('heading', { name: 'Unconfirmed changes' })).toHaveCount(0);
  const after = await page.evaluate(() =>
    window.__pilotRequests.filter((r) => r.params.method === 'POST'),
  );
  expect(after).toEqual([before[0], before[0]]);
  await page.evaluate(() => {
    window.__pilotScenario.offline = true;
  });
  await page.getByRole('button', { name: 'Refresh connection' }).click();
  await expect(page.getByText('Offline · cached read', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Apply change', exact: true })).toBeDisabled();
  await page.screenshot({
    path: '../../tmp/service-foundation-plan/pilot-offline.png',
    fullPage: true,
  });
});

test('missing enrollment never mounts production domain hooks', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Pilot setup is incomplete' })).toBeVisible();
  expect(await page.evaluate(() => window.__pilotRequests.map((r) => r.method))).toEqual([
    'runtime.context',
  ]);
});

test('startup failure never falls back to production', async ({ page }) => {
  await page.goto('/');
  await expect(
    page.getByRole('heading', { name: 'Application startup is unavailable' }),
  ).toBeVisible();
  expect(await page.evaluate(() => window.__pilotRequests.map((r) => r.method))).toEqual([
    'runtime.context',
  ]);
});

test('Reports preserve both captured revisions and explicitly recover a lost preparation response', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.getByTestId('current-days')).toHaveText('15');
  await page.evaluate(() => {
    window.__pilotScenario.loseReport = true;
  });
  await page.getByRole('button', { name: 'Prepare Report', exact: true }).click();
  await expect(page.getByText('Unconfirmed preparation', { exact: true })).toBeVisible();
  const before = await page.evaluate(() =>
    window.__pilotRequests.filter((r) => r.params.path === '/reports'),
  );
  expect(before).toHaveLength(1);
  await page.getByRole('button', { name: 'Recover original Report request' }).click();
  await expect(page.getByText('Unconfirmed preparation', { exact: true })).toHaveCount(0);
  expect(
    await page.evaluate(() => window.__pilotRequests.filter((r) => r.params.path === '/reports')),
  ).toEqual([before[0], before[0]]);
  await page.getByLabel('Lead time in days').fill('16');
  await page.getByRole('button', { name: 'Apply change', exact: true }).click();
  await expect(page.getByTestId('current-revision')).toHaveText('2');
  await page.getByRole('button', { name: 'Prepare Report', exact: true }).click();
  const reports = page.getByRole('region', { name: 'Captured Reports' });
  await expect(reports.getByRole('heading', { name: 'Policy revision 1 completed' })).toBeVisible();
  await expect(reports.getByRole('heading', { name: 'Policy revision 2 completed' })).toBeVisible();
  await page.setViewportSize({ width: 1200, height: 1250 });
  await page.screenshot({
    path: '../../tmp/service-foundation-plan/pilot-reports.png',
    fullPage: true,
  });
});

test('successful Report refresh clears its outage warning and keeps PDF access', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.getByTestId('current-days')).toHaveText('15');
  await page.getByRole('button', { name: 'Prepare Report', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Policy revision 1 completed' })).toBeVisible();
  await page.evaluate(() => {
    window.__pilotScenario.failReportRead = true;
  });
  await page.getByRole('button', { name: 'Refresh status', exact: true }).click();
  const warning = page.getByText(
    'Report status could not be refreshed. The last confirmed status is retained.',
    { exact: true },
  );
  await expect(warning).toBeVisible();
  await page.evaluate(() => {
    window.__pilotScenario.failReportRead = false;
  });
  await page.getByRole('button', { name: 'Refresh status', exact: true }).click();
  await expect(warning).toHaveCount(0);
  await page.getByRole('button', { name: 'Download PDF', exact: true }).click();
  await expect(page.getByText('Downloaded PDF · 1 page · available offline')).toBeVisible();
  expect(
    await page.evaluate(() => window.__pilotRequests.filter((r) => r.params.method === 'POST')),
  ).toHaveLength(1);
});

test('uncertain Report cleanup stays blocked in the visible workflow', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByTestId('current-days')).toHaveText('15');
  await page.evaluate(() => {
    window.__pilotScenario.reportState = 'uncertain';
  });
  await page.getByRole('button', { name: 'Prepare Report', exact: true }).click();
  await expect(
    page.getByText('Rendering stopped without verified cleanup.', { exact: false }),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Retry generation' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Prepare Report', exact: true })).toBeDisabled();
  await page.evaluate(() => {
    window.__pilotScenario.offline = true;
  });
  await page.getByRole('button', { name: 'Refresh connection' }).click();
  await expect(page.getByRole('button', { name: 'Prepare Report', exact: true })).toBeDisabled();
});

test('downloaded PDF reopens offline after restart and cancelled save stays local', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1200, height: 1250 });
  await page.goto('/');
  await expect(page.getByTestId('current-days')).toHaveText('15');
  await page.getByRole('button', { name: 'Prepare Report', exact: true }).click();
  await page.getByRole('button', { name: 'Download PDF', exact: true }).click();
  await expect(page.getByText('Downloaded PDF · 1 page · available offline')).toBeVisible();
  await page.evaluate(() => sessionStorage.setItem('pilot-fixture-offline', 'true'));
  await page.reload();
  await expect(page.getByRole('button', { name: 'Prepare Report', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: 'Open PDF', exact: true }).click();
  await expect(page.getByText('PDF sent to your local viewer.')).toBeVisible();
  await page.getByRole('button', { name: 'Save PDF as…', exact: true }).click();
  await expect(page.getByText('Save cancelled.')).toBeVisible();
  const requests = await page.evaluate(() => window.__pilotRequests);
  expect(requests.filter(({ method }) => method === 'pilot.artifact.open')).toHaveLength(1);
  expect(requests.filter(({ method }) => method === 'pilot.artifact.save')).toHaveLength(1);
  expect(
    requests.some(
      ({ method, params }) => method === 'pilot.http' && params.path.includes('/artifact'),
    ),
  ).toBe(false);
  await page.screenshot({
    path: '../../tmp/service-foundation-plan/pilot-pdf-offline.png',
    fullPage: true,
  });
});

test('reconciled process cleanup enables only an explicit retry of the captured Report', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.getByTestId('current-days')).toHaveText('15');
  await page.evaluate(() => {
    window.__pilotScenario.reportState = 'uncertain';
  });
  await page.getByRole('button', { name: 'Prepare Report', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Retry generation' })).toHaveCount(0);
  await page.evaluate(() => {
    window.__pilotScenario.reconcileReport = true;
  });
  await page.getByRole('button', { name: 'Refresh status', exact: true }).click();
  await expect(page.getByText('Process cleanup is now verified.', { exact: false })).toBeVisible();
  expect(
    await page.evaluate(() =>
      window.__pilotRequests.some(({ params }) => params.path?.endsWith('/retry')),
    ),
  ).toBe(false);
  await page.getByRole('button', { name: 'Retry generation', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Download PDF', exact: true })).toBeVisible();
  const requests = await page.evaluate(() =>
    window.__pilotRequests.filter(({ params }) => params.path?.endsWith('/retry')),
  );
  expect(requests).toHaveLength(1);
  expect(JSON.parse(requests[0].params.body).expected_revision).toBe('4');
});
