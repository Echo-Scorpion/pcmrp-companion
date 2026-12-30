import { dispatchStories } from './guideDispatchLessons';
import { salesStories } from './guideSalesLessons';
import { documentsStories } from './guideDocumentsLessons';
import { leanStories } from './guideLeanLessons';
import { pickStories } from './guidePickLessons';
import { timingStories } from './guideTimingLessons';
import { planningStories } from './guidePlanningLessons';
import { courseStories } from './guideCourses';
import { courses } from '../../src/service/guides/courses';
import { guides } from '../../src/service/guides/library';
import { systemIds } from '../../src/service/companySystems';
import { connectorStories } from './guideConnectorLessons';
import { shellStories } from './guideShellLessons';
import { buyerTasksStories } from './guideBuyerTasks';
import { bomcopyTasksStories } from './guideBomcopyTasks';
import { receiptsTasksStories } from './guideReceiptsTasks';
import { mrpTasksStories } from './guideMrpTasks';
import { quotesTasksStories } from './guideQuotesTasks';
import { inventoryTasksStories } from './guideInventoryTasks';
import { booksTasksStories } from './guideBooksTasks';
import { vaultTasksStories } from './guideVaultTasks';
import { settingsTasksStories } from './guideSettingsTasks';
import { recoveryTasksStories } from './guideRecoveryTasks';
import { bomreviewTasksStories } from './guideBomreviewTasks';
import { engineeringTasksStories } from './guideEngineeringTasks';
import { productionTasksStories } from './guideProductionTasks';
import { pilotFor } from './pilotFixture';
import { expect, test, type Page } from '@playwright/test';
import { recording, recordingIds, type RecordingId } from '../../src/service/guides/recordings';
import { practiceVault } from './vaultCases';
import { fixture, catalog as openBom, openEditor, pick } from './engineeringBomCases';
import { replacement } from './componentCreationCases';
import { lostReleaseReply, queue } from './engineeringReviewQueueCases';
import {
  button,
  nav,
  home,
  GuideMovie,
  screen,
  type GuideStory,
  type GuideRun,
} from './guideMovie';
import { purchaseStories } from './guidePurchasing';
import { engineeringStories } from './guideEngineering';
import { workspaceStories } from './guideWorkspace';
import { productionStories } from './guideProduction';
import { buyerStories } from './guideBuyer';
import { overviewStories } from './guideOverviews';
import { operationsStories } from './guideOperationsTasks';
import { designStories } from './guideDesignTasks';
import { supplyStories } from './guideSupplyTasks';
import { verifyGuidePlayback } from './guidePlayback';
import { planningRows, openPlan } from './purchasingMrpCases';
import { planDetail, purchasedEvidence } from './purchasingQuantityDetailCases';
import { mockQuoteService } from './supplierQuoteCases';
import { catalog, loadCatalog } from './supplierTermsFixture';

const part = (page: Page) => button(page, 'Find FAB-001 in Inventory');
const details = (page: Page) => page.getByRole('complementary', { name: 'Part details' });

async function replaceLine(film: GuideMovie, page: Page) {
  const { area } = await replacement(page);
  await button(area, 'Cancel replacement').click();
  await film.click(button(area, 'Replace part number FAB-003 (line 2)'));
  return area;
}

