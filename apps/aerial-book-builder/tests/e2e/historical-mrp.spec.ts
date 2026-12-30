import { test, expect, type Locator } from '@playwright/test';
import { createRequire } from 'node:module';
import { archivedFiles, buildExample, hasBaseline, mountExample } from './historicalExample';

test.skip(!hasBaseline(), 'The pre-cleanup baseline is absent from this checkout');
const reportFiles = [
  'src/components/ColumnFilter.tsx',
  'src/components/ColumnFilterMenu.tsx',
  'src/components/ContextMenu.tsx',
  'src/components/CopyableText.tsx',
  'src/components/LeadTimeCell.tsx',
  'src/components/Loading.tsx',
  'src/components/PageHeader.tsx',
  'src/components/PartTooltip.tsx',
  'src/components/PrintActions.tsx',
  'src/components/PrintSettingsPopover.tsx',
  'src/components/PurchaseOrderTracker.tsx',
  'src/components/SalesOrderSelector.tsx',
  'src/components/SortableTable.tsx',
  'src/components/TableSkeleton.tsx',
  'src/components/TopNav.tsx',
  'src/context/SalesOrderContext.tsx',
  'src/hooks/useAerialContext.tsx',
  'src/hooks/useClickOutside.ts',
  'src/hooks/useColumnResize.ts',
  'src/hooks/useDiffHighlight.ts',
  'src/hooks/usePartTypes.tsx',
  'src/hooks/usePersistedFilters.ts',
  'src/hooks/usePrintActions.ts',
  'src/hooks/usePrintSettings.ts',
  'src/hooks/useReactiveData.ts',
  'src/hooks/useSessionPersistence.ts',
  'src/hooks/useShortcutListeners.ts',
  'src/hooks/useSidecar.ts',
  'src/hooks/useTableKeyNav.ts',
  'src/hooks/useToast.ts',
  'src/lib/pcmrpWriteBoundary.ts',
  'src/lib/productionPrint.ts',
  'src/lib/sidecarCache.ts',
  'src/lib/statusColors.ts',
  'src/pages/MrpReport.tsx',
  'src/pages/inventoryTypes.ts',
  'src/utils/compressSerial.ts',
  'src/utils/exportCsv.ts',
];
const reportEntry = `import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { MrpReport } from './src/pages/MrpReport';
import { SessionContext, useSessionPersistence } from './src/hooks/useSessionPersistence';
import { PartTypesProvider } from './src/hooks/usePartTypes';
import { AerialProvider } from './src/hooks/useAerialContext';
import { SalesOrderProvider } from './src/context/SalesOrderContext';
import { TopNav } from './src/components/TopNav';
import { ToastContext } from './src/hooks/useToast';
const unexpected=()=>{throw Error('This historical check must not invoke a desktop action')};
function Frame() {
  const session=useSessionPersistence();
  return <SessionContext.Provider value={session}>
    <ToastContext.Provider value={{addToast:unexpected}}>
      <div className="h-screen bg-graphite text-lift flex flex-col overflow-hidden">
        <TopNav onOpenAdmin={unexpected} onOpenPrintHistory={unexpected} onOpenSearch={unexpected}
          onStartFresh={unexpected} onRefresh={unexpected} currentUser={{display_name:"Example Employee"}}
          onSwitchUser={unexpected}/>
        <main className="flex-1 overflow-hidden min-h-0">
          <AerialProvider><SalesOrderProvider><PartTypesProvider>
          <div className="h-full animate-fade-in"><MrpReport /></div>
          </PartTypesProvider></SalesOrderProvider></AerialProvider>
        </main>
      </div>
    </ToastContext.Provider>
  </SessionContext.Provider>;
}
createRoot(document.getElementById("root")).render(
  <MemoryRouter initialEntries={['/purchasing/mrp?aerial=DEMO-1']}><Frame /></MemoryRouter>
);`;
const fixture = `const sample={part_number:"CLIP01",description:"Synthetic clip",ticket_type:"PURCHASED",
  qty_required:325,on_hand:100,on_order:75,net_needed:150,min_order_qty:0,order_qty:150,
  purchase_action:"purchase",lead_days:5,lead_source:"pcmrp",need_by_date:"2026-12-23",order_by_date:"2026-12-18"};
const second={...sample,part_number:"PIN02",description:"Synthetic pin",net_needed:149,on_hand:101,
  purchase_action:"review_supply", review_reasons:["held"],order_qty:0};
window.unexpected=[];
export async function invoke(method,args){
  const key=method==='sidecar_call'?args.method:method;
  switch(key){
    case 'get_so_selector_data': return {orders:[]};
    case 'list_part_types':return [];
    case 'get_sync_status':return {pending_count:0};
    case 'get_user_print_settings':return {};
    case 'get_default_printer':return {printer_name:'Example', output_path:''};
    case 'get_mrp_data':return {aerial_count:1,items:[sample,second]};
    case 'get_mrp_part_refs': {
      const part_number=args.params.part_number;
      const sales_order=part_number===sample.part_number?'SO-DEMO':'SO-PIN';
      return {part_number,rows:[{sales_order,due_date:"2026-12-23",demand_qty:325,aerial_parts:["DEMO-1"]}],
        total_demand_qty:325,row_count:1,lead_days:5};
    }
    default: window.unexpected.push(key);throw Error('Unexpected desktop action '+key);
  }
}`;

