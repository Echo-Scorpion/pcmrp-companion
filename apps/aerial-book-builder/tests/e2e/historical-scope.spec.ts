import { test, expect } from '@playwright/test';
import {
  hasBaseline,
  archivedFiles,
  original,
  buildExample,
  mountExample,
} from './historicalExample';
import './archiveWorkflowCases';
import './archiveQueueCases';
import './archiveBoardCases';
import './archiveTimelineCases';

test.skip(!hasBaseline(), 'Retired scope selector is absent from this checkout');

test('Retired packet selector exposes keyboard actions for single orders, sets and aerials', async ({
  page,
}) => {
  const example = await buildExample(
    `import { createRoot } from 'react-dom/client';
     import { ScopeSelector } from './src/components/ScopeSelector';
     function accept(items,mode) {
       document.querySelector('output').textContent = JSON.stringify([mode, items.map(i => i.aerial_id)]);
     }
     createRoot(document.getElementById('root')).render(<>
       <ScopeSelector onWorkingSetResolved={accept} />
       <output aria-label="Items sent to the next step" />
     </>);`,
    { 'src/components/ScopeSelector.tsx': original('src/components/ScopeSelector.tsx') },
    {
      '../hooks/useSidecar': `export async function sidecarCall(method, payload) {
        if (method !== 'resolve_scope') throw Error('Unexpected call');
        if (payload.identifiers.includes('missing'))
          return {code:'VALIDATION_ERROR',message:'One order is missing'};
        return {resolved_working_set:payload.identifiers.map(id => ({aerial_id:payload.scope_type + '/' + id}))};
      }`,
    },
  );
  await mountExample(page, example);
  const box = page.getByRole('textbox');
  const resolve = page.getByRole('button', { name: 'Resolve scope', exact: true });
  const items = page.getByRole('listitem');
  const output = page.locator('output');
  await expect(resolve).toBeDisabled();
  await box.fill(' , ; ');
  await resolve.press('Enter');
  await expect(page.getByText('Enter at least one identifier')).toBeVisible();
  await expect(output).toBeEmpty();

  for (const [choice, mode, input, ids] of [
    ['sales order', 'sales_order_single', ' 00007 ', ['00007']],
    ['sales order', 'sales_order_set', ' 00007; 00008,  00009 ', ['00007', '00008', '00009']],
    ['aerial/kit', 'aerial_kit', 'A/1 B-2', ['A/1', 'B-2']],
  ] as const) {
    const change = page.getByRole('button', { name: 'Select ' + choice + ' scope', exact: true });
    await change.press('Space');
    await box.fill(input);
    if (ids.length === 1) await resolve.press('Enter');
    else await box.press('Enter');
    const labels = ids.map((id) => mode + '/' + id);
    const expected = JSON.stringify([mode, labels]);
    await expect(output).toHaveText(expected);
    await expect(items).toHaveText(labels);
    await box.fill('missing');
    await resolve.press('Enter');
    await expect(page.getByText('One order is missing')).toBeVisible();
    await expect(items).toHaveCount(0);
    await expect(output).toHaveText(expected);
    await expect(resolve).toBeEnabled();
  }
});