const stories: Record<RecordingId, GuideStory> = {
  ...courseStories,
  ...dispatchStories,
  ...salesStories,
  ...documentsStories,
  ...leanStories,
  ...pickStories,
  ...timingStories,
  ...planningStories,
  ...connectorStories,
  ...shellStories,
  ...buyerTasksStories,
  ...bomcopyTasksStories,
  ...receiptsTasksStories,
  ...mrpTasksStories,
  ...quotesTasksStories,
  ...inventoryTasksStories,
  ...booksTasksStories,
  ...vaultTasksStories,
  ...settingsTasksStories,
  ...recoveryTasksStories,
  ...bomreviewTasksStories,
  ...engineeringTasksStories,
  ...productionTasksStories,
  ...overviewStories,
  ...operationsStories,
  ...designStories,
  ...supplyStories,
  ...purchaseStories,
  ...engineeringStories,
  ...workspaceStories,
  ...productionStories,
  ...buyerStories,
  async welcome(film, page) {
    await mockQuoteService(page);
    await home(page);
    await loadCatalog(page, catalog('FAB-001'));
    await film.show(page.getByRole('status'));
    await film.click(part(page));
    await film.click(button(details(page), 'Request quote for FAB-001'));
    await film.show(page.getByLabel('Requested quantity for FAB-001'));
    await film.click(nav(page, 'Back'));
    await film.show(details(page).getByRole('heading', { name: 'FAB-001', exact: true }));
  },
  async navigation(film, page) {
    await home(page);
    await film.click(button(page, 'Collapse side menu'));
    await page.keyboard.press('Control+k');
    const search = page.getByRole('searchbox', { name: 'Find a page' });
    await film.fill(search, 'work orders');
    await film.click(nav(page, 'Work Orders'));
    await expect(button(page, 'Search assemblies')).toBeVisible();
    await film.click(nav(page, 'Settings'));
    await film.click(button(page, 'Navigation'));
    const top = page.getByRole('checkbox', { name: 'Use Top Menus' });
    await film.click(top);
    await film.show(nav(page, 'Production'));
    await film.click(top);
    await film.click(nav(page, 'Back'));
    await expect(nav(page, 'Work Orders')).toHaveAttribute('aria-current', 'page');
    await film.show(search);
  },
  async 'find-part'(film, page) {
    await home(page);
    await film.fill(page.getByRole('textbox', { name: 'Search inventory' }), 'bracket');
    await film.click(button(page, 'Advanced search'));
    await film.fill(page.getByLabel('Part number or description'), '*boom* & *bracket*');
    await film.click(button(page, 'Show matching parts'));
    await expect(page.getByRole('button', { name: 'Find FAB-002 in Inventory' })).toHaveCount(0);
    await film.click(part(page));
    await film.show(details(page).getByRole('tab', { name: 'Inventory', exact: true }));
  },
  async 'supplier-prices'(film, page) {
    await home(page);
    await loadCatalog(page, catalog('FAB-001'));
    await film.click(part(page));
    const drawer = details(page);
    await film.click(drawer.getByRole('tab', { name: 'Pricing' }));
    await film.show(
      drawer
        .getByRole('region', { name: /^First Supply/ })
        .getByRole('table', { name: 'Supplier price breaks' }),
    );
    await film.show(
      drawer
        .getByRole('region', { name: /^Third Supply/ })
        .getByRole('table', { name: 'Supplier price breaks' }),
    );
  },
  async 'assign-type'(film, page) {
    await home(page);
    await film.click(button(page, 'Change type for FAB-001'));
    const select = page.getByLabel('Part classification', { exact: true });
    await select.selectOption('FAB');
    await film.show(select);
    await film.click(button(page, 'Apply change'));
    const status = page.getByLabel('Policy change status');
    await expect(status).toContainText('Change confirmed.');
    await film.show(status);
  },
  async 'book-start'(film, page) {
    await home(page);
    await film.click(nav(page, 'Book Builder'));
    await film.click(page.getByRole('checkbox', { name: 'Select Sales Order SO1', exact: true }));
    const units = page.getByRole('region', { name: 'Reviewed units' });
    await expect(units).toContainText('Cut bracket');
    await film.show(units.getByText('Cut bracket', { exact: true }).first());
    await film.click(units.getByRole('button', { name: /components of ASSY-FRAME/ }));
    await film.click(button(page, 'Clear selection'));
    await film.show(page.getByRole('checkbox', { name: 'Select Sales Order SO1', exact: true }));
  },
  async 'production-report'(film, page) {
    await home(page);
    await film.click(nav(page, 'Production Reports'));
    await film.fill(page.getByRole('textbox', { name: 'Sales Orders', exact: true }), 'SO1');
    await expect(button(page, 'Generate PDF')).toBeEnabled();
    await film.show(page.getByText('Filtered totals', { exact: true }));
    await film.click(button(page, 'Generate PDF'));
    await film.show(button(page, 'Save PDF'));
  },
  async 'work-order'(film, page) {
    await home(page);
    await film.click(nav(page, 'Work Orders'));
    await film.click(button(page, 'Search assemblies'));
    await film.click(page.getByRole('option', { name: /UTLN-TEST/ }));
    await film.fill(page.getByRole('spinbutton', { name: 'Manual quantity', exact: true }), '3');
    await film.click(button(page, 'Add'));
    await expect(button(page, 'Generate retained PDFs')).toBeEnabled();
    await film.show(page.getByRole('region', { name: 'Selected assemblies' }));
  },
  async 'net-demand'(film, page) {
    const rows = planningRows(20);
    const row = rows[0];
    row.order_demand = 9;
    row.shelf_demand = 3;
    const table = await openPlan(page, rows);
    await page.evaluate(
      ({ part, detail }) => {
        (window.__purchasingDetails ??= {})[part] = detail;
      },
      { part: row.partno, detail: planDetail(row, purchasedEvidence(row.partno)) },
    );
    await film.fill(page.getByRole('searchbox', { name: 'Search shortages' }), row.partno);
    await film.click(
      table.getByRole('button', { name: 'Why this quantity for ' + row.partno + '?' }),
    );
    const dialog = page.getByRole('dialog', { name: 'Why this quantity?' });
    await film.show(dialog.getByLabel('Shortage calculation'));
    await film.show(dialog.getByRole('table', { name: 'Stock and purchase orders' }));
    await dialog.getByText('How supply was applied', { exact: true }).click();
    await film.show(dialog.getByRole('table', { name: 'How supply was applied' }));
  },
  async 'supplier-terms'(film, page) {
    await mockQuoteService(page);
    const rows = planningRows(16);
    const { partno } = rows[0];
    const table = await openPlan(page, rows);
    await loadCatalog(page, catalog(partno));
    await film.click(button(table, 'Suppliers for ' + partno));
    const panel = page.getByRole('dialog', { name: 'Supplier terms' });
    const select = panel.getByLabel('Supplier for this part');
    await select.selectOption('V3');
    await film.show(select);
    await film.show(panel.getByRole('region', { name: 'Supplier pricing' }));
    await film.click(button(panel, 'Request quote'));
    await film.show(page.getByLabel('Requested quantity for ' + partno));
  },
  async 'vault-files'(film, page) {
    await practiceVault(page);
    await home(page);
    await film.click(nav(page, 'Vault'));
    const view = page.getByRole('region', { name: 'Vault files' });
    await film.click(button(view, 'Use open Vault'));
    await film.click(button(view, 'Controls'));
    await expect(view.getByText('CAB VALVE.idw', { exact: true })).toBeVisible();
    await film.click(button(view, 'CAB VALVE.ipt'));
    const details = view.getByRole('complementary', { name: 'File details' });
    await film.show(details.getByText('Version 7', { exact: true }));
    await film.show(details.getByText('First production issue'));
    await film.click(button(details, 'Close file details'));
    await film.fill(view.getByRole('searchbox'), '*valve* & *cab*');
    await expect(button(view, 'CAB VALVE.ipt')).toHaveCount(2);
    await film.show(view.getByText('$/Service', { exact: true }));
    await film.click(button(view, 'Disconnect'));
    await film.show(button(view, 'Use open Vault'));
  },
  async 'find-bom'(film, page) {
    await fixture(page);
    await home(page);
    await film.click(nav(page, 'BOM Editor'));
    await film.fill(page.getByRole('searchbox', { name: 'Find a BOM' }), 'FAB-001');
    await film.click(button(page.getByRole('table', { name: 'BOM search results' }), 'FAB-001'));
    await film.show(page.getByRole('row', { name: 'Line 1, FAB-002', exact: true }));
    await film.click(button(page, 'Find BOMs'));
    await film.show(button(page, 'Return to open BOM'));
  },
  async 'export-excel'(film, page) {
    await fixture(page);
    await home(page);
    await film.fill(page.getByRole('textbox', { name: 'Search inventory' }), 'FAB-205');
    await expect(page.getByText('Test bracket 205', { exact: true }).first()).toBeVisible();
    const save = async () => {
      await film.click(button(page, 'Export Excel'));
      await film.show(page.getByRole('status').filter({ hasText: 'Excel workbook saved.' }));
    };
    await save();
    await film.click(nav(page, 'BOM Editor'));
    await page.getByRole('searchbox', { name: 'Find a BOM' }).fill('FAB-001');
    await film.click(button(page.getByRole('table', { name: 'BOM search results' }), 'FAB-001'));
    await film.show(
      page.getByRole('textbox', { name: 'Quantity for FAB-002 (line 1)', exact: true }),
    );
    await save();
  },
  async 'inline-component'(film, page) {
    const line = await replaceLine(film, page);
    await film.click(button(line, 'New part'));
    const part = page.getByRole('dialog', { name: 'New part', exact: true });
    await film.fill(part.getByLabel('New part number'), '00071-PLATE');
    await film.fill(part.getByLabel('Description', { exact: true }), 'New steel plate');
    await film.fill(part.getByLabel('Stock unit'), 'FT');
    const type = part.getByLabel('Part type');
    await type.selectOption('CNC Plasma');
    await film.show(type);
    await film.click(button(part, 'Save preliminary'));
    await film.fill(
      line.getByRole('textbox', { name: 'Usage per parent (FT)', exact: true }),
      '0.095',
    );
    await film.click(button(line, 'Apply replacement'));
    await expect(
      page.getByRole('textbox', { name: 'Quantity for 00071-PLATE (line 2)' }),
    ).toHaveValue('0.095');
    await film.click(button(page, 'Save Preliminary'));
    await film.show(page.getByText(/Approve part 00071-PLATE/).first());
  },
  async 'inline-bom'(film, page) {
    const line = await replaceLine(film, page);
    await film.click(button(line, 'Duplicate BOM'));
    const dialog = page.getByRole('dialog', { name: 'Duplicate BOM', exact: true });
    await pick(page, 'BOM to duplicate', 'FAB-002');
    const description = dialog.getByLabel('Assembly description');
    await expect(description).toHaveValue('Test engineering parent');
    await film.show(description);
    await film.fill(dialog.getByLabel('New assembly part number'), '00071-NEW');
    await film.fill(description, 'New bracket assembly');
    await film.click(button(dialog, 'Create duplicate'));
    await film.click(button(line, 'Use 5 EA'));
    await film.click(button(line, 'Apply replacement'));
    await expect(
      page.getByRole('textbox', { name: 'Quantity for 00071-NEW (line 2)' }),
    ).toHaveValue('5');
    await film.click(button(page, 'Save Preliminary'));
    await film.show(button(page, 'Open BOM for 00071-NEW'));
  },
  async 'edit-bom'(film, page) {
    await fixture(page);
    await openEditor(page);
    await openBom(page, 'FAB-001');
    await film.click(button(page, 'Replace part number FAB-003 (line 2)'));
    const replacement = page.getByRole('textbox', { name: 'Replacement part', exact: true });
    await film.fill(replacement, 'FAB-009');
    await replacement.press('Enter');
    await film.fill(page.getByRole('textbox', { name: 'Usage per parent (FT)' }), '0.095');
    await film.click(button(page, 'Apply replacement'));
    await expect(page.getByRole('textbox', { name: 'Quantity for FAB-009 (line 2)' })).toHaveValue(
      '0.095',
    );
    await film.click(button(page, 'Save Preliminary'));
    await film.show(button(page, 'Review & submit…'));
  },
  async 'revision-history'(film, page) {
    const note = 'Increase frame usage to two per assembly.';
    await fixture(page, 3, undefined, (path, body) => {
      if (!path.endsWith('/workspace') || JSON.parse(body).query.action !== 'history') return;
      const context = {
        instance_id: '11111111-1111-4111-8111-111111111111',
        actor_sid: 'S-1-5-21-1-2-3-1001',
      };
      const save = {
        action: 'save',
        revision: 1,
        source_revision: 'A',
        revision_label: '0.1',
        status: 'preliminary',
        actor_name: 'Shop Designer',
        actor_sid: context.actor_sid,
        saved_at: '2026-12-07T15:00:00Z',
        change_summary: note,
      };
      return {
        status: 200,
        data: {
          contract: 'companion-v1',
          context,
          result: { action: 'history', rows: [save], total: 1 },
        },
      };
    });
    await openEditor(page);
    await openBom(page, 'FAB-001');
    await film.fill(page.getByRole('textbox', { name: 'Quantity for FAB-002 (line 1)' }), '2');
    await film.fill(page.getByRole('textbox', { name: /Save description/ }), note);
    await film.click(button(page, 'Save Preliminary'));
    await expect(button(page, 'Review & submit…')).toBeEnabled();
    await film.click(button(page, 'Revision history'));
    await film.show(page.getByRole('table', { name: 'BOM revision history' }));
  },
  async 'approve-ecn'(film, page) {
    await queue(page, {
      examplePart: 'FAB-010',
      destination: 'pc/MRP practice copy',
      droppedReply: lostReleaseReply('verified'),
    });
    await home(page);
    await film.click(nav(page, 'ECNs'));
    const panel = page.getByRole('article', { name: 'Selected proposal' });
    await film.show(panel.getByText('Increase brackets for the new boom'));
    await film.show(panel.getByRole('table', { name: 'Component changes' }));
    await film.show(panel.getByText('pc/MRP practice copy', { exact: true }));
    await film.click(button(panel, 'Approve and send to pc/MRP'));
    await film.show(page.getByText('FAB-001 released and verified in pc/MRP.'));
  },
  async drawings(film, page) {
    await home(page);
    await film.click(nav(page, 'Drawings'));
    await film.fill(page.getByRole('textbox', { name: 'Search drawing filenames' }), 'FAB-001');
    await film.click(button(page, 'FAB-001 Rev B.pdf 2 pages'));
    await expect(page.getByRole('img', { name: 'FAB-001 Rev B.pdf, page 1' })).toHaveAttribute(
      'data-rendered-page',
      '1',
    );
    await film.click(button(page, 'Keep offline'));
    await film.show(button(page, 'Saved offline'));
  },
  async 'part-types'(film, page) {
    await home(page);
    await film.click(nav(page, 'Settings'));
    await film.click(button(page, 'Part types'));
    await film.click(button(page, 'Edit FAB'));
    await film.show(page.getByLabel('Show on Purchasing MRP', { exact: true }));
    await film.show(page.getByLabel('Shortages action destination'));
  },
};

