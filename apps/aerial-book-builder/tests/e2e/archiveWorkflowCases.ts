import { test, expect, type Page } from '@playwright/test';
import { archivedFiles, buildExample, hasBaseline, mountExample } from './historicalExample';

// These former screens were removed. Mount their actual components, substituting
// only the external boundaries under test. No native client or printer is used.
test.skip(!hasBaseline(), 'Local history is unavailable for these retired workflows');

const recorded = (page: Page) =>
  page.evaluate(() => JSON.parse(document.body.dataset.recorded ?? '[]') as unknown[]);
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const journal = `const trace=[];
export function record(...entry) {
  trace.push(entry);
  document.body.dataset.recorded=JSON.stringify(trace);
}`;

const printRelay =
  journal +
  `
const rejected = new Set(['build','print']);
export async function sidecarCall(method,params){
  record(method,params);
  const id = params.aerials?.[0] ?? params.aerial;
  if (method === 'generate_book' && id === 'B' && rejected.delete('build')) throw Error('No drawing');
  if (method === 'print_book' && params.aerial_id === 'A' && rejected.delete('print')) throw Error('Printer stopped');
}`;
const books = `
 const orders = ['A','B','C','D'].map((aerial_id,i) =>
   ({id:11+i, aerial_id, model:'Unit '+aerial_id, is_ready_to_release:i<3}));`;

const generate = (id: string) => ['generate_book', { aerials: [id] }];
const print = (id: string) => ['print_book', { aerial_id: id }];
const printed = (id: number) => ['update_order_status', { order_id: id, status: 'book_printed' }];

test('Retired release wizard skips generation errors but still advanced a refused print', async ({
  page,
}) => {
  const app = await buildExample(
    `import {createRoot} from 'react-dom/client';
    import {ReleaseCycleWizard} from './src/components/ReleaseCycleWizard';
    ${books}
    createRoot(document.getElementById('root')).render(<ReleaseCycleWizard
      readyOrders={orders.slice(0,3)} allOrders={orders} onClose={()=>{}} onComplete={()=>{}}/>);`,
    archivedFiles(
      ['src/components/ReleaseCycleWizard.tsx'],
      '10a7dece23ffe15c4508f587f79c349202a9dae2',
    ),
    { '../hooks/useSidecar': printRelay, './Loading': 'export const Loading=()=>null' },
  );
  await mountExample(page, app);
  await expect(page.getByText('3 selected')).toBeVisible();
  await expect(page.getByRole('checkbox').last()).not.toBeChecked();
  await button(page, 'Next: Print MRP').press('Enter');
  await button(page, 'Skip').click();
  expect(await recorded(page)).toEqual([]);
  await button(page, 'Build & Print Books').click();
  await expect(button(page, 'Done')).toBeVisible();
  // Counterexample to "book_printed implies a successful print" in this
  // retired workflow. A succeeded at generation but its printer refused it.
  expect(await recorded(page)).toEqual([
    generate('A'),
    print('A'),
    printed(11),
    generate('B'),
    generate('C'),
    print('C'),
    printed(13),
  ]);
  await expect(page.getByText('2 OK', { exact: true })).toBeVisible();
  await expect(page.getByText('1 failed', { exact: true })).toBeVisible();
});
test('Retired batch print kept the aerials separate on both sides of the IPC rename and retried only failures', async ({
  page,
}) => {
  const versions = [
    ['4f05168aed276ca66c6e127a901de04d271d33b5', (id: string) => ['generate_book', { aerial: id }]],
    ['10a7dece23ffe15c4508f587f79c349202a9dae2', generate],
  ] as const;
  for (const [revision, make] of versions) {
    const app = await buildExample(
      `import {createRoot} from 'react-dom/client';
      import {BatchActionBar} from './src/components/BatchActionBar';
      ${books}
      createRoot(document.getElementById('root')).render(
        <BatchActionBar selectedCount={3} selectedOrders={orders.slice(0,3)}/>);`,
      archivedFiles(['src/components/BatchActionBar.tsx'], revision),
      {
        '../hooks/useSidecar': printRelay,
        '../hooks/useToast': 'export const useToast=()=>({setBatchBarVisible:()=>{}})',
        './Loading': 'export const Loading=()=>null',
      },
    );
    await mountExample(page, app);
    await button(page, 'Batch Print').press('Enter');
    await expect(page.getByText('Updated 1 of 3. 2 failed.')).toBeVisible();
    await expect(page.getByText('Book OK, print failed')).toBeVisible();
    const first = [
      make('A'),
      print('A'),
      printed(11),
      make('B'),
      make('C'),
      print('C'),
      printed(13),
    ];
    expect(await recorded(page)).toEqual(first);
    await button(page, 'Retry Failed').click();
    await expect(page.getByText('Updated 2 of 2.')).toBeVisible();
    expect(await recorded(page)).toEqual([
      ...first,
      make('A'),
      print('A'),
      printed(11),
      make('B'),
      print('B'),
      printed(12),
    ]);
    await expect(button(page, 'Retry Failed')).toHaveCount(0);
    await page.goto('about:blank');
  }
});