test('Retired tabs kept nested routes distinct and breadcrumb callbacks stayed stable across updates', async ({
  page,
}) => {
  const inputs = archivedFiles([
    'src/components/Breadcrumbs.tsx',
    'src/components/SecondaryTabs.tsx',
  ]);
  const example = await buildExample(
    `import {useState,useEffect} from 'react';
      import {createRoot} from 'react-dom/client';
      import {BreadcrumbProvider,Breadcrumbs,useBreadcrumbExtras} from './src/components/Breadcrumbs';
      import {SecondaryTabs} from './src/components/SecondaryTabs';
      import {Route} from 'react-router-dom';
      let calls=0;
      function View() {
       const [item,choose]=useState('A');
       const {setExtras,clearExtras}=useBreadcrumbExtras();
       useEffect(()=>{
         // Bound a regression to the fixture, even if the old effect were to loop.
         if(++calls>5)throw Error('Repeated effect');
         document.body.dataset.effects=String(calls);
         setExtras([{label:'Section',onClick:()=>choose('B')},{label:item}]);
         return clearExtras;
       },[setExtras,clearExtras,item]);
       return <>
        <Breadcrumbs/>
        <SecondaryTabs tabs={[{path:'/orders',label:'Orders'},{path:'/orders-extra',label:'Other'}]}/>
        <SecondaryTabs tabs={[{path:'/orders',label:'Only'}]}/>
       </>;
      }
      createRoot(document.getElementById('root')).render(<Route><BreadcrumbProvider><View/></BreadcrumbProvider></Route>);`,
    inputs,
    {
      'react-router-dom': `import {createContext,useContext,useState} from 'react';
        const State=createContext(null);
        export function Route({children}){
          const [pathname,set]=useState('/orders/nested');
          return <State.Provider value={{pathname,set}}>{children}</State.Provider>;
        }
        export function useLocation(){return useContext(State)}
        export function useNavigate(){
          const {set}=useContext(State);
          return path=>set(path===-1?'/orders/nested':path);
        }`,
      'lucide-react': 'export const ChevronLeft=()=>null,ChevronRight=()=>null;',
    },
  );
  await mountExample(page, example);
  const tabs = page.getByRole('tablist', { name: 'Section tabs' });
  const crumbs = page.getByRole('navigation', { name: 'Breadcrumb' });
  await expect(tabs).toHaveCount(1);
  for (const [name, item, total] of [
    ['Orders', 'A', 1],
    ['Other', 'A', 1],
    ['Other', 'B', 2],
    ['Orders', 'B', 2],
  ] as const) {
    if (name === 'Other' && item === 'A') await tabs.getByRole('tab', { name: 'Other' }).click();
    if (name === 'Other' && item === 'B')
      await crumbs.getByRole('button', { name: 'Section' }).click();
    if (name === 'Orders' && item === 'B')
      await crumbs.getByRole('button', { name: 'Go back' }).click();
    await expect(tabs.getByRole('tab', { selected: true })).toHaveText(name);
    await expect(tabs.getByRole('tab', { selected: false })).toHaveCount(1);
    await expect(crumbs.getByText(item, { exact: true })).toBeVisible();
    await expect(page.locator('body')).toHaveAttribute('data-effects', String(total));
  }
});

