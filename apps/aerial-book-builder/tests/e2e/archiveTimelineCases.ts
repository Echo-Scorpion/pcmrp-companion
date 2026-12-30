import { expect, test } from '@playwright/test';
import { archivedFiles, buildExample, hasBaseline, mountExample } from './historicalExample';

test.skip(!hasBaseline(), 'Historical timelines require local history');

const overview = 'src/pages/schedule/ScheduleOverview.tsx';
const plan = 'src/pages/schedule/SchedulePlanning.tsx';
const gauge = 'src/components/CapacityGauge.tsx';
const dispatch = `
 import {createRoot} from 'react-dom/client';
 import {ScheduleOverview} from './src/pages/schedule/ScheduleOverview';
 const orders=[
 {id:10,aerial_id:'LIFT-A',rag_status:'red',priority:4,ship_date:'2026-02-06T00:00:00'},
 {id:11,aerial_id:'LIFT-B',rag_status:'green',priority:1,critical_path_days:0,ship_date:'2026-01-29T00:00:00'},
 {id:12,aerial_id:'LIFT-C',rag_status:'red',priority:7,critical_path_days:12,ship_date:'2026-02-11T00:00:00'},
 ].map(order=>({...order,model:'Bucket',description:'Station',sales_order:'SO-'+order.id,computed_status:'planned'}));
 const scope={
   dashboard:{orders,batches:[],stats:{total_orders:3,max_wip:4,active_wip:2}},loading:false,
   warnings:[],dismissedWarnings:[],selectedOrderIds:[10,12],refresh(){},setSelectedOrderIds(){}
 };
 createRoot(document.getElementById('root')).render(<ScheduleOverview schedule={scope}/>);`;

// Observe the values presented to the chart and dispatch table. The retired
// controls own date calculation, filtering, sorting, and restoration.
const controls = {
  'react-router-dom':
    'export const useNavigate=()=>()=>{},Link=({children})=><span>{children}</span>;',
  'lucide-react': `const Icon=props=><svg aria-label={props['aria-label']}/>;export {Icon as ChevronDown,Icon as Calendar,Icon as AlertTriangle,Icon as Clock,Icon as RefreshCw,Icon as Copy,Icon as Eye,Icon as Search,Icon as X,Icon as Filter,Icon as ChevronRight,Icon as ChevronLeft,Icon as RotateCcw,Icon as Wand2,Icon as BookOpen,Icon as Printer,Icon as FileText,Icon as Sunrise,Icon as XCircle,Icon as Check,Icon as ZoomIn,Icon as ZoomOut};`,
  '@svar-ui/react-gantt/style.css': 'export {};',
  '../../components/ErrorBoundary': 'export const ErrorBoundary=({children})=>children;',
  '../../components/ContextMenu': 'export const ContextMenu=()=>null;',
  '../../components/Loading': 'export const Loading=()=>null;',
  '../../components/StatusPipeline': 'export const StatusPipeline=()=>null;',
  '../../components/LeadTimeCell': 'export const LeadTimeCell=()=>null;',
  '../../components/InlineDateCell': 'export const InlineDateCell=()=>null;',
  '../../components/PartTooltip': 'export const PartTooltip=()=>null;',
  '../../components/WarningCard': 'export const WarningCard=()=>null;',
  '../../components/OrderDetailPanel': 'export const OrderDetailPanel=()=>null;',
  '../../components/StatusRevertDialog': 'export const StatusRevertDialog=()=>null;',
  '../../components/AutoScheduleModal': 'export const AutoScheduleModal=()=>null;',
  '../../components/MorningRunDialog': 'export const MorningRunDialog=()=>null;',
  '../../components/KeyboardShortcutsModal': 'export const KeyboardShortcutsModal=()=>null;',
  '../../components/TimelineStrip': 'export const TimelineStrip=()=>null;',
  '../../components/DateRangeFilter': 'export const DateRangeFilter=()=>null;',
  '../../components/UnscheduledSidebar': 'export const UnscheduledSidebar=()=>null;',
  '../../components/DispatchTable':
    'export const DispatchTable=({orders})=><output data-testid="rows">{orders.map(t=>t.aerial_id).join(",")}</output>;',
  '../../components/BatchActionBar': `
 export const BatchActionBar=({onGenerateMrp,onGenerateBooks,onAssignBatch})=>
 <><button onClick={onGenerateMrp}>Batch MRP</button><button onClick={onGenerateBooks}>Batch Books</button>
 <button onClick={onAssignBatch}>Assign batch</button></>;`,
  '../../hooks/usePrintSettings': 'export const usePrintSettings=()=>({});',
  '../../hooks/useScheduleContext': 'export const useScheduleCtx=()=>({dateFrom:null});',
  '../../hooks/useToast': `export const useToast=()=>({addToast:({type,message})=>{
 const d=document.body.dataset;
 d.notices=JSON.stringify([...JSON.parse(d.notices||'[]'),[type,message]]);
 }});`,
  '../../hooks/useSidecar': `export const sidecarCall=async action=>{
 if(action==='list_part_types')return [{name:'press',color:'#5264aa'}];
 if(action==='get_schedule_data')return {dependencies:[]};
 document.body.dataset.unexpected=action;
 throw Error(action);
 };`,
  '../../utils/formatDate': 'export const formatDate=value=>value;',
};