test('Retired dispatch separates the sales order, single description and grouped items', async ({
  page,
}) => {
  const app = await buildExample(
    `import {createRoot} from 'react-dom/client';
    import {DispatchTable} from './src/components/DispatchTable';
    ${journal}
    const orders=[
      ['A','  ','UT','Upper boom','aerial'],
      ['B',null,'UT','UT','aerial'],
      ['C',null,'UT',null,'aerial'],
      ['D',' 0012 ','ZX','Part','aerial'],
      ['E','0012','ZD','Kit','kit'],
      ['F','0009','AA','Regular','aerial'],
    ].map(([aerial_id,sales_order,model,description,order_type],i)=>({
      id:1+i, aerial_id,sales_order,model,description,order_type,rag_status:'gray'
    }));
    createRoot(document.getElementById('root')).render(
      <DispatchTable orders={orders} selectedIds={[]} onSelectAll={()=>record('all')}
        onToggleSelection={id=>record('check',id)} onRowClick={order=>record('select',order.id)}
        onGroupClick={group=>record(group.salesOrder,group.orders.map(o=>o.id))} />);`,
    archivedFiles(['src/components/DispatchTable.tsx']),
    {
      './InlineDateCell': 'export const InlineDateCell=()=>null',
      '../lib/statusColors': `export const RAG_BADGE={gray:{label:'Unknown'}}, RAG_BORDER={gray:''},
        ragSortValue=()=>0, worstRag=()=> 'gray';`,
    },
  );
  await mountExample(page, app);
  const grid = page.getByRole('grid', { name: 'Dispatch table' });
  const row = (key: string) =>
    grid
      .locator('tbody tr')
      .filter({ has: page.getByRole('checkbox', { name: 'Select ' + key, exact: true }) });
  await expect(grid.locator('tbody tr')).toHaveCount(5);
  for (const [id, expected] of [
    ['A', 'UT Upper boom'],
    ['B', 'UT'],
    ['C', 'UT'],
    ['0012', 'D (+1 kit)'],
    ['0009', 'F'],
  ] as const) {
    const cells = row(id).locator('td');
    await expect(cells.nth(1)).toContainText(id);
    const description = cells.nth(2);
    await expect(description).toHaveText(expected);
    await expect(description).toHaveClass(/\btext-sky\b/);
    expect(await description.locator('*').count()).toBe(0);
  }
  await row('A').locator('td').nth(2).click();
  await row('0012').getByRole('checkbox').click();
  await row('0012').locator('td').nth(2).click();
  await row('0009').locator('td').nth(2).click();
  expect(await recorded(page)).toEqual([
    ['select', 1],
    ['check', 4],
    ['check', 5],
    ['0012', [4, 5]],
    ['0009', [6]],
  ]);
});