test('Retired scheduling retried with a ceiling and refreshed only the selected task and order', async ({
  page,
}) => {
  const files = archivedFiles([
    'src/hooks/useScheduleContext.tsx',
    'src/hooks/useScheduleDashboard.ts',
    'src/hooks/useScheduleOrders.ts',
  ]);
  const app = await buildExample(
    `import {createRoot} from 'react-dom/client';
    import {ScheduleProvider,useScheduleCtx} from './src/hooks/useScheduleContext';
    import {useScheduleDashboard} from './src/hooks/useScheduleDashboard';
    import {useScheduleOrders} from './src/hooks/useScheduleOrders';
    import {useState} from 'react';
    function Warnings(){
     const {dismissWarning,dismissedWarnings}=useScheduleDashboard();
     return <><button onClick={()=>dismissWarning('ABC')}>Hide one</button><span id="hidden-ids">{JSON.stringify([...dismissedWarnings])}</span></>;
    }
    function Display(){
      const {error,dashboard,dateFrom,setDateFrom}=useScheduleCtx();
      const {setSelectedOrderId,orderDetailTasks,orderActions}=useScheduleOrders();
      const [n,setN]=useState(0);
      return <>
       <div id="answer">{error || dashboard?.orders.map(o=>o.rag_status).join(' / ')}</div>
       <button onClick={()=>setSelectedOrderId(12)}>View job</button>
       <button onClick={()=>orderActions.regenerateTasks(12,'A-012','2027-02-24')}>Generate</button>
       <button onClick={()=>setDateFrom('2027-01-01')}>Change date</button>
       <div id="tasks">{orderDetailTasks.map(t=>t.title).join(' ')}</div>
       <button onClick={()=>setN(n+1)}>Remount alerts</button>
       <Warnings key={n}/>
      </>;
    }
    createRoot(document.getElementById('root')).render(<ScheduleProvider><Display/></ScheduleProvider>);`,
    files,
    {
      './useSidecar.ts': `let calls=0;
        export async function sidecarCall(method,params){
          if(['get_this_week','list_locations','get_location_overview'].includes(method))return [];
          if(method==='delete_schedule_tasks'){
            document.body.dataset.cleared=String(params.order_id);
            return;
          }
          if(method==='generate_schedule_tasks'){
            document.body.dataset.details=JSON.stringify(params);
            return;
          }
          if(method!=='get_schedule_dashboard') throw Error('Unexpected synthetic method '+method);
          document.body.dataset.call=String(++calls);
          document.body.dataset.from=params.date_from;
          if(calls<=3) throw Error('Retry '+calls);
          return {orders:[
            {id:12,rag:'green',is_overdue:true},
            {id:13,is_overdue:true},
            {id:14,days_until_ship:7},
            {id:15,ship_date:'2027-05-01',days_until_ship:8},
            {id:16}
          ]};
        }`,
      '../lib/sidecarCache': 'export const deduplicatedFetch=(_op,_request,read)=>read();',
      '@tauri-apps/api/core': `export async function invoke(command,{method,params}){
        if(command!=='sidecar_call'||method!=='get_order_detail'||params.order_id!==12)throw Error('Wrong job');
        return {order:{id:12},tasks:[{title:document.body.dataset.details?'Rebuilt':'Initial'}]};
      }`,
    },
  );
  await page.clock.install({ time: new Date('2027-01-01T12:00:00Z') });
  await page.clock.pauseAt(new Date('2027-01-01T12:00:20Z'));
  await mountExample(page, app, true);
  const root = page.locator('body'),
    state = page.locator('#answer');
  const control = (name: string) => page.getByRole('button', { name, exact: true });
  await expect(state).toHaveText('Retry 1');
  for (const [call, delay] of [
    [1, 120000],
    [2, 240000],
    [3, 300000],
    [4, 60000],
  ] as const) {
    await page.clock.fastForward(delay - 1);
    await expect(root).toHaveAttribute('data-call', String(call));
    await page.clock.fastForward(1);
    await expect(root).toHaveAttribute('data-call', String(call + 1));
    await expect(state).toHaveText(
      call < 3 ? 'Retry ' + (call + 1) : 'green / red / yellow / green / gray',
    );
  }
  await control('View job').click();
  await expect(page.locator('#tasks')).toHaveText('Initial');
  await control('Generate').click();
  await expect(page.locator('#tasks')).toHaveText('Rebuilt');
  await expect(root).toHaveAttribute('data-cleared', '12');
  await expect(root).toHaveAttribute(
    'data-details',
    JSON.stringify({ order_id: 12, aerial_id: 'A-012', ship_date: '2027-02-24' }),
  );
  await control('Change date').click();
  await expect(root).toHaveAttribute('data-from', '2027-01-01');
  await control('Hide one').click();
  await control('Remount alerts').click();
  await expect(page.locator('#hidden-ids')).toHaveText('["ABC"]');
  await control('Hide one').click();
  await expect(page.locator('#hidden-ids')).toHaveText('["ABC"]');
  expect(await page.evaluate(() => sessionStorage.getItem('schedule-dismissed-warnings'))).toBe(
    '["ABC"]',
  );
});

