import { expect, test, type Page } from '@playwright/test';
import { archivedFiles, buildExample, hasBaseline, mountExample } from './historicalExample';

test.skip(!hasBaseline(), 'The retired order board requires local history');

// Hold the service at the printer boundary. Assert real user actions on the
// two callers, including the different results when reprinting an issued order.
const board = 'src/pages/schedule/KanbanBoard.tsx';
const detail = 'src/components/OrderDetailPanel.tsx';
const controls = {
  'lucide-react': `const Icon=()=>null;export {
 Icon as X, Icon as BookOpen,Icon as FileText,Icon as ArrowRight,Icon as CheckCircle,Icon as ChevronDown,
 Icon as RefreshCw,Icon as MapPin,Icon as RotateCcw,Icon as Printer,Icon as Search,Icon as Filter,Icon as Inbox,
 Icon as AlertTriangle, Icon as Copy,Icon as Eye};`,
  'react-router-dom': 'export const useNavigate=()=>()=>{};',
  '../../components/ContextMenu': 'export const ContextMenu=()=>null;',
  '../../components/StatusRevertDialog': 'export const StatusRevertDialog=()=>null;',
  '../../components/CapacityGauge': 'export const CapacityGauge=()=>null;',
  './TransferDialog': 'export const TransferDialog=()=>null;',
  './InlineDatePicker': 'export const InlineDatePicker=()=>null;',
  './StatusPipeline': 'export const StatusPipeline=()=>null;',
  './LeadTimeCell': 'export const LeadTimeCell=()=>null;',
};
const relay = `
function record(...entry) {
  const data=document.body.dataset;
  data.calls=JSON.stringify([...JSON.parse(data.calls||'[]'),entry]);
}
const issued=id=>id===2;
const order=id=>({
 id, status:issued(id)?'issued':'planned', computed_status:issued(id)?'issued':'planned',
 aerial_id:'Unit-'+id,rag_status:'green',model:'Lift',description:'Sample lift',sales_order:'SO'+id,
 tasks_count:0,tasks_completed:0
});
export {order,record};
export async function sidecarCall(name,body){
 if (name==='get_aerial_locations'||name==='list_locations')return [];
 if(name==='get_order_detail')return {order:order(body.order_id), tasks:[]};
 record(name,body);
 if(name==='generate_book')return {output_path:body.aerials[0]+'.pdf'};
 if(name==='print_document'&&body.pdf_path==='Unit-3.pdf')throw Error('Paper jam');
}`;
const readCalls = (page: Page) =>
  page.evaluate(() => JSON.parse(document.body.dataset.calls || '[]') as unknown[]);
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const generated = (id: number) => ['generate_book', { aerials: ['Unit-' + id] }];
const printed = (id: number) => [
  'print_document',
  { pdf_path: 'Unit-' + id + '.pdf', printer_name: 'Bench', copies: 2, staple_position: 'None' },
];
const transition = (order_id: number) => [
  'update_order_status',
  { order_id, status: 'book_printed' },
];

