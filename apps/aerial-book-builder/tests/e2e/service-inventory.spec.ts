import { expect, test, type Page } from '@playwright/test';
import { checkOtherPanel, checkPanelRecovery } from './desktopRenderRecoveryCases';
import { userSettingsCases } from './userSettingsCases';
import './suggestionCases';
import './personalSettingsCases';
import './interfaceLanguageCases';
import './accountProfileCases';
import './workEntryCases';
import './guideCases';
import './linkedLibraryCases';
import './vaultCases';
import './drawingReviewCases';
import type { UserPermissions, ServiceUser } from '../../src/service/generated/types.gen';
import { openServiceWorkflow } from './serviceNavigation';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import type {
  BookComponentPage,
  BookEditSelection,
  Classification,
  InventoryQuery,
  InventoryRow,
  PlanningDetail,
  SourceCheck,
} from '../../src/service/generated/types.gen';
import { ReportFixture, type ReportScenario } from './reportFixture';
import { IndividualFixture, type IndividualScenario } from './individualFixture';
import { context as workOrderContext } from '../../src/service/individualTestFixtures';
import { printQueue } from '../../src/service/reportPrintTestFixtures';
import { bookReadyCases } from './bookReadyCases';
import { bookPartTypeSelectionCases } from './bookPartTypeSelectionCases';
import './bookPickerCases';
import './bookChecklistCases';
import './bookReviewCases';
import './partNumberLinkCases';
import './purchasingQuantityDetailCases';
import './purchasingDeliveryCases';
import './planningReviewCases';
import './planningWalkthroughCases';
import './purchasingSupplierCases';
import './productionShortageCases';
import './productionInspectionCases';
import './shortageSettingsCases';
import './inventorySupplierPricingCases';
import './supplierQuoteCases';
import './purchaseOrderCases';
import './splitPromiseCases';
import './purchaseRoutingCases';
import './purchaseTraceCases';
import './buyerAwardCases';
import './orderReprintCases';
import './receiptPrintCases';
import './shopPrintCases';
import './sopCases';
import './salesAddressCases';
import './procedureLibraryCases';
import './procedureOrderCases';
import './procedureFinderCases';
import './procedureAuthorCases';
import './procedureBulkCases';
import './procedurePublicationCases';
import './procedureArchiveCases';
import './procedureAccessCases';
import './procedureRoutingCases';
import './skillsReplacementCases';
import './skillsProgressCases';
import './controlledBatchCases';
import './documentFilingCases';
import './documentMediaCases';
import './wordRevisionCases';
import './procedureFormattingCases';
import { procedureInsightsCases } from './procedureInsightsCases';
import { procedureComparisonCases } from './procedureComparisonCases';
import { procedureFeedbackCases } from './procedureFeedbackCases';
import { procedureSourceCases } from './procedureSourceCases';
import { procedureLayoutCases } from './procedureLayoutCases';
import { procedureBrandCases } from './procedureBrandCases';
import { linkedStepCases } from './linkedStepCases';
import './coverSheetCases';
import './procedureCopyCases';
import './procedureCaptureCases';
import './procedurePhoneCases';
import './procedurePaperCases';
import './procedureTranslationCases';
import './procedureSaveTranslationCases';
import './stationScanCases';
import './taskCases';
import './taskAlertCases';
import './kanbanCases';
import './kanbanPlacementCases';
import './kanbanQuoteCases';
import './kanbanInquiryCases';
import './shopReminderCases';
import './procedureImpactCases';
import './procedureHandoffCases';
import './procedureHandoverGuideCases';
import './skillsMatrixCases';
import './skillsJourneyCases';
import './skillsItemCases';
import './skillsMatrixSetupCases';
import './skillsSessionEditCases';
import './integrationSettingsCases';
import './skillsEvidenceCases';
import './skillsImportPortraitCases';
import './skillsWitnessCases';
import './skillsCertificateCases';
import './skillsStationCases';
import './procedureVisitorCases';
import './procedureApprovalCases';
import './procedureApprovalPdfCases';
import './procedureSiteCases';
import './procedureSiteTeamCases';
import './kanbanImageCases';
import './sharedTagCases';
import { procedureManualCases } from './procedureManualCases';
import './kanbanFloorCases';
import { kanbanBatchCases } from './kanbanBatchCases';
import { controlledIntakeCases } from './controlledIntakeCases';
import './receiverLabelCases';
import './receiptReviewCases';
import './engineeringBomCases';
import './assemblyCopyCases';
import './bomReadinessCases';
import './engineeringAnalysisCases';
import './engineeringWorkflowCases';
import './bomReviewCases';
import './engineeringPartCases';
import './engineeringEcnCases';
import './engineeringReviewQueueCases';
import { inventoryRangeCases } from './inventoryRangeCases';
import './workOrderPickerCases';
import './inventoryLookupCases';
import { workspaceBackCases } from './workspaceBackCases';
import { serviceNavigationCases } from './serviceNavigationCases';
import { workspacePresentationCases } from './workspacePresentationCases';
import './excelExportCases';
import './componentCreationCases';
import { verifyOneGuidePlayback } from './guidePlayback';
import { guideRecordingCases } from './guideRecordingCases';
import { workspaceSidebarCases } from './workspaceSidebarCases';
import './workspaceTaskCases';
import { optionalSystemsCases } from './optionalSystemsCases';
import { skillsCases } from './skillsCases';
import { skillsBoardCases } from './skillsBoardCases';
import { pickBackCases } from './pickBackCases';
import { purchasingSharedStatusCases } from './purchasingSharedStatusCases';
import './purchasingSourceCases';
import { planningRows, purchasingMrpCases, renderedPages } from './purchasingMrpCases';
import { selectableRowCases } from './selectableRowCases';

