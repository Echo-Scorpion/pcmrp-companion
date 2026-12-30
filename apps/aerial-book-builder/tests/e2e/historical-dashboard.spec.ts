import { expect, test } from '@playwright/test';
import { buildExample, hasBaseline, mountExample, original } from './historicalExample';

test.skip(!hasBaseline(), 'The pre-cleanup baseline is absent from this checkout');

const hookFixture = `import { createRoot } from 'react-dom/client';
import { useDashboardData } from './src/pages/dashboard/useDashboardData';
import { state } from '../../hooks/useSidecar';

function Cards(){
  const data=useDashboardData();
  const {resolvedAttention, readyCount, stats, refreshing, loading} = data;
  const same = !stats || (resolvedAttention &&
    Object.entries(resolvedAttention).every(([name,n])=>stats[name]===n) &&
    readyCount===stats.ready_for_morning_run);
  return <main>
    <output data-testid="cards">{JSON.stringify([resolvedAttention?.overdue_aerials??null,
      readyCount,loading,refreshing, !!same])}</output>
    <button onClick={data.handleRefresh}>Refresh</button>
  </main>;
}
const root=createRoot(document.getElementById("root"));
window.example={state,unmount(){root.unmount()}};
root.render(<Cards/>);`;
const requests = `const pending = [];
const commits = [];
const initial={overdue_aerials:3, pending_books:1, upcoming_ship_dates:0,shortages:2, ready_for_morning_run:1};
export const state={pending,commits,initial};
export function cacheGet(key){if(key!=='get_dashboard_stats') throw Error(key);return {data:initial,fresh:false};}
export function cacheSet(key, args, data){commits.push([key,data.overdue_aerials]);}
export function sidecarCall(key){return new Promise((resolve,reject)=>pending.push({key,resolve,reject}));}`;

type Reply = { key: string; resolve: (data: object) => void; reject: (reason: Error) => void };
type WindowWithCards = Window & {
  example: {
    state: {
      pending: Reply[];
      commits: [string, number][];
      initial: object;
      tick: () => void;
      native: () => void;
    };
    unmount: () => void;
  };
};

test('keeps every dashboard counter and cache on the latest refresh across every completion order', async ({
  page,
}) => {
  const example = await buildExample(
    hookFixture,
    {
      'src/pages/dashboard/useDashboardData.ts': original(
        'src/pages/dashboard/useDashboardData.ts',
      ),
    },
    {
      '../../hooks/useSidecar': requests,
      '../../lib/sidecarCache': 'export {cacheGet,cacheSet} from "../../hooks/useSidecar";',
      '../../hooks/useLogger': 'export function useLogger(){return {logAction(){}}}',
      '../../lib/morningRun':
        'export function runMorningRun(){throw Error("Unexpected document request")}',
      './dashboardConfig': 'export const REFRESH_INTERVAL_MS=432109;',
      '@tauri-apps/api/event': `import {state} from '../../hooks/useSidecar';
        export async function listen(type,listener){if(type!=='data-changed')throw Error(type);state.native=listener;return ()=>{state.native=undefined}}`,
    },
  );
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.evaluate(() => {
    // Advance only the dashboard timer. Browser and React timing stay real.
    const fallback = window.setInterval.bind(window);
    window.setInterval = ((fn: TimerHandler, delay: number, ...args: unknown[]) => {
      if (delay !== 432109) return fallback(fn, delay, ...args);
      if (typeof fn !== 'function') throw Error('Expected an interval callback');
      (window as unknown as WindowWithCards).example.state.tick = () => fn();
      return 2058043;
    }) as typeof window.setInterval;
  });
  await mountExample(page, example);
  const cards = page.getByTestId('cards');
  await expect(cards).toHaveText('[3,1,false,false,true]');
  await page.evaluate(() => {
    const { pending } = (window as unknown as WindowWithCards).example.state;
    if (pending.length !== 1) throw Error('One initial request expected');
    pending.shift()!.reject(Error('offline'));
  });
  const result = await page.evaluate(async () => {
    const { state, unmount } = (window as unknown as WindowWithCards).example;
    const { pending, commits, initial } = state;
    let previous = 3;
    let ready = 1;
    let generation = 0;
    const orders = (ids: number[]): number[][] =>
      ids.length
        ? ids.flatMap((id) => orders(ids.filter((s) => s !== id)).map((rest) => [id, ...rest]))
        : [[]];
    function requestAll() {
      const button = document.querySelector('button');
      if (!button) throw Error('Missing refresh action');
      button.click();
      state.tick();
      state.native();
      document.dispatchEvent(new Event('visibilitychange'));
      if (pending.length !== 4 || pending.some((r) => r.key !== 'get_dashboard_stats'))
        throw Error('Inconsistent dashboard API calls');
      return pending.splice(0);
    }
    for (const order of orders([0, 1, 2, 3])) {
      for (const failure of [-1, 0, 3]) {
        const before = commits.length;
        const batch = requestAll();
        let currentFinished = false;
        const start = 100 + ++generation * 10;
        for (const i of order) {
          const record = {
            ...initial,
            overdue_aerials: start + i,
            ready_for_morning_run: start + i + 1,
            shortages: start + i + 2,
          };
          if (i === failure) batch[i].reject(Error('offline'));
          else batch[i].resolve(record);
          await Promise.resolve();
          if (i === 3) {
            currentFinished = true;
            if (i !== failure) {
              previous = start + i;
              ready = previous + 1;
            }
          }
          if (commits.length !== before + Number(currentFinished && failure !== 3))
            throw Error('An older refresh wrote to the cache');
          if (
            commits.length > before &&
            commits.at(-1)?.join('/') !== 'get_dashboard_stats/' + previous
          )
            throw Error('Wrong dashboard cache entry');
        }
        const displayed = JSON.stringify([previous, ready, false, false, true]);
        const text = () => document.querySelector('output')?.textContent;
        for (let frame = 0; frame < 20 && text() !== displayed; frame++) {
          await new Promise<void>((done) => requestAnimationFrame(() => done()));
        }
        if (text() !== displayed)
          throw Error(JSON.stringify({ order, failure, displayed, actual: text() }));
      }
    }
    const late = requestAll();
    unmount();
    for (const item of late) item.resolve({ ...initial, overdue_aerials: 99999 });
    await Promise.resolve();
    return [generation, commits.length];
  });
  expect(result).toEqual([72, 48]);
  await expect(cards).toHaveCount(0);
  expect(errors).toEqual([]);
});