test('Retired board scrolls each order column independently and distinguishes printing from reprinting', async ({
  page,
}) => {
  const old = archivedFiles([board, detail], 'faf49146e290d5cf313598d5499a99b5f1b6ff63');
  const app = await buildExample(
    `
   import {createRoot} from 'react-dom/client';
   import {useState} from 'react';
   import {KanbanBoard} from './src/pages/schedule/KanbanBoard';
   import {OrderDetailPanel} from './src/components/OrderDetailPanel';
   import {record,order} from './relay';
   const orders=Array.from({length:20},(_,i)=>order(i+1));
   function Demo(){
     const [show,open]=useState(false);
     return <><button onClick={()=>open(true)}>Issued order</button>
       {show ? <div onClick={()=>record('escaped')}><OrderDetailPanel open={true} orderId={2} onClose={()=>{record('close');open(false)}}/></div>:
       <div style={{height:'380px'}}><KanbanBoard orders={orders} batches={[]} stats={{}} locations={[]}
       onMarkComplete={()=>{}} onViewDetail={()=>record('open')} onRevertStatus={()=>{}}/></div>}
     </>
   }
   createRoot(document.getElementById('root')).render(<Demo/>);`,
    { ...old, 'relay.ts': relay },
    {
      ...controls,
      ...Object.fromEntries(
        ['..', '../..'].flatMap((prefix) => [
          [prefix + '/hooks/useSidecar', 'export {sidecarCall} from "./relay";'],
          [
            prefix + '/hooks/useToast',
            `import {record} from './relay';export const useToast=()=>({addToast:e=>record('toast',e.type)})`,
          ],
          [
            prefix + '/hooks/usePrintSettings',
            `export const usePrintSettings=()=>({printerName:'Bench',copies:2})`,
          ],
          [prefix + '/utils/formatDate', `export const formatDate=x=>x;`],
        ]),
      ),
      './Loading': 'export const Loading=()=>null;',
      '../../components/Loading': 'export const Loading=()=>null;',
      './LocationBadge': 'export const LocationBadge=()=>null;',
      '../../components/LocationBadge': 'export const LocationBadge=()=>null;',
    },
  );
  await mountExample(page, app);
  // Compile only the sizing and overflow utilities for this fixture. Nothing
  // else sets scroll rules on individual columns or moves their headers.
  const { compile } = await import('tailwindcss');
  const utilities = await compile('@tailwind utilities;');
  await page.addStyleTag({
    content: utilities.build([
      'h-full',
      'min-h-0',
      'flex',
      'flex-1',
      'flex-col',
      'overflow-x-auto',
      'overflow-y-auto',
      'shrink-0',
      'min-w-[220px]',
    ]),
  });
  const header = page.getByText('Planned', { exact: true });
  const head = await header.boundingBox();
  const last = button(page, 'Build and print book for Unit-20');
  await expect(last).not.toBeInViewport();
  const scroll = await last.evaluate((element) => {
    let parent = element.parentElement;
    while (parent && getComputedStyle(parent).overflowY !== 'auto') parent = parent.parentElement;
    if (!parent) return null;
    parent.scrollTop = parent.scrollHeight;
    return parent.scrollTop;
  });
  expect(scroll).toBeGreaterThan(0);
  await expect(last).toBeInViewport();
  await expect(button(page, 'Build and print book for Unit-2')).toBeInViewport();
  expect(await header.boundingBox()).toEqual(head);
  const expected: unknown[] = [];
  for (const id of [1, 2, 3]) {
    await button(page, 'Build and print book for Unit-' + id).click();
    expected.push(generated(id), printed(id));
    if (id === 1) expected.push(transition(id));
    expected.push(['toast', id === 3 ? 'error' : 'success']);
    await expect.poll(() => readCalls(page)).toEqual(expected);
  }
  await button(page, 'Issued order').click();
  await button(page, 'Generate Book').click();
  await button(page, 'Build and print book for Unit-2').click();
  // Preserved counterexample: the retired details panel regressed an issued
  // order even though the board above handled the same reprint correctly.
  expected.push(generated(2), ['escaped'], generated(2), ['escaped'], printed(2), transition(2), [
    'toast',
    'success',
  ]);
  await expect.poll(() => readCalls(page)).toEqual(expected);
  await button(page, 'Close detail panel').click();
  await expect(header).toBeVisible();
  expect(await readCalls(page)).toEqual([...expected, ['close']]);
});