function drawingFixture(tutorial = false) {
  const ink = tutorial
    ? [
        '0.3 w 4 4 112 112 re S 4 18 m 116 18 l S 67 4 m 67 18 l S',
        '0.65 w 17 46 m 103 46 l 103 63 l 83 83 l 37 83 l 17 63 l h S',
        '0.3 w [3 1 0.5 1] 0 d 60 38 m 60 94 l 10 58 m 110 58 l S [] 0 d',
        ...[30, 60, 90].map(
          (x) =>
            `q 1 0 0 1 ${x} 58 cm 0.65 w 0 -5 m 6.67 -5 6.67 5 0 5 c -6.67 5 -6.67 -5 0 -5 c S Q`,
        ),
        '0.3 w 17 44 m 17 30 l 103 44 m 103 30 l 17 34 m 103 34 l S',
        '17 34 m 21 35 l 21 33 l h f 103 34 m 99 35 l 99 33 l h f',
        '37 86 m 37 100 l 83 86 m 83 100 l 37 96 m 83 96 l S',
        '37 96 m 41 97 l 41 95 l h f 83 96 m 79 97 l 79 95 l h f',
      ].join('\n') + '\n'
    : '0 g 30 30 60 60 re f\n';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
    ...[1, 2].map(
      () =>
        '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 120 120] /Resources << >> /Contents 5 0 R >>',
    ),
    `<< /Length ${ink.length} >>\nstream\n${ink}endstream`,
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => {
    const start = pdf.length;
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return start;
  });
  const xref = pdf.length;
  pdf += `xref\n0 6\n0000000000 65535 f \n${offsets.map((offset) => String(offset).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return pdf;
}

async function openWorkOrderPrinting(page: Page) {
  await page.goto('/');
  await openServiceWorkflow(page, 'Work Orders');
  for (const [part, quantity] of [
    ['UTLN-TEST', '3'],
    ['COMP-TEST', '2'],
  ]) {
    await page.getByRole('button', { name: 'Search assemblies', exact: true }).click();
    await page.getByRole('option', { name: new RegExp(part) }).click();
    await page.getByRole('spinbutton', { name: 'Manual quantity', exact: true }).fill(quantity);
    await page.getByRole('button', { name: 'Add', exact: true }).click();
  }
  await page.getByRole('button', { name: 'Generate retained PDFs', exact: true }).click();
  await page.getByRole('button', { name: 'Print packet group', exact: true }).click();
  const panel = page.getByRole('region', { name: 'Print Work Order packet group', exact: true });
  await expect(
    panel.getByText('Retained group history loaded. Nothing was submitted or resumed.'),
  ).toBeVisible();
  return panel;
}
async function workOrderPrintStats(page: Page) {
  return page.evaluate(
    async () =>
      (await window.__individualFixture(
        'fixture.print.stats',
        {},
        window.__individualScenario,
        window.__inventoryScenario,
      )) as {
        packetAttempts: number;
        continuations: number;
        groups: { packets: { qty: number; request: { copies: number; staple: string } }[] }[];
      },
  );
}
for (const lostReply of [false, true]) {
  test(`work order print recovery remains reachable after generation Forget (lost reply ${lostReply})`, async ({
    page,
  }) => {
    const panel = await openWorkOrderPrinting(page);
    await panel.getByRole('button', { name: 'Load Windows printers' }).click();
    await panel
      .getByRole('combobox', { name: 'Work Order printer', exact: true })
      .selectOption(printQueue);
    await panel.getByRole('checkbox', { name: /This queue accepts direct PDF/ }).check();
    await page.evaluate((lose) => {
      window.__individualScenario.loseGroupReply = lose;
    }, lostReply);
    await panel.getByRole('button', { name: 'Print 2 packets', exact: true }).click();
    if (lostReply)
      await expect(panel.getByRole('button', { name: 'Recover saved group intent' })).toBeVisible();
    else await expect(panel.getByText('Submitted to Windows', { exact: true })).toHaveCount(2);
    await page.getByText('Work Order history · 2', { exact: true }).click();
    await page.getByRole('button', { name: /^Forget PDF history/ }).click();
    await expect(
      page.getByRole('region', { name: 'Generated Work Order PDFs', exact: true }),
    ).toHaveCount(0);
    await page.reload();
    await openServiceWorkflow(page, 'Work Orders');
    await expect(page.getByRole('spinbutton', { name: 'Quantity for UTLN-TEST' })).toHaveValue('3');
    await page.getByRole('button', { name: 'Print history and recovery', exact: true }).click();
    const history = page.getByRole('region', {
      name: 'Independent Work Order print history',
      exact: true,
    });
    await history.getByRole('button', { name: 'Check saved print history', exact: true }).click();
    const folder = resolve(
      process.env.PCMRP_HISTORY_CAPTURE_ROOT ||
        '../../.impeccable/review/individual-print-history-20261106',
    );
    await mkdir(folder, { recursive: true });
    await history.screenshot({
      path: resolve(folder, `${lostReply ? 'pending' : 'acknowledged'}-desktop.png`),
    });
    await history.getByRole('button', { name: /Review print history · PDF/ }).click();
    const recovered = history.getByRole('region', {
      name: 'Print Work Order packet group',
      exact: true,
    });
    if (lostReply) {
      await recovered.getByRole('button', { name: 'Recover saved group intent' }).click();
      await expect(recovered.getByText('Submitted to Windows', { exact: true })).toHaveCount(2);
    } else {
      await recovered
        .getByRole('combobox', { name: 'Work Order print group history' })
        .selectOption({ index: 1 });
    }
    expect((await workOrderPrintStats(page)).packetAttempts).toBe(2);
    expect((await workOrderPrintStats(page)).continuations).toBe(0);
    await expect(page.getByText('Work Order history · 1', { exact: true })).toBeVisible();
    await expect(page.getByRole('spinbutton', { name: 'Quantity for UTLN-TEST' })).toHaveValue('3');
    await page.setViewportSize({ width: 390, height: 844 });
    await history.getByRole('button', { name: 'Check saved print history', exact: true }).click();
    await history
      .getByRole('heading', { name: 'Print history and recovery', exact: true })
      .evaluate((element) => element.scrollIntoView({ block: 'start' }));
    await page.screenshot({
      path: resolve(folder, `${lostReply ? 'pending' : 'acknowledged'}-mobile.png`),
    });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
  });
}
test('work order print groups keep manual quantities separate from copies and require explicit printer confirmation', async ({
  page,
}) => {
  const panel = await openWorkOrderPrinting(page);
  const submit = panel.getByRole('button', { name: 'Print 2 packets', exact: true });
  await expect(submit).toBeDisabled();
  expect((await workOrderPrintStats(page)).packetAttempts).toBe(0);
  await panel.getByRole('button', { name: 'Load Windows printers' }).click();
  await panel
    .getByRole('combobox', { name: 'Work Order printer', exact: true })
    .selectOption(printQueue);
  await panel.getByRole('spinbutton', { name: 'Work Order copies per packet' }).fill('2');
  await panel.getByRole('combobox', { name: 'Work Order stapling' }).selectOption('StapleTopLeft');
  await expect(submit).toBeDisabled();
  await panel.getByRole('checkbox', { name: /This queue accepts direct PDF/ }).check();
  await submit.click();
  await expect(panel.getByText('Submitted to Windows', { exact: true })).toHaveCount(2);
  const stats = await workOrderPrintStats(page);
  expect(stats.packetAttempts).toBe(2);
  expect(stats.continuations).toBe(0);
  expect(stats.groups[0].packets.map((row) => row.qty)).toEqual([3, 2]);
  expect(stats.groups[0].packets.map((row) => [row.request.copies, row.request.staple])).toEqual([
    [2, 'StapleTopLeft'],
    [2, 'StapleTopLeft'],
  ]);
  await expect(
    panel.getByRole('button', { name: 'Reprint all 2 retained packets' }),
  ).toBeDisabled();
});
test('work order print groups reconcile a lost continuation by reading without another Resume', async ({
  page,
}) => {
  const panel = await openWorkOrderPrinting(page);
  await panel.getByRole('button', { name: 'Load Windows printers' }).click();
  await panel
    .getByRole('combobox', { name: 'Work Order printer', exact: true })
    .selectOption(printQueue);
  await panel.getByRole('checkbox', { name: /This queue accepts direct PDF/ }).check();
  await page.evaluate(() => {
    window.__individualScenario.groupFailure = 'uncertain';
  });
  await panel.getByRole('button', { name: 'Print 2 packets', exact: true }).click();
  await expect(
    panel.getByRole('region', { name: 'Retained packet submission results' }),
  ).toHaveCount(1);
  await expect(panel.getByText('Submission uncertain', { exact: true })).toBeVisible();
  const next = panel.getByRole('button', { name: 'Continue 1 unattempted packet', exact: true });
  await expect(next).toBeDisabled();
  await panel
    .getByRole('checkbox', { name: /I have reviewed the uncertain or refused packets/ })
    .check();
  await page.evaluate(() => {
    delete window.__individualScenario.groupFailure;
    window.__individualScenario.loseResumeReply = true;
  });
  await next.click();
  await expect(panel.getByText(/Unconfirmed continuation/)).toBeVisible();
  expect((await workOrderPrintStats(page)).packetAttempts).toBe(2);
  await page.reload();
  await openServiceWorkflow(page, 'Work Orders');
  await page.getByText('Work Order history · 2', { exact: true }).click();
  await page.getByRole('button', { name: /PDF · completed/ }).click();
  await page.getByRole('button', { name: 'Print packet group', exact: true }).click();
  await expect(panel.getByRole('button', { name: 'Recover saved group intent' })).toBeEnabled();
  await panel.getByRole('button', { name: 'Recover saved group intent' }).click();
  await expect(panel.getByText(/Saved continuation reconciled by reading history/)).toBeVisible();
  expect((await workOrderPrintStats(page)).continuations).toBe(1);
  expect((await workOrderPrintStats(page)).packetAttempts).toBe(2);
  await expect(panel.getByRole('button', { name: /Continue .* unattempted packets/ })).toHaveCount(
    0,
  );
});
test('work order print groups retain a failed original check and never resume through exact recovery', async ({
  page,
}) => {
  const panel = await openWorkOrderPrinting(page);
  await panel.getByRole('button', { name: 'Load Windows printers' }).click();
  await panel
    .getByRole('combobox', { name: 'Work Order printer', exact: true })
    .selectOption(printQueue);
  await panel.getByRole('checkbox', { name: /This queue accepts direct PDF/ }).check();
  await page.evaluate(() => {
    window.__individualScenario.failDownload = true;
  });
  await panel.getByRole('button', { name: 'Print 2 packets', exact: true }).click();
  await expect(panel.getByText(/Unconfirmed print request/)).toBeVisible();
  expect((await workOrderPrintStats(page)).packetAttempts).toBe(0);
  await page.evaluate(() => {
    window.__individualScenario.failDownload = false;
  });
  await panel.getByRole('button', { name: 'Check group history' }).click();
  await panel.getByRole('button', { name: 'Recover saved group intent' }).click();
  await expect(panel.getByText('Not attempted', { exact: true })).toHaveCount(2);
  expect((await workOrderPrintStats(page)).packetAttempts).toBe(0);
  await panel.getByRole('button', { name: 'Continue 2 unattempted packets' }).click();
  await expect(panel.getByText('Submitted to Windows', { exact: true })).toHaveCount(2);
});
for (const [viewport, width, height] of [
  ['desktop', 1365, 900],
  ['mobile', 390, 844],
] as const) {
  test(`work order print groups show explicit uncertainty and retained preferences at ${viewport} width`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    const panel = await openWorkOrderPrinting(page);
    const folder = resolve(
      process.env.PCMRP_GROUP_CAPTURE_ROOT ||
        '../../.impeccable/review/individual-print-groups-20261106',
    );
    await mkdir(folder, { recursive: true });
    await panel.screenshot({ path: resolve(folder, `${viewport}-initial.png`) });
    await panel.getByRole('button', { name: 'Load Windows printers' }).click();
    await panel
      .getByRole('combobox', { name: 'Work Order printer', exact: true })
      .selectOption(printQueue);
    await panel.getByRole('checkbox', { name: /This queue accepts direct PDF/ }).check();
    await page.evaluate(() => {
      window.__individualScenario.groupFailure = 'unknown';
    });
    await panel.getByRole('button', { name: 'Print 2 packets', exact: true }).click();
    await expect(panel.getByText('Attempted · result unknown', { exact: true })).toBeVisible();
    await expect(
      panel.getByRole('button', { name: 'Continue 1 unattempted packet', exact: true }),
    ).toBeDisabled();
    if (viewport === 'mobile') {
      // A tall element screenshot is clipped by the workspace's scroll owner.
      // Capture two real viewports rather than a misleading blank lower crop.
      await panel
        .getByRole('heading', { name: 'Print packet group', exact: true })
        .evaluate((element) => element.scrollIntoView({ block: 'start' }));
      await page.screenshot({ path: resolve(folder, `${viewport}.png`) });
      await panel
        .getByRole('heading', { name: 'New linked reprint', exact: true })
        .evaluate((element) => element.scrollIntoView({ block: 'start' }));
      await page.screenshot({ path: resolve(folder, `${viewport}-bottom.png`) });
    } else await panel.screenshot({ path: resolve(folder, `${viewport}.png`) });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
  });
}

test('work orders start with an empty manual selection in the service desktop', async ({
  page,
}) => {
  await page.goto('/');
  await openServiceWorkflow(page, 'Work Orders');
  await expect(
    page.getByRole('heading', { name: 'Selected assemblies', exact: true }),
  ).toBeVisible();
  await expect(page.getByText('Choose an assembly and enter its manual quantity.')).toBeVisible();
});

test('work order expansion keeps the workspace steady and opens cached components instantly @unattended', async ({
  page,
}) => {
  await page.goto('/');
  await page.evaluate(() => {
    window.__individualScenario.queuedReads = 100;
  });
  await openServiceWorkflow(page, 'Work Orders');
  await page.getByRole('button', { name: 'Search assemblies', exact: true }).click();
  await page.getByRole('option', { name: /UTLN-TEST/ }).click();
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  const disclosure = page.getByRole('button', { name: 'Components for UTLN-TEST' });
  const top = await disclosure.evaluate((button) => button.getBoundingClientRect().top);
  await disclosure.click();
  await expect(page.getByRole('region', { name: 'Unconfirmed Work Order requests' })).toHaveCount(
    0,
  );
  const table = page.getByRole('table', { name: /Direct components/ });
  await expect(table).toBeVisible();
  // The durable packet preparation stays queued for this entire test.
  await expect(page.getByRole('region', { name: 'Review captured Work Orders' })).toHaveCount(0);
  expect(
    await page.evaluate(
      () =>
        window.__inventoryRequests.filter(
          (row) =>
            row.params.path === '/inventory/work-order-components' &&
            JSON.parse(row.params.body).part_number === 'UTLN-TEST',
        ).length,
    ),
  ).toBe(1);
  expect(await disclosure.evaluate((button) => button.getBoundingClientRect().top)).toBe(top);
  await disclosure.click();
  await expect(table).toBeHidden();
  const componentRequests = () =>
    page.evaluate(
      () =>
        window.__inventoryRequests.filter((row) =>
          ['/inventory/work-order-components', '/work-orders/bom'].includes(row.params.path),
        ).length,
    );
  const requests = await componentRequests();
  const milliseconds = await disclosure.evaluate(async (button) => {
    const start = performance.now();
    (button as HTMLButtonElement).click();
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
    if (!button.closest('article')?.querySelector('table'))
      throw new Error('Missing component table after paint');
    return Math.round(performance.now() - start);
  });
  const extraRequests = (await componentRequests()) - requests;
  await test.info().attach('work-order-warm-disclosure.json', {
    body: JSON.stringify({ milliseconds, extraRequests }),
    contentType: 'application/json',
  });
  expect(milliseconds).toBeLessThan(500);
  expect(extraRequests).toBe(0);
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          window.__inventoryRequests.filter((row) => row.params.path === '/work-orders/prepare')
            .length,
      ),
    )
    .toBe(1);
  expect(
    await page.evaluate(() =>
      window.__inventoryRequests.some((row) => row.params.path === '/work-orders/bom'),
    ),
  ).toBe(false);
});

test('work orders show the first verified component page before a slow second page @unattended', async ({
  page,
}) => {
  await page.goto('/');
  await page.evaluate(() => {
    window.__individualScenario.slowComponentPage = true;
    window.__individualScenario.queuedReads = 100;
  });
  await openServiceWorkflow(page, 'Work Orders');
  // A keyboard selection has no mouse-hover head start.
  const list = page.getByRole('listbox', { name: 'Assemblies', exact: true });
  await page.getByRole('button', { name: 'Search assemblies', exact: true }).click();
  await page.getByRole('textbox', { name: 'Search assemblies' }).fill('UTLN-TEST');
  await list.focus();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Add', exact: true }).focus();
  await page.keyboard.press('Enter');
  const calls = () =>
    page.evaluate(() =>
      window.__inventoryRequests
        .filter((row) => row.params.path === '/inventory/work-order-components')
        .map((row) => JSON.parse(row.params.body).offset),
    );
  await expect.poll(calls).toEqual([0]);
  await page.getByRole('button', { name: 'Components for UTLN-TEST' }).click();
  await expect(page.getByText('100 of 101 components loaded')).toBeVisible();
  await expect(page.getByRole('cell', { name: 'CHILD-100', exact: true })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'CHILD-101', exact: true })).toBeVisible();
  await expect(page.getByText('100 of 101 components loaded')).toBeHidden();
  expect(await calls()).toEqual([0, 100]);
});

test('work order part types can be changed on a selected assembly and one of its components @unattended', async ({
  page,
}) => {
  await page.goto('/');
  await page.evaluate(() => {
    window.__inventoryScenario.role = 'Administrator';
  });
  await openServiceWorkflow(page, 'Inventory');
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await openServiceWorkflow(page, 'Work Orders');
  await page.getByRole('button', { name: 'Search assemblies', exact: true }).click();
  await page.getByRole('option', { name: /FAB-001/ }).click();
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await page.getByRole('button', { name: 'Components for FAB-001' }).click();
  for (const part of ['FAB-001', 'FAB-002']) {
    const badge = page.getByRole('button', { name: `Change type for ${part}`, exact: true });
    await expect(badge).toContainText('CNC Plasma');
    await badge.click();
    const sheet = page.getByRole('dialog', { name: `Edit part ${part}` });
    await sheet.getByRole('combobox', { name: 'Part classification' }).selectOption('FAB');
    await sheet.getByRole('button', { name: 'Apply change' }).click();
    await expect(sheet).toBeHidden();
    await expect(badge).toContainText('FAB');
    await expect(page.getByRole('spinbutton', { name: 'Quantity for FAB-001' })).toHaveValue('1');
  }
  expect(
    await page.evaluate(() =>
      window.__inventoryRequests
        .filter((row) => row.params.path === '/policy/classifications')
        .map((row) => JSON.parse(row.params.body).parts),
    ),
  ).toEqual([
    [{ part_number: 'FAB-001', ticket_type: 'FAB' }],
    [{ part_number: 'FAB-002', ticket_type: 'FAB' }],
  ]);
});

test('Work Orders shows suggested shelf replenishment and keeps the entered assembly quantity @unattended', async ({
  page,
}) => {
  await page.goto('/');
  await openServiceWorkflow(page, 'Work Orders');
  await page.getByRole('button', { name: 'Search assemblies', exact: true }).click();
  await page.getByRole('option', { name: /UTLN-TEST/ }).click();
  await expect(page.getByText('Suggested replenishment 2 across all orders')).toBeVisible();
  const entry = page.getByRole('spinbutton', { name: 'Manual quantity' });
  await expect(entry).toHaveValue('1');
  await entry.fill('3');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(page.getByRole('spinbutton', { name: 'Quantity for UTLN-TEST' })).toHaveValue('3');
});

test('work order bulk classification updates repeated parts once and keeps manual quantities @unattended', async ({
  page,
}) => {
  await page.goto('/');
  await page.evaluate(() => {
    window.__inventoryScenario.role = 'Administrator';
  });
  await openServiceWorkflow(page, 'Inventory');
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await openServiceWorkflow(page, 'Work Orders');
  await page.getByRole('button', { name: 'Search assemblies', exact: true }).click();
  await page.getByRole('option', { name: /UTLN-TEST/ }).click();
  await page.getByRole('spinbutton', { name: 'Manual quantity' }).fill('3');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  const draft = page.getByRole('region', { name: 'Selected assemblies' });
  const toggle = draft.getByRole('button', { name: 'Components for UTLN-TEST' });
  const root = draft.getByRole('checkbox', { name: 'Select UTLN-TEST for part type change' });
  const repeated = draft.getByRole('checkbox', { name: 'Select COMP-TEST for part type change' });
  const group = draft.getByRole('form', { name: 'Assign selected part types' });
  await draft.getByText('Weld assembly', { exact: true }).click();
  await expect(root).toBeChecked();
  await toggle.click();
  await expect(root).toBeChecked();
  await repeated.locator('xpath=ancestor::tr').getByRole('cell').nth(2).click();
  await expect(repeated).toBeChecked();
  await draft.getByRole('button', { name: 'Add component COMP-TEST', exact: true }).click();
  await expect(repeated).toHaveCount(2);
  for (const checkbox of await repeated.all()) await expect(checkbox).toBeChecked();
  await expect(group.getByText('2 parts selected')).toBeVisible();
  await toggle.click();
  await group
    .getByRole('combobox', { name: 'Part type for selected parts' })
    .selectOption('CNC Plasma');
  await group.getByRole('button', { name: 'Apply to 2 parts' }).click();
  await expect(page.getByLabel('Policy change status')).toContainText('Change confirmed.');
  await expect(draft.getByRole('button', { name: 'Change type for UTLN-TEST' })).toContainText(
    'CNC Plasma',
  );
  await toggle.click();
  const badges = draft.getByRole('button', { name: 'Change type for COMP-TEST', exact: true });
  await expect(badges).toHaveCount(2);
  for (const badge of await badges.all()) await expect(badge).toContainText('CNC Plasma');
  await expect(draft.getByRole('spinbutton', { name: 'Quantity for UTLN-TEST' })).toHaveValue('3');
  await expect(draft.getByRole('spinbutton', { name: 'Quantity for COMP-TEST' })).toHaveValue('30');
  expect(
    await page.evaluate(() =>
      window.__inventoryRequests
        .filter((row) => row.params.path === '/policy/classifications')
        .map((row) => JSON.parse(row.params.body).parts),
    ),
  ).toEqual([
    [
      { part_number: 'UTLN-TEST', ticket_type: 'CNC Plasma' },
      { part_number: 'COMP-TEST', ticket_type: 'CNC Plasma' },
    ],
  ]);

  await root.check();
  await repeated.first().check();
  await draft.getByRole('button', { name: 'Remove UTLN-TEST' }).click();
  await expect(group.getByText('1 part selected')).toBeVisible();
  await expect(repeated).toBeChecked();
  await draft.getByRole('button', { name: 'Clear selection' }).click();
  await expect(group).toHaveCount(0);
});

test('work order bulk classification excludes a saved assembly missing from the current catalog @unattended', async ({
  page,
}) => {
  await openAdministratorInventory(page);
  await page.evaluate(({ instance_id, actor_sid }) => {
    localStorage.setItem(
      `pcmrp-service:v1:${instance_id}:individual-draft:${actor_sid}`,
      JSON.stringify([
        { part_number: 'RETIRED-ROOT', qty: 7 },
        { part_number: 'UTLN-TEST', qty: 3 },
      ]),
    );
  }, workOrderContext);
  await openServiceWorkflow(page, 'Work Orders');
  const draft = page.getByRole('region', { name: 'Selected assemblies' });
  await expect(draft.getByText('No longer in the assembly catalog')).toBeVisible();
  await expect(draft.getByRole('spinbutton', { name: 'Quantity for RETIRED-ROOT' })).toHaveValue(
    '7',
  );
  await expect(
    draft.getByRole('checkbox', { name: 'Select RETIRED-ROOT for part type change' }),
  ).toHaveCount(0);
  await draft.getByRole('checkbox', { name: 'Select UTLN-TEST for part type change' }).check();
  const assignment = draft.getByRole('form', { name: 'Assign selected part types' });
  await assignment.getByLabel('Part type for selected parts').selectOption('CNC Plasma');
  const active = draft.getByRole('button', { name: 'Change type for UTLN-TEST' });
  const retired = draft.getByRole('button', { name: 'Change type for RETIRED-ROOT' });
  // The badge updates before native dispatch. Hold the reply to check both states.
  await page.evaluate(() => {
    window.__classificationGate = new Promise<void>((done) => {
      window.__finishClassification = done;
    });
  });
  try {
    await assignment.getByRole('button', { name: 'Apply to 1 part', exact: true }).click();
    await expect(active).toContainText('CNC Plasma');
    await expect(active).toHaveAttribute('aria-busy', 'true');
    await expect(retired).not.toContainText('CNC Plasma');
    await expect(page.getByLabel('Policy change status')).toContainText('Waiting for confirmation');
  } finally {
    await page.evaluate(() => window.__finishClassification?.());
  }
  await expect(page.getByLabel('Policy change status')).toContainText('Change confirmed.');
  await expect(active).not.toHaveAttribute('aria-busy', 'true');
  await expect(active).toContainText('CNC Plasma');
  await expect(retired).not.toContainText('CNC Plasma');
  await expect(draft.getByRole('spinbutton', { name: 'Quantity for RETIRED-ROOT' })).toHaveValue(
    '7',
  );
  expect(
    await page.evaluate(() =>
      window.__inventoryRequests
        .filter((call) => call.params.path === '/policy/classifications')
        .map((call) => JSON.parse(call.params.body).parts),
    ),
  ).toEqual([[{ part_number: 'UTLN-TEST', ticket_type: 'CNC Plasma' }]]);
});

test('work orders preserve manual quantities, component order and retained PDF membership @unattended', async ({
  page,
}) => {
  await page.goto('/');
  await openServiceWorkflow(page, 'Work Orders');
  await page.getByRole('button', { name: 'Search assemblies', exact: true }).click();
  await page.getByRole('option', { name: /UTLN-TEST/ }).click();
  await page.getByRole('spinbutton', { name: 'Manual quantity', exact: true }).fill('3');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(
    page.getByRole('spinbutton', { name: 'Quantity for UTLN-TEST', exact: true }),
  ).toHaveValue('3');
  await page.getByRole('button', { name: 'Components for UTLN-TEST' }).click();
  const components = page.getByRole('table', {
    name: 'Direct components · required for manual quantity 3',
  });
  await expect(components.getByRole('cell', { name: '30', exact: true })).toBeVisible();
  await expect(components.getByRole('cell', { name: '100', exact: true })).toBeVisible();
  await components.getByRole('button', { name: 'Add component COMP-TEST' }).click();
  await expect(
    page.getByRole('spinbutton', { name: 'Quantity for COMP-TEST', exact: true }),
  ).toHaveValue('30');
  const review = page.getByRole('region', { name: 'Review captured Work Orders' });
  await expect(
    review.getByRole('heading', { name: 'UTLN-TEST · quantity 3', exact: true }),
  ).toBeVisible();
  await expect(
    review.getByRole('heading', { name: 'COMP-TEST · quantity 30', exact: true }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Generate retained PDFs' }).click();
  const generated = page.getByRole('region', { name: 'Generated Work Order PDFs' });
  await expect(
    generated.getByRole('heading', { name: 'Generated PDFs', exact: true }),
  ).toBeVisible();
  await generated.getByRole('button', { name: 'View combined PDF', exact: true }).click();
  await expect(generated.getByText('Original opened.', { exact: true })).toBeVisible();
  await generated
    .getByRole('button', { name: 'Save COMP-TEST · quantity 30', exact: true })
    .click();
  await expect(generated.getByText('Save cancelled.', { exact: true })).toBeVisible();
  const writes = await page.evaluate(() =>
    window.__inventoryRequests.filter((row) =>
      ['/work-orders/bom', '/work-orders/prepare', '/work-orders/generate'].includes(
        row.params.path,
      ),
    ),
  );
  const preparations = writes.filter((row) => row.params.path === '/work-orders/prepare');
  expect(preparations.length).toBeGreaterThan(0);
  expect(preparations.length).toBeLessThanOrEqual(2);
  expect(writes.filter((row) => row.params.path === '/work-orders/generate')).toHaveLength(1);
  expect(writes.filter((row) => row.params.path === '/work-orders/bom')).toHaveLength(0);
  expect(JSON.parse(preparations.at(-1)!.params.body).items).toEqual([
    { part_number: 'UTLN-TEST', qty: 3 },
    { part_number: 'COMP-TEST', qty: 30 },
  ]);
  await page.reload();
  await openServiceWorkflow(page, 'Work Orders');
  await expect(page.getByRole('spinbutton', { name: 'Quantity for UTLN-TEST' })).toHaveValue('3');
  await page.getByText(`Work Order history · ${writes.length}`, { exact: true }).click();
  await page.getByRole('button', { name: /PDF · completed/ }).click();
  await expect(page.getByRole('region', { name: 'Generated Work Order PDFs' })).toBeVisible();
});

test('work orders require explicit lost-response recovery and retained warning confirmation', async ({
  page,
}) => {
  await page.goto('/');
  await openServiceWorkflow(page, 'Work Orders');
  await page.getByRole('button', { name: 'Search assemblies', exact: true }).click();
  await page.getByRole('option', { name: /UTLN-TEST/ }).click();
  await page.getByRole('spinbutton', { name: 'Manual quantity', exact: true }).fill('3');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await page.evaluate(() => {
    window.__individualScenario.warning = true;
    window.__individualScenario.loseResponse = true;
  });
  await expect(page.getByRole('button', { name: 'Check saved request' })).toBeEnabled();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          window.__inventoryRequests.filter((row) => row.params.path === '/work-orders/prepare')
            .length,
      ),
    )
    .toBe(1);
  await page.getByRole('button', { name: 'Check saved request' }).click();
  await expect(page.getByRole('button', { name: 'Generate retained PDFs' })).toBeDisabled();
  await page.getByRole('checkbox', { name: /Generate using this retained preparation/ }).check();
  await page.getByRole('button', { name: 'Generate retained PDFs' }).click();
  await expect(page.getByRole('region', { name: 'Generated Work Order PDFs' })).toBeVisible();
  const writes = await page.evaluate(() =>
    window.__inventoryRequests.filter((row) => row.params.path === '/work-orders/prepare'),
  );
  expect(writes).toHaveLength(2);
  expect(writes[1].params.commandId).toBe(writes[0].params.commandId);
  expect(writes[1].params.body).toBe(writes[0].params.body);
});

test('work orders retain unit component requirements and their captured manual quantity after a draft edit', async ({
  page,
}) => {
  await page.goto('/');
  await openServiceWorkflow(page, 'Work Orders');
  await page.getByRole('button', { name: 'Search assemblies', exact: true }).click();
  await page.getByRole('option', { name: /UTLN-TEST/ }).click();
  await page.getByRole('spinbutton', { name: 'Manual quantity', exact: true }).fill('3');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: 'UTLN-TEST · quantity 3', exact: true }),
  ).toBeVisible();
  const liveQuantity = page.getByRole('spinbutton', {
    name: 'Quantity for UTLN-TEST',
    exact: true,
  });
  await liveQuantity.fill('5');
  await liveQuantity.press('Enter');
  await expect(
    page.getByRole('heading', { name: 'UTLN-TEST · quantity 5', exact: true }),
  ).toBeVisible();
  await page.getByText('Work Order history · 2', { exact: true }).click();
  const capturedEntry = page.getByRole('listitem').filter({ hasText: /UTLN-TEST\s*× 3\b/ });
  const original = await capturedEntry
    .getByRole('button', { name: /^Forget Preparation history / })
    .getAttribute('aria-label');
  expect(original).toBeTruthy();
  await capturedEntry.getByRole('button', { name: 'Preparation · completed', exact: true }).click();
  const review = page.getByRole('region', { name: 'Review captured Work Orders' });
  await review.getByText('Captured components', { exact: true }).click();
  const components = review.getByRole('table', {
    name: 'Direct components · required for manual quantity 3',
  });
  await expect(components.getByRole('cell', { name: '10', exact: true })).toBeVisible();
  await expect(components.getByRole('cell', { name: '30', exact: true })).toBeVisible();
  await expect(liveQuantity).toHaveValue('5');
  await expect(
    review.getByRole('heading', { name: 'UTLN-TEST · quantity 3', exact: true }),
  ).toBeVisible();
  const editSaved = page.getByRole('button', { name: 'Edit saved quantities', exact: true });
  await editSaved.click();
  const confirm = page.getByRole('group', { name: 'Replace selected assemblies' });
  await expect(confirm).toContainText('Replace all 1 selected assembly');
  await confirm.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(liveQuantity).toHaveValue('5');
  await expect(confirm).toHaveCount(0);
  await editSaved.click();
  await confirm.getByRole('button', { name: 'Replace selection', exact: true }).click();
  await expect(liveQuantity).toHaveValue('3');
  await expect(editSaved).toHaveCount(0);
  await expect(capturedEntry.getByRole('button', { name: original!, exact: true })).toBeVisible();
});

test('work orders retain an unconfirmed request across reload without submitting it', async ({
  page,
}) => {
  await page.goto('/');
  await openServiceWorkflow(page, 'Work Orders');
  await page.getByRole('button', { name: 'Search assemblies', exact: true }).click();
  await page.getByRole('option', { name: /UTLN-TEST/ }).click();
  await page.getByRole('spinbutton', { name: 'Manual quantity', exact: true }).fill('3');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await page.evaluate(() => {
    window.__individualScenario.loseResponse = true;
  });
  await expect(page.getByRole('button', { name: 'Check saved request' })).toBeEnabled();
  const original = await page.evaluate(
    () =>
      window.__inventoryRequests.find((row) => row.params.path === '/work-orders/prepare')!.params,
  );
  await page.reload();
  await openServiceWorkflow(page, 'Work Orders');
  await expect(page.getByRole('button', { name: 'Check saved request' })).toBeEnabled();
  expect(
    await page.evaluate(() =>
      window.__inventoryRequests.filter((row) => row.params.path === '/work-orders/prepare'),
    ),
  ).toHaveLength(0);
  await expect(page.getByRole('spinbutton', { name: 'Quantity for UTLN-TEST' })).toHaveValue('3');
  await page.getByRole('button', { name: 'Check saved request' }).click();
  await page.getByText('Work Order history · 1', { exact: true }).click();
  await page.getByRole('button', { name: /Preparation · completed/ }).click();
  await expect(
    page.getByRole('heading', { name: 'UTLN-TEST · quantity 3', exact: true }),
  ).toBeVisible();
  const recovered = await page.evaluate(
    () =>
      window.__inventoryRequests.find((row) => row.params.path === '/work-orders/prepare')!.params,
  );
  expect(recovered.commandId).toBe(original.commandId);
  expect(recovered.body).toBe(original.body);
});

test('work orders stop exposing assembly and job state when the current caller changes', async ({
  page,
}) => {
  await page.goto('/');
  await openServiceWorkflow(page, 'Work Orders');
  await page.getByRole('button', { name: 'Search assemblies', exact: true }).click();
  await page.getByRole('option', { name: /UTLN-TEST/ }).click();
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await page.evaluate(() => {
    window.__inventoryScenario.changedIdentityPath = '/inventory/assemblies';
  });
  await page.getByRole('button', { name: 'Refresh assemblies', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('signed-in person changed');
  await expect(
    page.getByRole('listbox', { name: 'Assemblies', exact: true }).getByRole('option'),
  ).toHaveCount(0);
  await expect(page.getByRole('spinbutton', { name: 'Quantity for UTLN-TEST' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Retry preview', exact: true })).toHaveCount(0);
});

for (const [viewport, width, height] of [
  ['desktop', 1365, 900],
  ['mobile', 390, 844],
] as const) {
  test(`work orders keyboard selection and captured review at ${viewport} width`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await page.goto('/');
    await openServiceWorkflow(page, 'Work Orders');
    await page.getByRole('button', { name: 'Search assemblies', exact: true }).click();
    await page.getByRole('textbox', { name: 'Search assemblies' }).fill('UTLN');
    const list = page.getByRole('listbox', { name: 'Assemblies', exact: true });
    await expect(list.getByRole('option')).toHaveCount(1);
    await list.focus();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await page.getByRole('spinbutton', { name: 'Manual quantity', exact: true }).fill('3');
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await page.evaluate(() => {
      window.__individualScenario.warning = true;
    });
    await expect(
      page.getByRole('heading', { name: 'Review captured Work Orders', exact: true }),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'Generate retained PDFs' })).toBeDisabled();
    const folder = resolve(
      process.env.PCMRP_BROWSER_CAPTURE_ROOT ||
        '../../.impeccable/review/individual-work-orders-20261105',
    );
    await mkdir(folder, { recursive: true });
    await page.screenshot({ path: resolve(folder, `${viewport}.png`), fullPage: true });
    await page
      .getByRole('heading', { name: 'Review captured Work Orders', exact: true })
      .scrollIntoViewIfNeeded();
    if (viewport === 'mobile')
      await page.getByRole('button', { name: 'Generate retained PDFs' }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: resolve(folder, `${viewport}-review.png`), fullPage: true });
    const fits = await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    );
    expect(fits).toBe(true);
    await page.getByRole('checkbox', { name: /Generate using this retained preparation/ }).check();
    await page.getByRole('button', { name: 'Generate retained PDFs' }).click();
    await expect(page.getByRole('region', { name: 'Generated Work Order PDFs' })).toBeVisible();
    await page.getByRole('region', { name: 'Generated Work Order PDFs' }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: resolve(folder, `${viewport}-generated.png`), fullPage: true });
  });
}

type FixtureBookJob =
  | {
      kind: 'prepare';
      selection: BookEditSelection;
      leadDays: number | null;
      componentType?: string;
      revision: string;
      missing: string[];
      source?: { last_load: string; is_stale: boolean; offline: boolean };
    }
  | { kind: 'generate'; preparationId: string; mode: 'pdf' | 'print' };

declare global {
  interface Window {
    __TAURI_INTERNALS__: unknown;
    __pilotSettings?: {
      revision: string;
      settings: import('../../src/service/generated/types.gen').SystemSetting[];
      stale?: boolean;
    };
    __waitForBookAdmissionTest: () => Promise<void>;
    __bookJob: (id: string, record?: FixtureBookJob) => Promise<FixtureBookJob | null>;
    __loseBookPrepareReply?: boolean;
    __holdBookReply?: () => Promise<void>;
    __bookPolicyGate?: Promise<void>;
    __classificationGate?: Promise<void>;
    __quantityGate?: Promise<void>;
    __finishQuantities?: () => void;
    __finishClassification?: () => void;
    __releaseBookPolicy?: () => void;
    __releaseBookReply?: () => void;
    __bookComponentFixture?: (
      path: number[],
      offset: number,
    ) => Pick<BookComponentPage, 'rows' | 'total'> &
      Partial<Pick<BookComponentPage, 'component_count' | 'shortage_count' | 'work_order_count'>>;
    __bookMissingDrawings?: string[];
    __sourceCheckFixture?: { captured: string; stale: boolean; check: SourceCheck | 'unsupported' };
    __sessionSummary?: boolean;
    __quoteDestination?: boolean;
    __printerFeatures?: 'no-staple' | 'unknown' | 'removed';
    __individualScenario: IndividualScenario;
    __individualFixture: (
      method: string,
      params: Record<string, unknown>,
      scenario: IndividualScenario,
      source: Window['__inventoryScenario'],
    ) => Promise<unknown>;
    __reportScenario: ReportScenario;
    __reportFixture: (
      method: string,
      params: Record<string, unknown>,
      scenario: ReportScenario,
    ) => Promise<unknown>;
    __workstations?: { revision: string; choices: string[] };
    __documentTypes?: import('../../src/service/generated/types.gen').DocumentTypeSettings;
    __tagSettings?: { revision: string; choices: string[]; allow_new: boolean };
    __inventoryRequests: { method: string; params: Record<string, string> }[];
    __personalSettings?: import('../../src/service/generated/types.gen').PersonalSettings;
    __personalReply?: (
      params: Record<string, string>,
    ) => { data: Record<string, unknown>; status?: number } | undefined;
    __employeeAccountFixture?: (
      params: Record<string, string>,
    ) => { status: string } | Promise<{ status: string }>;
    __companyPolicyFixture?: { mode: 'off' | 'optional' | 'required_mfa'; provider: string | null };
    __serviceContext?: {
      instance_id?: string;
      actor_sid?: string;
      practice?: boolean;
      offline?: boolean;
    };
    __purchasingDetails?: Record<string, PlanningDetail>;
    __supplierCatalog?: Record<
      string,
      import('../../src/service/purchasingSupplierLookup').SupplierTerms
    >;
    __beforeSupplierLookup?: (part: string) => Promise<void>;
    __purchasingFixture?: { rows: InventoryRow[]; nextPageRows?: InventoryRow[] };
    __inventoryScenario: {
      permissions: UserPermissions;
      refuseEventPoll?: boolean;
      loseSuggestionReply?: boolean;
      directoryUnavailable?: boolean;
      offline: boolean;
      legacyOrderDates?: boolean;
      orderLines?: {
        sales_order: string;
        customer: string;
        part_number: string;
        description: string;
      }[];
      forbidden: boolean;
      forbiddenDetail: boolean;
      sourceOffline: boolean;
      policyUnavailable: boolean;
      boardPartTypes?: Record<
        string,
        Partial<import('../../src/service/generated/types.gen').PartType>
      >;
      workflowSettings?: boolean;
      changedDetail: boolean;
      detailTargets?: InventoryRow['stock_targets'];
      changedIdentityPath: string | null;
      revision: string;
      generation: string;
      planningDate: string;
      truncatedChoices: boolean;
      role: 'Administrator' | 'Operator';
      loseWrite: boolean;
      leadOverride: number | null;
      queryDelayMs: number;
    };
    __inventoryNotice: () => void;
    __libraryScenario: {
      generation: string;
      failDownload: boolean;
      configured: boolean;
      filenames?: Record<number, string>;
      byteLength: number;
    };
    __inventoryRefuse: (status: number) => void;
    __inventoryEndStream: () => void;
  }
}

// Runs the built React, controller and SDK. Only the native IPC edge is synthetic;
// Windows sign-in, actual host installation and live data are separate acceptance.
test.beforeEach(async ({ context }, info) => {
  const reports = new ReportFixture();
  const individual = new IndividualFixture();
  // Book jobs belong to the service and survive a desktop reload.
  const bookJobs = new Map<string, FixtureBookJob>();
  await context.exposeBinding('__bookJob', (_source, id: string, record?: FixtureBookJob) => {
    if (record && !bookJobs.has(id)) bookJobs.set(id, record);
    return bookJobs.get(id) ?? null;
  });
  await context.exposeBinding(
    '__individualFixture',
    (
      _source,
      method: string,
      params: Record<string, unknown>,
      scenario: IndividualScenario,
      source: Window['__inventoryScenario'],
    ) => individual.handle(method, params, scenario, source),
  );
  await context.exposeBinding(
    '__reportFixture',
    (_source, method: string, params: Record<string, unknown>, scenario: ReportScenario) =>
      reports.handle(method, params, scenario),
  );
  await context.addInitScript(
    ({
      enrolled,
      administrator,
      grants,
      legacyPermissions,
      managedEmployees,
      limitedApprover,
      eventPoll,
      timing,
      drawing,
      aerialLookup,
      inventoryRowCount,
      desktopVersion,
    }) => {
      Object.defineProperty(window, 'isTauri', { value: true });
      window.__inventoryRequests = [];
      window.__individualScenario = {
        warning: false,
        loseResponse: false,
        queuedReads: 0,
        cancelSave: true,
        failDownload: false,
      };
      window.__reportScenario = {
        warning: false,
        loseResponse: false,
        failDownload: false,
        cancelSave: true,
        queuedReads: 0,
        losePrintReply: false,
        printState: 'submitted',
        spoolMissing: false,
      };
      window.__libraryScenario = {
        generation: 'd'.repeat(64),
        byteLength: drawing.length,
        failDownload: false,
        configured: true,
      };
      const deviceDrawings = new Set<string>();
      const downloadedBooks = new Set<string>();
      window.__inventoryScenario = {
        permissions: grants,
        offline: false,
        forbidden: false,
        forbiddenDetail: false,
        sourceOffline: false,
        policyUnavailable: false,
        changedDetail: false,
        changedIdentityPath: null,
        revision: '1',
        generation: 'a'.repeat(64),
        planningDate: '2026-10-08',
        truncatedChoices: false,
        role: administrator ? 'Administrator' : 'Operator',
        loseWrite: false,
        leadOverride: 2.5,
        queryDelayMs: 0,
      };
      const context = {
        get instance_id() {
          return window.__serviceContext?.instance_id ?? '11111111-1111-4111-8111-111111111111';
        },
        get actor_sid() {
          return window.__serviceContext?.actor_sid ?? 'S-1-5-21-1-2-3-1001';
        },
      };
      const freshness = { last_load: '2026-10-08T12:00:00Z', is_stale: false, offline: false };
      const planning = {
        as_of_date: '2026-10-08',
        authoritative_path: 'canonical',
        mode: 'canonical',
        policy_version: 'fixture',
        snapshot_id: 'fixture',
        writes_permitted: false,
      };
      const rows: InventoryRow[] = Array.from({ length: inventoryRowCount }, (_, index) => ({
        partno: `${timing ? (index % 2 ? 'UVN' : 'UTLN') : 'FAB'}-${String(index + 1).padStart(3, '0')}`,
        descript: index ? `Test bracket ${index + 1}` : 'Boom mounting bracket',
        parttype: 'CNC Plasma',
        onhand: -2,
        area2qty: 0,
        onorder: 5,
        avail: 3,
        system_demand: 10,
        allocated_supply: 5,
        open_purchase_supply: 5,
        to_make: 7,
        locate: 'STORES',
        ltime: 12,
        lead_days: 2.5,
        lead_source: 'override',
      }));
      if (aerialLookup) {
        rows.push(
          ...['01', '02', '03'].map((suffix) => ({
            ...rows[0],
            partno: 'UJI-RANGE-' + suffix,
            descript: 'Range test aerial',
            parttype: 'PURCHASED',
          })),
          { ...rows[0], partno: 'UVI00042', descript: 'SKYVAN', parttype: 'PURCHASED' },
          { ...rows[0], partno: 'BOLT-406', descript: 'SKYVAN bolt', parttype: 'PURCHASED' },
          ...Array.from({ length: 101 }, (_, i) => ({
            ...rows[0],
            partno: 'BOLT-' + i,
            descript: 'Zinc hardware',
            parttype: 'PURCHASED',
          })),
        );
      }
      const metadata = (path?: string) => ({
        contract: 'companion-v1',
        role: window.__inventoryScenario.role,
        context:
          path === window.__inventoryScenario.changedIdentityPath
            ? { ...context, actor_sid: 'S-1-5-21-1-2-3-1002' }
            : context,
        generation_id: window.__inventoryScenario.generation,
        policy_revision: window.__inventoryScenario.revision,
        cursor: window.__inventoryScenario.revision,
        freshness: {
          ...freshness,
          ...(window.__sourceCheckFixture && {
            last_load: window.__sourceCheckFixture.captured,
            is_stale: window.__sourceCheckFixture.stale,
          }),
          offline: window.__inventoryScenario.sourceOffline,
        },
      });
      const reply = (data: unknown, status = 200) => ({
        status,
        headers: { 'Content-Type': 'application/json' },
        bodyBase64: btoa(
          Array.from(new TextEncoder().encode(JSON.stringify(data)), (byte) =>
            String.fromCharCode(byte),
          ).join(''),
        ),
      });
      const peer: ServiceUser = {
        sid: 'S-1-5-21-1-2-3-2009',
        // A Windows authority can have the same name as the managed account prefix.
        account_name: managedEmployees ? 'Companion\\Employee' : 'SHOP\\Employee',
        enabled: true,
        role: 'Operator',
        revision: '1',
        permissions: {
          assign_part_types: false,
          manage_part_types: false,
          manage_users: false,
          submit_suggestions: false,
        },
      };
      const employees = new Map([[peer.sid, peer]]);
      const suggestions = Array.from({ length: 26 }, (_, i) => ({
        suggestion_id: String(26 - i),
        submitted_at: '2026-11-24T16:15:00Z',
        submitted_by: 'SHOP\\Employee',
        message: 'Suggestion line ' + (26 - i) + '\nSecond line.',
      }));
      const suggestionCommands = new Map<string, string>();
      const waits = new Map<string, (value: unknown) => void>();
      const outcomes = new Map<string, ReturnType<typeof reply>>();
      window.__inventoryEndStream = () => {
        for (const [id, resolve] of waits) {
          waits.delete(id);
          resolve({ bodyBase64: '', done: true });
        }
      };
      const partTypes = ['FAB', 'CNC Plasma'].map((name, sort_order) => ({
        name,
        color: '#123456',
        description: '',
        sort_order,
        is_work_order: true,
        is_builtin: name === 'FAB',
        show_in_production_orders: true,
        show_in_shipout: false,
        default_lead_time_days: 0,
      }));
      const classifications = new Map([[rows[1].partno, 'CNC Plasma']]);
      const sourceTypes = new Map(rows.map((row) => [row.partno, row.parttype]));
      window.__inventoryRefuse = (status) => {
        window.__inventoryScenario.offline = true;
        for (const [id, resolve] of waits) {
          waits.delete(id);
          resolve({ bodyBase64: '', done: true, status });
        }
      };
      window.__inventoryNotice = () => {
        const { freshness: _freshness, role: _role, ...event } = metadata();
        for (const [id, resolve] of waits) {
          waits.delete(id);
          resolve({
            bodyBase64: btoa(`data: ${JSON.stringify({ ...event, kind: 'policy_changed' })}\n\n`),
            done: false,
          });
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
            if (method === 'service.employee.account' && params.action === 'company-policy') {
              return window.__companyPolicyFixture ?? { mode: 'off', provider: null };
            }
            if (method === 'service.employee.account' && window.__employeeAccountFixture) {
              return window.__employeeAccountFixture(params);
            }
            window.__inventoryRequests.push({ method, params });
            if (method === 'service.engineering.vault') {
              return window.__vaultFixture?.(params) ?? { status: 'closed' };
            }
            if (method === 'service.desktop.update-status') {
              return window.__desktopUpdateFixture ?? null;
            }
            if (method === 'service.ui.purchasing-find') return null;
            if (method === 'service.engineering.practice-available') return { available: true };
            if (method === 'service.engineering.open-practice') return null;
            if (method === 'service.engineering.export-csv') return { saved: true };
            if (method === 'service.procedure.export-csv') return { saved: true };
            if (method === 'service.export-excel') return { saved: true };
            if (method === 'service.sop-save-word') return { saved: true };
            if (method === 'service.procedure.translate') return { available: false };
            if (method === 'service.engineering.export-pdf') return { saved: true };
            if (method === 'service.engineering.print') return { opened: true };
            if (method === 'service.engineering.save-release') return { saved: true };
            if (method === 'service.purchasing.suppliers') {
              await window.__beforeSupplierLookup?.(params.partno);
              if (
                !(window.__purchasingFixture?.rows ?? rows).some(
                  (row) => row.partno === params.partno,
                )
              )
                return null;
              const record = window.__supplierCatalog?.[params.partno];
              if (!record) throw new Error('The supplier catalog is unavailable.');
              return record;
            }
            if (method === 'runtime.context')
              return {
                mode:
                  window.__detachedPreview || window.__serviceContext?.practice
                    ? 'practice'
                    : 'service',
                ...(window.__detachedPreview && { detachedPreview: true }),
                desktopVersion,
                enrolled,
                instanceId: enrolled ? context.instance_id : null,
              };
            if (method === 'service.stream.close') {
              waits.get(params.streamId)?.({ bodyBase64: '', done: true });
              waits.delete(params.streamId);
              return null;
            }
            const scenario = window.__inventoryScenario;
            if (method === 'service.report.print.capabilities') {
              const state = window.__printerFeatures;
              return {
                name: params.printer_name,
                available: state !== 'removed',
                max_copies: 99,
                staple: state === 'unknown' ? null : state !== 'no-staple',
                papers: ['Letter', 'A4'],
              };
            }
            if (params.path?.startsWith('/picking/') && window.__pickFixture) {
              const result = await window.__pickFixture(params, metadata(params.path));
              return reply(result, 'error' in result ? 409 : 200);
            }
            if (params.path?.startsWith('/sales/') && window.__salesGuide)
              return reply(
                await window.__salesGuide(
                  params.path,
                  JSON.parse(params.body),
                  metadata(params.path),
                ),
              );
            if (params.path === '/lean/sop-brand' && !window.__brandFixture)
              return reply({
                ...metadata(params.path),
                available: true,
                revision: '0',
                brand: null,
              });
            const handler = (
              {
                dispatch: window.__dispatchService,
                lean: window.__leanService,
                'lead-times': window.__timingService,
                schedule: window.__planningService,
              } as Record<string, typeof window.__dispatchService>
            )[params.path?.split('/')[1]];
            if (handler) {
              const result = await handler(params.path, params.body, params.commandId);
              return reply(result.data, result.status);
            }
            if (params.path?.startsWith('/engineering/bom/') && window.__bomService) {
              const result = await window.__bomService(params.path, params.body, params.commandId);
              return reply(result.data, result.status);
            }
            if (params.path?.startsWith('/quotes/') && window.__quoteService) {
              const result = await window.__quoteService(
                params.path,
                params.body,
                params.commandId,
              );
              return reply(result.data, result.status);
            }
            if (
              window.__planningReview &&
              params.path &&
              [
                '/inventory/supply-preview',
                '/inventory/plan-review',
                '/inventory/plan-action',
                '/purchase-orders/promise-score',
              ].includes(params.path)
            ) {
              const review = await window.__planningReview(
                params.path,
                params.body,
                params.commandId,
              );
              return reply({ ...metadata(params.path), ...review });
            }
            if (params.path?.startsWith('/purchase-orders/') && window.__purchaseService) {
              const result = await window.__purchaseService(
                params.path,
                params.body,
                params.commandId,
              );
              return reply(result.data, result.status);
            }
            if (method.startsWith('service.books.print.') && window.__bookPrinting)
              return window.__bookPrinting(method, params);
            if (method.startsWith('service.books.')) {
              if (method === 'service.books.print.printers') return [{ name: 'Book test printer' }];
              if (method === 'service.books.print.history')
                return {
                  version: 1,
                  device_id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
                  selection: params,
                  groups: [],
                };
              const selection = JSON.stringify(params);
              if (
                method === 'service.books.download' &&
                (await window.__bookJob(params.job_id))?.kind === 'generate'
              ) {
                downloadedBooks.add(selection);
                return { available: true };
              }
              if (method === 'service.books.save' && downloadedBooks.has(selection))
                return { saved: !window.__reportScenario.cancelSave };
              throw new Error('Unknown Book file selection');
            }
            if (method.startsWith('service.work-orders.')) {
              if (
                method === 'service.work-orders.download' &&
                (scenario.offline || scenario.forbidden)
              )
                throw new Error('Fixture original download unavailable');
              return window.__individualFixture(
                method,
                params,
                window.__individualScenario,
                scenario,
              );
            }
            if (method.startsWith('service.drawing.')) {
              const key = JSON.stringify(params);
              if (method === 'service.drawing.copies') {
                if (scenario.offline || scenario.forbidden)
                  throw 'Shared drawing access unavailable';
                return {
                  context,
                  copies: Array.from(deviceDrawings, (value) => JSON.parse(value)),
                };
              }
              if (
                method === 'service.drawing.preview' ||
                method === 'service.drawing.preview-local'
              ) {
                const saved = deviceDrawings.has(key);
                if (!saved && (method === 'service.drawing.preview-local' || scenario.offline))
                  throw 'Reconnect to view this drawing.';
                return { data: btoa(drawing), saved };
              }
              if (method === 'service.drawing.status')
                return { available: deviceDrawings.has(key) };
              if (method === 'service.drawing.download') {
                if (scenario.offline || window.__libraryScenario.failDownload)
                  throw 'Drawing download failed; no automatic retry';
                deviceDrawings.add(key);
                return { available: true };
              }
              if (!deviceDrawings.has(key)) throw 'Download this drawing first';
              if (method === 'service.drawing.open' || method === 'service.drawing.folder')
                return { launched: true };
              throw new Error('Unknown drawing action');
            }
            if (method.startsWith('service.report.')) {
              if (
                method.startsWith('service.report.print.') &&
                method !== 'service.report.print.printers' &&
                (scenario.offline || scenario.forbidden)
              )
                throw new Error('Fixture print authorization unavailable');
              if (method === 'service.report.download' && (scenario.offline || scenario.forbidden))
                throw new Error('Fixture original download is unavailable');
              return window.__reportFixture(method, params, window.__reportScenario);
            }
            if (scenario.offline || window.__serviceContext?.offline) throw new Error('Offline');
            if (method === 'service.stream.open') return { streamId: crypto.randomUUID() };
            if (method === 'service.stream.read')
              return new Promise((resolve) => waits.set(params.streamId, resolve));
            if (method !== 'service.http') throw new Error('Legacy domain call is forbidden');
            if (
              scenario.forbidden ||
              (scenario.forbiddenDetail && params.path === '/inventory/detail')
            )
              return reply({ error: 'forbidden' }, 403);
            const body = JSON.parse(params.body || '{}');
            if (params.path === '/inventory/components') {
              const nested = body.path?.length > 0;
              return reply({
                ...metadata(params.path),
                result: {
                  business_date: scenario.planningDate,
                  total: 1,
                  rows: [
                    {
                      part_number: nested ? 'BEARING' : 'ARM',
                      description: nested ? 'Pivot bearing' : 'Arm assembly',
                      ticket_type: 'FAB',
                      qty_per: 2,
                      qty_required: 2,
                      on_hand: 1,
                      net_needed: 1,
                      has_children: !nested,
                    },
                  ],
                },
              });
            }
            if (params.path === '/sales-orders/search') {
              if (scenario.legacyOrderDates && body.urgency)
                return reply({ error: 'invalid' }, 400);
              const lines = scenario.orderLines ?? [
                {
                  sales_order: 'SO1',
                  customer: 'Demo Equipment',
                  part_number: 'UTLN-TEST',
                  description: 'Aerial',
                },
                {
                  sales_order: 'SO1',
                  customer: 'Demo Equipment',
                  part_number: 'KIT-TEST',
                  description: 'Mounting kit',
                },
                {
                  sales_order: 'SO2',
                  customer: 'Demo Equipment',
                  part_number: 'UTLN-OTHER',
                  description: 'Second aerial',
                },
              ];
              if (aerialLookup)
                lines.push(
                  {
                    sales_order: 'SO3',
                    customer: 'Fixture',
                    part_number: 'UVI00042',
                    description: 'Skyvan fleet aerial',
                  },
                  {
                    sales_order: 'SO4',
                    customer: 'Fixture',
                    part_number: 'UVI00042',
                    description: 'Skyvan fleet aerial',
                  },
                  {
                    sales_order: 'SO4',
                    customer: 'Fixture',
                    part_number: 'BOLT-406',
                    description: 'Skyvan fleet bolt',
                  },
                );
              const matches = lines.filter((line) =>
                Object.values(line).some((text) =>
                  text.toLowerCase().includes(body.query.toLowerCase()),
                ),
              );
              const items = matches
                .map((line) =>
                  body.urgency
                    ? {
                        ...line,
                        due_date: line.sales_order === 'SO1' ? '2026-10-07' : null,
                        ship_status: line.sales_order === 'SO1' ? 'OVERDUE' : 'NO DATE',
                      }
                    : line,
                )
                .filter(
                  (line) =>
                    !body.urgency ||
                    body.urgency === 'all' ||
                    ('ship_status' in line && line.ship_status === body.urgency),
                );
              return reply({ ...metadata(), result: { total: items.length, items } });
            }
            const savedBook =
              params.path === '/books/job-status' ? await window.__bookJob(body.job_id) : null;
            if (params.path === '/books/pdf-content' && window.__bookPreview) {
              const original = window.__bookPreview.originals.find(
                ({ artifact }) =>
                  artifact.artifact_id === body.artifact_id && artifact.sha256 === body.sha256,
              );
              if (
                (await window.__bookJob(body.job_id))?.kind !== 'generate' ||
                !original ||
                body.offset !== 0
              )
                return reply({ error: 'not_found' }, 404);
              return reply({
                contract: 'companion-v1',
                context: metadata(params.path).context,
                ...body,
                next_offset: null,
                byte_length: original.artifact.byte_length,
                data_base64: window.__bookPreview.content[body.artifact_id],
              });
            }
            if (params.path === '/books/generate' || savedBook?.kind === 'generate') {
              const preparationId =
                savedBook?.kind === 'generate' ? savedBook.preparationId : body.preparation_id;
              if (
                params.path === '/books/generate' &&
                ((await window.__bookJob(preparationId))?.kind !== 'prepare' ||
                  !body.accepted_warning_ids.includes(`${preparationId}:drawings`))
              )
                return reply({ error: 'review_required' }, 409);
              const id = body.job_id ?? params.commandId.replaceAll('-', '');
              if (params.path === '/books/generate')
                await window.__bookJob(id, {
                  kind: 'generate',
                  preparationId,
                  mode: body.delivery_mode,
                });
              return reply({
                ...metadata(),
                job_id: id,
                operation: 'generate',
                business_date: scenario.planningDate,
                section_page_counts: window.__bookPreview?.sectionPages,
                state: 'completed',
                reviewed: null,
                delivery: {
                  preparation_id: preparationId,
                  delivery_mode:
                    savedBook?.kind === 'generate' ? savedBook.mode : body.delivery_mode,
                  source: freshness,
                  originals: window.__bookPreview?.originals ?? [
                    {
                      artifact: {
                        version: 1,
                        artifact_id: 'e'.repeat(32),
                        sha256: 'f'.repeat(64),
                        page_count: 1,
                        page_sizes: [[612, 792]],
                        byte_length: 1000,
                      },
                      section_names: ['cover'],
                      staple: false,
                    },
                  ],
                },
              });
            }
            if (params.path === '/books/prepare' || params.path === '/books/job-status') {
              const id = body.job_id ?? params.commandId.replaceAll('-', '');
              let captured: FixtureBookJob | null = savedBook;
              if (params.path === '/books/prepare') {
                captured = await window.__bookJob(id, {
                  kind: 'prepare',
                  selection: {
                    aerials: body.aerials ?? [],
                    sales_order: body.sales_order ?? [],
                    sections: body.sections,
                    forced_work_order_part_numbers: body.forced_work_order_part_numbers ?? [],
                  },
                  leadDays: scenario.leadOverride,
                  componentType: classifications.get('FAB-001') ?? 'CNC Plasma',
                  revision: scenario.revision,
                  source: metadata().freshness,
                  missing: [...(window.__bookMissingDrawings ?? ['ASSY-FRAME'])],
                });
                if (window.__holdBookReply) await window.__holdBookReply();
                if (window.__loseBookPrepareReply) {
                  window.__loseBookPrepareReply = false;
                  throw new Error('Fixture lost the Book preparation response after acceptance.');
                }
              }
              if (captured?.kind !== 'prepare') return reply({ error: 'not_found' }, 404);
              const nested = body.components?.path?.[0] === 0;
              const order = captured.selection.sales_order[0] ?? '';
              const unit =
                captured.selection.aerials[0] ?? (order === 'SO2' ? 'UTLN-OTHER' : 'UTLN-TEST');
              return reply({
                ...metadata(),
                policy_revision: captured.revision,
                business_date: scenario.planningDate,
                job_id: id,
                operation: 'prepare',
                state: 'completed',
                delivery: null,
                reviewed: {
                  preparation_id: id,
                  root_parts: [unit],
                  warning_ids: [
                    `${id}:drawings`,
                    ...(captured.source?.is_stale || captured.source?.offline
                      ? [`${id}:source`]
                      : []),
                  ],
                  missing_drawings: captured.missing,
                  source: captured.source ?? freshness,
                  inspection:
                    body.inspection &&
                    window.__bookInspection?.(body.inspection, captured.selection),
                  components: body.components
                    ? {
                        packet_count: 1,
                        first_unit: unit,
                        unit_count: 1,
                        unit_parts: [unit],
                        sales_order: order,
                        component_count: 2,
                        shortage_count: 2,
                        work_order_count: 1,
                        comment_count: 1,
                        selection: captured.selection,
                        total: 1,
                        rows: [
                          {
                            part_number: nested ? 'FAB-001' : 'ASSY-FRAME',
                            description: nested ? 'Cut bracket' : 'Welded frame',
                            ticket_type: nested ? (captured.componentType ?? 'CNC Plasma') : 'FAB',
                            qty_per: 2,
                            qty_required: 2,
                            on_hand: 1,
                            net_needed: 1,
                            has_children: !nested,
                            lead_days: nested ? captured.leadDays : 4,
                            can_force_work_order:
                              !nested && captured.selection.sections.work_orders?.FAB !== false,
                          },
                        ],
                        ...window.__bookComponentFixture?.(
                          body.components.path ?? [],
                          body.components.offset ?? 0,
                        ),
                      }
                    : null,
                },
              });
            }
            if (params.path === '/inventory/assemblies' && body.book_selection) {
              if (!window.__bookChecks) return reply({ error: 'request_json' }, 400);
              const rows = window.__bookChecks(
                body.book_selection.scope,
                body.book_selection.numbers,
              );
              return reply({
                ...metadata(params.path),
                result: {
                  items: [],
                  total: rows.length,
                  business_date: '2026-10-08',
                  unit_checks: rows.slice(body.offset, body.offset + body.limit),
                },
              });
            }
            if (
              params.path === '/inventory/assemblies' ||
              params.path === '/inventory/work-order-components' ||
              params.path.startsWith('/work-orders/')
            ) {
              const result = await window.__individualFixture(
                method,
                params,
                {
                  ...window.__individualScenario,
                  classifications: Object.fromEntries(classifications),
                },
                scenario,
              );
              if (
                window.__individualScenario.loseResponse &&
                ['/work-orders/bom', '/work-orders/prepare', '/work-orders/generate'].includes(
                  params.path,
                )
              ) {
                window.__individualScenario.loseResponse = false;
                throw new Error('Fixture response lost after acceptance');
              }
              return result;
            }
            if (params.path.startsWith('/reports/')) {
              const result = await window.__reportFixture(method, params, window.__reportScenario);
              if (
                window.__reportScenario.loseResponse &&
                ['/reports/table', '/reports/prepare', '/reports/generate'].includes(params.path)
              ) {
                window.__reportScenario.loseResponse = false;
                throw new Error('Fixture response lost after acceptance');
              }
              return result;
            }
            if (params.path.startsWith('/library/')) {
              const library = window.__libraryScenario;
              const meta = {
                contract: 'companion-v1',
                context,
                resource_id: '22222222-2222-4222-8222-222222222222',
                generation_id: library.generation,
              };
              if (params.path === '/library/status')
                return reply({
                  ...meta,
                  configured: library.configured,
                  resource_id: library.configured ? meta.resource_id : null,
                  generation_id: library.configured ? meta.generation_id : null,
                  observed_at: library.configured ? '2026-10-29T12:00:00Z' : null,
                });
              if (params.path === '/library/query') {
                const items = Array.from({ length: 105 }, (_, index) => ({
                  item_id: `item-${index}`,
                  filename:
                    library.filenames?.[index] ??
                    (index === 104 ? 'FAB-001 Rev B.pdf' : `Drawing ${index + 1}.pdf`),
                  sha256: 'c'.repeat(64),
                  byte_length: drawing.length,
                  page_count: 2,
                })).filter((item) =>
                  item.filename
                    .slice(0, -4)
                    .toLowerCase()
                    .includes((body.query ?? '').toLowerCase()),
                );
                const offset = body.offset ?? 0;
                const end = Math.min(offset + (body.limit ?? 100), items.length);
                return reply({
                  ...meta,
                  generation_id: body.generation_id,
                  items: items.slice(offset, end),
                  total: items.length,
                  next_offset: end < items.length ? end : null,
                });
              }
              throw new Error('Drawing bytes must remain native');
            }
            if (eventPoll && params.path === '/events/poll') {
              if (scenario.refuseEventPoll) return reply({ error: 'capacity' }, 503);
              return reply({
                contract: 'companion-v1',
                context,
                cursor: scenario.revision,
                next_cursor: scenario.revision,
                generation_id: scenario.generation,
                policy_revision: scenario.revision,
                events: [],
                resync: false,
              });
            }
            const rollout = window.__pilotSettings;
            if (rollout && params.path === '/workspace/lookup') {
              return reply({
                contract: 'companion-v1',
                context,
                matches: [],
                attention: body.identifier
                  ? []
                  : [
                      { queue: 'ecn_review', count: 3 },
                      { queue: 'approval', count: 2 },
                    ],
              });
            }
            if (
              rollout &&
              (params.path === '/users/systems' || params.path === '/users/configure-systems')
            ) {
              if (scenario.role !== 'Administrator') return reply({ error: 'forbidden' }, 403);
              const meta = { contract: 'companion-v1', context };
              if (params.path === '/users/systems') return reply({ ...meta, ...rollout });
              if (rollout.stale || rollout.revision !== body.expected_revision)
                return reply({ error: 'stale_systems' }, 409);
              const revision = String(Number(rollout.revision) + 1);
              rollout.settings = rollout.settings.filter((row) => row.system !== body.system);
              rollout.settings.push({
                ...body,
                revision,
                changed_by: context.actor_sid,
                changed_at: '2026-12-20T14:15:00Z',
              });
              rollout.revision = revision;
              return reply({ ...meta, revision });
            }
            if (
              params.path === '/users/configure-catalog' &&
              window.__workstations &&
              body.catalog === 'workstations'
            ) {
              if (scenario.role !== 'Administrator') return reply({ error: 'forbidden' }, 403);
              if (window.__workstations.revision !== body.expected_revision)
                return reply({ error: 'stale_catalog' }, 409);
              const revision = String(Number(body.expected_revision) + 1);
              window.__workstations = { revision, choices: body.choices };
              return reply({ contract: 'companion-v1', context, revision });
            }
            if (
              params.path === '/users/configure-catalog' &&
              window.__documentTypes &&
              body.catalog === 'document_types'
            ) {
              if (scenario.role !== 'Administrator') return reply({ error: 'forbidden' }, 403);
              if (window.__documentTypes.revision !== body.expected_revision)
                return reply({ error: 'stale_catalog' }, 409);
              const revision = String(Number(body.expected_revision) + 1);
              window.__documentTypes = { revision, choices: body.choices };
              return reply({ contract: 'companion-v1', context, revision });
            }
            if (
              params.path === '/users/configure-catalog' &&
              window.__tagSettings &&
              body.catalog === 'tags'
            ) {
              if (scenario.role !== 'Administrator') return reply({ error: 'forbidden' }, 403);
              if (window.__tagSettings.revision !== body.expected_revision)
                return reply({ error: 'stale_catalog' }, 409);
              const revision = String(Number(body.expected_revision) + 1);
              window.__tagSettings = { revision, choices: body.choices, allow_new: body.allow_new };
              return reply({ contract: 'companion-v1', context, revision });
            }
            const personal = window.__personalReply?.(params);
            if (personal)
              return reply(
                { contract: 'companion-v1', context, ...personal.data },
                personal.status ?? 200,
              );
            if (params.path === '/users/access') {
              const full = scenario.role === 'Administrator';
              const permissions = full
                ? {
                    ...(rollout ? scenario.permissions : {}),
                    assign_part_types: true,
                    manage_part_types: true,
                    manage_users: true,
                    submit_suggestions: true,
                  }
                : scenario.permissions;
              return reply({
                contract: 'companion-v1',
                context,
                role: scenario.role,
                supports_employee_accounts: managedEmployees,
                ...(rollout &&
                  body.include_systems && {
                    systems: {
                      revision: rollout.revision,
                      enabled: rollout.settings
                        .filter(
                          (row) =>
                            row.mode === 'everyone' ||
                            (row.mode === 'pilot' &&
                              ((row.system !== 'agent-api' && full) ||
                                row.members.includes(context.actor_sid))),
                        )
                        .map((row) => row.system),
                      supervised: rollout.settings
                        .filter(
                          (row) =>
                            row.mode !== 'off' &&
                            (full || row.supervisors.includes(context.actor_sid)),
                        )
                        .map((row) => row.system),
                    },
                  }),
                ...(window.__tagSettings && {
                  company_catalog: {
                    tags: window.__tagSettings,
                    document_types: window.__documentTypes,
                    workstations: window.__workstations,
                  },
                }),
                ...(window.__personalSettings && { personal_settings: window.__personalSettings }),
                ...('approve_purchases' in permissions && { supports_purchase_limits: true }),
                ...(limitedApprover && { purchase_limit: { currency: 'USD', amount: '40.00' } }),
                ...(eventPoll && { supports_event_poll: true }),
                permissions: {
                  ...permissions,
                  submit_suggestions: legacyPermissions
                    ? undefined
                    : permissions.submit_suggestions,
                },
              });
            }
            if (params.path === '/suggestions/submit' || params.path === '/suggestions/list') {
              const meta = { contract: 'companion-v1', context };
              if (legacyPermissions) return reply({ error: 'missing' }, 404);
              if (params.path === '/suggestions/list') {
                if (scenario.role !== 'Administrator') return reply({ error: 'forbidden' }, 403);
                const remaining = suggestions.filter(
                  (row) => !body.before_id || Number(row.suggestion_id) < Number(body.before_id),
                );
                const rows = remaining.slice(0, body.limit);
                return reply({
                  ...meta,
                  suggestions: rows,
                  next_before_id:
                    rows.length < remaining.length ? rows.at(-1)!.suggestion_id : null,
                });
              }
              if (scenario.role !== 'Administrator' && !scenario.permissions.submit_suggestions)
                return reply({ error: 'forbidden' }, 403);
              const id = suggestionCommands.get(params.commandId) ?? String(suggestions.length + 1);
              if (!suggestionCommands.has(params.commandId)) {
                suggestionCommands.set(params.commandId, id);
                suggestions.unshift({
                  suggestion_id: id,
                  submitted_at: '2026-11-24T16:30:00Z',
                  submitted_by: 'SHOP\\Current',
                  message: body.message,
                });
              }
              if (scenario.loseSuggestionReply) {
                scenario.loseSuggestionReply = false;
                throw new Error('Lost suggestion acknowledgement');
              }
              return reply({ ...meta, suggestion_id: id });
            }
            if (params.path === '/users/search-accounts') {
              if (legacyPermissions) return reply({ error: 'missing' }, 404);
              if (scenario.role !== 'Administrator' && !scenario.permissions.manage_users)
                return reply({ error: 'forbidden' }, 403);
              if (scenario.directoryUnavailable) return reply({ error: 'unavailable' }, 503);
              const query = (body.query ?? '').toLowerCase();
              const candidates = [
                {
                  sid: 'S-1-5-21-1-2-3-2010',
                  account_name: 'SHOP\\pmorgan',
                  display_name: 'Pat Morgan',
                },
                {
                  sid: 'S-1-5-21-1-2-3-2011',
                  account_name: 'SHOP\\pmiles',
                  display_name: 'Pat Miles',
                },
                { sid: 'S-1-5-21-1-2-3-2012', account_name: 'SHOP\\welder', display_name: null },
              ];
              if (query === 'corp\\known.user') {
                candidates.push({
                  sid: 'S-1-5-21-9-8-7-1010',
                  account_name: 'CORP\\known.user',
                  display_name: 'Known Employee',
                });
              }
              const accounts = candidates.filter(
                (row) =>
                  !employees.has(row.sid) &&
                  [row.account_name, row.display_name ?? ''].some((label) =>
                    label.toLowerCase().includes(query),
                  ),
              );
              return reply({
                contract: 'companion-v1',
                context,
                authority: 'SHOP',
                accounts: accounts.slice(0, body.limit),
                has_more: accounts.length > body.limit,
              });
            }
            if (
              managedEmployees &&
              (params.path === '/users/create-managed' || params.path === '/users/reset-password')
            ) {
              if (!scenario.permissions.manage_users) return reply({ error: 'forbidden' }, 403);
              const sid = 'S-1-5-21-0-0-1-1';
              if (params.path === '/users/create-managed')
                employees.set(sid, {
                  sid,
                  account_name: 'Companion\\' + body.username,
                  enabled: true,
                  role: 'Operator',
                  revision: '1',
                  permissions: body.permissions,
                  display_name: body.display_name,
                  account_kind: 'managed',
                });
              return reply({
                contract: 'companion-v1',
                context,
                status: 'applied',
                sid,
                revision: params.path === '/users/create-managed' ? '1' : '2',
              });
            }
            if (params.path === '/users/list' || params.path === '/users/save') {
              if (scenario.role !== 'Administrator' && !scenario.permissions.manage_users)
                return reply({ error: 'forbidden' }, 403);
              const meta = { contract: 'companion-v1', context };
              if (params.path === '/users/list')
                return reply({
                  ...meta,
                  users: [
                    {
                      ...peer,
                      account_name: 'SHOP\\Current',
                      sid: context.actor_sid,
                      role: scenario.role,
                      permissions: scenario.permissions,
                    },
                    ...employees.values(),
                  ],
                });
              if (body.account_name === 'SHOP\\Unknown')
                return reply({ ...meta, status: 'unknown_account', revision: null }, 409);
              const sid = body.expected_sid ?? body.selected_sid ?? 'S-1-5-21-1-2-3-2010';
              const existing = employees.get(sid);
              if ((existing?.revision ?? null) !== body.expected_revision)
                return reply(
                  { ...meta, status: 'stale_user', revision: existing?.revision ?? null },
                  409,
                );
              const revision = String(Number(existing?.revision ?? '0') + 1);
              employees.set(sid, {
                sid,
                account_name: body.account_name,
                enabled: body.enabled,
                role: 'Operator',
                revision,
                permissions: body.permissions,
                purchase_limit: body.purchase_limit,
              });
              return reply({ ...meta, status: 'applied', revision });
            }
            if (params.path === '/policy') {
              if (window.__bookPolicyGate) await window.__bookPolicyGate;
              if (scenario.policyUnavailable) return reply({ error: 'unavailable' }, 503);
              const { freshness: _freshness, ...meta } = metadata(params.path);
              return reply({
                ...meta,
                values: {
                  part_types: partTypes.map((type) => ({
                    ...type,
                    ...scenario.boardPartTypes?.[type.name],
                  })),
                  overrides: [...classifications].map(([part_number, ticket_type]) => ({
                    part_number,
                    ticket_type,
                    has_print: null,
                    is_raw_material: null,
                    locate: null,
                    notes: null,
                    print_file: null,
                  })),
                  lead_overrides:
                    scenario.leadOverride === null
                      ? []
                      : [{ part_number: 'FAB-001', lead_days: scenario.leadOverride }],
                },
                workflow_settings: scenario.workflowSettings !== false,
                ...(window.__quoteDestination && { quote_destinations: [] }),
              });
            }
            if (params.path.startsWith('/policy/')) {
              if (params.path === '/policy/classifications') await window.__classificationGate;
              if (
                scenario.role !== 'Administrator' &&
                !(
                  (params.path === '/policy/classifications' &&
                    scenario.permissions.assign_part_types &&
                    body.parts.every((part: Classification) => part.ticket_type != null)) ||
                  (['/policy/part-types/create', '/policy/part-types/delete'].includes(
                    params.path,
                  ) &&
                    scenario.permissions.manage_part_types) ||
                  (params.path === '/policy/part-types/update' &&
                    scenario.permissions.manage_part_types &&
                    scenario.workflowSettings !== false &&
                    Object.keys(body.changes).length > 0 &&
                    Object.keys(body.changes).every((field) =>
                      ['show_in_mrp', 'show_in_shortages', 'shortage_destination'].includes(field),
                    ))
                )
              )
                return reply({ error: 'forbidden' }, 403);
              const retained = outcomes.get(params.commandId);
              if (retained) return retained;
              const stale = body.expected_revision !== scenario.revision;
              const reason =
                params.path === '/policy/part-types/delete' && body.name === 'CNC Plasma'
                  ? 'source_part_type_in_use'
                  : null;
              if (!stale && !reason) {
                scenario.revision = String(BigInt(scenario.revision) + 1n);
                if (params.path === '/policy/part-lead') {
                  scenario.leadOverride = body.days;
                  rows[0].lead_days = body.days > 0 ? body.days : 12;
                  rows[0].lead_source = body.days > 0 ? 'override' : 'pcmrp';
                } else if (params.path === '/policy/classifications') {
                  for (const { part_number, ticket_type } of body.parts as Classification[]) {
                    if (ticket_type === null) classifications.delete(part_number);
                    else classifications.set(part_number, ticket_type);
                    const row = rows.find((item) => item.partno === part_number);
                    if (row) row.parttype = ticket_type ?? sourceTypes.get(part_number)!;
                  }
                } else if (params.path === '/policy/type-default')
                  partTypes.find((row) => row.name === body.name)!.default_lead_time_days =
                    body.days;
                else if (params.path === '/policy/part-types/create')
                  partTypes.push({
                    ...body.value,
                    name: body.value.name.trim().toUpperCase(),
                    is_builtin: false,
                  });
                else if (params.path === '/policy/part-types/update') {
                  const row = partTypes.find((row) => row.name === body.name)!;
                  const { new_name, ...fields } = body.changes;
                  Object.assign(
                    row,
                    fields,
                    new_name ? { name: new_name.trim().toUpperCase() } : {},
                  );
                } else if (params.path === '/policy/part-types/delete')
                  partTypes.splice(
                    partTypes.findIndex((row) => row.name === body.name),
                    1,
                  );
                else throw new Error('Unexpected policy mutation');
              }
              const result = reply(
                {
                  contract: 'companion-v1',
                  context,
                  policy_revision: scenario.revision,
                  cursor: scenario.revision,
                  status: stale ? 'stale_revision' : reason ? 'invalid_change' : 'applied',
                  reason,
                },
                stale || reason ? 409 : 200,
              );
              outcomes.set(params.commandId, result);
              if (scenario.loseWrite) {
                scenario.loseWrite = false;
                throw new Error('Response lost');
              }
              return result;
            }
            if (params.path === '/inventory/query') {
              await window.__quantityGate;
              if (scenario.queryDelayMs)
                await new Promise((resolve) => setTimeout(resolve, scenario.queryDelayMs));
              const query: InventoryQuery = body;
              if (
                query.include_source_check &&
                window.__sourceCheckFixture?.check === 'unsupported'
              )
                return reply({ detail: 'unknown inventory field' }, 422);
              const partFilter = query.column_filters?.partno;
              const quantityFilter = query.column_filters?.to_make;
              const purchasing = query.include_purchase_sizing
                ? window.__purchasingFixture
                : undefined;
              if (purchasing?.nextPageRows && (query.offset ?? 0) > 0) {
                purchasing.rows = purchasing.nextPageRows;
                delete purchasing.nextPageRows;
                scenario.generation = 'b'.repeat(64);
                scenario.planningDate = '2026-10-09';
              }
              const candidates = purchasing
                ? purchasing.rows.map((row) => ({
                    ...row,
                    parttype: classifications.get(row.partno) ?? row.parttype,
                  }))
                : rows;
              const filtered = candidates.filter(
                (row) =>
                  (!query.search ||
                    query.search
                      .toLowerCase()
                      .replaceAll('*', '')
                      .split('&')
                      .every((term) =>
                        `${row.partno} ${row.descript}`.toLowerCase().includes(term.trim()),
                      )) &&
                  (quantityFilter?.type !== 'numeric' ||
                    !quantityFilter.nonZero ||
                    row.to_make > 0) &&
                  (!query.shortages_and_delivery_risks || row.to_make > 0 || !!row.delivery_risk) &&
                  (!query.type_filter || row.parttype === query.type_filter) &&
                  (partFilter?.type !== 'set' || partFilter.values.includes(row.partno)),
              );
              const ordered = query.sort_dir === 'desc' ? filtered.toReversed() : filtered;
              return reply({
                ...metadata(),
                ...(query.include_source_check &&
                  window.__sourceCheckFixture && {
                    source_check: window.__sourceCheckFixture.check,
                  }),
                ...(query.include_session_info &&
                  window.__sessionSummary && {
                    type_registry: {
                      part_types: partTypes,
                      quote_destinations: [],
                      bom_destinations: [],
                    },
                    source_check: window.__sourceCheckFixture?.check,
                  }),
                result: {
                  total: ordered.length,
                  items: ordered.slice(
                    query.offset ?? 0,
                    (query.offset ?? 0) + (query.limit ?? 200),
                  ),
                  planning: {
                    ...planning,
                    as_of_date: scenario.planningDate,
                    // Shared classifications are part of the real planner's snapshot digest.
                    ...(window.__purchasingFixture &&
                      scenario.revision !== '1' && {
                        snapshot_id: 'fixture-revision-' + scenario.revision,
                      }),
                  },
                  aggregates: {
                    onhand: -2 * ordered.length,
                    area2qty: 0,
                    onorder: 5 * ordered.length,
                    avail: 3 * ordered.length,
                    system_demand: 10 * ordered.length,
                    allocated_supply: 5 * ordered.length,
                    open_purchase_supply: 5 * ordered.length,
                    to_make: 7 * ordered.length,
                  },
                },
              });
            }
            if (params.path === '/inventory/filters')
              return reply({
                ...metadata(params.path),
                result: {
                  items: body.column === 'parttype' ? ['CNC Plasma'] : ['Boom mounting bracket'],
                  total: scenario.truncatedChoices ? 2 : 1,
                },
              });
            if (
              params.path === '/inventory/detail' &&
              window.__purchasingDetails?.[body.part_number]
            ) {
              return reply({
                ...metadata(params.path),
                result: window.__purchasingDetails[body.part_number],
              });
            }
            if (params.path === '/inventory/detail')
              return reply({
                ...metadata(params.path),
                policy_revision: scenario.changedDetail ? '2' : scenario.revision,
                result: {
                  ...planning,
                  freshness,
                  system_demand: 10,
                  on_hand: -2,
                  on_order: 5,
                  open_purchase_supply: 5,
                  allocated_purchase_supply: 5,
                  allocated_supply: 5,
                  inventory_deficit: 2,
                  effective_available: 3,
                  net_needed: scenario.detailTargets?.replenishment_quantity ?? 7,
                  stock_targets: scenario.detailTargets,
                  evidence: {
                    demands: [
                      {
                        demand_id: 'minimum-stock:FAB-001',
                        planning_demand_id: 'minimum-stock:FAB-001',
                        kind: 'minimum_stock',
                        quantity: 2,
                      },
                    ],
                    allocations: [],
                    shortages: [],
                    inventory_deficits: [],
                    supply: [
                      {
                        timing_warnings: [
                          {
                            reason_codes: [
                              'purchase_delivery_date_missing',
                              'purchase_delivery_after_need',
                            ],
                          },
                        ],
                      },
                    ],
                  },
                },
              });
            if (params.path === '/inventory/where-used')
              return reply({
                ...metadata(params.path),
                result: {
                  items: [{ part_number: 'ASSEMBLY-1', description: 'Test boom assembly' }],
                  total: 1,
                },
              });
            throw new Error(`Unexpected service path: ${params.path}`);
          },
        },
      });
    },
    {
      enrolled: !info.title.startsWith('missing enrollment'),
      legacyPermissions: info.annotations.some(({ type }) => type === 'legacy-permissions'),
      eventPoll: info.annotations.some(({ type }) => type === 'event-poll'),
      managedEmployees: info.annotations.some(({ type }) => type === 'managed-employees'),
      limitedApprover: info.annotations.some(({ type }) => type === 'limited-approver'),
      grants: {
        ...(info.annotations.some(({ type }) => type === 'purchasing-enabled') && {
          purchasing: true,
          prepare_purchases: true,
          approve_purchases: true,
          receive_purchases: true,
        }),
        ...(info.annotations.some(({ type }) => type === 'purchasing-denied') && {
          purchasing: false,
          approve_purchases: false,
          receive_purchases: false,
        }),
        ...(info.annotations.some(({ type }) => type === 'release-boms') && { release_boms: true }),
        assign_part_types: info.annotations.some(({ type }) => type === 'assign-part-types'),
        manage_part_types: info.annotations.some(({ type }) => type === 'manage-part-types'),
        manage_users: info.annotations.some(({ type }) => type === 'manage-users'),
        submit_suggestions: info.annotations.some(({ type }) => type === 'submit-suggestions'),
      },
      administrator: info.annotations.some(({ type }) => type === 'signed-in-administrator'),
      drawing: drawingFixture(/@(?:(?:record|rehearse)-guide|lesson-media)/.test(info.title)),
      desktopVersion: /@(?:(?:record|rehearse)-guide|lesson-media)/.test(info.title)
        ? process.env.COMPANION_GUIDE_VERSION
        : (info.annotations.find(({ type }) => type === 'desktop-version')?.description ?? '2.7.4'),
      timing: info.title.startsWith('preview timing'),
      inventoryRowCount: info.title.startsWith('Inventory extends a checked') ? 905 : 205,
      aerialLookup:
        info.title.startsWith('Book finds a purchased-classified aerial') ||
        info.title.startsWith('Book range-selects aerials') ||
        info.title.startsWith('Book restores its aerial lookup'),
    },
  );
});

test('preview timing retains complete and interrupted batches without writes', async ({ page }) => {
  test.skip(
    process.env.SERVICE_TIMING_TESTS !== '1',
    'Requires explicitly instrumented preview build',
  );
  await page.goto('/');
  await expect(page.getByRole('status')).toHaveText('Connected');
  const button = page.getByRole('button', { name: 'Measure Inventory responsiveness' });
  const evidence = page.getByRole('textbox', { name: 'Inventory timing evidence' });
  await page.evaluate(() => {
    window.__inventoryScenario.queryDelayMs = 80;
  });
  await button.click();
  await expect
    .poll(
      async () => {
        if (!(await evidence.count())) return false;
        return JSON.parse(await evidence.inputValue())[0].completed;
      },
      { timeout: 30000 },
    )
    .toBe(true);
  const first = JSON.parse(await evidence.inputValue())[0];
  expect(first.schema).toBe('companion-render-timing-8');
  expect(first.viewport).toEqual(
    await page.evaluate(() => ({
      width: window.innerWidth,
      height: window.innerHeight,
      devicePixelRatio: window.devicePixelRatio,
    })),
  );
  expect(first.searchDispatch).toBe('immediate-latest-queued');
  expect(first.samples).toHaveLength(32);
  expect(
    first.samples.slice(2).every((sample: { elapsedMs: number }) => sample.elapsedMs >= 80),
  ).toBe(true);
  expect(first.warmP95Ms).toBeGreaterThan(0);
  for (const sample of first.samples) {
    expect(sample.transport).not.toBeNull();
    expect(sample.transport.wallClock).toBeNull();
    expect(sample.transport.nativeHttpMs).toBeNull(); // Synthetic IPC supplies no native clock.
    expect(sample.transport.nativeCallMs).toBeNull();
    expect(sample.transport.nativeQueueMs).toBeNull();
    expect(sample.transport.ipcMs).toBeGreaterThanOrEqual(0);
    expect(sample.transport.decodeMs).toBeGreaterThanOrEqual(0);
    expect(sample.transport.parseAndValidateMs).toBeGreaterThanOrEqual(0);
    expect(sample.transport.viewReadyMs).toBeLessThanOrEqual(sample.resultCommitMs);
    expect(sample.resultCommitMs).toBeGreaterThanOrEqual(0);
    expect(sample.resultCommitMs).toBeLessThanOrEqual(sample.elapsedMs);
    expect(sample.renderScheduling.firstFrameMs).toBeGreaterThanOrEqual(sample.resultCommitMs);
    expect(sample.renderScheduling.secondFrameMs).toBe(sample.elapsedMs);
    expect(sample.renderScheduling.secondFrameMs).toBeGreaterThanOrEqual(
      sample.renderScheduling.firstFrameMs,
    );
    if (sample.renderScheduling.postCommitTaskMs !== null) {
      expect(sample.renderScheduling.postCommitTaskMs).toBeGreaterThanOrEqual(
        sample.resultCommitMs,
      );
      expect(sample.renderScheduling.postCommitTaskMs).toBeLessThanOrEqual(sample.elapsedMs);
    }
    if (sample.queryCommitMs !== null) {
      expect(sample.queryCommitMs).toBeGreaterThanOrEqual(0);
      expect(sample.queryCommitMs).toBeLessThanOrEqual(sample.resultCommitMs);
    }
  }
  await button.click();
  await page.mouse.wheel(0, 100);
  await expect.poll(async () => JSON.parse(await evidence.inputValue()).length).toBe(2);
  const batches = JSON.parse(await evidence.inputValue());
  expect(batches[0]).toEqual(first);
  expect(batches[1].completed).toBe(false);
  expect(batches[1].warmP95Ms).toBeNull();
  expect(batches[1].error).toContain('interaction');
  expect(
    await page.evaluate(() =>
      window.__inventoryRequests.some((request) => request.params.path?.startsWith('/policy/')),
    ),
  ).toBe(false);
});

test('preview timing preserves a resized partial batch without a passing percentile', async ({
  page,
}) => {
  test.skip(process.env.SERVICE_TIMING_TESTS !== '1', 'Requires instrumented preview build');
  await page.goto('/');
  await expect(page.getByRole('status')).toHaveText('Connected');
  await page.evaluate(() => {
    window.__inventoryScenario.queryDelayMs = 100;
  });
  await page.getByRole('button', { name: 'Measure Inventory responsiveness' }).click();
  await expect(page.getByRole('button', { name: 'Measuring 32 searches…' })).toBeDisabled();
  const previous = page.viewportSize()!;
  await page.setViewportSize({ width: previous.width - 80, height: previous.height - 40 });
  const evidence = page.getByRole('textbox', { name: 'Inventory timing evidence' });
  await expect(evidence).toBeVisible();
  const result = JSON.parse(await evidence.inputValue())[0];
  expect(result.completed).toBe(false);
  expect(result.warmP95Ms).toBeNull();
  expect(result.error).toContain('resized');
  expect(result.viewport.width).toBe(previous.width);
});

test('preview timing coordinates actual durable Report commands with a complete search batch', async ({
  page,
}) => {
  test.skip(
    process.env.SERVICE_TIMING_TESTS !== '1',
    'Requires explicitly instrumented preview build',
  );
  await page.goto('/');
  await expect(page.getByRole('status')).toHaveText('Connected');
  await page.evaluate(() => {
    window.__inventoryScenario.queryDelayMs = 80;
    window.__reportScenario.queuedReads = 8;
  });
  await page.getByRole('textbox', { name: 'Preview workload root part' }).fill('ROOT');
  await page.getByRole('button', { name: 'Measure with Report calculations' }).click();
  const timings = page.getByRole('textbox', { name: 'Inventory timing evidence' });
  const reports = page.getByRole('textbox', { name: 'Document workload evidence' });
  await expect(reports).toBeVisible({ timeout: 30000 });
  const work = JSON.parse(await reports.inputValue())[0];
  const timing = JSON.parse(await timings.inputValue())[0];
  expect(work.error).toBeNull();
  expect(work.startedSearches).toBe(true);
  expect(work.stoppedAdmission).toBe(true);
  expect(timing.reportWorkloadId).toBe(work.id);
  expect(timing.completed).toBe(true);
  expect(timing.samples).toHaveLength(32);
  expect(work.observations.some((row: { state: string }) => row.state === 'running')).toBe(true);
  expect(work.observations.at(-1).state).toBe('completed');
  const commands = await page.evaluate(() =>
    window.__inventoryRequests.filter((r) => r.params.path === '/reports/table'),
  );
  expect(commands.length).toBeGreaterThan(0);
  expect(commands.length).toBeLessThanOrEqual(8);
  expect(new Set(commands.map((row) => row.params.commandId)).size).toBe(commands.length);
  for (const row of commands) expect(JSON.parse(row.params.body).aerials).toEqual(['ROOT']);
  expect(
    await page.evaluate(() =>
      window.__inventoryRequests.some(
        (r) =>
          ['/reports/prepare', '/reports/generate'].includes(r.params.path) ||
          r.method.startsWith('service.report.print.submit'),
      ),
    ),
  ).toBe(false);
});

test('preview timing coordinates durable Work Order unit BOMs without preparation or printing', async ({
  page,
}) => {
  test.skip(
    process.env.SERVICE_TIMING_TESTS !== '1',
    'Requires explicitly instrumented preview build',
  );
  await page.goto('/');
  await expect(page.getByRole('status')).toHaveText('Connected');
  await page.evaluate(() => {
    window.__inventoryScenario.queryDelayMs = 80;
    window.__individualScenario.queuedReads = 8;
  });
  await page.getByRole('textbox', { name: 'Preview workload root part' }).fill('UTLN-TEST');
  await page.getByRole('button', { name: 'Measure with Work Order BOMs' }).click();
  const timings = page.getByRole('textbox', { name: 'Inventory timing evidence' });
  const documentWork = page.getByRole('textbox', { name: 'Document workload evidence' });
  await expect(documentWork).toBeVisible({ timeout: 30000 });
  const work = JSON.parse(await documentWork.inputValue())[0];
  const timing = JSON.parse(await timings.inputValue())[0];
  expect(work.schema).toBe('companion-individual-timing-work-1');
  expect(work.error).toBeNull();
  expect(work.startedSearches).toBe(true);
  expect(work.stoppedAdmission).toBe(true);
  expect(timing.individualWorkloadId).toBe(work.id);
  expect(timing.reportWorkloadId).toBeNull();
  expect(timing.completed).toBe(true);
  expect(timing.samples).toHaveLength(32);
  expect(work.observations.some((row: { state: string }) => row.state === 'running')).toBe(true);
  expect(work.observations.at(-1).state).toBe('completed');
  const commands = await page.evaluate(() =>
    window.__inventoryRequests.filter((call) => call.params.path === '/work-orders/bom'),
  );
  expect(commands.length).toBeGreaterThan(0);
  expect(commands.length).toBeLessThanOrEqual(8);
  expect(new Set(commands.map((call) => call.params.commandId)).size).toBe(commands.length);
  for (const command of commands)
    expect(JSON.parse(command.params.body).part_number).toBe('UTLN-TEST');
  expect(
    await page.evaluate(() =>
      window.__inventoryRequests.some(
        (call) =>
          ['/work-orders/prepare', '/work-orders/generate'].includes(call.params.path) ||
          call.method.startsWith('service.work-orders.print.'),
      ),
    ),
  ).toBe(false);
});

test('preview timing preserves an unknown Work Order request without retry or claimed timing', async ({
  page,
}) => {
  test.skip(
    process.env.SERVICE_TIMING_TESTS !== '1',
    'Requires explicitly instrumented preview build',
  );
  await page.goto('/');
  await expect(page.getByRole('status')).toHaveText('Connected');
  await page.evaluate(() => {
    window.__individualScenario.loseResponse = true;
  });
  await page.getByRole('textbox', { name: 'Preview workload root part' }).fill('UTLN-TEST');
  await page.getByRole('button', { name: 'Measure with Work Order BOMs' }).click();
  const evidence = page.getByRole('textbox', { name: 'Document workload evidence' });
  await expect(evidence).toBeVisible();
  expect(JSON.parse(await evidence.inputValue())[0].error).toContain('not confirmed');
  await expect(page.getByRole('textbox', { name: 'Inventory timing evidence' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Measure with Work Order BOMs' }).click();
  await expect.poll(async () => JSON.parse(await evidence.inputValue()).length).toBe(2);
  expect(JSON.parse(await evidence.inputValue())[1].error).toContain('retained work');
  expect(
    await page.evaluate(
      () =>
        window.__inventoryRequests.filter((call) => call.params.path === '/work-orders/bom').length,
    ),
  ).toBe(1);
});

test('preview timing retains an unknown Report command without automatic retry or mixed-pass evidence', async ({
  page,
}) => {
  test.skip(
    process.env.SERVICE_TIMING_TESTS !== '1',
    'Requires explicitly instrumented preview build',
  );
  await page.goto('/');
  await expect(page.getByRole('status')).toHaveText('Connected');
  await page.evaluate(() => {
    window.__reportScenario.loseResponse = true;
  });
  await page.getByRole('textbox', { name: 'Preview workload root part' }).fill('ROOT');
  await page.getByRole('button', { name: 'Measure with Report calculations' }).click();
  const reports = page.getByRole('textbox', { name: 'Document workload evidence' });
  await expect(reports).toBeVisible();
  const work = JSON.parse(await reports.inputValue())[0];
  expect(work.startedSearches).toBe(false);
  expect(work.error).toContain('not confirmed');
  await expect(page.getByRole('textbox', { name: 'Inventory timing evidence' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Measure with Report calculations' }).click();
  await expect.poll(async () => JSON.parse(await reports.inputValue()).length).toBe(2);
  const retained = JSON.parse(await reports.inputValue());
  expect(retained[1].error).toContain('retained work');
  expect(
    await page.evaluate(
      () => window.__inventoryRequests.filter((r) => r.params.path === '/reports/table').length,
    ),
  ).toBe(1);
  await openServiceWorkflow(page, 'Production Reports');
  await expect(page.getByRole('button', { name: 'Recover table request' })).toBeVisible();
});

test('search preserves the scroll container while withdrawing obsolete rows and totals', async ({
  page,
}) => {
  await page.clock.install({ time: new Date('2026-10-27T12:00:00Z') });
  await page.goto('/');
  await expect(page.getByRole('status')).toHaveText('Connected');
  const scroll = await page.locator('[role="grid"][tabindex="0"]').elementHandle();
  expect(scroll).not.toBeNull();
  await page.clock.pauseAt(new Date('2026-10-27T12:10:00Z'));
  await page.evaluate(() => {
    window.__inventoryScenario.queryDelayMs = 500;
  });
  await page.getByRole('textbox', { name: 'Search inventory' }).fill('FAB-020');
  await expect(page.getByRole('status')).toHaveText('Refreshing…');
  expect(await scroll!.evaluate((element) => element.isConnected)).toBe(true);
  await expect(page.getByRole('progressbar', { name: 'Loading inventory' })).toBeVisible();
  await expect(page.getByRole('row').filter({ hasText: 'FAB-001' })).toHaveCount(0);
  await expect(page.getByText('Totals (205 parts)', { exact: true })).not.toBeVisible();
  await page.clock.runFor(500);
  await page.clock.resume();
  await expect(page.getByRole('status')).toHaveText('Connected');
  await expect(page.getByRole('row').filter({ hasText: 'FAB-020' })).toBeVisible();
  await expect(page.getByText('Totals (1 part)', { exact: true })).toBeVisible();
  expect(await scroll!.evaluate((element) => element.isConnected)).toBe(true);
  await expect(page.getByRole('progressbar', { name: 'Loading inventory' })).toHaveCount(0);
});

test('search dispatches immediately and coalesces rapid edits behind one native read', async ({
  page,
}) => {
  await page.clock.install({ time: new Date('2026-10-27T12:00:00Z') });
  await page.goto('/');
  await expect(page.getByRole('status')).toHaveText('Connected');
  // Pause before the first automatic source check. An idle renewal is a
  // separate read and would make this count depend on a background timer.
  await page.clock.pauseAt(new Date('2026-10-27T12:00:30Z'));
  const queries = () =>
    page.evaluate(() =>
      window.__inventoryRequests
        .filter((request) => request.params.path === '/inventory/query')
        .map((request) => JSON.parse(request.params.body).search ?? ''),
    );
  const initial = (await queries()).length;
  await page.evaluate(() => {
    window.__inventoryScenario.queryDelayMs = 500;
  });
  const search = page.getByRole('textbox', { name: 'Search inventory' });
  await search.fill('FAB-001');
  // The clock stays paused: dispatch must not require a debounce timeout.
  await expect.poll(async () => (await queries()).length, { timeout: 1500 }).toBe(initial + 1);
  for (let index = 2; index <= 20; index++)
    await search.fill(`FAB-${String(index).padStart(3, '0')}`);
  expect((await queries()).slice(initial)).toEqual(['FAB-001']);
  await page.clock.runFor(500);
  await expect.poll(async () => (await queries()).slice(initial)).toEqual(['FAB-001', 'FAB-020']);
  await page.clock.runFor(500);
  await page.clock.resume();
  await expect(page.getByRole('status')).toHaveText('Connected');
  await expect(page.getByText('Showing 1 of 1 parts', { exact: true })).toBeVisible();
  await expect(page.getByRole('row').filter({ hasText: 'FAB-020' })).toBeVisible();
  expect((await queries()).slice(initial)).toEqual(['FAB-001', 'FAB-020']);
});

test('routine stream renewal shares an active search without a duplicate native read', async ({
  page,
}) => {
  await page.clock.install({ time: new Date('2026-10-27T12:00:00Z') });
  await page.goto('/');
  await expect(page.getByRole('status')).toHaveText('Connected');
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.__inventoryRequests.some((r) => r.method === 'service.stream.read'),
      ),
    )
    .toBe(true);
  await page.clock.pauseAt(new Date('2026-10-27T12:10:00Z'));
  const queries = () =>
    page.evaluate(
      () => window.__inventoryRequests.filter((r) => r.params.path === '/inventory/query').length,
    );
  const initial = await queries();
  await page.evaluate(() => {
    window.__inventoryEndStream();
    window.__inventoryScenario.queryDelayMs = 2000;
  });
  await page.getByRole('textbox', { name: 'Search inventory' }).fill('FAB-001');
  await expect.poll(queries).toBe(initial + 1);
  await page.clock.runFor(1000);
  expect(await queries()).toBe(initial + 1);
  await page.clock.runFor(1000);
  await expect(page.getByRole('status')).toHaveText('Connected');
  await expect(page.getByText('Showing 1 of 1 parts', { exact: true })).toBeVisible();
  await expect(page.getByRole('row').filter({ hasText: 'FAB-001' })).toBeVisible();
  expect(await queries()).toBe(initial + 1);
  await expect
    .poll(() =>
      page.evaluate(
        () => window.__inventoryRequests.filter((r) => r.method === 'service.stream.open').length,
      ),
    )
    .toBe(2);
});

test('unchanged Part Type choices survive searches but refresh with shared policy', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.getByRole('status')).toHaveText('Connected');
  const types = page.getByRole('combobox', { name: 'Type:', exact: true });
  await expect(types).toContainText('CNC Plasma');
  const choiceRequests = () =>
    page.evaluate(
      () =>
        window.__inventoryRequests.filter(
          (request) =>
            request.params.path === '/inventory/filters' &&
            JSON.parse(request.params.body).column === 'parttype',
        ).length,
    );
  expect(await choiceRequests()).toBe(1);
  await page.evaluate(() => {
    window.__inventoryScenario.queryDelayMs = 40;
  });
  for (const term of ['FAB-001', 'FAB-002', 'FAB-003']) {
    await page.getByRole('textbox', { name: 'Search inventory' }).fill(term);
    await expect(page.getByText('Showing 1 of 1 parts', { exact: true })).toBeVisible();
    await expect(page.getByRole('row').filter({ hasText: term })).toBeVisible();
    await expect(page.getByRole('status')).toHaveText('Connected');
    await expect(types).toContainText('CNC Plasma');
  }
  expect(await choiceRequests()).toBe(1);
  await page.evaluate(() => {
    window.__inventoryScenario.revision = '2';
    window.__inventoryNotice();
  });
  await expect.poll(choiceRequests).toBe(2);
  await expect(types).toContainText('CNC Plasma');
  await page.evaluate(() => {
    window.__inventoryScenario.generation = 'b'.repeat(64);
  });
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await expect.poll(choiceRequests).toBe(3);
  await expect(types).toContainText('CNC Plasma');
  await page.evaluate(() => {
    window.__inventoryScenario.planningDate = '2026-10-09';
  });
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await expect.poll(choiceRequests).toBe(4);
  await expect(types).toContainText('CNC Plasma');
  await page.evaluate(() => {
    window.__inventoryScenario.offline = true;
  });
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await expect(page.getByRole('status')).toHaveText('Offline · last received results');
  await page.evaluate(() => {
    window.__inventoryScenario.offline = false;
  });
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await expect.poll(choiceRequests).toBe(5);
  await expect(types).toContainText('CNC Plasma');
});

test('Inventory shows the shortage to minimum alongside the upper shelf limit @unattended', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.getByRole('status')).toHaveText('Connected');
  await page.evaluate(() => {
    window.__inventoryScenario.detailTargets = {
      minimum: 5,
      maximum: 12,
      shortage_to_minimum: 2,
      replenishment_quantity: 2,
    };
  });
  await page
    .getByRole('row')
    .filter({ hasText: 'FAB-001' })
    .getByRole('button', { name: 'Find FAB-001 in Inventory', exact: true })
    .click();
  const detail = page.getByLabel('Part details', { exact: true });
  for (const label of [
    'Shelf minimum: 5',
    'Shelf maximum: 12',
    'Shortage to minimum: 2',
    'To Make: 2',
  ]) {
    await expect(detail.getByLabel(label, { exact: true })).toBeVisible();
  }
});

test('shows canonical quantities, purchase timing and where-used without legacy calls @unattended', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.goto('/');
  await expect(page.getByRole('status')).toHaveText('Connected');
  await expect(page.getByText('Totals (205 parts)')).toBeVisible();
  const row = page.getByRole('row').filter({ hasText: 'FAB-001' });
  await expect(row.getByRole('gridcell', { name: '7', exact: true })).toBeVisible();
  await expect(row).toContainText('2.5');
  const typeCell = row.getByRole('gridcell', { name: 'CNC Plasma', exact: true });
  const badge = typeCell.locator('[data-part-type="CNC PLASMA"]');
  await expect(badge).toBeVisible();
  await expect(badge).toHaveCSS('--part-type-color', '#123456');
  await row.getByRole('button', { name: 'Find FAB-001 in Inventory', exact: true }).click();
  const detail = page.getByLabel('Part details', { exact: true });
  await expect(detail.locator('[data-part-type="CNC PLASMA"]')).toBeVisible();
  await expect(detail.getByLabel('Open purchases: 5', { exact: true })).toBeVisible();
  await expect(detail.getByText('Demand includes a minimum stock target of 2.')).toBeVisible();
  await expect(detail.getByText('Some incoming purchases have no delivery date.')).toBeVisible();
  await expect(
    detail.getByText('Some incoming purchases are due after the order needs them.'),
  ).toBeVisible();
  await detail.getByRole('button', { name: 'Where this part is used' }).click();
  await expect(detail.getByText('ASSEMBLY-1')).toBeVisible();
  await page.screenshot({
    path: '../../tmp/source-reader-build/inventory-service-desktop.png',
    fullPage: true,
  });
  expect(
    await page.evaluate(() =>
      window.__inventoryRequests.every(
        (r) => r.method === 'runtime.context' || r.method.startsWith('service.'),
      ),
    ),
  ).toBe(true);
  expect(
    await page.evaluate(() =>
      window.__inventoryRequests
        .filter((r) => r.method === 'service.http')
        .every(
          (r) =>
            r.params.path.startsWith('/inventory/') ||
            r.params.path === '/users/access' ||
            (r.params.path === '/policy' && r.params.method === 'GET'),
        ),
    ),
  ).toBe(true);
});

test('rejects a classification palette returned for a different sign-in @unattended', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.getByRole('status')).toHaveText('Connected');
  await page.evaluate(() => {
    window.__inventoryScenario.changedIdentityPath = '/policy';
    window.__inventoryScenario.revision = '2';
  });
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await expect(page.getByRole('status')).toHaveText('Access unavailable');
  await expect(page.getByRole('row').filter({ hasText: 'FAB-001' })).toHaveCount(0);
});

test('pages without losing loaded rows on refresh and resets for new search', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByText('Boom mounting bracket', { exact: true })).toBeVisible();
  const grid = page.locator('.scroll-shadow[role="grid"]');
  await grid.evaluate((node) => (node.scrollTop = node.scrollHeight));
  await expect(page.getByRole('row').filter({ hasText: 'FAB-205' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Load more parts' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await expect(page.getByRole('status')).toHaveText('Connected');
  await expect(page.getByRole('button', { name: 'Load more parts' })).toHaveCount(0);
  expect(
    await page.evaluate(() =>
      window.__inventoryRequests.some(
        (r) => r.params.path === '/inventory/query' && JSON.parse(r.params.body).offset === 200,
      ),
    ),
  ).toBe(true);
  await page.getByLabel('Search inventory').fill('FAB-205');
  await expect(page.getByText('Totals (1 part)')).toBeVisible();
  await expect(page.getByRole('row').filter({ hasText: 'FAB-205' })).toBeVisible();
  await expect(page.getByRole('row').filter({ hasText: 'FAB-001' })).toHaveCount(0);
});

test('retains clearly labelled offline results and withdraws them when access is denied @unattended', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.getByRole('status')).toHaveText('Connected');
  await page.evaluate(() => {
    window.__inventoryScenario.offline = true;
  });
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await expect(page.getByRole('status')).toHaveText('Offline · last received results');
  await expect(page.getByRole('row').filter({ hasText: 'FAB-001' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Load more parts' })).toHaveCount(0);
  const warning = page.getByRole('complementary', { name: 'Shared data warning' });
  for (const workflow of [
    'Drawings',
    'Production Reports',
    'Book Builder',
    'Work Orders',
    'Inventory',
  ] as const) {
    await openServiceWorkflow(page, workflow);
    if (workflow === 'Book Builder') {
      const bookStatus = page.getByRole('status').filter({
        hasText: 'Service disconnected. Reconnect to load a Book.',
      });
      await expect(bookStatus).toBeVisible();
    } else {
      await expect(warning).toContainText('local copy of its last results');
    }
  }
  await page.evaluate(() =>
    Object.assign(window.__inventoryScenario, { offline: false, forbidden: true }),
  );
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await expect(page.getByRole('status')).toHaveText('Access unavailable');
  await expect(warning).toContainText('Access was refused.');
  await expect(warning).toContainText('Ask a Companion administrator');
  await expect(warning).toContainText('OP-ACCESS');
  await expect(page.getByRole('row').filter({ hasText: 'FAB-001' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Refresh', exact: true })).toBeDisabled();
});

test('distinguishes an offline PCMRP snapshot from a local result and clears the warning on recovery @unattended', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.getByRole('status')).toHaveText('Connected');
  const warning = page.getByRole('complementary', { name: 'Shared data warning' });
  await expect(warning).toHaveCount(0);
  await page.evaluate(() => {
    window.__inventoryScenario.sourceOffline = true;
  });
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await expect(warning).toContainText('PCMRP source offline');
  await expect(page.getByRole('status')).toHaveText('Connected');
  await page.evaluate(() => {
    window.__inventoryScenario.offline = true;
  });
  await page.getByLabel('Search inventory').fill('FAB-001');
  await expect(warning).toContainText('no Inventory results for the current selection');
  await page.evaluate(() => {
    Object.assign(window.__inventoryScenario, { offline: false, sourceOffline: false });
  });
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await expect(warning).toHaveCount(0);
  await expect(page.getByRole('row').filter({ hasText: 'FAB-001' })).toBeVisible();
});

test('Books explains unavailable shared types and reloads before a new review @unattended', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.getByRole('status')).toHaveText('Connected');
  await page.evaluate(() => {
    window.__inventoryScenario.policyUnavailable = true;
    window.__inventoryScenario.revision = '2';
  });
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await openServiceWorkflow(page, 'Book Builder');
  const warning = page.getByRole('complementary', { name: 'Book part types unavailable' });
  await expect(warning).toContainText('Current shared part types are unavailable');
  await page.evaluate(() => {
    window.__inventoryScenario.policyUnavailable = false;
  });
  await page.getByRole('button', { name: 'Reload Book part types' }).click();
  await expect(page.getByRole('group', { name: 'Work order types', exact: true })).toBeVisible();
  await expect(warning).toHaveCount(0);
  const types = page.getByRole('group', { name: 'Work order types', exact: true });
  await types.getByRole('checkbox', { name: 'CNC Plasma' }).uncheck();
  await page.getByLabel('Order or part numbers').fill('SO1');
  await page.evaluate(() => {
    window.__inventoryScenario.revision = '3';
  });
  await page.getByLabel('Order or part numbers').press('Enter');
  await expect(page.getByRole('region', { name: 'Reviewed units' })).toContainText(
    'Policy revision 3',
  );
  await expect(types.getByRole('checkbox', { name: 'CNC Plasma' })).not.toBeChecked();
  expect((await bookPrepareCalls(page))[0].body.sections.work_orders['CNC Plasma']).toBe(false);
});

test(
  'Inventory renders signed colors and source status before requesting full settings @unattended',
  {
    annotation: { type: 'signed-in-administrator' },
  },
  async ({ page }) => {
    await page.addInitScript(() => {
      window.__sessionSummary = true;
      window.__sourceCheckFixture = {
        captured: '2026-11-13T10:00:00Z',
        stale: true,
        check: {
          outcome: 'unchanged',
          checked_at: '2026-11-16T10:00:00Z',
          last_success_at: '2026-11-16T10:00:00Z',
          overdue: false,
        },
      };
    });
    await page.goto('/');
    const badge = page.getByRole('button', { name: 'Change type for FAB-001', exact: true });
    await expect(badge.locator('[data-part-type]')).toHaveCSS('--part-type-color', '#123456');
    await expect(page.getByLabel('Current PCMRP source check')).toContainText(
      'PCMRP checked, data unchanged',
    );
    const calls = () =>
      page.evaluate(() => window.__inventoryRequests.map((item) => item.params.path));
    expect(
      (await calls()).filter((path) => ['/policy', '/inventory/query'].includes(path)),
    ).toEqual(['/inventory/query']);
    await badge.click();
    await expect(page.getByLabel('Part classification', { exact: true })).toBeEnabled();
    expect((await calls()).filter((path) => path === '/policy')).toHaveLength(1);
  },
);

test(
  'saved Book keeps its original while new Book options follow shared Settings @unattended',
  {
    annotation: { type: 'signed-in-administrator' },
  },
  async ({ page }) => {
    await page.goto('/');
    await expect(
      page
        .getByRole('button', { name: 'Change type for FAB-001', exact: true })
        .locator('[data-part-type]'),
    ).toHaveCSS('--part-type-color', '#123456');
    await page.evaluate(() => {
      window.__reportScenario.cancelSave = false;
    });
    const policyReads = () =>
      page.evaluate(
        () => window.__inventoryRequests.filter((row) => row.params.path === '/policy').length,
      );
    const bookWrites = () =>
      page.evaluate(() =>
        window.__inventoryRequests.filter((row) =>
          ['/books/prepare', '/books/generate'].includes(row.params.path),
        ),
      );
    const registryReadsBeforeBook = await policyReads();
    expect(registryReadsBeforeBook).toBe(1);
    await openServiceWorkflow(page, 'Book Builder');
    await page.getByRole('button', { name: 'Book options', exact: true }).click();
    const types = page.getByRole('group', { name: 'Work order types', exact: true });
    await types.getByRole('checkbox', { name: 'CNC Plasma' }).uncheck();
    await page.getByRole('checkbox', { name: 'Select Sales Order SO1' }).check();
    await page.getByLabel('I accept these warnings').check();
    await page.getByRole('button', { name: 'Build PDF', exact: true }).click();
    const pdf = page.getByRole('region', { name: 'Generated Book PDF' });
    await pdf.getByRole('button', { name: 'Save PDF' }).click();
    await expect(page.getByText('Saved the Book PDF.')).toBeVisible();
    const writes = await bookWrites();
    expect(writes).toHaveLength(2);
    expect(await policyReads()).toBe(registryReadsBeforeBook);
    const [savedReview, savedPdf] = writes.map((row) => row.params.commandId.replaceAll('-', ''));
    const saved = await page.evaluate((id) => window.__bookJob(id), savedReview);

    await openServiceWorkflow(page, 'Settings');
    await page.getByRole('button', { name: 'Add part type', exact: true }).click();
    await page.getByLabel('Part Type name', { exact: true }).fill('New Cutting');
    await page.getByLabel('Creates work orders', { exact: true }).check();
    await page.getByRole('button', { name: 'Create Part Type', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Edit NEW CUTTING', exact: true })).toBeVisible();
    await openServiceWorkflow(page, 'Book Builder');
    await expect(types.getByRole('checkbox', { name: 'NEW CUTTING' })).toBeChecked();
    const readsAfterSettings = await policyReads();
    await page.getByRole('button', { name: 'Book history' }).click();
    const history = page.getByRole('region', { name: 'Book history' });
    const reopen = async (id: string) => {
      await history.getByLabel('Reopen a Book job').fill(id);
      await history.getByRole('button', { name: 'Open job' }).click();
    };
    await reopen(savedReview);
    await expect(page.getByRole('region', { name: 'Reviewed units' })).toContainText(
      'Policy revision 1',
    );
    await expect(page.getByText(/uses the part types saved when it was reviewed/)).toBeVisible();
    await expect(types.getByRole('checkbox', { name: 'CNC Plasma' })).not.toBeChecked();
    await expect(types.getByRole('checkbox', { name: 'NEW CUTTING' })).toBeChecked();
    await expect(page.getByLabel('Book part types unavailable')).toHaveCount(0);
    await reopen(savedPdf);
    await pdf.getByRole('button', { name: 'Save PDF' }).click();
    await expect(page.getByText('Saved the Book PDF.')).toBeVisible();
    const opened = await page.evaluate(() =>
      window.__inventoryRequests
        .filter((row) => row.method === 'service.books.save')
        .map((row) => row.params),
    );
    expect(opened).toHaveLength(2);
    expect(opened[1]).toEqual(opened[0]);
    expect(await bookWrites()).toEqual(writes);
    expect(await policyReads()).toBe(readsAfterSettings);
    await page.getByRole('button', { name: 'Clear selection', exact: true }).click();
    await page.getByRole('checkbox', { name: 'Select Sales Order SO2' }).check();
    await expect(page.getByRole('region', { name: 'Reviewed units' })).toContainText(
      'Policy revision 2',
    );
    const fresh = (await bookPrepareCalls(page)).at(-1)!;
    expect(fresh.body.sections.work_orders).toEqual({
      FAB: true,
      'CNC Plasma': false,
      'NEW CUTTING': true,
    });
    expect(await page.evaluate((id) => window.__bookJob(id), savedReview)).toEqual(saved);
  },
);

test('relaunch opens a historical Book during a shared Settings refresh without a false warning @unattended', async ({
  page,
}) => {
  await page.goto('/');
  await openServiceWorkflow(page, 'Book Builder');
  await page.getByRole('checkbox', { name: 'Select Sales Order SO1' }).check();
  await expect(page.getByRole('region', { name: 'Reviewed units' })).toContainText(
    'Policy revision 1',
  );
  await page.reload();
  await expect(page.getByRole('status')).toHaveText('Connected');
  await expect(
    page
      .getByRole('gridcell', { name: 'CNC Plasma', exact: true })
      .first()
      .locator('[data-part-type]'),
  ).toHaveCSS('--part-type-color', '#123456');
  const policyReads = () =>
    page.evaluate(
      () => window.__inventoryRequests.filter((row) => row.params.path === '/policy').length,
    );
  const reads = await policyReads();
  await page.evaluate(() => {
    window.__inventoryScenario.revision = '2';
    window.__bookPolicyGate = new Promise<void>((resolve) => {
      window.__releaseBookPolicy = resolve;
    });
  });
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await expect.poll(policyReads).toBe(reads + 1);
  await openServiceWorkflow(page, 'Book Builder');
  await expect(page.getByRole('region', { name: 'Reviewed units' })).toContainText(
    'Policy revision 1',
  );
  await expect(page.getByLabel('Book part types unavailable')).toHaveCount(0);
  await page.evaluate(() => window.__releaseBookPolicy?.());
  await expect(page.getByText(/uses the part types saved when it was reviewed/)).toBeVisible();
  await expect(page.getByLabel('Book part types unavailable')).toHaveCount(0);
  expect(await bookPrepareCalls(page)).toHaveLength(0);
  expect(await policyReads()).toBe(reads + 1);
});

test('shared source checks distinguish an unchanged weekend, a failed check and a new publication while preserving Book review @unattended', async ({
  page,
}) => {
  const capture = '2026-11-13T10:00:00Z';
  const checked = '2026-11-16T10:00:00Z';
  await page.clock.install({ time: new Date(checked) });
  await page.addInitScript(
    ({ capture, checked }) => {
      window.__sourceCheckFixture = {
        captured: capture,
        stale: true,
        check: {
          outcome: 'unchanged',
          checked_at: checked,
          last_success_at: checked,
          overdue: false,
        },
      };
    },
    { capture, checked },
  );
  await page.goto('/');
  const status = page.getByLabel('Current PCMRP source check');
  const display = async (iso: string) =>
    page.evaluate((date) => new Date(date).toLocaleString(), iso);
  await expect(status).toContainText('PCMRP checked, data unchanged');
  await expect(status).toContainText(await display(capture));
  await expect(status).toContainText(await display(checked));
  await expect(
    page.getByText('This published snapshot has an old or unknown capture time.', { exact: false }),
  ).toHaveCount(0);
  await page.getByLabel('Search inventory').fill('FAB-001');
  await expect(page.getByText('Showing 1 of 1 parts', { exact: true })).toBeVisible();
  const checks = () =>
    page.evaluate(
      () =>
        window.__inventoryRequests.filter(
          (r) =>
            r.params.path === '/inventory/query' && JSON.parse(r.params.body).include_source_check,
        ).length,
    );
  expect(await checks()).toBe(1);
  await openServiceWorkflow(page, 'Book Builder');
  await page.getByRole('checkbox', { name: 'Select Sales Order SO1' }).check();
  const review = page.getByRole('region', { name: 'Reviewed units' });
  await expect(review).toContainText('old or unknown capture time when this Book was reviewed');
  await expect(review).toContainText(await display(capture));
  await review.getByLabel('I accept these warnings').check();
  await page.evaluate((rows) => {
    window.__purchasingFixture = { rows };
  }, planningRows(2));
  await openServiceWorkflow(page, 'MRP');
  await expect(page.getByRole('heading', { name: '2 shortages' })).toBeVisible();
  await expect(status).toContainText('PCMRP checked, data unchanged');
  const failed = '2026-11-16T11:15:00Z';
  await page.evaluate(
    ({ failed, checked }) => {
      window.__sourceCheckFixture!.check = {
        outcome: 'failed',
        checked_at: failed,
        last_success_at: checked,
        overdue: true,
      };
    },
    { failed, checked },
  );
  await page.clock.fastForward(5 * 60_000 + 1);
  await expect(status).toContainText('PCMRP source check failed');
  await expect(status).toContainText(await display(failed));
  await expect(status).toContainText(`Last successful check at ${await display(checked)}`);
  await expect(status).toContainText('Source check overdue');
  const printed = (await renderedPages(await page.pdf({ preferCSSPageSize: true }))).join(' ');
  expect(printed).toContain('PCMRP source check failed');
  expect(printed).toContain('Source check overdue');
  await openServiceWorkflow(page, 'Inventory');
  await expect(page.getByLabel('Search inventory')).toHaveValue('FAB-001');
  const published = '2026-11-16T11:45:00Z';
  await page.evaluate((when) => {
    window.__inventoryScenario.generation = 'b'.repeat(64);
    window.__sourceCheckFixture = {
      captured: when,
      stale: false,
      check: { outcome: 'published', checked_at: when, last_success_at: when, overdue: false },
    };
  }, published);
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await expect(status).toContainText('New PCMRP data published');
  await openServiceWorkflow(page, 'Book Builder');
  await expect(review).toContainText(await display(capture));
  await expect(review.getByLabel('I accept these warnings')).toBeChecked();
  expect(await bookPrepareCalls(page)).toHaveLength(1);
});

test('an older service keeps Inventory and captured source dates available without check receipts @unattended', async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.__sourceCheckFixture = {
      captured: '2026-11-13T10:00:00Z',
      stale: true,
      check: 'unsupported',
    };
  });
  await page.goto('/');
  await expect(page.getByRole('status')).toHaveText('Connected');
  await expect(
    page.getByText(/This published snapshot has an old or unknown capture time/),
  ).toBeVisible();
  await expect(page.getByLabel('Current PCMRP source check')).toHaveCount(0);
  await page.getByLabel('Search inventory').fill('FAB-001');
  await expect(page.getByText('Showing 1 of 1 parts', { exact: true })).toBeVisible();
  await expect(page.getByLabel('Shared data warning')).toHaveCount(0);
});

test('does not combine changed planning details with the displayed selection', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => {
    window.__inventoryScenario.changedDetail = true;
  });
  await page
    .getByRole('row')
    .filter({ hasText: 'FAB-001' })
    .getByRole('button', { name: 'Find FAB-001 in Inventory', exact: true })
    .click();
  await expect(page.getByRole('alert')).toContainText('Inventory changed while opening this part');
  await expect(
    page.getByLabel('Part details', { exact: true }).getByLabel('To Make: 7', { exact: true }),
  ).toHaveCount(0);
});

test('an ancillary authorization denial withdraws the list too', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('status')).toHaveText('Connected');
  await page.evaluate(() => {
    window.__inventoryScenario.forbiddenDetail = true;
  });
  await page
    .getByRole('row')
    .filter({ hasText: 'FAB-001' })
    .getByRole('button', { name: 'Find FAB-001 in Inventory', exact: true })
    .click();
  await expect(page.getByRole('status')).toHaveText('Access unavailable');
  await expect(page.getByRole('row').filter({ hasText: 'FAB-001' })).toHaveCount(0);
});

test('refreshes changed selections from events and fits a small desktop', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 600 });
  await page.goto('/');
  await expect(page.getByText('Boom mounting bracket', { exact: true })).toBeVisible();
  const grid = page.locator('.scroll-shadow[role="grid"]');
  await grid.evaluate((node) => (node.scrollTop = node.scrollHeight));
  await expect(page.getByRole('row').filter({ hasText: 'FAB-205' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Load more parts' })).toHaveCount(0);
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.__inventoryRequests.some((r) => r.method === 'service.stream.read'),
      ),
    )
    .toBe(true);
  await page.evaluate(() => {
    window.__inventoryScenario.revision = '2';
    window.__inventoryNotice();
  });
  await grid.evaluate((node) => (node.scrollTop = 0));
  await page
    .getByRole('row')
    .filter({ hasText: 'FAB-001' })
    .getByRole('button', { name: 'Find FAB-001 in Inventory', exact: true })
    .click();
  await expect(page.getByText('Check incoming delivery dates')).toBeVisible();
  await page.screenshot({
    path: '../../tmp/source-reader-build/inventory-service-small.png',
    fullPage: true,
  });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
});

test('missing enrollment stops before domain calls @unattended', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Service setup is incomplete' })).toBeVisible();
  await expect(page.getByText('v2.7.4', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => window.__inventoryRequests.map((r) => r.method))).toEqual([
    'runtime.context',
  ]);
});

inventoryRangeCases(openAdministratorInventory);

test('Part Types keeps keyboard focus in the editor and returns to the same row on Cancel @unattended', async ({
  page,
}) => {
  await page.setViewportSize({ width: 733, height: 532 });
  await openAdministratorInventory(page);
  await page.getByRole('button', { name: 'Part Types', exact: true }).press('Enter');
  const editor = page.getByRole('region', { name: 'Part Types editor', exact: true });
  const edit = editor.getByRole('button', { name: 'Edit CNC Plasma', exact: true });
  await expect(edit).toBeEnabled();
  await edit.press('Enter');
  const description = editor.getByLabel('Part Type description', { exact: true });
  await expect(description).toBeEditable();
  await expect(editor.getByLabel('Part Type name', { exact: true })).toBeFocused();

  await description.fill('Do not save this change');
  await editor.getByRole('button', { name: 'Cancel', exact: true }).press('Enter');
  await expect(edit).toBeFocused();
  await expect(edit).toBeInViewport({ ratio: 1 });
  await page.keyboard.press('Enter');
  await expect(description).toBeEditable();
  await expect(description).not.toHaveValue('Do not save this change');
});

test('Part Types restores Add and protected Edit actions on a narrow screen @unattended', async ({
  page,
}) => {
  await page.setViewportSize({ width: 733, height: 532 });
  await openPartTypeSettings(page);
  const editor = page.getByRole('region', { name: 'Part Types editor', exact: true });
  const button = (name: string) => editor.getByRole('button', { name, exact: true });
  const name = editor.getByLabel('Part Type name', { exact: true });
  const add = button('Add part type');
  await add.press('Enter');
  await expect(name).toBeFocused();
  await name.fill('TEMPORARY');
  await button('All part types').press('Enter');
  await expect(add).toBeFocused();
  await expect(add).toBeInViewport({ ratio: 1 });

  const protectedType = button('Edit FAB');
  await protectedType.press('Enter');
  await expect(name).toBeDisabled();
  const description = editor.getByLabel('Part Type description', { exact: true });
  await expect(description).toBeFocused();
  await expect(description).toBeInViewport();
  await button('All part types').press('Enter');
  await expect(protectedType).toBeFocused();
  await expect(protectedType).toBeInViewport({ ratio: 1 });
  expect(
    await page.evaluate(() =>
      window.__inventoryRequests.some((r) => r.params.path?.startsWith('/policy/part-types/')),
    ),
  ).toBe(false);
});

test('Part Types returns to Add when another employee renames the edited row @unattended', async ({
  page,
}) => {
  await page.setViewportSize({ width: 733, height: 532 });
  await openPartTypeSettings(page);
  const editor = page.getByRole('region', { name: 'Part Types editor', exact: true });
  const button = (name: string) => editor.getByRole('button', { name, exact: true });
  await button('Edit CNC Plasma').press('Enter');
  await expect(editor.getByLabel('Part Type name', { exact: true })).toBeFocused();
  await page.evaluate(() => {
    window.__inventoryScenario.boardPartTypes = { 'CNC Plasma': { name: 'Plasma table' } };
    window.__inventoryScenario.revision = '2';
    window.__inventoryNotice();
  });
  await expect(editor.getByText('This part type was removed from shared settings.')).toBeVisible();
  await button('Cancel').press('Enter');
  await expect(button('Edit CNC Plasma')).toHaveCount(0);
  await expect(button('Edit Plasma table')).toBeVisible();
  await expect(button('Add part type')).toBeFocused();
  await expect(button('Add part type')).toBeInViewport({ ratio: 1 });
});
selectableRowCases(openAdministratorInventory);

async function openAdministratorInventory(page: Page) {
  await page.goto('/');
  await expect(page.getByRole('status')).toHaveText('Connected');
  await page.evaluate(() => {
    window.__inventoryScenario.role = 'Administrator';
  });
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
}

async function openPolicy(page: Page) {
  await openAdministratorInventory(page);
  await page
    .getByRole('row')
    .filter({ hasText: 'FAB-001' })
    .getByRole('button', { name: 'Find FAB-001 in Inventory', exact: true })
    .click();
  await page.getByRole('button', { name: 'Edit shared policy' }).click();
  await expect(page.getByText('Current shared revision: 1')).toBeVisible();
}

async function openPartTypeSettings(page: Page) {
  await openAdministratorInventory(page);
  await openServiceWorkflow(page, 'Settings');
  await expect(page.getByRole('button', { name: 'Add part type', exact: true })).toBeEnabled();
}

async function pauseRecalculation(page: Page) {
  // The role switch also refreshes the grid. Block only the reads following
  // a part change, once the operator can actually edit the refreshed rows.
  await expect(
    page.getByRole('button', { name: 'Change type for FAB-001', exact: true }),
  ).toBeEnabled();
  await page.evaluate(() => {
    window.__quantityGate = new Promise<void>((done) => {
      window.__finishQuantities = done;
    });
  });
}

test('Inventory confirms two edits in succession while quantities are still refreshing @unattended', async ({
  page,
}) => {
  await openAdministratorInventory(page);
  const settingsReads = () =>
    page.evaluate(
      () => window.__inventoryRequests.filter((r) => r.params.path === '/policy').length,
    );
  let beforeSaves = 0;
  const badge = (number: string) =>
    page.getByRole('button', { name: 'Change type for ' + number, exact: true });
  const edit = async (number: string) => {
    await badge(number).click();
    await page.getByLabel('Part classification', { exact: true }).selectOption('FAB');
    // Initial Operator and refreshed Administrator reads are separate by design.
    if (number === 'FAB-001') {
      beforeSaves = await settingsReads();
      await page.evaluate(() => {
        window.__inventoryScenario.policyUnavailable = true;
      });
    }
    await page.getByRole('button', { name: 'Apply change', exact: true }).click();
    await expect(page.getByLabel('Policy change status')).toContainText('Change confirmed.');
    await expect(badge(number)).toHaveText('FAB');
    await page.getByRole('button', { name: 'Close policy editor' }).click();
  };
  await pauseRecalculation(page);
  try {
    await edit('FAB-001');
    await edit('FAB-002');
    expect(await settingsReads()).toBe(beforeSaves);
    await expect(badge('FAB-001')).toHaveText('FAB');
    expect(
      await page.evaluate(() =>
        window.__inventoryRequests
          .filter((r) => r.params.path === '/policy/classifications')
          .map((r) => JSON.parse(r.params.body).expected_revision),
      ),
    ).toEqual(['1', '2']);
  } finally {
    await page.evaluate(() => {
      window.__inventoryScenario.policyUnavailable = false;
      window.__finishQuantities?.();
    });
  }
  await expect(badge('FAB-001')).toHaveText('FAB');
  await expect(badge('FAB-002')).toHaveText('FAB');
});

test('Inventory uses the confirmed type for defaults while the old row is still visible @unattended', async ({
  page,
}) => {
  await openAdministratorInventory(page);
  await page.getByRole('button', { name: 'Change type for FAB-001', exact: true }).click();
  await page.getByLabel('Part classification', { exact: true }).selectOption('FAB');
  await page.evaluate(() => {
    window.__quantityGate = new Promise<void>((done) => {
      window.__finishQuantities = done;
    });
  });
  try {
    await page.getByRole('button', { name: 'Apply change', exact: true }).click();
    await expect(page.getByLabel('Policy change status')).toContainText('Change confirmed.');
    const kind = page.getByLabel('Policy change', { exact: true });
    await kind.selectOption('type-default');
    await expect(page.getByLabel('Default Part Type', { exact: true })).toHaveValue('FAB');
    await kind.selectOption('part-lead');
    await expect(page.getByRole('button', { name: 'Apply change', exact: true })).toBeDisabled();
    await expect(page.getByText('Updating lead time…', { exact: true })).toBeVisible();
    await kind.selectOption('type-default');
    await page.getByLabel('Part Type default days').fill('8');
    await page.getByRole('button', { name: 'Apply change', exact: true }).click();
    await expect
      .poll(() =>
        page.evaluate(() =>
          window.__inventoryRequests
            .filter((r) => r.params.path === '/policy/type-default')
            .map((r) => JSON.parse(r.params.body)),
        ),
      )
      .toMatchObject([{ name: 'FAB', expected_revision: '2', days: 8 }]);
  } finally {
    await page.evaluate(() => window.__finishQuantities?.());
  }
});

test('Inventory sends consecutive bulk changes at their confirmed revisions before quantities return @unattended', async ({
  page,
}) => {
  await openAdministratorInventory(page);
  const assign = async (first: string, second: string) => {
    for (const number of [first, second]) {
      await page.getByRole('checkbox', { name: 'Select ' + number, exact: true }).check();
    }
    await page.getByLabel('Part type for selected parts').selectOption('FAB');
    await page.getByRole('button', { name: 'Apply to 2 parts', exact: true }).click();
  };
  await pauseRecalculation(page);
  try {
    await assign('FAB-001', 'FAB-002');
    await expect(page.getByRole('form', { name: 'Assign selected part types' })).toHaveCount(0);
    await assign('FAB-003', 'FAB-004');
    await expect
      .poll(() =>
        page.evaluate(() =>
          window.__inventoryRequests
            .filter((r) => r.params.path === '/policy/classifications')
            .map((r) => JSON.parse(r.params.body).expected_revision),
        ),
      )
      .toEqual(['1', '2']);
    await expect(page.getByRole('form', { name: 'Assign selected part types' })).toHaveCount(0);
  } finally {
    await page.evaluate(() => window.__finishQuantities?.());
  }
  for (const number of ['FAB-001', 'FAB-002', 'FAB-003', 'FAB-004']) {
    await expect(
      page.getByRole('button', { name: 'Change type for ' + number, exact: true }),
    ).toHaveText('FAB');
  }
});

test('Inventory shows a pending type at once and restores the verified type after a conflicting edit @unattended', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await openAdministratorInventory(page);
  const badge = page
    .getByRole('row')
    .filter({ hasText: 'FAB-001' })
    .getByRole('button', { name: 'Change type for FAB-001', exact: true });
  await expect(badge).toHaveText('CNC Plasma');
  await expect(badge.locator('[data-part-type]')).toHaveCSS('--part-type-color', '#123456');
  const reads = () =>
    page.evaluate(
      () => window.__inventoryRequests.filter((r) => r.params.path === '/policy').length,
    );
  const initialReads = await reads();
  await badge.click();
  const field = page.getByLabel('Part classification', { exact: true });
  await field.selectOption('FAB');
  expect(await reads()).toBe(initialReads);
  await page.evaluate(() => {
    window.__classificationGate = new Promise<void>((done) => {
      window.__finishClassification = done;
    });
  });
  await page.getByRole('button', { name: 'Apply change', exact: true }).click();
  await expect(badge).toHaveText('FAB');
  await expect(badge).toHaveAttribute('aria-busy', 'true');
  await expect(badge).toHaveAccessibleDescription(/Saving FAB/);
  await page.evaluate(() => {
    window.__inventoryScenario.revision = '2';
    window.__finishClassification?.();
  });
  await expect(badge).toHaveText('CNC Plasma');
  await expect(badge).not.toHaveAttribute('aria-busy', 'true');
  await expect(page.getByLabel('Policy change status')).toContainText(
    'Your entered value is preserved',
  );
  await expect(field).toHaveValue('FAB');
});

test('policy editor preserves fractional leads and explicitly removes an override', async ({
  page,
}) => {
  await openPolicy(page);
  await page.getByLabel('Policy change', { exact: true }).selectOption('part-lead');
  await page.getByLabel('Part lead days', { exact: true }).fill('4.25');
  await page.getByRole('button', { name: 'Apply change' }).click();
  await expect(page.getByLabel('Policy change status')).toContainText('Change confirmed.');
  await expect(page.getByText('Current shared revision: 2')).toBeVisible();
  await expect(page.getByLabel('Part lead days', { exact: true })).toHaveValue('4.25');
  await page.getByRole('button', { name: 'Use current revision with my draft' }).click();
  await page.getByLabel('Use calculated lead time', { exact: true }).check();
  await page.getByRole('button', { name: 'Apply change' }).click();
  await expect(page.getByText('Current shared revision: 3')).toBeVisible();
  expect(
    await page.evaluate(() =>
      window.__inventoryRequests
        .filter((r) => r.params.path === '/policy/part-lead')
        .map((r) => JSON.parse(r.params.body).days),
    ),
  ).toEqual([4.25, null]);
});

test('policy editor preserves the draft and submits its displayed revision after another update', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await openPolicy(page);
  await page.getByLabel('Policy change', { exact: true }).selectOption('part-lead');
  await page.getByLabel('Part lead days', { exact: true }).fill('19.5');
  await page.evaluate(() => {
    window.__inventoryScenario.revision = '2';
    window.__inventoryNotice();
  });
  await expect(page.getByText('Current shared revision: 2')).toBeVisible();
  await expect(page.getByLabel('Part lead days', { exact: true })).toHaveValue('19.5');
  await page.getByRole('button', { name: 'Apply change' }).click();
  await expect(page.getByLabel('Policy change status')).toContainText(
    'Your entered value is preserved',
  );
  expect(
    await page.evaluate(
      () =>
        JSON.parse(
          window.__inventoryRequests.find((r) => r.params.path === '/policy/part-lead')!.params
            .body,
        ).expected_revision,
    ),
  ).toBe('1');
  await page.screenshot({
    path: '../../tmp/source-reader-build/inventory-service-policy-stale.png',
    fullPage: true,
  });
  await page.getByRole('button', { name: 'Use current revision with my draft' }).click();
  await page.getByRole('button', { name: 'Apply change' }).click();
  await expect(page.getByText('Current shared revision: 3')).toBeVisible();
  await expect(page.getByLabel('Policy change status')).toContainText('Change confirmed.');
});

test('policy editor requires explicit same-command retry after a lost response', async ({
  page,
}) => {
  await openPolicy(page);
  await page.getByLabel('Policy change', { exact: true }).selectOption('type-default');
  await page.getByLabel('Part Type default days').fill('15');
  await page.evaluate(() => {
    window.__inventoryScenario.loseWrite = true;
  });
  await page.getByRole('button', { name: 'Apply change' }).click();
  await expect(page.getByRole('button', { name: 'Retry same change' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Apply change' })).toBeDisabled();
  await page.getByRole('button', { name: 'Retry same change' }).click();
  await expect(page.getByRole('button', { name: 'Retry same change' })).toHaveCount(0);
  const writes = await page.evaluate(() =>
    window.__inventoryRequests
      .filter((r) => r.params.path === '/policy/type-default')
      .map((r) => r.params),
  );
  expect(writes).toHaveLength(2);
  expect(writes[1]).toEqual(writes[0]);
});

test('policy editor follows server role changes without discarding the draft', async ({ page }) => {
  await openPolicy(page);
  await page.getByLabel('Part classification', { exact: true }).selectOption('FAB');
  await page.evaluate(() => {
    window.__inventoryScenario.role = 'Operator';
  });
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Apply change' })).toBeDisabled();
  await expect(page.getByLabel('Part classification', { exact: true })).toHaveValue('FAB');
  await expect(
    page.getByText('Your current role can view policy but cannot change it.'),
  ).toBeVisible();
  expect(
    await page.evaluate(() =>
      window.__inventoryRequests.some((r) => r.params.path?.startsWith('/policy/')),
    ),
  ).toBe(false);
});

test('Settings Part types create, patch, rename and explicitly delete through named commands @unattended', async ({
  page,
}) => {
  await openPartTypeSettings(page);
  await page.getByRole('button', { name: 'Add part type', exact: true }).click();
  await page.getByLabel('Part Type name', { exact: true }).fill('CUT');
  await page.getByLabel('Creates work orders', { exact: true }).check();
  await page.getByRole('button', { name: 'Create Part Type', exact: true }).click();
  await page.getByRole('button', { name: 'Edit CUT', exact: true }).click();
  await page.getByLabel('Part Type name', { exact: true }).fill('LASER');
  await page.getByLabel('Part Type description', { exact: true }).fill('Laser work');
  await page.getByRole('button', { name: 'Save Part Type', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Edit LASER', exact: true })).toBeVisible();
  const patch = await page.evaluate(
    () =>
      JSON.parse(
        window.__inventoryRequests.find(
          (request) => request.params.path === '/policy/part-types/update',
        )!.params.body,
      ).changes,
  );
  expect(patch).toEqual({ new_name: 'LASER', description: 'Laser work' });
  await page.getByRole('button', { name: 'Edit LASER', exact: true }).click();
  await page.getByRole('button', { name: 'Delete Part Type', exact: true }).click();
  await expect(page.getByText('Delete LASER from shared policy?')).toBeVisible();
  await page.getByRole('button', { name: 'Confirm delete Part Type', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Add part type', exact: true })).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Edit LASER', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Edit CNC Plasma', exact: true })).toBeVisible();
});

test('Part Types shortcut opens Settings, protects builtins and explains a source reference rejection @unattended', async ({
  page,
}) => {
  await openAdministratorInventory(page);
  await page.getByRole('button', { name: 'Part Types', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Edit FAB', exact: true }).click();
  await expect(page.getByLabel('Part Type name', { exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Delete Part Type', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByRole('button', { name: 'Edit CNC Plasma', exact: true }).click();
  await page.getByRole('button', { name: 'Delete Part Type', exact: true }).click();
  await page.getByRole('button', { name: 'Confirm delete Part Type', exact: true }).click();
  await expect(page.getByLabel('Policy change status')).toContainText(
    'PCMRP source parts still name this Part Type',
  );
  await expect(page.getByLabel('Part Type name', { exact: true })).toHaveValue('CNC Plasma');
});

test('Settings Part types preserve edited metadata across conflicting revisions and role changes @unattended', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 733, height: 532 });
  await openPartTypeSettings(page);
  await page.getByRole('button', { name: 'Edit CNC Plasma', exact: true }).click();
  await page.getByLabel('Part Type description', { exact: true }).fill('Keep this draft');
  await page.evaluate(() => {
    window.__inventoryScenario.revision = '2';
    window.__bookPolicyGate = new Promise<void>((resolve) => {
      window.__releaseBookPolicy = resolve;
    });
    window.__inventoryNotice();
  });
  await expect(page.getByText('Loading shared part types…', { exact: true })).toBeVisible();
  await expect(page.getByLabel('Part Type description', { exact: true })).toHaveValue(
    'Keep this draft',
  );
  await expect(page.getByRole('button', { name: 'Save Part Type', exact: true })).toBeDisabled();
  await page.evaluate(() => window.__releaseBookPolicy?.());
  await expect(page.getByText('Current shared revision: 2')).toBeVisible();
  await page.getByRole('button', { name: 'Save Part Type', exact: true }).click();
  await expect(page.getByLabel('Policy change status')).toContainText(
    'Your entered value is preserved',
  );
  await expect(page.getByLabel('Part Type description', { exact: true })).toHaveValue(
    'Keep this draft',
  );
  await page.screenshot({
    path: info.outputPath('settings-part-types-conflict-small.png'),
  });
  await page.evaluate(() => {
    window.__inventoryScenario.role = 'Operator';
  });
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Save Part Type', exact: true })).toBeDisabled();
  await expect(page.getByLabel('Part Type description', { exact: true })).toHaveValue(
    'Keep this draft',
  );
});

test('Settings adds a shared part type and Inventory changes one assignment without disturbing Plasma @unattended', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 733, height: 532 });
  await openPartTypeSettings(page);
  await page.getByRole('button', { name: 'Add part type', exact: true }).click();
  await page.getByLabel('Part Type name', { exact: true }).fill('LASER CUT');
  await page.getByLabel('Part Type description', { exact: true }).fill('Outside laser cutting');
  await page.getByRole('combobox', { name: 'Make or buy', exact: true }).selectOption('buy');
  await page.getByLabel('Part Type color', { exact: true }).fill('#ac317d');
  await page.getByLabel('Registry default lead days', { exact: true }).fill('6');
  await page.getByLabel('Creates work orders', { exact: true }).check();
  await page.getByRole('button', { name: 'Create Part Type', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Edit LASER CUT', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await page.getByRole('button', { name: 'Edit LASER CUT', exact: true }).click();
  await expect(page.getByLabel('Registry default lead days')).toHaveValue('6');
  await expect(page.getByRole('combobox', { name: 'Make or buy', exact: true })).toHaveValue('buy');
  await expect(page.getByLabel('Part Type color')).toHaveValue('#ac317d');
  await expect(page.getByLabel('Creates work orders')).toBeChecked();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByRole('button', { name: 'Edit LASER CUT', exact: true }).scrollIntoViewIfNeeded();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  await page.screenshot({ path: info.outputPath('settings-part-types-small.png') });

  await openServiceWorkflow(page, 'Inventory');
  const changeType = (part: string) =>
    page.getByRole('button', { name: 'Change type for ' + part, exact: true });
  await changeType('FAB-001').click();
  const select = page.getByLabel('Part classification', { exact: true });
  await expect(select).toBeFocused();
  await select.selectOption('LASER CUT');
  await page.getByRole('button', { name: 'Apply change', exact: true }).click();
  await expect(
    page.getByText('Part classification override: LASER CUT', { exact: true }),
  ).toBeVisible();
  await openServiceWorkflow(page, 'Settings');
  await openServiceWorkflow(page, 'Inventory');
  await expect(changeType('FAB-001')).toHaveText('LASER CUT');
  await changeType('FAB-002').click();
  await expect(
    page.getByText('Part classification override: CNC Plasma', { exact: true }),
  ).toBeVisible();
  expect(
    await page.evaluate(() =>
      window.__inventoryRequests
        .filter((call) => call.params.path === '/policy/classifications')
        .map((call) => JSON.parse(call.params.body).parts),
    ),
  ).toEqual([[{ part_number: 'FAB-001', ticket_type: 'LASER CUT' }]]);
});

test('Inventory keeps explicit part checks across searches and applies exactly the reviewed list @unattended', async ({
  page,
}) => {
  await openAdministratorInventory(page);
  const search = page.getByRole('textbox', { name: 'Search inventory' });
  const toggle = (part: string) =>
    page.getByRole('checkbox', { name: `Select ${part}`, exact: true });
  await search.fill('FAB-001');
  await toggle('FAB-001').check();
  await search.fill('FAB-020');
  await toggle('FAB-020').check();
  const form = page.getByRole('form', { name: 'Assign selected part types' });
  await form.getByText('2 parts selected').click();
  await expect(form.getByRole('listitem')).toHaveText(['FAB-001', 'FAB-020']);
  await form.getByText('2 parts selected').click();
  await form.getByRole('combobox').selectOption('FAB');
  await form.getByRole('button', { name: 'Apply to 2 parts' }).click();
  await expect(page.getByRole('button', { name: 'Change type for FAB-020' })).toHaveText('FAB');
  await expect(page.getByLabel('Policy change status')).toContainText('Change confirmed.');
  const writes = await page.evaluate(() =>
    window.__inventoryRequests
      .filter((call) => call.params.path === '/policy/classifications')
      .map((call) => JSON.parse(call.params.body).parts),
  );
  expect(writes).toEqual([
    [
      { part_number: 'FAB-001', ticket_type: 'FAB' },
      { part_number: 'FAB-020', ticket_type: 'FAB' },
    ],
  ]);
});

test('looking at a part never includes it in a batch and source refresh expires checked parts @unattended', async ({
  page,
}) => {
  await openAdministratorInventory(page);
  const check = (part: string) =>
    page.getByRole('checkbox', { name: `Select ${part}`, exact: true });
  await page
    .getByRole('row')
    .filter({ hasText: 'FAB-001' })
    .getByRole('button', { name: 'Find FAB-001 in Inventory', exact: true })
    .click();
  await check('FAB-003').check();
  const form = page.getByRole('form', { name: 'Assign selected part types' });
  await expect(check('FAB-001')).not.toBeChecked();
  await expect(form.getByRole('button', { name: 'Apply to 1 part', exact: true })).toBeVisible();
  await form.getByRole('combobox').selectOption('FAB');
  await page
    .getByRole('row')
    .filter({ hasText: 'FAB-002' })
    .getByRole('button', { name: 'Find FAB-002 in Inventory', exact: true })
    .click();
  await expect(check('FAB-003')).toBeChecked();
  await expect(check('FAB-002')).not.toBeChecked();
  await page.evaluate(() => {
    window.__inventoryScenario.generation = 'b'.repeat(64);
  });
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await expect(form).toHaveCount(0);
  await expect(check('FAB-003')).not.toBeChecked();
  expect(
    await page.evaluate(() =>
      window.__inventoryRequests.some((r) => r.params.path === '/policy/classifications'),
    ),
  ).toBe(false);
});

test('Inventory header checks only the parts in view @unattended', async ({ page }) => {
  await openAdministratorInventory(page);
  await page.getByRole('checkbox', { name: 'Select all visible parts' }).check();
  const form = page.getByRole('form', { name: 'Assign selected part types' });
  await form.locator('summary').click();
  const count = await form.getByRole('listitem').count();
  expect(count).toBeGreaterThan(1);
  expect(count).toBeLessThan(100);
  await expect(form.getByRole('listitem').first()).toHaveText('FAB-001');
  await expect(form.getByRole('listitem').last()).toHaveText(
    `FAB-${String(count).padStart(3, '0')}`,
  );
});

test('Inventory assigns selected parts in one revision and can restore their inherited classifications @unattended', async ({
  page,
}) => {
  await openAdministratorInventory(page);
  const selectRows = async () => {
    await page.getByRole('checkbox', { name: 'Select FAB-001', exact: true }).check();
    await page.getByRole('checkbox', { name: 'Select FAB-003', exact: true }).check();
  };
  await selectRows();
  const choices = page.getByRole('combobox', { name: 'Part type for selected parts', exact: true });
  const apply = page.getByRole('button', { name: 'Apply to 2 parts', exact: true });
  await choices.selectOption('FAB');
  const additionalPart = page.getByRole('checkbox', { name: 'Select FAB-004', exact: true });
  await additionalPart.check();
  await expect(page.getByRole('button', { name: 'Apply to 3 parts', exact: true })).toBeDisabled();
  await additionalPart.uncheck();
  await expect(apply).toBeDisabled();
  await choices.selectOption('FAB');
  await apply.click();
  await expect(
    page.getByRole('button', { name: 'Change type for FAB-003', exact: true }),
  ).toHaveText('FAB');
  await selectRows();
  await choices.selectOption({ label: 'Use PCMRP classification' });
  await apply.click();
  await expect(page.getByLabel('Policy change status')).toContainText('Change confirmed.');
  await expect(
    page.getByRole('button', { name: 'Change type for FAB-003', exact: true }),
  ).toHaveText('CNC Plasma');
  await expect(
    page.getByRole('button', { name: 'Change type for FAB-002', exact: true }),
  ).toHaveText('CNC Plasma');
  const writes = await page.evaluate(() =>
    window.__inventoryRequests
      .filter((call) => call.params.path === '/policy/classifications')
      .map((call) => JSON.parse(call.params.body)),
  );
  expect(writes).toHaveLength(2);
  for (const [index, selected] of (['FAB', null] as const).entries()) {
    expect(writes[index].expected_revision).toBe(String(index + 1));
    expect(writes[index].parts).toEqual([
      { part_number: 'FAB-001', ticket_type: selected },
      { part_number: 'FAB-003', ticket_type: selected },
    ]);
  }
});

test('Inventory shows the original parts and target type before retry after restart @unattended', async ({
  page,
}) => {
  await openAdministratorInventory(page);
  const checkbox = (number: string) =>
    page.getByRole('checkbox', { name: 'Select ' + number, exact: true });
  await checkbox('FAB-001').check();
  await checkbox('FAB-003').check();
  const choice = page.getByRole('combobox', { name: 'Part type for selected parts', exact: true });
  await choice.selectOption('FAB');
  await page.evaluate(() => {
    window.__inventoryScenario.loseWrite = true;
  });
  await page.getByRole('button', { name: 'Apply to 2 parts', exact: true }).click();
  const notice = page.getByLabel('Policy change status');
  const retry = notice.getByRole('button', { name: 'Retry same change', exact: true });
  await expect(retry).toBeEnabled();
  const writes = () =>
    page.evaluate(() =>
      window.__inventoryRequests
        .filter((call) => call.params.path === '/policy/classifications')
        .map((call) => ({ id: call.params.commandId, body: call.params.body })),
    );
  const [original] = await writes();
  expect(JSON.parse(original.body).parts).toEqual([
    { part_number: 'FAB-001', ticket_type: 'FAB' },
    { part_number: 'FAB-003', ticket_type: 'FAB' },
  ]);
  await page.getByRole('button', { name: 'Clear checkboxes' }).click();
  await checkbox('FAB-004').check();
  await checkbox('FAB-005').check();
  await choice.selectOption('CNC Plasma');
  await expect(page.getByRole('button', { name: 'Apply to 2 parts', exact: true })).toBeDisabled();
  await openServiceWorkflow(page, 'Settings');
  await expect(notice).toContainText('Assign FAB to 2 parts.');
  await notice.getByText('Show 2 affected part numbers', { exact: true }).click();
  const retainedParts = notice
    .getByRole('list', { name: 'Affected part numbers' })
    .getByRole('listitem');
  await expect(retainedParts).toHaveText(['FAB-001', 'FAB-003']);

  await page.reload();
  await expect(page.getByRole('status')).toHaveText('Connected');
  await page.evaluate(() => {
    window.__inventoryScenario.role = 'Administrator';
  });
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await expect(retry).toBeEnabled();
  await expect(notice).toContainText('Assign FAB to 2 parts.');
  await notice.getByText('Show 2 affected part numbers', { exact: true }).click();
  await expect(retainedParts).toHaveText(['FAB-001', 'FAB-003']);
  expect(await writes()).toEqual([]);
  await retry.click();
  await expect(retry).toHaveCount(0);
  expect(await writes()).toEqual([original]);
});

test('Settings displays the shared registry to an Operator without offering changes @unattended', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.getByRole('status')).toHaveText('Connected');
  await expect(page.getByRole('row').filter({ hasText: 'FAB-001' })).toContainText('CNC Plasma');
  await expect(
    page.getByRole('button', { name: 'Change type for FAB-001', exact: true }),
  ).toHaveCount(0);
  await openServiceWorkflow(page, 'Settings');
  await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible();
  await expect(page.getByRole('rowheader', { name: 'CNC Plasma', exact: true })).toBeVisible();
  const add = page.getByRole('button', { name: 'Add part type', exact: true });
  expect((await add.count()) === 0 || (await add.isDisabled())).toBe(true);
  expect(
    await page.evaluate(() =>
      window.__inventoryRequests.filter((call) => call.params.path?.startsWith('/policy/')),
    ),
  ).toEqual([]);
});

test('Book component badge changes its shared assignment and keeps the previous captured Book intact @unattended', async ({
  page,
}) => {
  await page.addInitScript(() => localStorage.setItem('companion.navigation.v1', 'top'));
  await openAdministratorInventory(page);

  await openServiceWorkflow(page, 'Book Builder');
  await page.getByRole('checkbox', { name: 'Select Sales Order SO1' }).check();
  const components = page.getByRole('region', { name: 'Book components' });
  const badge = components.getByRole('button', { name: 'Change type for FAB-001', exact: true });
  await expect(badge).toHaveText('CNC Plasma');
  await badge.click();
  const type = page.getByLabel('Part classification', { exact: true });
  await expect(type).toBeFocused();
  await type.selectOption('FAB');
  await page.getByRole('button', { name: 'Apply change', exact: true }).click();
  const navigation = page.getByRole('navigation', { name: 'Workflows' });
  const production = navigation.getByRole('button', { name: 'Production', exact: true });
  await production.click();
  await expect(
    navigation.getByRole('button', { name: 'Book Builder', exact: true }),
  ).toHaveAttribute('aria-current', 'page');
  await production.press('Escape');
  await expect(badge).toHaveText('FAB');
  const captures = await page.evaluate(async () => {
    const preparations = window.__inventoryRequests.filter(
      (request) => request.params.path === '/books/prepare',
    );
    const jobs = await Promise.all(
      preparations.map((request) => window.__bookJob(request.params.commandId.replaceAll('-', ''))),
    );
    return jobs.map((job) => (job?.kind === 'prepare' ? [job.revision, job.componentType] : null));
  });
  expect(captures).toEqual([
    ['1', 'CNC Plasma'],
    ['2', 'FAB'],
  ]);
});

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 733, height: 532 },
]) {
  test(`Settings catalog, edit form and Printing fit ${viewport.width}×${viewport.height} @unattended`, async ({
    page,
  }, info) => {
    await page.setViewportSize(viewport);
    await openPartTypeSettings(page);
    const capture = async (name: string) => {
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true);
      await page.screenshot({ path: info.outputPath(name + '.png'), animations: 'disabled' });
    };
    await expect(page.getByRole('rowheader', { name: 'CNC Plasma', exact: true })).toBeVisible();
    await capture('part-types-catalog');
    await page.getByRole('button', { name: 'Edit CNC Plasma', exact: true }).click();
    await expect(page.getByLabel('Part Type name', { exact: true })).toHaveValue('CNC Plasma');
    await capture('part-type-edit');
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await page.getByRole('button', { name: 'Printing', exact: true }).click();
    await expect(
      page.getByLabel('Book preferred printer').getByRole('option', { name: printQueue }),
    ).toBeAttached();
    await capture('printing');
  });
}

test('Settings protects an unconfirmed part type change until the operator retries the original command @unattended', async ({
  page,
}) => {
  await openPartTypeSettings(page);
  await page.getByRole('button', { name: 'Add part type', exact: true }).click();
  await page.getByLabel('Part Type name', { exact: true }).fill('PENDING TYPE');
  await page.evaluate(() => {
    window.__inventoryScenario.loseWrite = true;
  });
  await page.getByRole('button', { name: 'Create Part Type', exact: true }).click();
  const retry = page.getByRole('button', { name: 'Retry same change', exact: true });
  await expect(retry).toBeVisible();
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await expect(retry).toBeEnabled();
  const writes = () =>
    page.evaluate(() =>
      window.__inventoryRequests
        .filter((call) => call.params.path === '/policy/part-types/create')
        .map((call) => ({ id: call.params.commandId, body: call.params.body })),
    );
  expect(await writes()).toHaveLength(1);
  await retry.click();
  await expect(retry).toHaveCount(0);
  const [original, replay] = await writes();
  expect(replay).toEqual(original);
  await expect(page.getByRole('button', { name: 'Edit PENDING TYPE', exact: true })).toBeVisible();
});

test('Settings keeps a different open part type form when a previous create is recovered @unattended', async ({
  page,
}) => {
  await openPartTypeSettings(page);
  await page.getByRole('button', { name: 'Add part type', exact: true }).click();
  await page.getByLabel('Part Type name', { exact: true }).fill('RECOVERED TYPE');
  await page.evaluate(() => {
    window.__inventoryScenario.loseWrite = true;
  });
  await page.getByRole('button', { name: 'Create Part Type', exact: true }).click();
  const retry = page.getByRole('button', { name: 'Retry same change', exact: true });
  await expect(retry).toBeEnabled();
  await page.getByRole('button', { name: 'All part types', exact: true }).click();
  await page.getByRole('button', { name: 'Edit CNC Plasma', exact: true }).click();
  const name = page.getByLabel('Part Type name', { exact: true });
  await expect(name).toBeDisabled();
  await retry.click();
  await expect(name).toBeEnabled();
  await expect(name).toHaveValue('CNC Plasma');
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(
    page.getByRole('button', { name: 'Edit RECOVERED TYPE', exact: true }),
  ).toBeVisible();
});

test('all displayed choices remain an explicit filter when the choice list is truncated', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.getByRole('status')).toHaveText('Connected');
  await page.evaluate(() => {
    window.__inventoryScenario.truncatedChoices = true;
  });
  await page.getByRole('button', { name: 'Description', exact: true }).click();
  await expect(page.getByLabel('Boom mounting bracket', { exact: true })).toBeChecked();
  await page.getByRole('button', { name: 'OK', exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.__inventoryRequests.some((r) => {
          if (r.params.path !== '/inventory/query') return false;
          return (
            JSON.stringify(JSON.parse(r.params.body).column_filters?.descript) ===
            JSON.stringify({ type: 'set', values: ['Boom mounting bracket'] })
          );
        }),
      ),
    )
    .toBe(true);
});

for (const endpoint of ['detail', 'filters', 'where-used']) {
  test(`a changed actor in ${endpoint} withdraws all cached data`, async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('status')).toHaveText('Connected');
    await page.evaluate((endpoint) => {
      window.__inventoryScenario.changedIdentityPath = `/inventory/${endpoint}`;
    }, endpoint);
    if (endpoint === 'filters')
      await page.getByRole('button', { name: 'Description', exact: true }).click();
    else {
      await page
        .getByRole('row')
        .filter({ hasText: 'FAB-001' })
        .getByRole('button', { name: 'Find FAB-001 in Inventory', exact: true })
        .click();
      if (endpoint === 'where-used')
        await page.getByRole('button', { name: 'Where this part is used' }).click();
    }
    await expect(page.getByRole('status')).toHaveText('Access unavailable');
    await expect(page.getByRole('row').filter({ hasText: 'FAB-001' })).toHaveCount(0);
    await expect(page.getByLabel('Part details', { exact: true })).toHaveCount(0);
  });
}

test('stream denial withdraws cached Inventory even when subsequent queries are offline', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.getByRole('status')).toHaveText('Connected');
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.__inventoryRequests.some((r) => r.method === 'service.stream.read'),
      ),
    )
    .toBe(true);
  await page.evaluate(() => window.__inventoryRefuse(403));
  await expect(page.getByRole('status')).toHaveText('Access unavailable');
  await expect(page.getByRole('row').filter({ hasText: 'FAB-001' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Refresh', exact: true })).toBeDisabled();
});

test('find drawings from the selected Inventory part on each handoff @unattended', async ({
  page,
}) => {
  await page.goto('/');
  const inventorySearch = page.getByRole('textbox', { name: 'Search inventory' });
  await inventorySearch.fill('FAB-001');
  await page
    .getByRole('row')
    .filter({ hasText: 'FAB-001' })
    .getByRole('button', { name: 'Find FAB-001 in Inventory', exact: true })
    .click();
  const find = page.getByRole('button', { name: 'Find drawings for FAB-001' });
  await find.click();
  const query = page.getByRole('textbox', { name: 'Search drawing filenames' });
  const match = page.getByRole('button', { name: 'FAB-001 Rev B.pdf 2 pages' });
  await expect(query).toHaveValue('FAB-001');
  await expect(match).toBeVisible();
  await query.fill('Drawing 103');
  await expect(page.getByRole('button', { name: 'Drawing 103.pdf 2 pages' })).toBeVisible();
  await openServiceWorkflow(page, 'Inventory');
  await expect(inventorySearch).toHaveValue('FAB-001');
  await find.click();
  await expect(query).toHaveValue('FAB-001');
  await expect(match).toBeVisible();
  await expect(page.getByRole('button', { name: 'Drawing 103.pdf 2 pages' })).toHaveCount(0);
});

test('drawing workflow preserves Inventory and opens only a verified device copy @unattended', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.getByRole('status')).toHaveText('Connected');
  const inventorySearch = page.getByRole('textbox', { name: 'Search inventory' });
  await inventorySearch.fill('FAB-001');
  await expect(page.getByText('Boom mounting bracket', { exact: true })).toBeVisible();
  await openServiceWorkflow(page, 'Drawings');
  await expect(page.getByRole('heading', { name: 'Engineering Drawings' })).toBeVisible();
  await expect(page.getByText('1–100 of 105', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(page.getByText('101–105 of 105', { exact: true })).toBeVisible();
  await page.getByRole('textbox', { name: 'Search drawing filenames' }).fill('Drawing 103');
  await expect(page.getByText('1–1 of 1', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Drawing 103.pdf 2 pages', exact: true }).click();
  const sheet = page.getByRole('img', { name: 'Drawing 103.pdf, page 1', exact: true });
  await expect(sheet).toHaveAttribute('data-rendered-page', '1');
  expect(
    await sheet.evaluate((el) => {
      const canvas = el as HTMLCanvasElement;
      return canvas.getContext('2d')!.getImageData(canvas.width / 2, canvas.height / 2, 1, 1)
        .data[0];
    }),
  ).toBeLessThan(20);
  await page.getByRole('button', { name: 'Next drawing page' }).click();
  await expect(page.getByRole('img', { name: 'Drawing 103.pdf, page 2' })).toHaveAttribute(
    'data-rendered-page',
    '2',
  );
  await page.getByRole('button', { name: 'Zoom in' }).click();
  await expect(page.getByRole('button', { name: 'Fit drawing to width' })).toHaveText('125%');
  expect(
    await page.evaluate(() =>
      window.__inventoryRequests.some(
        (r) => r.method === 'service.drawing.download' || r.method === 'service.drawing.open',
      ),
    ),
  ).toBe(false);
  await page.getByRole('button', { name: 'Keep offline' }).click();
  await expect(page.getByRole('button', { name: 'Saved offline', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Open original', exact: true }).click();
  await expect(page.getByText('Opened in your PDF viewer.', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Show in folder', exact: true }).click();
  const requests = await page.evaluate(() =>
    window.__inventoryRequests.filter((r) => r.method.startsWith('service.drawing.')),
  );
  for (const request of requests) {
    expect(Object.keys(request.params).sort()).toEqual([
      'byte_length',
      'context',
      'generation_id',
      'item_id',
      'resource_id',
      'sha256',
    ]);
    expect(request.params.generation_id).toBe('d'.repeat(64));
  }
  await page.screenshot({
    path: '../../tmp/service-library-desktop-browser-20261029.png',
    fullPage: true,
  });
  await openServiceWorkflow(page, 'Inventory');
  await expect(inventorySearch).toHaveValue('FAB-001');
  await expect(page.getByText('Boom mounting bracket', { exact: true })).toBeVisible();
});

test('Drawings links a selected PDF to its exact Inventory part and keeps unrelated previews usable @unattended', async ({
  page,
}) => {
  await page.goto('/');
  await page.evaluate(() => {
    window.__libraryScenario.filenames = { 12: 'FAB-001-Page 1-Layout2.pdf', 13: 'FAB-002.pdf' };
  });
  await openServiceWorkflow(page, 'Drawings');
  const selection = page.getByRole('complementary', { name: 'Selected drawing' });
  const search = page.getByRole('textbox', { name: 'Search drawing filenames' });
  for (const [filename, part] of [
    ['FAB-001-Page 1-Layout2.pdf', 'FAB-001'],
    ['FAB-002.pdf', 'FAB-002'],
  ]) {
    await search.fill(filename);
    await expect(
      selection.getByRole('img', { name: `${filename}, page 1`, exact: true }),
    ).toHaveAttribute('data-rendered-page', '1');
    await expect(
      selection.getByRole('button', { name: `Find ${part} in Inventory`, exact: true }),
    ).toBeVisible();
  }
  await search.fill('FAB-001 Rev B.pdf');
  await expect(selection.getByRole('img', { name: 'FAB-001 Rev B.pdf, page 1' })).toHaveAttribute(
    'data-rendered-page',
    '1',
  );
  await expect(selection.getByRole('button', { name: /in Inventory$/ })).toHaveCount(0);
  await search.fill('FAB-002.pdf');
  await selection.getByRole('button', { name: 'Find FAB-002 in Inventory' }).click();
  await expect(
    page
      .getByRole('complementary', { name: 'Part details' })
      .getByRole('heading', { name: 'FAB-002', exact: true }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(search).toHaveValue('FAB-002.pdf');
  await expect(selection.getByRole('img', { name: 'FAB-002.pdf, page 1' })).toHaveAttribute(
    'data-rendered-page',
    '1',
  );
});

test('pasting the complete drawing filename opens its exact page amongst related drawing numbers', async ({
  page,
}) => {
  await page.goto('/');
  await openServiceWorkflow(page, 'Drawings');
  await page.getByRole('textbox', { name: 'Search drawing filenames' }).fill('Drawing 1.PDF');
  await expect(page.getByRole('img', { name: 'Drawing 1.pdf, page 1' })).toHaveAttribute(
    'data-rendered-page',
    '1',
  );
  await expect(
    page.getByRole('button', { name: 'Drawing 10.pdf 2 pages', exact: true }),
  ).toBeVisible();
  expect(
    await page.evaluate(() =>
      window.__inventoryRequests.some(
        (row) =>
          row.params.path === '/library/query' && JSON.parse(row.params.body).query === 'Drawing 1',
      ),
    ),
  ).toBe(true);
});

test('drawing failures stay explicit and older device copies work offline', async ({ page }) => {
  await page.goto('/');
  await openServiceWorkflow(page, 'Drawings');
  await page.getByRole('button', { name: 'Drawing 1.pdf 2 pages', exact: true }).click();
  await page.evaluate(() => {
    window.__libraryScenario.failDownload = true;
  });
  await page.getByRole('button', { name: 'Keep offline' }).click();
  await expect(
    page.getByText('Drawing download failed; no automatic retry', { exact: true }),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Keep offline', exact: true })).toBeEnabled();
  expect(
    await page.evaluate(
      () =>
        window.__inventoryRequests.filter((r) => r.method === 'service.drawing.download').length,
    ),
  ).toBe(1);
  await page.evaluate(() => {
    window.__libraryScenario.failDownload = false;
  });
  await page.getByRole('button', { name: 'Keep offline' }).click();
  await expect(page.getByRole('button', { name: 'Saved offline', exact: true })).toBeVisible();
  await page.evaluate(() => {
    window.__inventoryScenario.offline = true;
  });
  await page.getByRole('button', { name: 'Refresh library' }).click();
  await expect(
    page.getByText('Offline · last received results', { exact: true }).last(),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Drawing 1.pdf 2 pages', exact: true }).click();
  await expect(page.getByRole('img', { name: 'Drawing 1.pdf, page 1' })).toHaveAttribute(
    'data-rendered-page',
    '1',
  );
  await page.getByRole('button', { name: 'Open original', exact: true }).click();
  await expect(page.getByText('Opened in your PDF viewer.', { exact: true })).toBeVisible();
  await page.evaluate(() => {
    window.__inventoryScenario.offline = false;
    window.__libraryScenario.generation = 'e'.repeat(64);
  });
  await page.getByRole('button', { name: 'Refresh library' }).click();
  await page.getByRole('button', { name: 'Drawing 1.pdf 2 pages', exact: true }).click();
  await expect(page.getByRole('img', { name: 'Drawing 1.pdf, page 1' })).toHaveAttribute(
    'data-rendered-page',
    '1',
  );
  await expect(page.getByRole('button', { name: 'Keep offline', exact: true })).toBeEnabled();
});

test('drawing setup and denied access are visible without legacy fallback', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => {
    window.__libraryScenario.configured = false;
  });
  await openServiceWorkflow(page, 'Drawings');
  await expect(
    page.getByText('The drawing library is not set up yet.', { exact: true }),
  ).toBeVisible();
  await page.evaluate(() => {
    window.__inventoryScenario.forbidden = true;
  });
  await page.getByRole('button', { name: 'Refresh library' }).click();
  await expect(
    page.getByText('Drawing access is unavailable. Reopen the app after access is restored.', {
      exact: true,
    }),
  ).toBeVisible();
  expect(
    await page.evaluate(() =>
      window.__inventoryRequests.every(
        (r) => r.method === 'runtime.context' || r.method.startsWith('service.'),
      ),
    ),
  ).toBe(true);
});

test('reports load lazily and capture every filtered row across pages while preserving Inventory @unattended', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByRole('textbox', { name: 'Search inventory' }).fill('FAB-001');
  await expect(page.getByText('Boom mounting bracket', { exact: true }).first()).toBeVisible();
  expect(
    await page.evaluate(
      () =>
        window.__inventoryRequests.filter((call) => call.params.path?.startsWith('/reports/'))
          .length,
    ),
  ).toBe(0);
  await openServiceWorkflow(page, 'Production Reports');
  await page.getByRole('textbox', { name: 'Sales Orders', exact: true }).fill('SO1');
  expect(
    await page.evaluate(() => window.__reportFixture('fixture.stats', {}, window.__reportScenario)),
  ).toEqual({ commands: 0, jobs: 0, copies: 0 });
  await expect(page.getByRole('button', { name: 'Generate PDF' })).toBeEnabled();
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(
    page.getByRole('region', { name: 'Selected Report' }).locator('tbody tr'),
  ).toHaveCount(160);
  await page.getByRole('button', { name: 'Generate PDF' }).click();
  await expect(page.getByRole('button', { name: 'Save PDF' })).toBeEnabled();
  const capture = await page.evaluate(() =>
    JSON.parse(
      window.__inventoryRequests.findLast((call) => call.params.path === '/reports/prepare')!.params
        .body,
    ),
  );
  expect(capture.visible_parts).toHaveLength(360);
  expect(capture.visible_parts[0]).toBe('PART-002');
  expect(capture.visible_parts.at(-1)).toBe('PART-450');
  expect(capture.sales_order).toEqual(['SO1']);
  await openServiceWorkflow(page, 'Inventory');
  await expect(page.getByRole('textbox', { name: 'Search inventory' })).toHaveValue('FAB-001');
  await openServiceWorkflow(page, 'Production Reports');
  await expect(
    page.getByRole('region', { name: 'Selected Report' }).getByText(/360 captured rows/),
  ).toBeVisible();
});

test('Reports selects open orders, inspects nested row requirements and preserves the reviewed PDF selection @unattended', async ({
  page,
}) => {
  await page.goto('/');
  await openServiceWorkflow(page, 'Production Reports');
  await page
    .getByRole('searchbox', { name: 'Find by order, customer or part' })
    .fill('Demo Equipment');
  await page.getByRole('checkbox', { name: 'Select Sales Order SO1', exact: true }).check();
  await page.getByRole('checkbox', { name: 'Select Sales Order SO2', exact: true }).check();
  await page.getByRole('textbox', { name: 'Search rows' }).fill('PART-002');
  await page.getByRole('button', { name: 'View components of PART-002' }).click();
  const panel = page.getByRole('region', { name: 'Report components' });
  await panel.getByRole('button', { name: 'View components of ARM' }).click();
  await expect(panel.getByText('Pivot bearing')).toBeVisible();
  await panel.getByRole('button', { name: 'Up one level' }).click();
  await expect(panel.getByText('Arm assembly')).toBeVisible();
  await panel.getByRole('button', { name: 'Close components' }).click();
  await page.getByRole('button', { name: 'Generate PDF' }).click();
  await expect(page.getByRole('button', { name: 'Save PDF' })).toBeEnabled();
  const captured = await page.evaluate(() =>
    JSON.parse(
      window.__inventoryRequests.findLast((call) => call.params.path === '/reports/prepare')!.params
        .body,
    ),
  );
  expect(captured.sales_order).toEqual(['SO1', 'SO2']);
  expect(captured.visible_parts).toEqual(['PART-002']);
});

test('Reports withholds component details from a different planning day', async ({ page }) => {
  await page.goto('/');
  await openServiceWorkflow(page, 'Production Reports');
  await page.getByRole('textbox', { name: 'Sales Orders', exact: true }).fill('SO1');
  const part = page.getByRole('button', { name: 'View components of PART-002' });
  await expect(part).toBeVisible();
  await page.evaluate(() => {
    window.__inventoryScenario.planningDate = '2026-10-10';
  });
  await part.click();
  const panel = page.getByRole('region', { name: 'Report components' });
  await expect(panel.getByRole('alert')).toContainText('planning date changed');
  await expect(panel.getByText('Arm assembly')).toHaveCount(0);
});

test('reports retain empty membership and reviewed warnings across a newer source basis', async ({
  page,
}) => {
  await page.goto('/');
  await openServiceWorkflow(page, 'Production Reports');
  await page.getByRole('textbox', { name: 'Sales Orders', exact: true }).fill('SO1');
  await page.getByRole('textbox', { name: 'Search rows' }).fill('no matching part');
  await page.evaluate(() => {
    window.__reportScenario.warning = true;
  });
  await page.getByRole('button', { name: 'Generate PDF' }).click();
  const generate = page.getByRole('button', { name: 'Generate original PDF' });
  await expect(generate).toBeDisabled();
  await page
    .getByRole('checkbox', {
      name: /I have reviewed that warning and want to generate from this preparation/,
    })
    .check();
  await expect(generate).toBeEnabled();
  await page.evaluate(() => {
    window.__inventoryScenario.generation = 'f'.repeat(64);
    window.__inventoryScenario.revision = '2';
    window.__inventoryScenario.planningDate = '2026-10-09';
  });
  await page.getByRole('button', { name: 'Check source', exact: true }).click();
  await generate.click();
  await expect(page.getByRole('button', { name: 'Save PDF' })).toBeEnabled();
  const captures = await page.evaluate(() =>
    window.__inventoryRequests
      .filter((call) => ['/reports/prepare', '/reports/generate'].includes(call.params.path))
      .map((call) => ({ path: call.params.path, body: JSON.parse(call.params.body) })),
  );
  expect(captures[0].body.visible_parts).toEqual([]);
  expect(Object.keys(captures[1].body).sort()).toEqual([
    'accepted_warning_ids',
    'expected_context',
    'preparation_id',
  ]);
  expect(captures[1].body.accepted_warning_ids).toEqual([
    `${captures[1].body.preparation_id}:source`,
  ]);
  await expect(
    page
      .getByRole('region', { name: 'Selected Report' })
      .getByText('Planning date: 2026-10-08 · 0 captured rows'),
  ).toBeVisible();
});

test('reports reopen an unconfirmed command without replay and explicitly recover its exact identity', async ({
  page,
}) => {
  await page.goto('/');
  await openServiceWorkflow(page, 'Production Reports');
  await page.getByRole('textbox', { name: 'Sales Orders', exact: true }).fill('SO1');
  await page.evaluate(() => {
    window.__reportScenario.loseResponse = true;
  });
  await expect(page.getByRole('button', { name: 'Recover table request' })).toBeVisible();
  const original = await page.evaluate(
    () => window.__inventoryRequests.findLast((call) => call.params.path === '/reports/table')!,
  );
  await page.reload();
  await openServiceWorkflow(page, 'Production Reports');
  await expect(page.getByRole('button', { name: 'Recover table request' })).toBeEnabled();
  expect(
    await page.evaluate(
      () =>
        window.__inventoryRequests.filter((call) => call.params.path === '/reports/table').length,
    ),
  ).toBe(0);
  await page.evaluate(() => {
    window.__inventoryScenario.generation = 'f'.repeat(64);
    window.__inventoryScenario.revision = '2';
    window.__inventoryScenario.planningDate = '2026-10-09';
  });
  await page.getByRole('button', { name: 'Check source', exact: true }).click();
  await expect(page.getByText('Planning date: 2026-10-09', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Recover table request' }).click();
  await expect(page.getByRole('heading', { name: 'Table — Sales Orders: SO1' })).toBeVisible();
  const replay = await page.evaluate(
    () => window.__inventoryRequests.findLast((call) => call.params.path === '/reports/table')!,
  );
  expect(replay.params.commandId).toBe(original.params.commandId);
  expect(replay.params.body).toBe(original.params.body);
  expect(
    await page.evaluate(() => window.__reportFixture('fixture.stats', {}, window.__reportScenario)),
  ).toEqual({ commands: 1, jobs: 1, copies: 0 });
});

test('reports keep interrupted copies unusable and preserve explicit file actions across restart', async ({
  page,
}) => {
  await page.goto('/');
  await openServiceWorkflow(page, 'Production Reports');
  await page.getByRole('textbox', { name: 'Sales Orders', exact: true }).fill('SO1');
  await page.getByRole('button', { name: 'Generate PDF' }).click();
  const save = page.getByRole('button', { name: 'Save PDF', exact: true }),
    view = page.getByRole('button', { name: 'View PDF', exact: true });
  await expect(save).toBeEnabled();
  await expect(view).toBeEnabled();
  await page.evaluate(() => {
    window.__reportScenario.failDownload = true;
  });
  await save.click();
  await expect(page.getByText(/Fixture download interrupted; no automatic retry/)).toBeVisible();
  expect(
    await page.evaluate(
      () =>
        window.__inventoryRequests.filter((call) => call.method === 'service.report.download')
          .length,
    ),
  ).toBe(1);
  await page.evaluate(() => {
    window.__reportScenario.failDownload = false;
  });
  await save.click();
  await expect(page.getByText('Save cancelled.', { exact: true })).toBeVisible();
  expect(
    await page.evaluate(
      () =>
        window.__inventoryRequests.filter((call) => call.method === 'service.report.save').length,
    ),
  ).toBe(1);
  expect(
    await page.evaluate(
      () =>
        window.__inventoryRequests.filter((call) => call.method === 'service.report.open').length,
    ),
  ).toBe(0);
  await page.reload();
  await openServiceWorkflow(page, 'Production Reports');
  await expect(page.getByRole('button', { name: 'View PDF', exact: true })).toBeEnabled();
  expect(
    await page.evaluate(
      () =>
        window.__inventoryRequests.filter(
          (call) =>
            call.method === 'service.report.download' ||
            ['/reports/table', '/reports/prepare', '/reports/generate'].includes(call.params.path),
        ).length,
    ),
  ).toBe(0);
});

test('generated production Reports can be printed, removed from history and restored after restart @unattended', async ({
  page,
}) => {
  await page.goto('/');
  await openServiceWorkflow(page, 'Production Reports');
  const orders = page.getByRole('textbox', { name: 'Sales Orders', exact: true });
  await orders.fill('S');
  await orders.fill('SO1');
  await page.getByRole('button', { name: 'Generate PDF', exact: true }).click();
  await expect(page.getByRole('button', { name: 'View PDF' })).toBeEnabled();
  expect(
    await page.evaluate(
      () =>
        window.__inventoryRequests.filter((call) => call.params.path === '/reports/table').length,
    ),
  ).toBe(1);
  const history = page.getByRole('complementary', { name: 'Report history' });
  const before = await page.evaluate(() =>
    window.__reportFixture('fixture.stats', {}, window.__reportScenario),
  );
  await page.getByRole('button', { name: 'Remove from history' }).click();
  await expect(history.getByRole('button', { name: /PDF · completed/ })).toHaveCount(0);
  await page.reload();
  await openServiceWorkflow(page, 'Production Reports');
  await history.getByText('Removed reports (1)').click();
  await history.getByRole('button', { name: 'Restore' }).click();
  await expect(page.getByRole('button', { name: 'View PDF' })).toBeEnabled();
  expect(
    await page.evaluate(() => window.__reportFixture('fixture.stats', {}, window.__reportScenario)),
  ).toEqual(before);
  await page.getByRole('button', { name: 'Print report', exact: true }).click();
  await expect(page.getByLabel('Report printer')).toContainText(printQueue);
  expect(
    await page.evaluate(() =>
      window.__reportFixture('fixture.print-stats', {}, window.__reportScenario),
    ),
  ).toEqual({ submissions: 0, observations: 0, receipts: 0 });
});

async function startDelayedReport(
  page: Page,
  action: 'Print report' | 'Generate PDF',
  warning = false,
) {
  await page.goto('/');
  await openServiceWorkflow(page, 'Production Reports');
  await page.getByRole('textbox', { name: 'Sales Orders', exact: true }).fill('SO1');
  const button = page.getByRole('button', { name: action, exact: true });
  await expect(button).toBeEnabled();
  await page.evaluate((warning) => {
    window.__reportScenario.hold = { prepare: true, generate: true };
    window.__reportScenario.warning = warning;
  }, warning);
  await button.click();
  await expect(
    page.getByRole('region', { name: 'Selected Report' }).getByRole('heading'),
  ).toContainText('Preparation');
}

async function releaseReportPhase(page: Page, operation: 'prepare' | 'generate') {
  await page.evaluate((operation) => {
    window.__reportScenario.hold![operation] = false;
  }, operation);
}

async function reportCounts(page: Page) {
  return page.evaluate(() => ({
    prepared: window.__inventoryRequests.filter((call) => call.params.path === '/reports/prepare')
      .length,
    generated: window.__inventoryRequests.filter((call) => call.params.path === '/reports/generate')
      .length,
    printed: window.__inventoryRequests.filter(
      (call) => call.method === 'service.report.print.submit',
    ).length,
  }));
}

for (const action of ['Print report', 'Generate PDF'] as const) {
  test(`delayed Report preparation and generation complete the original ${action} action @unattended`, async ({
    page,
  }) => {
    await startDelayedReport(page, action);
    const selected = page.getByRole('region', { name: 'Selected Report' });
    await expect(selected.getByText(/Report work is running/)).toBeVisible();
    expect(await reportCounts(page)).toEqual({ prepared: 1, generated: 0, printed: 0 });
    await releaseReportPhase(page, 'prepare');
    await expect(selected.getByRole('heading')).toContainText('PDF');
    await expect(selected.getByText(/Report work is running/)).toBeVisible();
    await expect(selected.getByLabel('Report printer')).toHaveCount(0);
    await releaseReportPhase(page, 'generate');
    await expect(selected.getByRole('button', { name: 'View PDF' })).toBeEnabled();
    if (action === 'Print report') {
      await expect(selected.getByLabel('Report printer')).toContainText(printQueue);
      await expect(selected.getByLabel('Report printer')).toBeFocused();
    } else {
      await expect(selected.getByLabel('Report printer')).toHaveCount(0);
    }
    expect(await reportCounts(page)).toEqual({ prepared: 1, generated: 1, printed: 0 });
  });
}

test('delayed Print report keeps source warnings explicit and continues after acknowledgement', async ({
  page,
}) => {
  await startDelayedReport(page, 'Print report', true);
  await releaseReportPhase(page, 'prepare');
  const proceed = page.getByRole('button', { name: 'Generate original PDF' });
  await expect(proceed).toBeVisible();
  await expect(proceed).toBeDisabled();
  expect(await reportCounts(page)).toEqual({ prepared: 1, generated: 0, printed: 0 });
  await page.getByRole('checkbox', { name: /I have reviewed that warning/ }).check();
  await proceed.click();
  await expect(
    page.getByRole('region', { name: 'Selected Report' }).getByRole('heading'),
  ).toContainText('PDF');
  await releaseReportPhase(page, 'generate');
  await expect(page.getByLabel('Report printer')).toContainText(printQueue);
  expect(await reportCounts(page)).toEqual({ prepared: 1, generated: 1, printed: 0 });
});

test('leaving Reports cancels delayed Print continuation even after returning to the same preparation', async ({
  page,
}) => {
  await startDelayedReport(page, 'Print report');
  await openServiceWorkflow(page, 'Inventory');
  await releaseReportPhase(page, 'prepare');
  await releaseReportPhase(page, 'generate');
  await openServiceWorkflow(page, 'Production Reports');
  const proceed = page.getByRole('button', { name: 'Generate original PDF' });
  await expect(proceed).toBeEnabled();
  expect(await reportCounts(page)).toEqual({ prepared: 1, generated: 0, printed: 0 });
  await proceed.click();
  await expect(page.getByRole('button', { name: 'View PDF' })).toBeEnabled();
  await expect(page.getByLabel('Report printer')).toHaveCount(0);
  expect(await reportCounts(page)).toEqual({ prepared: 1, generated: 1, printed: 0 });
});

test('switching report history while the PDF is running cancels its printer chooser', async ({
  page,
}) => {
  await startDelayedReport(page, 'Print report');
  await releaseReportPhase(page, 'prepare');
  const selected = page.getByRole('region', { name: 'Selected Report' });
  await expect(selected.getByRole('heading')).toContainText('PDF');
  const history = page.getByRole('complementary', { name: 'Report history' });
  await history.getByText('Previous calculations').click();
  await history.getByRole('button', { name: /Table · completed/ }).click();
  await expect(selected.getByRole('heading')).toContainText('Table');
  await history.getByRole('button', { name: /PDF · (running|queued)/ }).click();
  await releaseReportPhase(page, 'generate');
  await expect(selected.getByRole('button', { name: 'View PDF' })).toBeEnabled();
  await expect(selected.getByLabel('Report printer')).toHaveCount(0);
  expect(await reportCounts(page)).toEqual({ prepared: 1, generated: 1, printed: 0 });
});

async function openPrintableReport(page: Page) {
  await openServiceWorkflow(page, 'Production Reports');
  await page.getByRole('textbox', { name: 'Sales Orders', exact: true }).fill('SO1');
  await page.getByRole('button', { name: 'Print report', exact: true }).click();
  return page.getByRole('region', { name: 'Print verified Report' });
}

async function readyReportPrint(page: Page) {
  await page.goto('/');
  const panel = await openPrintableReport(page);
  await expect(panel.getByRole('combobox', { name: 'Report printer' })).toContainText(printQueue);
  await panel.getByRole('combobox', { name: 'Report printer' }).selectOption(printQueue);
  await expect(panel.getByRole('button', { name: 'Send to printer', exact: true })).toBeDisabled();
  await panel.getByRole('checkbox', { name: /This queue accepts direct PDF/ }).check();
  return panel;
}

test('Settings Printing keeps workstation preferences through restart and Report still requires explicit print confirmation @unattended', async ({
  page,
}) => {
  await page.goto('/');
  const openPrinting = async () => {
    await openServiceWorkflow(page, 'Settings');
    await page.getByRole('button', { name: 'Printing', exact: true }).click();
  };
  await openPrinting();
  await expect(page.getByRole('group', { name: 'Production Reports', exact: true })).toBeVisible();
  for (const [workflow, copies] of [
    ['Book', '2'],
    ['Report', '3'],
    ['Work Order', '4'],
  ]) {
    await page
      .getByLabel(workflow + ' preferred printer', { exact: true })
      .selectOption(printQueue);
    await page.getByLabel(workflow + ' default copies', { exact: true }).fill(copies);
  }
  await page.getByRole('button', { name: 'Save print preferences', exact: true }).click();
  await expect(
    page.getByText('Print preferences saved on this workstation.', { exact: true }),
  ).toBeVisible();
  await page.reload();
  await openPrinting();
  for (const [workflow, copies] of [
    ['Book', '2'],
    ['Report', '3'],
    ['Work Order', '4'],
  ]) {
    await expect(page.getByLabel(workflow + ' preferred printer', { exact: true })).toHaveValue(
      printQueue,
    );
    await expect(page.getByLabel(workflow + ' default copies', { exact: true })).toHaveValue(
      copies,
    );
  }
  const panel = await openPrintableReport(page);
  await expect(panel.getByRole('combobox', { name: 'Report printer' })).toHaveValue(printQueue);
  await expect(panel.getByRole('spinbutton', { name: 'Report copies' })).toHaveValue('3');
  await expect(
    panel.getByRole('checkbox', { name: /This queue accepts direct PDF/ }),
  ).not.toBeChecked();
  await expect(panel.getByRole('button', { name: 'Send to printer', exact: true })).toBeDisabled();
});

test('reports reconcile a lost print receipt on reopen without another submission', async ({
  page,
}, info) => {
  const panel = await readyReportPrint(page);
  expect(
    await page.evaluate(() =>
      window.__reportFixture('fixture.print-stats', {}, window.__reportScenario),
    ),
  ).toEqual({ submissions: 0, observations: 0, receipts: 0 });
  await page.evaluate(() => {
    window.__reportScenario.losePrintReply = true;
  });
  await panel.getByRole('button', { name: 'Send to printer', exact: true }).click();
  await expect(panel.getByRole('button', { name: 'Recover print request' })).toBeVisible();
  expect(
    await page.evaluate(() =>
      window.__reportFixture('fixture.print-stats', {}, window.__reportScenario),
    ),
  ).toEqual({ submissions: 1, observations: 0, receipts: 1 });
  await page.reload();
  await openServiceWorkflow(page, 'Production Reports');
  const reopened = page.getByRole('region', { name: 'Print verified Report' });
  await expect(
    reopened
      .getByRole('list', { name: 'Windows print receipts' })
      .getByText(/Submitted to Windows/),
  ).toBeVisible();
  await expect(reopened.getByRole('button', { name: 'Recover print request' })).toHaveCount(0);
  expect(
    await page.evaluate(
      () =>
        window.__inventoryRequests.filter(
          (call) =>
            call.method === 'service.report.print.submit' ||
            call.method === 'service.report.print.observe',
        ).length,
    ),
  ).toBe(0);
  expect(
    await page.evaluate(() =>
      window.__reportFixture('fixture.print-stats', {}, window.__reportScenario),
    ),
  ).toEqual({ submissions: 1, observations: 0, receipts: 1 });
  await reopened.getByRole('heading', { name: 'Print production report' }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('print-reopened-1200.png') });
});

test('reports observe uncertain printing and require explicit linked duplicate review for another copy', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 800, height: 700 });
  const panel = await readyReportPrint(page);
  await page.evaluate(() => {
    window.__reportScenario.printState = 'uncertain';
  });
  await panel.getByRole('button', { name: 'Send to printer', exact: true }).click();
  await expect(
    panel.getByRole('list', { name: 'Windows print receipts' }).getByText(/Submission uncertain/),
  ).toBeVisible();
  const original = await page.evaluate(
    () =>
      window.__inventoryRequests.findLast((call) => call.method === 'service.report.print.submit')!
        .params,
  );
  await expect(
    panel.getByRole('button', { name: 'Print another copy', exact: true }),
  ).toBeDisabled();
  await page.evaluate(() => {
    window.__reportScenario.spoolMissing = true;
  });
  await panel.getByRole('button', { name: 'Check Windows queue' }).click();
  await expect(panel.getByText(/Its output cannot be inferred/)).toBeVisible();
  expect(
    await page.evaluate(() =>
      window.__reportFixture('fixture.print-stats', {}, window.__reportScenario),
    ),
  ).toEqual({ submissions: 1, observations: 1, receipts: 1 });
  expect(await panel.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await panel.getByRole('heading', { name: 'Print production report' }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('print-uncertain-800.png') });
  await panel.getByRole('spinbutton', { name: 'Report copies' }).fill('2');
  await panel.getByRole('checkbox', { name: /Another print may produce duplicate copies/ }).check();
  await page.evaluate(() => {
    window.__reportScenario.printState = 'submitted';
  });
  await panel.getByRole('button', { name: 'Print another copy', exact: true }).click();
  await expect(
    panel.getByRole('list', { name: 'Windows print receipts' }).locator('li'),
  ).toHaveCount(2);
  const next = await page.evaluate(
    () =>
      window.__inventoryRequests.findLast((call) => call.method === 'service.report.print.submit')!
        .params,
  );
  expect(next.submission_id).not.toBe(original.submission_id);
  expect(next.replaces).toBe(original.submission_id);
  expect(next.copies).toBe(2);
  expect(next.duplicate_risk_confirmed).toBe(true);
  expect(next.device_id).toBe(original.device_id);
  expect(next.selection).toEqual(original.selection);
  expect(
    await page.evaluate(() =>
      window.__reportFixture('fixture.print-stats', {}, window.__reportScenario),
    ),
  ).toEqual({ submissions: 2, observations: 1, receipts: 2 });
  await panel.getByRole('list', { name: 'Windows print receipts' }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('print-linked-receipts-800.png') });
});

test('reports keep print recovery and queue observation available when the local PDF is missing', async ({
  page,
}) => {
  const panel = await readyReportPrint(page);
  await page.evaluate(() => {
    window.__reportScenario.losePrintReply = true;
  });
  await panel.getByRole('button', { name: 'Send to printer', exact: true }).click();
  await expect(panel.getByRole('button', { name: 'Recover print request' })).toBeVisible();
  await page.evaluate(() =>
    window.__reportFixture('fixture.drop-report-copy', {}, window.__reportScenario),
  );
  await page.reload();
  await openServiceWorkflow(page, 'Production Reports');
  await expect(page.getByRole('button', { name: 'View PDF', exact: true })).toBeEnabled();
  const recovered = page.getByRole('region', { name: 'Print verified Report' });
  await expect(
    recovered
      .getByRole('list', { name: 'Windows print receipts' })
      .getByText(/Submitted to Windows/),
  ).toBeVisible();
  await expect(
    recovered.getByRole('button', { name: 'Print another copy', exact: true }),
  ).toBeDisabled();
  await recovered.getByRole('button', { name: 'Check Windows queue' }).click();
  expect(
    await page.evaluate(() =>
      window.__reportFixture('fixture.print-stats', {}, window.__reportScenario),
    ),
  ).toEqual({ submissions: 1, observations: 1, receipts: 1 });
});

test('reports require a new duplicate acknowledgement when refreshed history changes its parent', async ({
  page,
}) => {
  const panel = await readyReportPrint(page);
  await panel.getByRole('button', { name: 'Send to printer', exact: true }).click();
  const duplicate = panel.getByRole('checkbox', {
    name: /Another print may produce duplicate copies/,
  });
  await duplicate.check();
  await expect(
    panel.getByRole('button', { name: 'Print another copy', exact: true }),
  ).toBeEnabled();
  const parent = await page.evaluate(() =>
    window.__reportFixture('fixture.other-window-print', {}, window.__reportScenario),
  );
  await panel.getByRole('button', { name: 'Check print history' }).click();
  await expect(panel.getByRole('combobox', { name: 'Previous Report submission' })).toHaveValue(
    String(parent),
  );
  await expect(duplicate).not.toBeChecked();
  await expect(
    panel.getByRole('button', { name: 'Print another copy', exact: true }),
  ).toBeDisabled();
  expect(
    await page.evaluate(() =>
      window.__reportFixture('fixture.print-stats', {}, window.__reportScenario),
    ),
  ).toEqual({ submissions: 2, observations: 0, receipts: 2 });
});

test('Book review shows the selected packet components and their captured quantities @unattended', async ({
  page,
}) => {
  await page.goto('/');
  await openServiceWorkflow(page, 'Book Builder');
  await page.getByLabel('Find by order, customer or part').fill('demo');
  await page.getByRole('checkbox', { name: 'Select Sales Order SO2' }).check();
  await page.getByRole('checkbox', { name: 'Select Sales Order SO1' }).check();
  await page.getByLabel('Line items for SO1').click();
  await expect(page.getByText('KIT-TEST · Mounting kit')).toBeVisible();
  await expect(page.getByLabel('Order or part numbers')).toHaveValue('SO2, SO1');
  const components = page.getByRole('region', { name: 'Book components' });
  const frame = components.getByRole('row').filter({ hasText: 'Welded frame' });
  const bracket = components.getByRole('row').filter({ hasText: 'Cut bracket' });
  await expect(frame.getByText('FAB', { exact: true })).toBeVisible();
  await expect(bracket).toHaveText(/FAB-001Cut bracketCNC Plasma22112.5 days/);
  await expect(bracket.locator('.service-part-type')).toHaveCSS('--part-type-color', '#123456');
  await expect(components.getByRole('button', { name: /Edit type or lead time/ })).toHaveCount(0);
  const disclosure = frame.getByRole('button', { name: /components of ASSY-FRAME/ });
  await disclosure.focus();
  await disclosure.press('Space');
  await expect(disclosure).toBeFocused();
  await expect(disclosure).toHaveAttribute('aria-expanded', 'false');
  await expect(bracket).toHaveCount(0);
  await expect(frame).toBeVisible();
  await disclosure.press('Enter');
  await expect(bracket).toBeVisible();
  await page.getByLabel('Order or part numbers').fill('SO2');
  await expect(components).toHaveCount(0);
});

bookReadyCases(openAdministratorInventory);
bookPartTypeSelectionCases(openAdministratorInventory);
serviceNavigationCases();
if (process.env.COMPANION_GUIDE_REHEARSE === '1') guideRecordingCases('rehearse');
else if (process.env.COMPANION_GUIDE_CAPTURE === '1') guideRecordingCases('record');
else if (process.env.COMPANION_DETACHED_RESULTS && process.env.COMPANION_DETACHED_LESSON)
  verifyOneGuidePlayback(process.env.COMPANION_DETACHED_LESSON);
workspacePresentationCases();
workspaceSidebarCases();
optionalSystemsCases();
procedureInsightsCases();
procedureComparisonCases();
procedureFeedbackCases();
procedureSourceCases();
procedureManualCases();
kanbanBatchCases();
procedureLayoutCases();
procedureBrandCases();
linkedStepCases();
controlledIntakeCases();
skillsCases();
skillsBoardCases();
pickBackCases();
userSettingsCases(useNestedBookParts);
workspaceBackCases(openAdministratorInventory, useNestedBookParts);
purchasingMrpCases();
purchasingSharedStatusCases();

async function useNestedBookParts(page: Page) {
  await page.evaluate(() => {
    window.__bookComponentFixture = (path) => {
      const parts = ['FRAME', 'FAB-002', 'FAB-001'];
      return {
        total: 1,
        component_count: 3,
        shortage_count: 3,
        work_order_count: 2,
        rows: [
          {
            part_number: parts[path.length],
            description: ['Main frame', 'Inner bracket', 'Cut plate'][path.length],
            ticket_type: ['WELD', 'ASSEMBLY', 'CNC Plasma'][path.length],
            has_children: path.length < 2,
            qty_per: 1,
            qty_required: 1,
            on_hand: 0,
            net_needed: 1,
            lead_days: 2,
            can_force_work_order: false,
          },
        ],
      };
    };
  });
}

test('Book cancels a nested part type draft and preserves the captured review and warning acceptance @unattended', async ({
  page,
}) => {
  await openAdministratorInventory(page);
  await useNestedBookParts(page);

  await openServiceWorkflow(page, 'Book Builder');
  await page.getByRole('checkbox', { name: 'Select Sales Order SO1' }).check();
  const review = page.getByRole('region', { name: 'Reviewed units' });
  const tree = page.getByRole('region', { name: 'Book components' });
  const inner = tree.getByRole('button', { name: /components of FAB-002/ });
  const leaf = tree.getByRole('button', { name: 'Change type for FAB-001', exact: true });
  const caption = '3 component rows in this Book · 3 short · 2 Work Orders';
  await expect(tree).toContainText(caption);
  await expect(inner).toHaveAttribute('aria-expanded', 'false');
  await inner.click();
  await expect(leaf).toHaveText('CNC Plasma');
  await expect(tree).toContainText(caption);
  const warning = page.getByLabel('I accept these warnings');
  await warning.check();
  const build = review.getByRole('button', { name: 'Build PDF', exact: true });
  await expect(build).toBeEnabled();
  const requests = () =>
    page.evaluate(() =>
      window.__inventoryRequests
        .filter(
          (r) =>
            r.params.path === '/books/prepare' ||
            r.params.path === '/books/generate' ||
            r.params.path?.startsWith('/policy/'),
        )
        .map((r) => ({ path: r.params.path, id: r.params.commandId, body: r.params.body })),
    );
  const original = await requests();
  expect(original).toHaveLength(1);
  expect(original[0].path).toBe('/books/prepare');
  await leaf.click();
  const classification = page.getByRole('combobox', { name: 'Part classification', exact: true });
  await expect(classification).toBeFocused();
  await classification.selectOption('FAB');
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Close policy editor', exact: true })
    .click();
  await expect(inner).toHaveAttribute('aria-expanded', 'true');
  await expect(leaf).toHaveText('CNC Plasma');
  await expect(leaf).toBeFocused();
  await expect(warning).toBeChecked();
  await expect(build).toBeEnabled();
  await expect(review).toContainText('Policy revision 1');
  await expect(page.getByLabel('Order or part numbers')).toHaveValue('SO1');
  expect(await requests()).toEqual(original);
});

for (const selectionAfterLoss of ['original', 'cleared', 'different'] as const) {
  test(`Book recovers a lost component type change with the ${selectionAfterLoss} selection @unattended`, async ({
    page,
  }) => {
    await openAdministratorInventory(page);

    await openServiceWorkflow(page, 'Book Builder');
    const components = page.getByRole('region', { name: 'Book components' });
    let otherJob = '';
    if (selectionAfterLoss === 'different') {
      await page.getByRole('checkbox', { name: 'Select Sales Order SO2' }).check();
      await expect(components).toContainText('UTLN-OTHER');
      otherJob = await page.evaluate(() =>
        window.__inventoryRequests
          .find((r) => r.params.path === '/books/prepare')!
          .params.commandId.replaceAll('-', ''),
      );
      await page.getByRole('button', { name: 'Clear selection', exact: true }).click();
    }
    await page.getByRole('checkbox', { name: 'Select Sales Order SO1' }).check();
    await page.getByLabel('I accept these warnings').check();
    await components.getByRole('button', { name: 'Change type for FAB-001', exact: true }).click();
    await page.getByLabel('Part classification', { exact: true }).selectOption('FAB');
    await page.evaluate(() => {
      window.__inventoryScenario.loseWrite = true;
    });
    await page.getByRole('button', { name: 'Apply change', exact: true }).click();
    const retry = page.getByRole('button', { name: 'Retry same change', exact: true });
    await expect(retry).toBeVisible();
    await page
      .getByRole('dialog')
      .getByRole('button', { name: 'Close policy editor', exact: true })
      .click();
    await expect(
      components.getByRole('button', { name: 'Find FAB-001 in Inventory' }),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'Build PDF', exact: true })).toBeDisabled();
    const text = page.getByLabel('Order or part numbers');
    if (selectionAfterLoss !== 'original') {
      await page.getByRole('button', { name: 'Clear selection', exact: true }).click();
      if (selectionAfterLoss === 'different') {
        await page.getByRole('button', { name: 'Book history', exact: true }).click();
        const history = page.getByRole('region', { name: 'Book history', exact: true });
        await history.getByLabel('Reopen a Book job').fill(otherJob);
        await history.getByRole('button', { name: 'Open job' }).click();
        await expect(components).toContainText('UTLN-OTHER');
      }
    }
    await openServiceWorkflow(page, 'Inventory');
    await retry.click();
    await expect(retry).toHaveCount(0);
    await openServiceWorkflow(page, 'Book Builder');
    const expected = { original: 'SO1', different: 'SO2', cleared: '' }[selectionAfterLoss];
    await expect(text).toHaveValue(expected);
    if (selectionAfterLoss === 'different') await expect(components).toContainText('UTLN-OTHER');
    else if (selectionAfterLoss === 'cleared') await expect(components).toHaveCount(0);
    if (selectionAfterLoss === 'original') {
      await expect(
        components.getByRole('button', { name: 'Change type for FAB-001', exact: true }),
      ).toHaveText('FAB');
    }
    const writes = await page.evaluate(() =>
      window.__inventoryRequests
        .filter((r) => r.params.path === '/policy/classifications')
        .map((r) => ({ id: r.params.commandId, body: r.params.body })),
    );
    expect(writes).toHaveLength(2);
    expect(writes[1]).toEqual(writes[0]);
    expect(
      await page.evaluate(() =>
        window.__inventoryRequests
          .filter((r) => ['/books/prepare', '/books/generate'].includes(r.params.path))
          .map((r) => r.params.path),
      ),
    ).toEqual(
      selectionAfterLoss !== 'cleared' ? ['/books/prepare', '/books/prepare'] : ['/books/prepare'],
    );
  });
}

test('Book component links open the exact Inventory part and preserve the expanded review @unattended', async ({
  page,
  context,
}, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], {
    origin: new URL(page.url()).origin,
  });
  await useNestedBookParts(page);
  await page.getByRole('textbox', { name: 'Search inventory' }).fill('FAB-020');
  await expect(page.getByText('Showing 1 of 1 parts', { exact: true })).toBeVisible();
  await openServiceWorkflow(page, 'Book Builder');
  await page.getByRole('checkbox', { name: 'Select Sales Order SO1' }).check();
  const book = page.getByRole('region', { name: 'Book components' });
  await expect(book.getByRole('button', { name: 'Find FRAME in Inventory' })).toBeVisible();
  const parent = book.getByRole('button', { name: /components of FAB-002/ });
  const leaf = book.getByRole('button', { name: 'Find FAB-001 in Inventory' });
  await expect(parent).toHaveAttribute('aria-expanded', 'false');
  await parent.focus();
  await parent.press('Enter');
  await expect(parent).toHaveAttribute('aria-expanded', 'true');
  await expect(book.getByRole('button', { name: 'Find FAB-002 in Inventory' })).toBeVisible();
  await expect(leaf).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('book-builder-desktop-0.1.5.png') });
  await book.getByRole('button', { name: 'Copy part number FAB-001' }).click();
  await expect(book.getByRole('status')).toHaveText('Copied FAB-001.');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('FAB-001');
  await leaf.focus();
  await leaf.press('Enter');
  await expect(
    page
      .getByLabel('Part details', { exact: true })
      .getByRole('heading', { name: 'FAB-001', exact: true }),
  ).toBeVisible();
  await expect(page.getByText('Showing 1 of 1 parts', { exact: true })).toBeVisible();
  const query = await page.evaluate(() =>
    JSON.parse(
      window.__inventoryRequests.findLast((call) => call.params.path === '/inventory/query')!.params
        .body,
    ),
  );
  expect(query.column_filters).toEqual({ partno: { type: 'set', values: ['FAB-001'] } });
  await openServiceWorkflow(page, 'Book Builder');
  await expect(leaf).toBeVisible();
  await expect(parent).toHaveAttribute('aria-expanded', 'true');
  expect(
    await page.evaluate(
      () =>
        window.__inventoryRequests.filter((call) => call.params.path === '/books/prepare').length,
    ),
  ).toBe(1);
});

test('Book keeps repeated subassemblies independent and pages by their captured position @unattended', async ({
  page,
}) => {
  await page.goto('/');
  await page.evaluate(() => {
    window.__bookComponentFixture = (path, offset) => {
      function component(part: string, description: string, type: string, hasChildren = false) {
        return {
          part_number: part,
          description,
          ticket_type: type,
          has_children: hasChildren,
          qty_per: 1,
          qty_required: 0.375,
          on_hand: 0.125,
          net_needed: 0.25,
          lead_days: null,
          can_force_work_order: type === 'WELD',
        };
      }
      let rows;
      if (!path.length) {
        rows = [
          component('LEFT', 'Left frame', 'ASSEMBLY', true),
          component('RIGHT', 'Right frame', 'ASSEMBLY', true),
        ];
      } else if (path.length === 1) {
        const side = path[0] === 0 ? 'left' : 'right';
        rows = [component('SHARED', `Shared weld on ${side}`, 'WELD', true)];
        if (path[0] === 0) {
          for (let i = 1; i < 100; i++) rows.push(component(`PIN-${i}`, 'Pin', 'PURCHASED'));
          rows.push(component('TAIL', 'Last branch', 'WELD', true));
        }
      } else {
        const parent = path.join('/');
        rows = [component('CUT', `Laser cut under ${parent}`, 'CNC Plasma')];
      }
      return { total: rows.length, rows: rows.slice(offset, offset + 100) };
    };
  });
  await openServiceWorkflow(page, 'Book Builder');
  await page.getByRole('checkbox', { name: 'Select Sales Order SO1' }).check();
  const tree = page.getByRole('table', { name: 'Book bill of materials' });
  const left = tree.getByRole('row').filter({ hasText: 'Shared weld on left' });
  const right = tree.getByRole('row').filter({ hasText: 'Shared weld on right' });
  const leftToggle = left.getByRole('button', { name: /components of SHARED/ });
  const rightToggle = right.getByRole('button', { name: /components of SHARED/ });
  await expect(rightToggle).toHaveAttribute('aria-expanded', 'false');
  await leftToggle.focus();
  await leftToggle.press('ArrowRight');
  const cut = tree.getByRole('row').filter({ hasText: 'Laser cut under 0/0' });
  await expect(cut).toBeVisible();
  await expect(cut.getByRole('cell')).toHaveText([
    'Laser cut under 0/0',
    'CNC Plasma',
    '1',
    '0.375',
    '0.125',
    '0.25',
    'Not captured',
    '',
  ]);
  await expect(cut.locator('.service-part-type')).toHaveCSS('--part-type-color', '#123456');
  await expect(rightToggle).toHaveAttribute('aria-expanded', 'false');
  await left.getByRole('checkbox').check();
  await expect(right.getByRole('checkbox')).toBeChecked();
  // A ticket edit creates a distinct Book. Its open branch must fetch its own captured page.
  await expect
    .poll(() =>
      page.evaluate(() => {
        const calls = window.__inventoryRequests.map(({ params }) => params);
        const prepared = calls.findLast(
          (p) =>
            p.path === '/books/prepare' &&
            JSON.parse(p.body).forced_work_order_part_numbers?.includes('SHARED'),
        );
        const id = prepared?.commandId.replaceAll('-', '');
        return (
          !!id &&
          calls.some((p) => {
            if (p.path !== '/books/job-status') return false;
            const body = JSON.parse(p.body);
            return body.job_id === id && body.components?.path?.join('/') === '0/0';
          })
        );
      }),
    )
    .toBe(true);
  await expect(cut).toBeVisible();
  await expect(rightToggle).toHaveAttribute('aria-expanded', 'false');

  await tree.getByRole('button', { name: 'Hide components of LEFT' }).click();
  await expect(cut).toHaveCount(0);
  await expect(right).toBeVisible();
  await tree.getByRole('button', { name: 'View components of LEFT' }).click();
  await expect(cut).toBeVisible();
  await leftToggle.press('ArrowLeft');
  await leftToggle.press('ArrowLeft');
  await expect(tree.getByRole('button', { name: 'Hide components of LEFT' })).toBeFocused();
  await tree.getByRole('button', { name: 'Next components of LEFT' }).click();
  await tree.getByRole('button', { name: 'View components of TAIL' }).click();
  await expect(tree.getByText('Laser cut under 0/100')).toBeVisible();
  await expect(right).toBeVisible();
  await tree.getByRole('button', { name: 'Previous components of LEFT' }).click();
  await expect(left.getByRole('checkbox')).toBeChecked();
  await page.getByRole('button', { name: 'Collapse all', exact: true }).click();
  await expect(tree.locator('tbody tr')).toHaveCount(2);
  await page.getByRole('button', { name: 'Expand top level', exact: true }).click();
  await expect(rightToggle).toHaveAttribute('aria-expanded', 'false');
  await expect(leftToggle).toHaveAttribute('aria-expanded', 'false');
  await page.getByRole('button', { name: 'Expand all', exact: true }).click();
  await expect(tree.getByText('Laser cut under 0/0')).toBeVisible();
  await expect(tree.getByText('Laser cut under 1/0')).toBeVisible();
  await expect(tree.getByText('Laser cut under 0/100')).toHaveCount(0);
  await page.getByRole('button', { name: 'Hide Details', exact: true }).click();
  await expect(tree.getByRole('columnheader', { name: 'Required' })).toHaveCount(0);
  await expect(cut.getByRole('rowheader')).toHaveText('CUT');
  await expect(cut.getByRole('cell')).toHaveText([
    'Laser cut under 0/0',
    'CNC Plasma',
    'Not captured',
    '',
  ]);
  await page.getByRole('button', { name: 'Show Details', exact: true }).click();
  await expect(cut.getByRole('cell', { name: '0.375', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Collapse all', exact: true }).click();
  await expect(tree.locator('tbody tr')).toHaveCount(2);
});

test('Book finds a purchased-classified aerial by part, by open-order description, and by direct entry @unattended', async ({
  page,
}) => {
  await page.goto('/');
  await openServiceWorkflow(page, 'Book Builder');
  await page.getByRole('combobox', { name: 'Select by', exact: true }).selectOption('aerial');
  await page.getByRole('button', { name: 'Search aerials', exact: true }).click();
  const search = page.getByRole('searchbox', { name: 'Find by aerial part number or description' });
  const root = page.getByRole('checkbox', { name: 'Select aerial UVI00042' });
  await search.fill('Zinc');
  await expect(page.getByText('Type more to narrow the list.')).toBeVisible();
  await expect(page.getByText('No matching aerials.')).toHaveCount(0);
  await search.fill('UVI000');
  await expect(root).toBeVisible();
  await search.fill('Fleet');
  await expect(root).toHaveCount(1);
  await expect(page.getByRole('checkbox', { name: 'Select aerial BOLT-406' })).toHaveCount(0);
  await root.check();
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  const preview = page.getByRole('region', { name: 'Reviewed units' });
  await expect(preview).toContainText('UVI00042');
  await page.getByRole('button', { name: 'Clear selection', exact: true }).click();
  await page.getByLabel('Order or part numbers').fill('UVI00042');
  await expect(preview).toContainText('UVI00042');
  expect((await bookPrepareCalls(page)).map((request) => request.body.aerials)).toEqual([
    ['UVI00042'],
    ['UVI00042'],
  ]);
});

test('Aerial search previews the selected match, and Print opens printer choices without dispatch @unattended', async ({
  page,
}) => {
  await page.goto('/');
  await openServiceWorkflow(page, 'Book Builder');
  await page.getByRole('combobox', { name: 'Select by', exact: true }).selectOption('aerial');
  await page.getByRole('button', { name: 'Search aerials', exact: true }).click();
  const search = page.getByRole('searchbox', { name: 'Find by aerial part number or description' });
  await expect(page.getByRole('checkbox', { name: 'Select aerial UTLN-TEST' })).toHaveCount(0);
  await search.fill('UTL');
  await expect(page.getByRole('checkbox', { name: 'Select aerial UTLN-TEST' })).toBeVisible();
  expect(await bookPrepareCalls(page)).toHaveLength(0);
  await page.getByRole('checkbox', { name: 'Select aerial UTLN-TEST' }).check();
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Reviewed units' })).toContainText('UTLN-TEST');
  expect((await bookPrepareCalls(page)).map((r) => r.body.aerials)).toEqual([['UTLN-TEST']]);
  await page.getByLabel('I accept these warnings').check();
  await page.getByRole('button', { name: 'Print', exact: true }).click();
  const printing = page.getByRole('region', { name: 'Print Production Book' });
  await expect(printing.getByRole('combobox', { name: 'Printer', exact: true })).toBeVisible();
  await expect(printing.getByRole('option', { name: 'Book test printer' })).toBeAttached();
  expect(
    await page.evaluate(() =>
      window.__inventoryRequests.some((r) => r.method === 'service.books.print.submit'),
    ),
  ).toBe(false);
});

test('Book coalesces quick selections, shows concise order summaries and keeps line details available @unattended', async ({
  page,
}) => {
  await page.goto('/');
  await openServiceWorkflow(page, 'Book Builder');
  const urgency = page.getByRole('combobox', { name: 'Due status' });
  await urgency.selectOption('OVERDUE');
  await expect(page.getByRole('checkbox', { name: 'Select Sales Order SO2' })).toHaveCount(0);
  await expect(page.getByText('OVERDUE · 2026-10-07')).toBeVisible();
  await urgency.selectOption('NO DATE');
  await expect(page.getByRole('checkbox', { name: 'Select Sales Order SO2' })).toBeVisible();
  await expect(page.getByRole('checkbox', { name: 'Select Sales Order SO1' })).toHaveCount(0);
  await urgency.selectOption('all');
  const details = page.getByLabel('Line items for SO1');
  await expect(page.getByText('KIT-TEST · Mounting kit')).not.toBeVisible();
  await details.click();
  await expect(page.getByText('KIT-TEST · Mounting kit')).toBeVisible();
  await details.click();
  const one = page.getByRole('checkbox', { name: 'Select Sales Order SO1' });
  await one.check();
  await page.getByRole('checkbox', { name: 'Select Sales Order SO2' }).check();
  await one.uncheck();
  await expect(page.getByRole('region', { name: 'Reviewed units' })).toContainText('UTLN-OTHER');
  expect((await bookPrepareCalls(page)).map((r) => r.body.sales_order)).toEqual([['SO2']]);
});

test('Book keeps Sales Orders searchable on the previous Companion service @unattended', async ({
  page,
}) => {
  await page.goto('/');
  await page.evaluate(() => {
    window.__inventoryScenario.legacyOrderDates = true;
  });
  await openServiceWorkflow(page, 'Book Builder');
  await expect(page.getByRole('checkbox', { name: 'Select Sales Order SO1' })).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Due status' })).toBeDisabled();
  await expect(page.getByText('Due dates require the updated Companion service.')).toBeVisible();
  await page.getByRole('searchbox', { name: 'Find by order, customer or part' }).fill('SO2');
  await page.getByRole('checkbox', { name: 'Select Sales Order SO2' }).check();
  await expect(page.getByRole('region', { name: 'Reviewed units' })).toContainText('UTLN-OTHER');
});

test('Book automatically previews an exact typed order and can dismiss an older aerial request across restarts @unattended', async ({
  page,
}) => {
  await page.goto('/');

  const input = page.getByLabel('Order or part numbers');
  const preview = page.getByRole('region', { name: 'Reviewed units' });
  await openServiceWorkflow(page, 'Book Builder');
  await input.fill('SO1');
  await expect(preview).toContainText('UTLN-TEST');
  await page.getByRole('combobox', { name: 'Select by', exact: true }).selectOption('aerial');
  await page.evaluate(() => {
    window.__loseBookPrepareReply = true;
  });
  await input.fill('UJI34159');
  await input.press('Enter');
  const warning = page.getByRole('button', {
    name: 'Dismiss Unconfirmed review for aerial UJI34159',
  });
  await expect(warning).toBeVisible();
  const original = (await bookPrepareCalls(page)).at(-1)!;
  await page.reload();
  await openServiceWorkflow(page, 'Book Builder');
  await warning.click();
  await expect(warning).toHaveCount(0);
  expect(await bookPrepareCalls(page)).toHaveLength(0);
  await page.reload();
  await openServiceWorkflow(page, 'Book Builder');
  await expect(warning).toHaveCount(0);
  await page.getByRole('button', { name: 'Book history', exact: true }).click();
  const history = page.getByRole('region', { name: 'Book history', exact: true });
  await expect(history).toContainText('Unconfirmed review for aerial UJI34159');
  await history.getByRole('button', { name: 'Recover Book preparation' }).click();
  await expect(preview).toContainText('UJI34159');
  expect(await bookPrepareCalls(page)).toEqual([original]);
});

test('Book ignores a slow preview after the selection changes and restores only the latest selection @unattended', async ({
  page,
}) => {
  await page.goto('/');

  await openServiceWorkflow(page, 'Book Builder');
  await page.evaluate(() => {
    window.__holdBookReply = () =>
      new Promise<void>((resolve) => {
        window.__releaseBookReply = resolve;
        delete window.__holdBookReply;
      });
  });
  const first = page.getByRole('checkbox', { name: 'Select Sales Order SO1' });
  await first.check();
  await expect.poll(() => page.evaluate(() => typeof window.__releaseBookReply)).toBe('function');
  await page.getByRole('checkbox', { name: 'Select Sales Order SO2' }).check();
  await first.uncheck();
  await page.evaluate(() => window.__releaseBookReply?.());
  const reviewed = page.getByRole('region', { name: 'Reviewed units' });
  await expect(reviewed).toContainText('UTLN-OTHER');
  expect((await bookPrepareCalls(page)).map((r) => r.body.sales_order)).toEqual([['SO1'], ['SO2']]);
  await page.reload();
  await openServiceWorkflow(page, 'Book Builder');
  await expect(reviewed).toContainText('UTLN-OTHER');
  await expect(page.getByLabel('Order or part numbers')).toHaveValue('SO2');
  expect(await bookPrepareCalls(page)).toHaveLength(0);
});

test('Book Builder keeps options, history and review actions reachable at workstation sizes @unattended', async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await openServiceWorkflow(page, 'Book Builder');
  await expect(page.getByRole('button', { name: 'Review Book', exact: true })).toHaveCount(0);
  await page.getByRole('checkbox', { name: 'Select Sales Order SO1' }).check();
  const options = page.getByRole('button', { name: 'Book options' });
  await options.click();
  await page.getByLabel('Production Orders Report', { exact: true }).check();
  await options.click();
  await expect(options).toHaveAttribute('aria-expanded', 'false');
  const components = page.getByRole('region', { name: 'Book components' });
  await expect(components.getByText('ASSY-FRAME', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Build PDF' })).toBeDisabled();
  await page.screenshot({ path: testInfo.outputPath('book-builder-desktop.png') });
  await page.setViewportSize({ width: 733, height: 532 });
  await expect(page.getByRole('button', { name: 'Book history' })).toBeVisible();
  await expect(options).toBeVisible();
  await page.getByRole('button', { name: 'Hide selection' }).click();
  await expect(page.getByRole('complementary', { name: 'Book selection' })).toHaveCount(0);
  await page.getByLabel('I accept these warnings').check();
  await expect(page.getByRole('button', { name: 'Build PDF' })).toBeEnabled();
  await page.screenshot({ path: testInfo.outputPath('book-builder-small.png') });
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);
  await page.getByRole('button', { name: 'Book history' }).click();
  const history = page.getByRole('region', { name: 'Book history', exact: true });
  await expect(history.getByLabel('Reopen a Book job')).toBeVisible();
  const job = await history.locator('code').innerText();
  await history.getByLabel('Reopen a Book job').fill(job);
  await history.getByRole('button', { name: 'Open job' }).click();
  await expect(components.getByText('ASSY-FRAME', { exact: true })).toBeVisible();
  await expect(page.getByLabel('I accept these warnings')).not.toBeChecked();
});

test('Book review keeps a long missing-drawings list reachable and requires acknowledgement @unattended', async ({
  page,
}) => {
  await page.setViewportSize({ width: 733, height: 532 });
  await page.goto('/');
  await page.evaluate(() => {
    window.__bookMissingDrawings = Array.from(
      { length: 64 },
      (_, index) => `DRAWING-${String(index + 1).padStart(3, '0')}`,
    );
  });
  await openServiceWorkflow(page, 'Book Builder');
  await page.getByRole('checkbox', { name: 'Select Sales Order SO1' }).check();
  const summary = page.getByText('64 missing drawings', { exact: true });
  const missing = page.getByRole('list', { name: 'Parts with missing drawings' });
  const build = page.getByRole('button', { name: 'Build PDF', exact: true });
  const acknowledgement = page.getByLabel('I accept these warnings');
  await expect(summary).toBeVisible();
  await expect(missing).toBeHidden();
  await expect(build).toBeDisabled();
  await summary.focus();
  await summary.press('Enter');
  await expect(missing.getByRole('listitem')).toHaveCount(64);
  await expect(missing.getByRole('listitem').last()).toHaveText('DRAWING-064');
  await expect
    .poll(() => missing.evaluate((list) => list.scrollHeight > list.clientHeight))
    .toBe(true);
  await missing.focus();
  await missing.press('End');
  await expect(missing.getByRole('listitem').last()).toBeInViewport({ ratio: 1 });
  await expect(acknowledgement).not.toBeChecked();
  await expect(build).toBeDisabled();
  await summary.click();
  await expect(missing).toBeHidden();
  await expect(build).toBeDisabled();
  await acknowledgement.check();
  await expect(build).toBeEnabled();
});

test('Book review requires a fresh order selection if the source changed @unattended', async ({
  page,
}) => {
  await page.goto('/');
  await openServiceWorkflow(page, 'Book Builder');
  await page.getByRole('checkbox', { name: 'Select Sales Order SO1' }).check();
  await page.evaluate(() => {
    window.__inventoryScenario.generation = 'c'.repeat(64);
  });
  await expect(page.getByRole('alert')).toContainText('Open orders changed');
  await expect(page.getByRole('checkbox', { name: 'Select Sales Order SO1' })).not.toBeChecked();
  expect(
    await page.evaluate(() =>
      window.__inventoryRequests.some((request) => request.params.path === '/books/prepare'),
    ),
  ).toBe(false);
});

async function bookPrepareCalls(page: Page) {
  return page.evaluate(() =>
    window.__inventoryRequests
      .filter((call) => call.params.path === '/books/prepare')
      .map((call) => ({ commandId: call.params.commandId, body: JSON.parse(call.params.body) })),
  );
}

test('two Book windows reserve one preparation for the same order @unattended', async ({
  page,
  context,
}) => {
  const windows = [page, await context.newPage()];
  await Promise.all(
    windows.map(async (desktop) => {
      await desktop.goto('/');
      await openServiceWorkflow(desktop, 'Book Builder');
      await expect(desktop.getByRole('checkbox', { name: 'Select Sales Order SO1' })).toBeEnabled();
      await desktop.evaluate(() => {
        window.__loseBookPrepareReply = true;
      });
    }),
  );

  const admission = 'pcmrp-service:v1:11111111-1111-4111-8111-111111111111:book-admission';
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.exposeFunction('__waitForBookAdmissionTest', () => gate);
  const locks = () =>
    page.evaluate(async (name) => {
      const snapshot = await navigator.locks.query();
      return {
        held: snapshot.held?.filter((lock) => lock.name === name).length,
        queued: snapshot.pending?.filter((lock) => lock.name === name).length,
      };
    }, admission);
  try {
    // Both independent windows must reach the real admission lock before either can submit.
    await page.evaluate((name) => {
      void navigator.locks.request(name, () => window.__waitForBookAdmissionTest());
    }, admission);
    await expect.poll(locks).toEqual({ held: 1, queued: 0 });
    await Promise.all(
      windows.map((desktop) =>
        desktop.getByRole('checkbox', { name: 'Select Sales Order SO1', exact: true }).check(),
      ),
    );
    await expect.poll(locks).toEqual({ held: 1, queued: 2 });
  } finally {
    release();
  }
  const recovery = (desktop: Page) =>
    desktop.getByRole('button', { name: 'Recover Book preparation' });
  for (const desktop of windows) {
    await expect(recovery(desktop)).toBeEnabled();
    await desktop.evaluate(() => {
      window.__loseBookPrepareReply = false;
    });
  }
  const calls = await Promise.all(windows.map(bookPrepareCalls));
  expect(calls.flat()).toHaveLength(1);
  const other = windows[calls[0].length ? 1 : 0];
  await recovery(other).click();
  for (const desktop of windows) await expect(recovery(desktop)).toHaveCount(0);
  expect((await bookPrepareCalls(other)).at(-1)).toEqual(calls.flat()[0]);
});

test('Book Clear selection keeps an unconfirmed preparation recoverable without locking a different order @unattended', async ({
  page,
}) => {
  await page.goto('/');

  const inputs = page.getByLabel('Order or part numbers');
  const search = page.getByRole('searchbox', { name: 'Find by order, customer or part' });
  const selection = page.getByRole('region', { name: 'Reviewed units' });
  const recover = page.getByRole('button', { name: 'Recover Book preparation' });
  const clear = page.getByRole('button', { name: 'Clear selection', exact: true });
  await openServiceWorkflow(page, 'Book Builder');
  await search.fill('SO1');
  await page.getByRole('checkbox', { name: 'Select Sales Order SO1' }).check();
  await expect(selection.getByRole('heading', { name: 'UTLN-TEST' })).toBeVisible();
  const [first] = await bookPrepareCalls(page);
  await page.evaluate(() => {
    window.__loseBookPrepareReply = true;
  });
  await page.getByRole('button', { name: 'Book options' }).click();
  await page.getByLabel('BOM comments', { exact: true }).check();
  await expect(recover).toBeEnabled();
  await expect(selection).toHaveCount(0);
  const [, pending] = await bookPrepareCalls(page);
  await page
    .getByRole('button', { name: /Dismiss Unconfirmed review for sales order SO1/ })
    .click();
  await expect(recover).toHaveCount(0);
  await page.getByRole('button', { name: 'Book history', exact: true }).click();
  await expect(recover).toBeVisible();
  expect(pending.commandId).not.toBe(first.commandId);
  await expect(clear).toBeEnabled();
  await clear.click();
  await expect(inputs).toHaveValue('');
  await expect(search).toHaveValue('');
  await expect(selection).toHaveCount(0);
  await expect(page.getByRole('checkbox', { name: 'Select Sales Order SO2' })).toBeEnabled();
  await expect(recover).toBeEnabled();
  expect(await bookPrepareCalls(page)).toHaveLength(2);

  await page.reload();
  await openServiceWorkflow(page, 'Book Builder');
  await expect(recover).toHaveCount(0);
  await page.getByRole('button', { name: 'Book history', exact: true }).click();
  await expect(recover).toBeEnabled();
  await expect(page.getByRole('checkbox', { name: 'Select Sales Order SO1' })).toBeEnabled();
  await expect(selection).toHaveCount(0);
  await expect(inputs).toHaveValue('');
  // An equivalent direct entry must not bypass the unresolved picker request.
  await inputs.fill('SO1');
  await inputs.press('Enter');
  await expect(page.getByRole('heading', { name: 'Preview awaiting confirmation' })).toBeVisible();
  expect(await bookPrepareCalls(page)).toHaveLength(0);
  await inputs.fill('');
  await page.getByRole('checkbox', { name: 'Select Sales Order SO2' }).check();
  await expect(selection.getByRole('heading', { name: 'UTLN-OTHER' })).toBeVisible();
  const distinct = await bookPrepareCalls(page);
  expect(distinct).toHaveLength(1);
  expect(distinct[0].body.sales_order).toEqual(['SO2']);
  await expect(recover).toBeEnabled();
  await recover.click();
  await expect(recover).toHaveCount(0);
  const replay = (await bookPrepareCalls(page)).at(-1)!;
  expect(replay).toEqual(pending);
  await expect(inputs).toHaveValue('SO1');
  await expect(selection.getByRole('heading', { name: 'UTLN-TEST' })).toBeVisible();
  await expect(page.getByLabel('I accept these warnings')).not.toBeChecked();

  const history = page.getByRole('region', { name: 'Book history', exact: true });
  const savedId = first.commandId.replaceAll('-', '');
  await history.getByLabel('Reopen a Book job').fill(savedId);
  await history.getByRole('button', { name: 'Open job' }).click();
  await expect(selection.getByRole('heading', { name: 'UTLN-TEST' })).toBeVisible();
  await expect(inputs).toHaveValue('SO1');
  await expect(history.locator('code')).toHaveText(savedId);
});

test('Book Clear selection resets the picker, forced parts and active review while retaining history @unattended', async ({
  page,
}) => {
  await page.goto('/');

  const input = page.getByLabel('Order or part numbers');
  const search = page.getByRole('searchbox', { name: 'Find by order, customer or part' });
  const order = page.getByRole('checkbox', { name: 'Select Sales Order SO1' });
  await openServiceWorkflow(page, 'Book Builder');
  await search.fill('SO1');
  await order.check();
  await page.getByRole('checkbox', { name: 'Force WO for ASSY-FRAME' }).check();
  await expect.poll(async () => (await bookPrepareCalls(page)).length).toBe(2);
  await expect(page.getByRole('checkbox', { name: 'Force WO for ASSY-FRAME' })).toBeChecked();
  await page.getByLabel('I accept these warnings').check();
  const last = (await bookPrepareCalls(page)).at(-1)!.commandId.replaceAll('-', '');
  await page.getByRole('button', { name: 'Clear selection', exact: true }).click();
  await expect.soft(search).toHaveValue('', { timeout: 1500 });
  await expect
    .soft(page.getByRole('checkbox', { name: 'Select Sales Order SO2' }))
    .toBeVisible({ timeout: 1500 });
  await expect(order).not.toBeChecked();
  await expect(input).toHaveValue('');
  expect(await bookPrepareCalls(page)).toHaveLength(2);
  await expect(page.getByRole('region', { name: 'Reviewed units' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Book options', exact: true }).click();
  await expect
    .soft(page.getByLabel('Force WO for part numbers', { exact: true }))
    .toHaveValue('', { timeout: 1500 });
  await page.getByRole('button', { name: 'Book history', exact: true }).click();
  const history = page.getByRole('region', { name: 'Book history', exact: true });
  await expect.soft(history.getByText(/Current job/)).toHaveCount(0, { timeout: 1500 });
  await page.reload();
  await openServiceWorkflow(page, 'Book Builder');
  await expect(order).toBeEnabled();
  await expect.soft(input).toHaveValue('', { timeout: 1500 });
  await expect
    .soft(page.getByRole('region', { name: 'Reviewed units' }))
    .toHaveCount(0, { timeout: 1500 });
  await page.getByRole('button', { name: 'Book history', exact: true }).click();
  await history.getByLabel('Reopen a Book job').fill(last);
  await history.getByRole('button', { name: 'Open job' }).click();
  await expect(input).toHaveValue('SO1');
  await expect(page.getByRole('checkbox', { name: 'Force WO for ASSY-FRAME' })).toBeChecked();
  await expect(page.getByLabel('I accept these warnings')).not.toBeChecked();
});

test('Book Clear selection dismisses a reopened PDF when shared part types are unavailable @unattended', async ({
  page,
}) => {
  await page.goto('/');

  await openServiceWorkflow(page, 'Book Builder');
  await page.getByRole('checkbox', { name: 'Select Sales Order SO1' }).check();
  await page.getByLabel('I accept these warnings').check();
  await page.getByRole('button', { name: 'Build PDF', exact: true }).click();
  const pdf = page.getByRole('region', { name: 'Generated Book PDF' });
  await expect(pdf.getByRole('button', { name: 'Save PDF' })).toBeVisible();
  const original = await page.evaluate(() =>
    window.__inventoryRequests
      .findLast((call) => call.params.path === '/books/generate')!
      .params.commandId.replaceAll('-', ''),
  );
  await page.reload();
  await expect(page.getByRole('status')).toHaveText('Connected');
  await page.evaluate(() => {
    window.__inventoryScenario.policyUnavailable = true;
    window.__inventoryScenario.revision = '2';
  });
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await openServiceWorkflow(page, 'Book Builder');
  await expect(pdf).toBeVisible();
  await expect(page.getByLabel('Book part types unavailable')).toBeVisible();
  const clear = page.getByRole('button', { name: 'Clear selection', exact: true });
  await expect(clear).toBeEnabled();
  await clear.click();
  await expect(pdf).toHaveCount(0);
  await page.getByRole('button', { name: 'Book history', exact: true }).click();
  const history = page.getByRole('region', { name: 'Book history', exact: true });
  await history.getByLabel('Reopen a Book job').fill(original);
  await history.getByRole('button', { name: 'Open job' }).click();
  await expect(pdf).toBeVisible();
  await page.evaluate(() => {
    window.__reportScenario.cancelSave = false;
  });
  await pdf.getByRole('button', { name: 'Save PDF' }).click();
  await expect(page.getByText('Saved the Book PDF.')).toBeVisible();
});

test('Book review retains forced Work Orders and saves the acknowledged original @unattended', async ({
  page,
}) => {
  await page.goto('/');
  await openServiceWorkflow(page, 'Book Builder');
  await page.getByRole('checkbox', { name: 'Select Sales Order SO1' }).check();
  const components = page.getByRole('region', { name: 'Book components' });
  await expect(components).toContainText('2 component rows in this Book · 2 short');
  await expect(components).toContainText('1 Work Order · 1 with part comments');
  await expect(components).toContainText('Sales Order SO1 · One of each: UTLN-TEST');
  const forced = page.getByRole('checkbox', { name: 'Force WO for ASSY-FRAME', exact: true });
  await expect(
    components.getByText('Force WO', { exact: true }).filter({ has: forced }),
  ).toBeVisible();
  const acceptance = page.getByLabel('I accept these warnings');
  const print = page.getByRole('button', { name: 'Print', exact: true });
  await expect(acceptance).toHaveCount(1);
  await acceptance.check();
  await expect(print).toBeEnabled();
  await forced.check();
  await expect(page.getByLabel('Force WO for part numbers', { exact: true })).toHaveValue(
    'ASSY-FRAME',
  );
  const build = page.getByRole('button', { name: 'Build PDF' });
  await expect(build).toBeDisabled();
  await expect.poll(async () => (await bookPrepareCalls(page)).length).toBe(2);
  await expect(forced).toBeChecked();
  await expect(page.getByText('Book readiness', { exact: true })).toHaveCount(1);
  await expect(page.getByText('Missing drawings: ASSY-FRAME')).toBeVisible();
  await expect(acceptance).toHaveCount(1);
  await expect(acceptance).not.toBeChecked();
  await expect(print).toBeDisabled();
  if (process.env.COMPANION_LEAN_VISUAL)
    await page.screenshot({ path: test.info().outputPath('book-after-force.png') });
  await expect(build).toBeDisabled();
  await acceptance.check();
  await expect(print).toBeEnabled();
  await build.click();
  await page.evaluate(() => {
    window.__reportScenario.cancelSave = true;
  });
  await page.getByRole('button', { name: 'Save PDF' }).click();
  await expect(page.getByText('Save cancelled.')).toBeVisible();
  await page.evaluate(() => {
    window.__reportScenario.cancelSave = false;
  });
  await page.getByRole('button', { name: 'Save PDF' }).click();
  await expect(page.getByText('Saved the Book PDF.')).toBeVisible();
  const requests = await page.evaluate(() => window.__inventoryRequests);
  const preparations = requests.filter((r) => r.params.path === '/books/prepare');
  const preparation = preparations[1].params.commandId.replaceAll('-', '');
  expect(JSON.parse(preparations[1].params.body)).toMatchObject({
    sales_order: ['SO1'],
    forced_work_order_part_numbers: ['ASSY-FRAME'],
    policy_revision: '1',
  });
  const generation = requests.find((r) => r.params.path === '/books/generate')!;
  expect(JSON.parse(generation.params.body)).toMatchObject({
    preparation_id: preparation,
    accepted_warning_ids: [`${preparation}:drawings`],
  });
  const download = requests.find((r) => r.method === 'service.books.download')!;
  expect(download.params.job_id).toEqual(generation.params.commandId.replaceAll('-', ''));
  expect(requests.filter((r) => r.method === 'service.books.save').map((r) => r.params)).toEqual([
    download.params,
    download.params,
  ]);
});

test('Book administrator can edit the selected component and review the changed lead @unattended', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.getByRole('status')).toHaveText('Connected');
  await page.evaluate(() => {
    window.__inventoryScenario.role = 'Administrator';
  });
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await openServiceWorkflow(page, 'Book Builder');
  await page.getByRole('checkbox', { name: 'Select Sales Order SO1' }).check();
  const components = page.getByRole('region', { name: 'Book components' });
  await components.getByRole('button', { name: 'Edit type or lead time for FAB-001' }).click();
  await page.getByLabel('Policy change', { exact: true }).selectOption('part-lead');
  await page.getByLabel('Part lead days', { exact: true }).fill('4.25');
  await page.getByRole('button', { name: 'Apply change' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByText(/Planning date.*Policy revision 2/)).toBeVisible();
  await expect(components.getByText('4.25 days')).toBeVisible();
});

test(
  'an occupied change check keeps Inventory connected until service access is revoked',
  {
    annotation: { type: 'event-poll' },
  },
  async ({ page }) => {
    await page.goto('/');
    const badge = page.getByRole('status');
    await expect(badge).toHaveText('Connected');
    const observed = await badge.evaluateHandle((node) => {
      const values = [node.textContent];
      new MutationObserver(() => values.push(node.textContent)).observe(node, {
        characterData: true,
        childList: true,
        subtree: true,
      });
      return values;
    });
    await page.evaluate(() => {
      window.__inventoryScenario.refuseEventPoll = true;
    });
    const requests = (path: string) =>
      page.evaluate(
        (route) => window.__inventoryRequests.filter((r) => r.params.path === route).length,
        path,
      );
    const reads = await requests('/inventory/query');
    await expect.poll(() => requests('/events/poll'), { timeout: 10000 }).toBeGreaterThan(0);
    await expect(badge).toHaveText('Connected');
    expect(await requests('/inventory/query')).toBe(reads);
    expect([...new Set(await observed.jsonValue())]).toEqual(['Connected']);

    await page.evaluate(() => {
      window.__inventoryScenario.refuseEventPoll = false;
      window.__inventoryScenario.revision = '2';
    });
    await expect
      .poll(() => requests('/inventory/query'), { timeout: 18000 })
      .toBeGreaterThan(reads);
    await expect(badge).toHaveText('Connected');
    await page.evaluate(() => {
      window.__inventoryScenario.forbidden = true;
    });
    await expect(badge).toHaveText('Access unavailable', { timeout: 15000 });
  },
);

test('Screen recovery · service restores Inventory by keyboard @unattended', async ({ page }) => {
  await checkPanelRecovery(page, 'service', 'temporary');
});

test('Screen recovery · service keeps navigation usable after repeated failure @unattended', async ({
  page,
}) => {
  await checkPanelRecovery(page, 'service', 'persistent');
});

test('Screen recovery · an open Inventory search survives a failure in Work Orders @unattended', async ({
  page,
}) => {
  await checkOtherPanel(page);
});