test('Retired order planning preserved the aerial on refresh but cleared it during a fresh mount', async ({
  page,
}) => {
  const files = archivedFiles(['src/pages/schedule/SchedulePlanning.tsx']);
  const app = await buildExample(
    `import {createRoot} from 'react-dom/client';
      import {useState} from 'react';
      import {SchedulePlanning} from './src/pages/schedule/SchedulePlanning';
      const read=async()=>null;
      const generate=async(...args)=>{document.body.dataset.generated=JSON.stringify(args)};
      function Demo(){
       const [seq,tick]=useState(0);
       const [view,switchView]=useState(0);
       const orders=[1,2,3].map(id=>({
         sales_order:id===3?'0018':'0017',id,aerial_id:'A-00'+id,ship_date:'2027-01-0'+id
       }));
       return <>
         <button onClick={()=>tick(seq+1)}>New snapshot</button>
         <button onClick={()=>switchView(view+1)}>Reopen screen</button>
         <SchedulePlanning key={view} schedule={{loading:false,dashboard:{orders,seq},getMrpDelta:read,regenerateTasks:generate}}/>
       </>;
      }
      createRoot(document.getElementById('root')).render(<Demo/>);`,
    files,
    {
      '../../components/Loading': 'export const Loading=()=>null;',
      '../../components/StatusPipeline': 'export const StatusPipeline=()=>null;',
      './BlockerBanner': 'export const BlockerBanner=()=>null;',
      './TaskDetailCard': 'export const TaskDetailCard=()=>null;',
      './AerialSummaryPanel': 'export const AerialSummaryPanel=()=><span>Choose an aerial</span>;',
      './DashboardSummaryPanel': 'export const DashboardSummaryPanel=()=>null;',
      './RagDot': 'export const RagDot=()=>null;',
      '../../lib/statusColors': 'export const worstRag=()=>"gray";',
      './scheduleHelpers': 'export const selectorTypeBadge=()=>({cls:"",label:"fixture"});',
      '../../hooks/useSidecar':
        'export const sidecarCall=async method=>method==="get_schedule_data"?{dependencies:[]}:[];',
      '../../lib/sidecarCache': 'export const deduplicatedFetch=(name,params,read)=>read();',
      '@tauri-apps/api/core': `export async function invoke(method,{params}){
       document.body.dataset.reads=String(1+Number(document.body.dataset.reads??'0'));
       return {tasks:[{id:params.order_id*10,order_id:params.order_id,title:"Task "+params.order_id}]};
     }`,
      '../../hooks/useToast': 'export const useToast=()=>({addToast:()=>{}});',
      '../../utils/formatDate': 'export const formatDate=x=>x;',
      'lucide-react': 'export const RefreshCw=()=>null;',
      './SalesOrderSelector': `export const SalesOrderSelector=({selectedSo,onSelect})=><>
       <output>{selectedSo}</output>
       {["0017","0018"].map(id=><button key={id} onClick={()=>onSelect(id)}>SO {id}</button>)}</>;`,
      './TaskTreePanel': `export const TaskTreePanel=({orders,onAerialSelect})=><>
       {orders.map(o=><button key={o.id} onClick={()=>onAerialSelect(o.id)}>Select {o.aerial_id}</button>)}</>;`,
      './AerialWorkPanel': `export const AerialWorkPanel=({order,tasks,onGenerateTasks})=><div>
       <div id="selected">{order.aerial_id} / {tasks.map(t=>t.title).join(', ')}</div>
       <button onClick={()=>onGenerateTasks(order.id)}>Generate for selected</button></div>;`,
    },
  );
  await mountExample(page, app, true);
  const press = (label: string) => page.getByRole('button', { name: label, exact: true }).click();
  const displayed = page.locator('#selected');
  await press('SO 0017');
  await press('Select A-002');
  await expect(displayed).toHaveText('A-002 / Task 2');
  await press('Generate for selected');
  await expect(page.locator('body')).toHaveAttribute('data-generated', '[2,"A-002","2027-01-02"]');
  await expect(page.locator('body')).toHaveAttribute('data-reads', '2');
  await press('New snapshot');
  await expect(page.locator('body')).toHaveAttribute('data-reads', '4');
  await expect(displayed).toHaveText('A-002 / Task 2');
  const saved = () =>
    page.evaluate(() =>
      ['wb-selected-so', 'wb-selected-aerial'].map((k) => localStorage.getItem(k)),
    );
  expect(await saved()).toEqual(['0017', '2']);
  await press('Reopen screen');
  await expect(page.locator('output')).toHaveText('0017');
  await expect(page.getByText('Choose an aerial', { exact: true })).toBeVisible();
  expect(await saved()).toEqual(['0017', null]);
  await press('SO 0018');
  await expect(displayed).toHaveText('A-003 / Task 3');
  expect(await saved()).toEqual(['0018', '3']);
});