test('Retired kit selector keeps interleaved sales lines under the assigned aerial after filtering', async ({
  page,
}) => {
  const path = 'src/components/AerialSelector.tsx';
  const example = await buildExample(
    `
 import { createRoot } from 'react-dom/client';
 import { AerialSelector } from './src/components/AerialSelector';
 createRoot(document.getElementById('root')).render(
 <AerialSelector initialSelection={['A-2']} onSelect={selected=>document.body.dataset.picks=JSON.stringify(selected)} />);
 `,
    archivedFiles([path], '3400b9b656f66cb75ea0a8a20eb945c115cf2a86'),
    {
      'lucide-react':
        'export const Search=()=>null,X=()=>null,CheckSquare=()=>null,Square=()=>null;',
      '../hooks/useSidecar': `export async function sidecarCall(action){
 const line={sono:'101',customer:'Example',customer_po:'ABC',description:'Lift',qty:1};
 if(action==='get_open_aerials')return ['A-1','A-2'].map(partno=>({...line,partno,part_assy:'A'}));
 if(action==='get_aerial_tracking')return [];
 if(action==='get_open_kits')return [['SEAL','A-2'],['PAD','A-1'],['PIN','A-2']].map(([partno,parent_aerial])=>({...line,partno,parent_aerial}));
 throw Error(action);
 }`,
    },
  );
  await mountExample(page, example);
  const picks = () =>
    page.evaluate(() => JSON.parse(document.body.dataset.picks || 'null') as string[]);
  await expect(page.getByRole('checkbox', { name: /A-2/ })).toBeChecked();
  expect(await picks()).toEqual(['A-2']);
  await button(page, 'Kits').click();
  const group = (aerial: string) =>
    page.getByText(aerial, { exact: true }).locator('..').getByRole('checkbox');
  await expect(group('A-2')).toHaveCount(2);
  await expect(group('A-2').nth(0)).toHaveAccessibleName(/SEAL/);
  await expect(group('A-2').nth(1)).toHaveAccessibleName(/PIN/);
  await expect(group('A-1')).toHaveAccessibleName(/PAD/);
  expect(await picks()).toEqual([]);
  await group('A-1').check();
  const query = page.getByRole('textbox', { name: 'Search aerials' });
  await query.fill('pin');
  await expect(group('A-1')).toHaveCount(0);
  await expect(group('A-2')).toHaveCount(1);
  await button(page, 'Select All').click();
  expect(await picks()).toEqual(['PAD', 'PIN']);
  await button(page, 'Deselect All').click();
  expect(await picks()).toEqual(['PAD']);
  await query.clear();
  await expect(group('A-1')).toBeChecked();
  await button(page, 'Aerials').click();
  await expect(page.getByRole('checkbox', { checked: true })).toHaveCount(0);
  expect(await picks()).toEqual([]);
});

test('Retired schedule filters broken starts and orphan links and still opens its table after a chart error', async ({
  page,
}) => {
  const app = await buildExample(
    `
 import {createRoot} from 'react-dom/client';
 import {ProductionSchedule} from './src/pages/ProductionSchedule';
 createRoot(document.getElementById('root')).render(<ProductionSchedule/>);`,
    archivedFiles(
      ['src/pages/ProductionSchedule.tsx', 'src/components/ErrorBoundary.tsx'],
      '1f4655eec2bff3fb87da465dcbc45c0f4295c4c8',
    ),
    {
      'lucide-react':
        'export const Calendar=()=>null,Table2=()=>null,Upload=()=>null,Plus=()=>null,AlertTriangle=()=>null,Search=()=>null,X=()=>null,Loader2=()=>null;',
      'wx-react-gantt/dist/gantt.css': 'export {};',
      'wx-react-gantt': `import {useState} from 'react';
 export function Gantt({tasks,links}){
  const [broken,fail]=useState(false);
  if(broken)throw Error('example chart failure');
  return <><output>{JSON.stringify([tasks.map(t=>t.id), links])}</output>
    <button onClick={()=>fail(true)}>Fail chart</button></>;
 }`,
      '@tauri-apps/plugin-dialog': "export const open=()=>{throw Error('unexpected file access')};",
      '../hooks/useToast': 'export const useToast=()=>({addToast:()=>{}});',
      '../hooks/useSidecar': `export async function sidecarCall(action){
 if(action!=='get_schedule_data')throw Error(action);
 const orders=[1,2].map(id=>({id,aerial_id:'Lift-'+id,status:'planned',model:'Platform',description:'Lift',sales_order:'SO-'+id,ship_date:'2025-01-31'}));
 const tasks=[11,12,21].map(id=>({id,order_id:id===21?2:1,name:'Line '+id,start_date:id===21?'broken':'2025-01-01',end_date:'2025-01-02',duration:1,progress:0}));
 const dependencies=[[11,12],[21,11],[11,21],[11,88],[88,11]].map(([predecessor_id,successor_id],i)=>({id:21+i,type:'FS',predecessor_id,successor_id}));
 return {orders,tasks,dependencies};}`,
    },
  );
  await mountExample(page, app);
  await expect(page.locator('output')).toHaveText(
    JSON.stringify([[-1, 11, 12], [{ id: 21, source: 11, target: 12, type: 'e2s' }]]),
  );
  await button(page, 'Fail chart').click();
  await expect(page.getByText(/Gantt chart failed to render/)).toBeVisible();
  await button(page, 'Table view').click();
  await expect(page.getByText('Lift-2', { exact: true })).toBeVisible();
  await page.getByRole('textbox', { name: 'Search schedule orders' }).fill('SO-1');
  await expect(page.getByText('Lift-1', { exact: true })).toBeVisible();
  await expect(page.getByText('Lift-2', { exact: true })).toHaveCount(0);
});