test('Retired dispatch restores only accepted filters and names unfinished batch commands', async ({
  page,
}) => {
  const app = await buildExample(
    dispatch,
    archivedFiles([overview, gauge], 'e0833ebc9d601d6936064ee430a13755288084ad'),
    controls,
  );
  await mountExample(page, app, true);
  const status = page.getByLabel('Filter by status');
  const sort = page.getByLabel('Sort by');
  const rows = page.getByTestId('rows');
  await expect(rows).toHaveText('LIFT-B,LIFT-A,LIFT-C');
  await status.selectOption('red');
  await sort.selectOption('priority');
  await expect(rows).toHaveText('LIFT-C,LIFT-A');
  const reopen = async () => {
    await page.reload();
    await page.addScriptTag({ content: app.script });
  };
  await reopen();
  await expect(status).toHaveValue('red');
  await expect(sort).toHaveValue('priority');
  await expect(rows).toHaveText('LIFT-C,LIFT-A');
  for (const name of ['Batch MRP', 'Batch Books', 'Assign batch']) {
    await page.getByRole('button', { name, exact: true }).click();
  }
  expect(
    await page.evaluate(() => [
      JSON.parse(document.body.dataset.notices || '[]'),
      document.body.dataset.unexpected ?? null,
    ]),
  ).toEqual([
    [
      ['info', 'Batch MRP generation not yet implemented.'],
      ['info', 'Batch book generation not yet implemented.'],
      ['info', 'Batch assignment not yet implemented.'],
    ],
    null,
  ]);
  await page.evaluate(() => {
    localStorage.setItem('schedule-status-filter', 'priority');
    localStorage.setItem('schedule-sort-field', 'red');
  });
  await reopen();
  await expect(status).toHaveValue('all');
  await expect(sort).toHaveValue('ship_date');
  await expect(rows).toHaveText('LIFT-B,LIFT-A,LIFT-C');
});

test('Retired timeline starts seven days before shipping without a critical path and fits both date extremes', async ({
  page,
}) => {
  const app = await buildExample(
    dispatch,
    archivedFiles([overview], '464deffd8d19c909459c67d430dee194f78ed807'),
    {
      ...controls,
      '../../components/CapacityGauge': 'export const CapacityGauge=()=>null;',
      '@svar-ui/react-gantt': `export const WillowDark=({children})=>children;
 const key=d=>[d.getFullYear(),d.getMonth()+1,d.getDate()];
 export const Gantt=({tasks,start,end})=><output data-testid="timeline">{JSON.stringify([
  key(start),key(end),tasks.map(t=>[t.id,key(t.start),key(t.end),t.duration])
 ])}</output>;`,
    },
  );
  await mountExample(page, app, true);
  await expect(page.getByTestId('timeline')).toHaveText(
    JSON.stringify([
      [2026, 1, 15],
      [2026, 2, 25],
      [
        [11, [2026, 1, 22], [2026, 1, 29], 7],
        [10, [2026, 1, 30], [2026, 2, 6], 7],
        [12, [2026, 1, 30], [2026, 2, 11], 12],
      ],
    ]),
  );
});