test('ERP comparison focuses search from the office checkbox and preserves the selected rows @archive', async ({
  page,
  context,
}) => {
  await context.setOffline(true);
  const requests: string[] = [];
  page.on('request', (r) => {
    if (!r.url().startsWith('file:')) requests.push(r.url());
  });
  await page.goto(
    new URL('../../../../docs/analysis/2026-12-17-companion-gap-review.html', import.meta.url).href,
  );
  const stage = page.locator('#current'),
    office = page.locator('#office'),
    search = page.locator('#search');
  await expect(page.locator('.enhanced')).toBeAttached();
  const choices = await stage
    .locator('option')
    .evaluateAll((nodes) => nodes.map((n) => n.getAttribute('value') ?? '').filter(Boolean));
  expect(choices.length).toBeGreaterThan(1);
  const visible = () =>
    page.locator('.finding:not([hidden])').evaluateAll((ns) => ns.map((n) => n.id));
  for (const option of choices) {
    await stage.selectOption(option);
    await office.focus();
    await page.keyboard.press('Space');
    const ids = await visible();
    await expect(office).toBeChecked();
    await page.keyboard.press('/');
    await expect(search).toBeFocused();
    await expect(search).toHaveValue('');
    await page.keyboard.press('/');
    await expect(search).toHaveValue('/');
    await page.keyboard.press('Escape');
    await expect(search).toHaveValue('');
    await expect(office).toBeChecked();
    await expect(stage).toHaveValue(option);
    expect(await visible()).toEqual(ids);
    await office.uncheck();
  }
  expect(requests).toEqual([]);
});

test('Retired replan kept the acting employee and result across a declined retry and blocked stale work', async ({
  page,
}) => {
  const app = await buildExample(
    `import {createRoot} from 'react-dom/client';
     import {Replanning} from './src/pages/Replanning';
     createRoot(document.getElementById('root')).render(<Replanning/>);`,
    archivedFiles(['src/pages/Replanning.tsx'], 'f55e12dd634e924891e0399fa4c0cc23409006b5'),
    {
      '../hooks/useCurrentUser':
        "export const useCurrentUser=()=>({ currentUser:{display_name:'Sample Planner'} });",
      '../hooks/useSidecar':
        journal +
        `
       let commits=0;
       export async function sidecarCall(method,args) {
         if(method==='get_schedule_data') return {orders:[]};
         record(method,args);
         if(method==='evaluate_disruption')return {qualifies:true,trust_state:args.material_id,correlation_id:'one'};
         if(method==='generate_replan')return {correlation_id:'two',order_count:1,
           orders:[{order_id:'SO-42',before_sequence:3,after_sequence:1}]};
         if(method==='commit_replan'){
           if(!commits++)throw Error('Could not commit');
           return {receipt:'R-42'};
         }
         throw Error('Unexpected method');
       }`,
      './replanning/DisruptionInputForm': `export function DisruptionInputForm({selectedMaterialId,onMaterialIdChange}) {
      return <input aria-label="Fixture" value={selectedMaterialId} onChange={event=>onMaterialIdChange(event.target.value)}/>;
    }`,
      './replanning/ReplanProposalPanel': `export const ReplanProposalPanel=({replan})=><div>{replan.orders[0].order_id}</div>;`,
      './replanning/CommitReplanSection': `export function CommitReplanSection({blockingReasons,commitDisabled,onCommitClick,commitResult}) {
      return <><button disabled={commitDisabled} onClick={onCommitClick}>Review plan</button>
      <output>{commitResult?.receipt || blockingReasons[0]?.code}</output></>;
    }`,
      '../components/SafeCommitDrawer': `export const SafeCommitDrawer=({open,onConfirm,diffPreview})=>
      open && <button onClick={onConfirm}>{diffPreview[0].field+' '+diffPreview[0].before+' to '+diffPreview[0].after}</button>;`,
    },
  );
  await mountExample(page, app);
  const review = button(page, 'Review plan');
  const start = async (state: string) => {
    await page.getByLabel('Fixture').fill(state);
    await button(page, 'Evaluate Disruption').click();
    await expect(page.getByTestId('trust-state-badge')).toHaveText(state);
    await button(page, 'Generate Replan').click();
    await expect(page.getByText('SO-42', { exact: true })).toBeVisible();
  };
  const output = page.locator('output');
  for (const state of ['stale', 'degraded', 'conflicted']) {
    await start(state);
    await expect(review).toBeDisabled();
    await expect(output).toHaveText('TRUST_STATE_' + state.toUpperCase());
  }
  await start('fresh');
  const submit = async () => {
    await review.press('Enter');
    await button(page, 'SO-42 Seq 3 to Seq 1').click();
  };
  await submit();
  await expect(page.getByText('Could not commit')).toBeVisible();
  await expect(review).toBeEnabled();
  await submit();
  await expect(output).toHaveText('R-42');
  await expect(review).toBeDisabled();
  const commands = (await recorded(page)).filter(
    (v) => Array.isArray(v) && v[0] === 'commit_replan',
  );
  const command = [
    'commit_replan',
    {
      correlation_id: 'two',
      trust_state: 'fresh',
      schedule_completion_confirmed: true,
      expected_version: 1,
      actor: 'Sample Planner',
    },
  ];
  expect(commands).toEqual([command, command]);
});

