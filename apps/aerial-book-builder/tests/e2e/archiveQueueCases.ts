import { expect, test } from '@playwright/test';
import { archivedFiles, buildExample, hasBaseline, mountExample } from './historicalExample';

test.skip(!hasBaseline(), 'The retired queue is unavailable in this checkout');

// The buttons provide their own accessible names. Icons are decorative here.
// The real selection, completion, local storage and cache code run in the page.
const controls = {
  '../components/Loading': 'export const Loading=()=>null;',
  'lucide-react': `const icon=()=>null;
  export {icon as RefreshCw,icon as CheckCircle2,icon as Circle,icon as AlertTriangle,
     icon as Clock,icon as ArrowRight,icon as Sunrise};`,
};

test('Retired queue invalidates completion across remounts and passes the encoded shortage to triage', async ({
  page,
}) => {
  const app = await buildExample(
    `import {createRoot} from 'react-dom/client';
   import {useState} from 'react';
   import {MorningQueue} from './src/pages/MorningQueue';
   import {ShortageTriage} from './src/pages/ShortageTriage';
   import {cacheSet,cacheGet} from './src/lib/sidecarCache';
   import {Location} from 'react-router-dom';
   cacheSet('get_morning_queue',{role:'pat'},{items:[]});
   cacheSet('get_inventory',{},'unrelated');
   function Preview(){
    const [mount,rerender]=useState(0);
    const [url,navigate]=useState('');
    return <Location.Provider value={{navigate,url}}>
       <button onClick={()=>rerender(mount+1)}>Reopen</button>
       <button onClick={()=>document.body.dataset.fresh=JSON.stringify([
           cacheGet('get_morning_queue',{role:'pat'}).fresh,
           cacheGet('get_morning_queue',{role:'kristi'}).fresh,
           cacheGet('get_inventory',{}).fresh])}>Inspect</button>
       {url ? <ShortageTriage/> : <MorningQueue key={mount}/>}
     </Location.Provider>
   }
   createRoot(document.getElementById('root')).render(<Preview/>);`,
    archivedFiles(
      ['src/pages/MorningQueue.tsx', 'src/pages/ShortageTriage.tsx', 'src/lib/sidecarCache.ts'],
      'b9e15a3f8d0ef4227adb6184faf4a7901e3f7268',
    ),
    {
      ...controls,
      'react-router-dom': `import {createContext,useContext} from 'react';
       export const Location=createContext({});
       export const useNavigate=()=>useContext(Location).navigate;
       export const useSearchParams=()=>[new URL(useContext(Location).url,location.origin).searchParams];`,
      '../hooks/useCurrentUser': "export const useCurrentUser=()=>({currentUser:{role:'buyer'}});",
      '../hooks/useSidecar': `let reads=0;
       export async function sidecarCall(method,params){
         if(method==='get_morning_queue'&&params.role==='kristi'){
           document.body.dataset.reads=String(++reads);
           return { generated_at:new Date().toISOString(),items:[{id:'line',title:'Review '+reads, severity:'high',type:'purchasing',
             deep_link:'/shortages?search=A%2FB%20%26%20C'}] };
         }
         if(method==='get_shortage_triage_queue')return {total:3,items:['A/B & C','A/B','Z'].map((part_number,i)=>({
            part_number,description:['Clip','Panel','Base'][i],affected_refs:['S/O '+(i+10)],lead_time_days:8,shortage_qty:4,risk_score:37}))};
         throw Error('Unexpected call');
       }`,
    },
  );
  await mountExample(page, app, true);
  const press = (name: string) => page.getByRole('button', { name, exact: true }).press('Enter');
  const cache = async (fresh: boolean[]) => {
    await press('Inspect');
    await expect(page.locator('body')).toHaveAttribute('data-fresh', JSON.stringify(fresh));
  };
  await expect(page.getByText('Review 1', { exact: true })).toBeVisible();
  await cache([true, true, true]);
  await press('Reopen');
  await expect(page.getByText('Review 1', { exact: true })).toBeVisible();
  await press('Mark complete');
  await cache([false, false, true]);
  await press('Reopen');
  await expect(page.getByText('Review 2', { exact: true })).toBeVisible();
  await cache([false, true, true]);
  await press('Mark incomplete');
  await cache([false, false, true]);
  await press('Reopen');
  await expect(page.getByText('Review 3', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Mark complete' })).toBeVisible();
  await press('Go to Review 3');
  const search = page.getByTestId('triage-search-input');
  await expect(search).toHaveValue('A/B & C');
  const numbers = page.getByTestId('shortage-part-number');
  await expect(numbers).toHaveText(['A/B & C']);
  await search.fill('s/o 11');
  await expect(numbers).toHaveText(['A/B']);
  await search.fill('BaSE');
  await expect(numbers).toHaveText(['Z']);
  await search.fill('missing');
  await expect(numbers).toHaveCount(0);
  await search.fill('');
  await expect(numbers).toHaveText(['A/B & C', 'A/B', 'Z']);
  await expect(page.locator('body')).toHaveAttribute('data-reads', '3');
});

test('Retired queue follows a changing employee role until the operator chooses a view', async ({
  page,
}) => {
  const app = await buildExample(
    `import {createRoot} from 'react-dom/client';
   import {useState} from 'react';
   import {MorningQueue} from './src/pages/MorningQueue';
   import {Role} from '../hooks/useCurrentUser';
   function Preview(){
     const [role,change]=useState('');
     return <Role.Provider value={role}>
       <input aria-label="Role" value={role} onChange={e=>change(e.target.value)} />
       <MorningQueue/>
     </Role.Provider>
   }
   createRoot(document.getElementById('root')).render(<Preview/>);`,
    archivedFiles(
      ['src/pages/MorningQueue.tsx', 'src/pages/morningQueueUtils.ts'],
      '8d6e3edb8fa61e845f1834b8e0b3633540bbce33',
    ),
    {
      ...controls,
      'react-router-dom': 'export const useNavigate=()=>()=>{};',
      '../hooks/useCurrentUser': `import {createContext,useContext} from 'react';
      export const Role=createContext('');
      export const useCurrentUser=()=>({currentUser:{role:useContext(Role)}});`,
      '../lib/sidecarCache': 'export const cacheGet=()=>null,cacheSet=()=>{};',
      '../hooks/useSidecar': `export async function sidecarCall(method,{role}){
       if(method!=='get_morning_queue')throw Error(method);
       return {generated_at:new Date().toISOString(),items:[{id:'one',title:'Rows for '+role}]}
    }`,
    },
  );
  await mountExample(page, app, true);
  const select = (name: string) =>
    page.getByRole('button', { name: 'Select ' + name + ' queue', exact: true });
  const check = async (name: string) => {
    await expect(select(name)).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('button[aria-pressed="true"]')).toHaveCount(1);
    await expect(page.getByText('Rows for ' + name.toLowerCase(), { exact: true })).toBeVisible();
  };
  const role = page.getByLabel('Role', { exact: true });
  await check('Pat');
  for (const [value, owner] of [
    ['buyer', 'Kristi'],
    ['engineer', 'Morgan'],
    ['scheduler', 'Pat'],
    ['admin', 'Morgan'],
    ['unknown', 'Pat'],
  ]) {
    await role.fill(value);
    await check(owner);
  }
  await select('Kristi').press('Enter');
  for (const value of ['admin', 'scheduler', 'engineer', '']) {
    await role.fill(value);
    await check('Kristi');
  }
});

test.describe('Local schedule', () => {
  test.use({ timezoneId: 'America/Chicago' });
  test('Retired schedule clamps visible rows and keeps local dates and the explicit sales order', async ({
    page,
  }) => {
    const app = await buildExample(
      `import {getLocalDateString,getVisibleRowIndex,resolveScheduleSearchParam} from './src/utils/scheduleDeepLink';
      Object.assign(window,{localDay:getLocalDateString});
      const movement=[];
      for(let size=0;size<=27;++size){
         for(let cursor=-1;cursor<size;++cursor)
            for(const direction of ['up','down'])
              movement.push(getVisibleRowIndex(cursor,direction,size));
      }
      const search=[];
      for(const so of [null,'','01','A/B & 4'])for(const alias of [null,'','02','C+D']){
         const p=new URLSearchParams();
         if(so!==null)p.set('so',so);
         if(alias!==null)p.set('search',alias);
         search.push(resolveScheduleSearchParam(new URLSearchParams(p.toString())));
      }
      document.body.dataset.result=JSON.stringify({search,movement});`,
      archivedFiles(['src/utils/scheduleDeepLink.ts'], '1d3a330a0b910487b072a2859e8e529289fa9d2f'),
      {},
    );
    await page.clock.setFixedTime(new Date('2024-03-10T05:59:00Z'));
    await mountExample(page, app);
    for (const [instant, expected] of [
      ['2024-03-10T05:59:59Z', '2024-03-09'],
      ['2024-03-10T06:00:00Z', '2024-03-10'],
      ['2024-03-11T04:59:59Z', '2024-03-10'],
      ['2024-03-11T05:00:00Z', '2024-03-11'],
      ['2024-11-03T06:30:00Z', '2024-11-03'],
      ['2024-11-03T07:30:00Z', '2024-11-03'],
      ['2025-01-01T05:59:59Z', '2024-12-31'],
      ['2025-01-01T06:00:00Z', '2025-01-01'],
    ]) {
      await page.clock.setFixedTime(new Date(instant));
      expect(
        await page.evaluate(() => {
          if (!('localDay' in window) || typeof window.localDay !== 'function')
            throw new Error('The archived date helper was unavailable.');
          return window.localDay();
        }),
      ).toBe(expected);
    }
    const result = await page.evaluate(() => JSON.parse(document.body.dataset.result!));
    const expected = [];
    for (let size = 0; size <= 27; size++) {
      const rows = Array.from({ length: size }, (_, i) => i);
      for (const current of [-1, ...rows]) {
        expected.push(rows[current - 1] ?? rows[0] ?? -1, rows[current + 1] ?? rows.at(-1) ?? -1);
      }
    }
    expect(result.movement).toEqual(expected);
    const aliases = [
      { soValue: null, source: null },
      { soValue: null, source: null },
      { soValue: '02', source: 'search-alias' },
      { soValue: 'C+D', source: 'search-alias' },
    ];
    expect(result.search).toEqual([
      ...aliases,
      ...aliases,
      ...Array(4).fill({ soValue: '01', source: 'so' }),
      ...Array(4).fill({ soValue: 'A/B & 4', source: 'so' }),
    ]);
  });
});