async function verifyRecordingWindow(page: Page) {
  expect(page.viewportSize()).toEqual(screen);
  expect(
    await page.evaluate(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches),
    'Use the guide browser context so transitions settle before highlighting a control.',
  ).toBe(true);
}

function checkLessonControls() {
  test('Guide recording browser keeps a full frame and requests reduced motion @guide-controls', async ({
    page,
  }) => {
    await verifyRecordingWindow(page);
  });

  test('Written lessons name the current Excel, Kanban and inspection controls @guide-controls', () => {
    for (const [id, labels] of [
      ['excel-preview', ['Choose…', 'Export Excel', 'Pick rows']],
      ['setup-kanban', ['Supply action', 'When this many remain', 'Replenish this many']],
      ['po-correct', ['Quantity to subtract']],
    ] as const) {
      const matching = guides.filter((guide) => guide.id === id);
      expect(matching, id).toHaveLength(1);
      const steps = matching[0].steps.flat().join(' ');
      for (const label of labels) expect(steps, id).toContain(label);
      expect(stories[id], id).toBeDefined();
      expect(recording(id)?.chapters.length, id).toBeGreaterThan(1);
    }
  });
}

export function guideRecordingCases(run: GuideRun) {
  if (run === 'rehearse') checkLessonControls();
  for (const id of recordingIds) {
    const course = courses.find((guide) => guide.id === id);
    const systems =
      course &&
      systemIds.filter(
        (system) =>
          system === course.page ||
          course.course.needs?.includes(system) ||
          course.course.needs?.includes('supervise:' + system),
      );
    const pilot =
      !!systems?.length ||
      id in dispatchStories ||
      id in salesStories ||
      id in documentsStories ||
      id in leanStories ||
      id in pickStories ||
      id in timingStories ||
      id in planningStories ||
      id in connectorStories;
    const buyer =
      course?.course.needs?.includes('purchasing') ||
      id in purchaseStories ||
      id in buyerTasksStories ||
      id in mrpTasksStories ||
      id in receiptsTasksStories ||
      id in quotesTasksStories ||
      id in inventoryTasksStories ||
      id === 'recovery-task-receipt' ||
      id === 'recovery-task-part-history' ||
      id in buyerStories ||
      id in supplyStories ||
      [
        'purchase-permissions',
        'overview-inventory',
        'overview-mrp',
        'overview-quotes',
        'overview-purchase-orders',
      ].includes(id);
    test(
      run === 'record' ? 'Record ' + id + ' @record-guide' : 'Rehearse ' + id + ' @rehearse-guide',
      {
        annotation:
          id === 'course-learner'
            ? [{ type: 'purchasing-denied' }]
            : [
                // The legacy administrator fixture omits the newer purchasing flags.
                // Demonstrate those tasks with a buyer granted the explicit duties.
                { type: buyer ? 'purchasing-enabled' : 'signed-in-administrator' },
                ...(id === 'purchase-permissions' ? [{ type: 'manage-users' }] : []),
                ...(id === 'invite' ? [{ type: 'managed-employees' }] : []),
                ...(pilot && !course ? [{ type: 'purchasing-enabled' }] : []),
                ...(id === 'settings-task-access' ? [{ type: 'manage-users' }] : []),
                { type: 'assign-part-types' },
                { type: 'manage-part-types' },
              ],
      },
      async ({ page, baseURL }, info) => {
        // Long lessons render many more distinct screens. Keep the existing
        // short-clip and per-control limits, and allow time for final encoding.
        test.setTimeout(Math.max(180_000, recording(id)!.duration * 1000));
        page.setDefaultTimeout(12_000);
        await verifyRecordingWindow(page);
        expect(baseURL).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
        const unexpected: string[] = [];
        await page.context().route('**/*', async (route) => {
          const url = new URL(route.request().url());
          if (url.origin === baseURL || url.protocol === 'data:') return route.continue();
          unexpected.push(url.origin);
          await route.abort();
        });
        page.on('pageerror', (e) => unexpected.push(e.message));
        await page.clock.setFixedTime(
          new Date(buyer ? '2026-12-15T17:00:00Z' : '2026-12-07T17:00:00Z'),
        );
        // The learner fixture grants only the signed-in employee's personal Skills view.
        if (pilot && id !== 'course-learner') await pilotFor(page, systems);
        const film = new GuideMovie(page, id, run);
        await stories[id](film, page);
        expect(unexpected).toEqual([]);
        await film.save(info);
      },
    );
  }
  if (run === 'record') verifyGuidePlayback();
}