test('Retired decal counts partition filtered rows once and clear the selected aerial', async ({
  page,
}) => {
  const app = await buildExample(
    `import {createRoot} from 'react-dom/client';
    import {Decals} from './src/pages/Decals';
    createRoot(document.getElementById('root')).render(<Decals/>);`,
    archivedFiles(['src/pages/Decals.tsx'], 'e5e9a6a8d8babc8a6111a3c0b02ea717a8965045'),
    {
      '../components/PageHeader': 'export const PageHeader=()=>null',
      '../components/AerialSelector': 'export const AerialSelector=()=>null',
      '../components/ContextMenu': 'export const ContextMenu=()=>null',
      '../hooks/useToast': 'export const useToast=()=>({addToast:()=>{}});',
      '../hooks/useLogger': 'export const useLogger=()=>({logAction:()=>{}});',
      '../hooks/useAerialContext': `import {useState} from 'react';
         export function useAerialContext(){const [selectedAerials,setSelectedAerials]=useState(['X-1']);return {selectedAerials,setSelectedAerials};}`,
      'react-router-dom': 'export const useNavigate=()=>()=>{};',
      '../utils/exportCsv':
        'export const exportToCsv=()=>{throw Error("No exports in this example")};',
      '@tanstack/react-virtual': `export const useVirtualizer=({count})=>({ getTotalSize:()=>count*30,
        getVirtualItems:()=>Array.from({length:count},(_,index)=>({index,start:30*index,size:30})) });`,
      '../hooks/useSidecar':
        journal +
        `export async function sidecarCall(method,params) {
         if(method==='get_hot_folder_status')return {path:''};
         record(method,params);
         if(method!=='get_decals')throw Error('Unexpected call');
         return ['Blue','Red','Red','Blue'].map((description,i)=>({
           part_number:'A'+i,has_file:i===1||i===2,qty_required:1,description}));
       }`,
    },
  );
  await mountExample(page, app, true);
  const filter = page.getByPlaceholder('Filter decals...');
  const exact = (text: string) => page.getByText(text, { exact: true });
  await expect(exact('4 decals')).toBeVisible();
  for (const [term, found, missing] of [
    ['', 2, 2],
    ['bLuE', 0, 2],
    ['RED', 2, 0],
    ['other', 0, 0],
    ['a1', 1, 0],
    [' ', 2, 2],
  ] as const) {
    await filter.fill(term);
    await expect(exact(found + missing + ' decals')).toBeVisible();
    await expect(exact('Found')).toHaveCount(found);
    await expect(exact('Missing')).toHaveCount(found ? missing : 0);
    await expect(exact('No decal files found')).toHaveCount(!found && missing ? 1 : 0);
    await expect(exact('No decals match your search.')).toHaveCount(found + missing === 0 ? 1 : 0);
    if (found) await expect(exact(found + ' found')).toBeVisible();
    if (missing) await expect(exact(missing + ' missing')).toBeVisible();
  }
  await button(page, 'Clear Aerials').press('Enter');
  await expect(exact('Select aerials to view their decals.')).toBeVisible();
  await expect(exact('0 decals')).toBeVisible();
  expect(await recorded(page)).toEqual([['get_decals', { aerials: ['X-1'], global: false }]]);
});