test('Retired work breakdown uses the station day, part color and present workload with a scrollable task list', async ({
  page,
}) => {
  const app = await buildExample(
    `
 import {createRoot} from 'react-dom/client';
 import {SchedulePlanning} from './src/pages/schedule/SchedulePlanning';
 const order={id:7,aerial_id:'LIFT-A',ship_date:'2026-01-16',computed_status:'planned',days_until_ship:6,description:'Platform',model:'Demo'};
 const schedule={dashboard:{orders:[order],stats:{active_wip:8,max_wip:10}},orderDetail:order,selectedOrderId:7,
   getMrpDelta:async()=>null,orderDetailTasks:Array.from({length:32},(_,i)=>({
   id:i+1,type:'PRESS',name:'Station '+(i+1),part_number:'P-'+(i+1),status:'planned',progress:10,duration:2,
   is_critical_path:i===1,start_date:'2026-01-09T00:00:00',end_date:'2026-01-11T00:00:00'
   }))};
 createRoot(document.getElementById('root')).render(<SchedulePlanning schedule={schedule}/>);`,
    archivedFiles([plan, gauge], 'e0833ebc9d601d6936064ee430a13755288084ad'),
    {
      ...controls,
      // Supply a known bar rectangle only. All colors, validation, clipping,
      // marker placement, throughput numbers and task table belong to the page.
      '@svar-ui/react-gantt': `
 export const WillowDark=({children})=>children;
 export const Gantt=({tasks})=><div style={{width:410}}>
  <div className="wx-scale-cell"/>
  <div className="wx-bars" style={{position:'relative',height:80}}>
  {tasks.slice(0,2).map(({id})=><div className="wx-bar" key={id} data-id={id}
   style={{left:40,width:200,top:id*16,height:12,position:'absolute'}}/>)}
  </div>
 </div>;
 export const Tooltip=({content})=><div data-testid="empty-tip">{content({data:null})}</div>;`,
    },
  );
  await page.clock.setFixedTime(new Date(2026, 0, 10, 12));
  await mountExample(page, app);
  const { compile } = await import('tailwindcss');
  const utilities = await compile('@tailwind utilities;');
  await page.addStyleTag({
    content: utilities.build([
      'flex',
      'flex-1',
      'flex-col',
      'min-h-0',
      'max-h-[280px]',
      'overflow-y-auto',
    ]),
  });
  await expect(page.getByText('8 / 10', { exact: true })).toBeVisible();
  await expect(page.getByLabel('Near capacity')).toHaveCount(1);
  await expect(page.getByTestId('empty-tip')).toBeEmpty();
  await expect(page.locator('[data-id="1"]')).toHaveCSS('background-color', 'rgb(82, 100, 170)');
  await expect(page.locator('[data-id="2"]')).toHaveCSS('background-color', 'rgb(255, 179, 2)');
  const marker = page.getByText('Today', { exact: true }).locator('..');
  await expect(marker).toHaveCSS('left', '140px');
  await expect(marker).toHaveCSS('pointer-events', 'none');
  const table = page.getByRole('table');
  const scroll = await table.evaluate((el) => {
    const holder = el.parentElement!;
    holder.scrollTop = holder.scrollHeight;
    return [holder.scrollTop, holder.clientHeight];
  });
  expect(scroll[0]).toBeGreaterThan(0);
  expect(scroll[1]).toBeLessThanOrEqual(280);
  await expect(table.getByText('Station 32', { exact: true })).toBeVisible();
});