async function reportExample() {
  const font = 'public/fonts/Manrope-Variable.woff2';
  const mark = 'src/assets/UTEM-Badge-Black.svg';
  const archive = archivedFiles([...reportFiles, font, mark, 'src/index.css']);
  // Use the same Tailwind compiler and scanner as the app. Scan only this
  // baseline in memory. No checkout or search of today's source tree.
  const require = createRequire(import.meta.url);
  const loader = createRequire(require.resolve('@tailwindcss/vite'));
  const { compile } = loader('@tailwindcss/node');
  const { Scanner } = loader('@tailwindcss/oxide');
  const code = Object.fromEntries(reportFiles.map((f) => [f, archive[f]]));
  const candidates = new Scanner({ sources: [] }).scanFiles(
    [...Object.values(code), reportEntry].map((content) => ({ content, extension: 'tsx' })),
  );
  const sheet = await compile(
    archive['src/index.css'].replace(
      '/fonts/Manrope-Variable.woff2',
      'data:font/woff2;base64,' + archive[font],
    ),
    { base: process.cwd(), onDependency: () => {} },
  );
  const example = await buildExample(reportEntry, code, {
    '@tauri-apps/api/core': fixture,
    '@tauri-apps/plugin-dialog':
      'export function save(){throw Error("Unexpected operating system dialog")}',
    '../lib/preloader': 'export function schedulePreload() {}',
    '../assets/UTEM-Badge-Black.svg':
      'export default "data:image/svg+xml;base64,' + archive[mark] + '";',
  });
  return { ...example, style: sheet.build(candidates) };
}

async function exposed(element: Locator) {
  return element.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    return Boolean(
      hit &&
      el.contains(hit) &&
      r.top >= -1 &&
      r.left >= -1 &&
      r.bottom <= innerHeight + 1 &&
      r.right <= innerWidth + 1,
    );
  });
}

test('keeps selected allocations distinct from the scrolling historical quantity grid', async ({
  page,
}, info) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.setViewportSize({ width: 1366, height: 768 });
  await mountExample(page, await reportExample(), true);
  const grid = page.getByRole('grid', { name: 'MRP report' });
  const panel = page.locator('aside').filter({ hasText: 'Part Allocation' });
  await expect
    .poll(async () => (errors.length ? errors.join(', ') : await grid.isVisible()), {
      timeout: 9000,
    })
    .toBe(true);
  await page.evaluate(() => document.fonts.ready.then(() => true));
  await expect(grid.getByRole('gridcell', { name: 'Synthetic clip' })).toBeVisible();
  const issues: string[] = [];
  for (const [width, height] of [
    [1366, 768],
    [1024, 768],
    [800, 600],
    [1536, 864],
  ]) {
    await page.setViewportSize({ width, height });
    await page.evaluate(
      () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
    );
    for (const [description, order] of [
      ['Synthetic clip', 'SO-DEMO'],
      ['Synthetic pin', 'SO-PIN'],
    ]) {
      const cell = grid.getByRole('gridcell', { name: description, exact: true });
      await cell.scrollIntoViewIfNeeded();
      await cell.click({ timeout: 5000 });
      await expect(panel.getByRole('button', { name: order, exact: true })).toBeVisible();
      await expect(panel.getByRole('button', { name: /^SO-/ })).toHaveCount(1);
    }
    const x = await grid.evaluate((el) => {
      const viewport = el.parentElement!;
      const old = viewport.scrollLeft;
      viewport.scrollLeft = viewport.scrollWidth;
      return {
        inside: viewport.scrollWidth > viewport.clientWidth,
        moved: viewport.scrollLeft !== old,
        edge: viewport.getBoundingClientRect().right,
        width: viewport.clientWidth,
        page: document.documentElement.scrollWidth,
      };
    });
    const allocation = await panel.boundingBox();
    expect(allocation).not.toBeNull();
    expect(x.width).toBeGreaterThan(0);
    expect(x.edge).toBeLessThanOrEqual(allocation!.x + 1);
    expect(allocation!.x + allocation!.width).toBeLessThanOrEqual(width + 1);
    expect(x.page).toBeLessThanOrEqual(width + 1);
    expect(x.inside).toBe(true);
    expect(x.moved).toBe(true);
    const review = grid.getByText('Review supply', { exact: true });
    await review.scrollIntoViewIfNeeded();
    await expect(review).toBeVisible();
    const readable = await review.evaluate((el) => {
      const row = el.closest('[role="row"]')!.getBoundingClientRect();
      const region = el.getBoundingClientRect();
      const grid = el.closest('[role="grid"]')!.parentElement!.getBoundingClientRect();
      return (
        region.bottom <= row.bottom + 1 &&
        region.top >= row.top - 1 &&
        region.left >= grid.left - 1 &&
        region.right <= grid.right + 1
      );
    });
    if (!readable) issues.push(width + ' review text exceeds row');
    for (const name of [
      'Open search',
      'Refresh data',
      'Start fresh session',
      'Open print history',
      'Open admin panel',
      'Copy to clipboard',
      'Export CSV',
      'Print',
      'Save PDF',
      'Preview',
      'Print settings',
    ]) {
      const button = page.getByRole('button', { name, exact: true });
      if ((await button.count()) !== 1 || !(await exposed(button))) issues.push(width + ' ' + name);
    }
    await page.screenshot({ path: info.outputPath('mrp-' + width + '.png') });
    await grid.evaluate((el) => {
      el.parentElement!.scrollLeft = 0;
    });
  }
  expect(await page.evaluate(() => Reflect.get(window, 'unexpected'))).toEqual([]);
  expect(errors).toEqual([]);
  expect(issues).toEqual([]);
});