test('Retired date cell saves once per changed date and preserves the value on Escape', async ({
  page,
}) => {
  const file = 'src/components/InlineDateCell.tsx';
  const example = await buildExample(
    `import { createRoot } from 'react-dom/client';
    import { useState } from 'react';
    import { InlineDateCell } from './src/components/InlineDateCell';
    function Slot(){
      const [day,setDay]=useState(null);
      const [history,setHistory]=useState([]);
      return <><InlineDateCell value={day} onSave={value=>{setHistory(prior=>[...prior,value]);setDay(value)}}/><button>Next</button><output>{JSON.stringify(history)}</output></>
    }
    createRoot(document.getElementById('root')).render(<Slot/>);`,
    archivedFiles([file], '8f84fddb05dd3ba18d7d82feaa0b705dd93c86c2'),
    { '../utils/formatDate': 'export const formatDate = value=>value;' },
  );
  await mountExample(page, example);
  const control = page.getByRole('button', { name: /Click to edit/ });
  const field = page.getByLabel('Edit date');
  for (const [from, to, action, expected] of [
    [null, '2028-02-29', 'Enter', ['2028-02-29']],
    ['2028-02-29', '2030-10-11', 'Escape', ['2028-02-29']],
    ['2028-02-29', '2028-02-29', 'Enter', ['2028-02-29']],
    ['2028-02-29', '2029-03-01', 'blur', ['2028-02-29', '2029-03-01']],
    ['2029-03-01', '', 'Enter', ['2028-02-29', '2029-03-01', null]],
  ] as const) {
    await control.click();
    await expect(field).toHaveValue(from ?? '');
    await expect(field).toBeFocused();
    await field.fill(to);
    if (action === 'blur') await page.getByRole('button', { name: 'Next' }).click();
    else await field.press(action);
    await expect(control).toBeVisible();
    await expect(page.locator('output')).toHaveText(JSON.stringify(expected));
  }
});

test('Retired schedule colors the actual nested bar labels in both chart layouts', async ({
  page,
}) => {
  const file = 'src/index.css';
  const css = archivedFiles([file], '2eae5198d20c67d2bc5134c45e53903fdf096e84')[file];
  await page.setContent(
    '<!DOCTYPE html><style>body{color:#232324}</style><main class="gantt-dark-theme"></main><aside class="wx-task-bar"><div class="wx-content">Outside</div></aside>',
  );
  // Read only the historical task-bar rules. No assets or external style sheets are loaded.
  const rules = [...css.matchAll(/(?:^\.gantt-dark-theme [^{]*\{[^}]*\})/gm)]
    .map((m) => m[0])
    .filter((m) => m.includes('.wx-bar.wx-task') || m.includes('.wx-task-bar'));
  expect(rules.length).toBeGreaterThan(0);
  const style = rules.join('\n');
  expect(style).not.toMatch(/@import|url\(/i);
  await page.addStyleTag({ content: style });
  for (const bar of ['wx-bar wx-task', 'wx-task-bar']) {
    for (const markup of ['content', 'div', 'span']) {
      await page.locator('main').evaluate(
        (node, { bar, markup }) => {
          const block = document.createElement('div');
          block.className = bar;
          const child = document.createElement(markup === 'span' ? 'span' : 'div');
          if (markup === 'content') child.className = 'wx-content';
          child.textContent = 'Press';
          block.append(child);
          node.replaceChildren(block);
        },
        { bar, markup },
      );
      const label = page.getByText('Press', { exact: true });
      await expect(label).toHaveCSS('color', 'rgb(255, 255, 255)');
      await expect(label).not.toHaveCSS('text-shadow', 'none');
    }
  }
  await expect(page.getByText('Outside', { exact: true })).toHaveCSS('color', 'rgb(35, 35, 36)');
});
