import { readFileSync } from 'node:fs';
import { buildExample, mountExample } from './historicalExample';
import { expect, test } from '@playwright/test';

// Use the current hook and cache with real React dependency comparisons.
// Keep even the array identity unchanged. Only the meaning of 1001 changes.
const entry = `import { createRoot } from 'react-dom/client';
import { useCallback, useRef, useState } from 'react';
import { useReactiveData } from './src/hooks/useReactiveData';
import { cacheMarkStale } from './src/lib/sidecarCache';

const selection = ['1001'];
function Table() {
  const [byOrder, setByOrder] = useState(false);
  const params = useCallback(ids => byOrder ? { sales_order: ids } : { aerials: ids }, [byOrder]);
  const read = useReactiveData('explode_bom', selection, params, { debounceMs: 10 });
  const original = useRef(read.refetch);
  return <main>
    <output>{JSON.stringify([read.data, read.loading, read.refreshing, read.ready, read.error])}</output>
    <button onClick={() => setByOrder(value => !value)}>Switch source</button>
    <button onClick={() => {
      cacheMarkStale('explode_bom');
      window.dispatchEvent(new Event('data-changed'));
    }}>Source changed</button>
    <button onClick={() => {
      cacheMarkStale('explode_bom');
      void original.current();
    }}>Finish earlier edit</button>
  </main>;
}
createRoot(document.getElementById('root')).render(<Table />);`;

const sidecar = `const calls = [];
export function sidecarCall(method, params) {
  return new Promise(resolve => {
    const id = calls.push([method, params]);
    window.addEventListener('reply-' + id, event => resolve(event.detail), { once: true });
    document.documentElement.dataset.reads = JSON.stringify(calls);
  });
}`;

test('refreshes the current source when the same identifier switches between aerial and sales order', async ({
  page,
}) => {
  const current = (path: string) => readFileSync(new URL('../../' + path, import.meta.url), 'utf8');
  const example = await buildExample(
    entry,
    {
      'src/hooks/useReactiveData.ts': current('src/hooks/useReactiveData.ts'),
      'src/lib/sidecarCache.ts': current('src/lib/sidecarCache.ts'),
    },
    { './useSidecar.ts': sidecar },
  );
  await mountExample(page, example);
  const expected: [string, Record<string, string[]>][] = [];
  const state = page.locator('output');
  const answer = async (params: Record<string, string[]>, prior: string | null, label: string) => {
    const id = expected.push(['explode_bom', params]);
    await expect(page.locator('html')).toHaveAttribute('data-reads', JSON.stringify(expected));
    await expect(state).toHaveText(JSON.stringify([prior, !prior, !!prior, false, null]));
    await page.evaluate(
      ({ id, label }) => window.dispatchEvent(new CustomEvent('reply-' + id, { detail: label })),
      { id, label },
    );
    await expect(state).toHaveText(JSON.stringify([label, false, false, true, null]));
  };

  const aerial = { aerials: ['1001'] };
  const order = { sales_order: ['1001'] };
  const switchSource = page.getByRole('button', { name: 'Switch source' });
  await answer(aerial, null, 'A1');
  await switchSource.click();
  await answer(order, 'A1', 'S1');
  await page.getByRole('button', { name: 'Source changed' }).click();
  await answer(order, 'S1', 'S2');
  await page.getByRole('button', { name: 'Finish earlier edit' }).click();
  await answer(order, 'S2', 'S3');
  await switchSource.click();
  // Both sources were marked stale. Only the aerial's cached row belongs to this key.
  await answer(aerial, 'A1', 'A2');
});

// Exercise the checked-in hook with real React effect cleanup. Use a paused
// browser clock so an extra render cannot make a broken timer look correct.
const changes = `import { createRoot } from "react-dom/client";
import { useEffect, useState } from 'react';
import { useDiffHighlight } from './src/hooks/useDiffHighlight';

function Table() {
  const [snapshot, setSnapshot] = useState({quantity: 10, number: 1});
  const [ack, setAck] = useState(0);
  const items = snapshot.quantity === null ? [] : [
    {part: "A", shelf: snapshot.quantity, incoming: 20 - snapshot.quantity},
    {part: "B", shelf: 1, incoming: 1},
  ];
  const diffs = useDiffHighlight(items, 'part', ['shelf', 'incoming'], 2000);
  useEffect(() => setAck(snapshot.number), [snapshot]);
  useEffect(() => {
    const update = (event) => setSnapshot(event.detail);
    window.addEventListener("replace", update);
    return () => window.removeEventListener("replace", update);
  }, []);
  return <output data-ready={ack}>{JSON.stringify([
    diffs.get('A')?.shelf ?? null, diffs.get('A')?.incoming ?? null, diffs.get('B')?.shelf ?? null,
  ])}</output>;
}
const root = createRoot(document.getElementById("root"));
root.render(<Table />);
window.addEventListener('finish', () => root.unmount(), { once: true });`;

test('Inventory highlights expire at the last real change even with unchanged refreshes', async ({
  page,
}) => {
  const source = 'src/hooks/useDiffHighlight.ts';
  const example = await buildExample(
    changes,
    {
      [source]: readFileSync(new URL('../../' + source, import.meta.url), 'utf8'),
    },
    {},
  );
  await page.clock.install({ time: new Date('2026-11-03T12:00:00Z') });
  await page.clock.pauseAt(new Date('2026-11-03T12:01:00Z'));
  await mountExample(page, example);
  const values = page.locator('output');
  const clean = '[null,null,null]';
  await expect(values).toHaveAttribute('data-ready', '1');
  await expect(values).toHaveText(clean);
  let number = 1;
  const show = async (quantity: number | null, expected: string) => {
    await page.evaluate((detail) => window.dispatchEvent(new CustomEvent('replace', { detail })), {
      quantity,
      number: ++number,
    });
    await expect(values).toHaveAttribute('data-ready', String(number));
    await expect(values).toHaveText(expected);
  };
  const up = '["up","down",null]';
  const down = '["down","up",null]';
  await show(12, up);
  for (const elapsed of [1, 11, 487, 1500]) {
    await page.clock.runFor(elapsed);
    await show(12, up);
  }
  await page.clock.runFor(1);
  await expect(values).toHaveText(clean);
  await show(11, down);
  await page.clock.runFor(1999);
  await show(14, up);
  await page.clock.runFor(1);
  await expect(values).toHaveText(up);
  await page.clock.runFor(1999);
  await expect(values).toHaveText(clean);
  await show(12, down);
  await show(null, clean);
  await show(8, clean);
  await show(9, up);
  await page.evaluate(() => window.dispatchEvent(new Event('finish')));
  await page.clock.runFor(2000);
  await expect(values).toHaveCount(0);
});

test('restoring a stale Inventory filter keeps its totals and drops the other filter’s error', async ({
  page,
}) => {
  const current = (path: string) => readFileSync(new URL('../../' + path, import.meta.url), 'utf8');
  const example = await buildExample(
    `import { createRoot } from 'react-dom/client';
     import { useState } from 'react';
     import { useServerQuery } from './src/hooks/useServerQuery';
     import { cacheMarkStale } from './src/lib/sidecarCache';
     function Table() {
       const [search, select] = useState('A');
       const q = useServerQuery('query_inventory', { search });
       return <main>
         <output>{JSON.stringify([q.items, q.total, q.aggregates.onhand, q.loading])}</output>
         <div role="alert">{q.error}</div>
         <button onClick={() => select('B')}>Filter B</button>
         <button onClick={() => {
           cacheMarkStale('query_inventory');
           window.dispatchEvent(new Event('data-changed'));
         }}>Refresh B</button>
         <button onClick={() => select('A')}>Restore A</button>
       </main>;
     }
     createRoot(document.getElementById('root')).render(<Table />);`,
    {
      'src/hooks/useServerQuery.ts': current('src/hooks/useServerQuery.ts'),
      'src/lib/sidecarCache.ts': current('src/lib/sidecarCache.ts'),
    },
    {
      './useSidecar': `let calls = '';
        export async function sidecarCall(method, { search }) {
          document.documentElement.dataset.calls = calls += search;
          if (calls === 'ABB') throw Error('B refresh failed');
          if (calls === 'ABBA') await new Promise(resolve =>
            window.addEventListener('release-a', resolve, { once: true }));
          const n = calls.length;
          return { items: [search + n], total: n, aggregates: { onhand: 10 * n } };
        }`,
    },
  );
  await mountExample(page, example);
  const row = page.locator('output');
  const error = page.getByRole('alert');
  await expect(row).toHaveText('[["A1"],1,10,false]');
  await page.getByText('Filter B').click();
  await expect(row).toHaveText('[["B2"],2,20,false]');
  await page.getByText('Refresh B').click();
  await expect(error).toContainText('B refresh failed');
  await page.getByText('Restore A').click();
  await expect(page.locator('html')).toHaveAttribute('data-calls', 'ABBA');
  await expect(row).toHaveText('[["A1"],1,10,false]');
  expect.soft(await error.textContent()).toBe('');
  await page.evaluate(() => window.dispatchEvent(new Event('release-a')));
  await expect(row).toHaveText('[["A4"],4,40,false]');
  await expect(error).toBeEmpty();
  await expect(page.locator('html')).toHaveAttribute('data-calls', 'ABBA');
});

test('Inventory retries the missing page once, ignores concurrent notifications and retires an old observer', async ({
  page,
}) => {
  const current = (path: string) => readFileSync(new URL('../../' + path, import.meta.url), 'utf8');
  const example = await buildExample(
    `import {createRoot} from 'react-dom/client';
import {useState, useRef} from 'react';
import {useServerQuery} from './src/hooks/useServerQuery';
function Table() {
 const [search, change] = useState('OLD');
 const current = useServerQuery('query_inventory',{search},{pageSize:2});
 const earlier = useRef(null);
 return <main>
  <output>{JSON.stringify([current.items,current.total,current.aggregates.onhand,current.loading,current.loadingMore])}</output>
  <div role="alert">{current.error}</div>
  <button onClick={()=>current.loadMore()}>Next page</button>
  <button onClick={()=>{current.loadMore(); current.loadMore()}}>Two notifications</button>
  <button onClick={()=>{earlier.current=current.loadMore;change('NEW')}}>Change filter</button>
  <button onClick={()=>earlier.current()}>Old observer</button>
 </main>
}
createRoot(document.getElementById('root')).render(<Table/>);`,
    {
      'src/hooks/useServerQuery.ts': current('src/hooks/useServerQuery.ts'),
      'src/lib/sidecarCache.ts': current('src/lib/sidecarCache.ts'),
    },
    {
      './useSidecar': `const calls=[];
export async function sidecarCall(method,{search,offset,limit}) {
 const key = search + offset;
 calls.push(key);
 document.documentElement.dataset.calls=calls.join(' ');
 if (key==='OLD2' && calls.filter(x=>x===key).length===1) throw Error('Second page unavailable');
 if (key==='OLD2') await new Promise(ok=>window.addEventListener('resume',ok,{once:true}));
 if (method!=='query_inventory' || limit!==2) throw Error('unexpected query');
 return {items:[search+offset,search+(offset+1)],total:6,aggregates:{onhand:search==='OLD'?15:21}};
}`,
    },
  );
  await mountExample(page, example);
  const rows = page.locator('output'),
    error = page.getByRole('alert');
  const calls = page.locator('html');
  const more = page.getByRole('button', { name: 'Next page' });
  const pair = page.getByRole('button', { name: 'Two notifications' });
  const first = '[["OLD0","OLD1"],6,15,false,false]';
  await expect(rows).toHaveText(first);
  await more.click();
  await expect(error).toContainText('Second page unavailable');
  await expect(rows).toHaveText(first);
  await pair.click();
  await expect(calls).toHaveAttribute('data-calls', 'OLD0 OLD2 OLD2');
  await expect(rows).toHaveText('[["OLD0","OLD1"],6,15,false,true]');
  await page.evaluate(() => window.dispatchEvent(new Event('resume')));
  await expect(rows).toHaveText('[["OLD0","OLD1","OLD2","OLD3"],6,15,false,false]');
  await expect(error).toBeEmpty();
  await pair.click();
  await expect(rows).toHaveText('[["OLD0","OLD1","OLD2","OLD3","OLD4","OLD5"],6,15,false,false]');
  await more.click();
  await expect(calls).toHaveAttribute('data-calls', 'OLD0 OLD2 OLD2 OLD4');
  // The retired observer must not start an append against the new offset.
  await page.getByText('Change filter').click();
  const next = '[["NEW0","NEW1"],6,21,false,false]';
  await expect(rows).toHaveText(next);
  await page.getByText('Old observer').click();
  await expect(calls).toHaveAttribute('data-calls', 'OLD0 OLD2 OLD2 OLD4 NEW0');
  await expect(rows).toHaveText(next);
  await more.click();
  await expect(rows).toHaveText('[["NEW0","NEW1","NEW2","NEW3"],6,21,false,false]');
  await expect(calls).toHaveAttribute('data-calls', 'OLD0 OLD2 OLD2 OLD4 NEW0 NEW2');
});

test('Lean reads hide prior rows and errors on A to B to A, owner change and re-enable', async ({
  page,
}) => {
  const current = (path: string) => readFileSync(new URL('../../' + path, import.meta.url), 'utf8');
  const example = await buildExample(
    `import { createRoot } from 'react-dom/client';
import { useLayoutEffect, useState } from 'react';
import { useLeanData } from './src/service/leanHooks';

const owners = ['X', 'Y'].map(scope => ({ scope, valid: () => true }));
const calls = [];
function read(owner, { search }, signal) {
  return new Promise((resolve, reject) => {
    const id = calls.push(owner.scope + search);
    window.addEventListener('reply-' + id, ({ detail }) => {
      if (detail.error) reject(new Error(detail.error));
      else resolve(detail.data);
    }, { once: true });
    // A simulated transport may reply even after cancellation.
    signal.addEventListener('abort',()=>{ document.documentElement.dataset.lastAbort=String(id); },{once:true});
    document.documentElement.dataset.calls = calls.join(' ');
  });
}
function Table() {
  const [owner, setOwner] = useState(owners[0]);
  const [search, setSearch] = useState('A');
  const [enabled, setEnabled] = useState(true);
  const { data, error } = useLeanData(owner, read, { search }, enabled);
  // Capture the first commit even if an effect clears stale content immediately.
  useLayoutEffect(() => {
    document.documentElement.dataset.first = JSON.stringify([data, error]);
  }, [owner, search, enabled]);
  return <main>
    <output data-view={owner.scope + search + (enabled ? ' on' : ' off')}>
      {JSON.stringify([data, error])}
    </output>
    <button onClick={() => setSearch(search === 'A' ? 'B' : 'A')}>Filter</button>
    <button onClick={() => setOwner(owners[1])}>Owner</button>
    <button onClick={() => setEnabled(!enabled)}>Enable</button>
  </main>;
}
createRoot(document.getElementById('root')).render(<Table />);`,
    {
      'src/service/leanHooks.ts': current('src/service/leanHooks.ts'),
      'src/service/interfaceLanguage/issue.ts': current('src/service/interfaceLanguage/issue.ts'),
    },
    {
      './interfaceLanguage': 'export const useUiText = () => text => text;',
      './leanCommands': 'export class LeanRejection extends Error {}',
    },
  );
  await mountExample(page, example);
  const root = page.locator('html');
  const output = page.locator('output');
  const calls: string[] = [];
  const pending = async (button: string, owner: string, search: string, enabled = true) => {
    if (button) await page.getByRole('button', { name: button, exact: true }).click();
    if (enabled) calls.push(owner + search);
    const view = owner + search + (enabled ? ' on' : ' off');
    await expect(output).toHaveAttribute('data-view', view);
    await expect(root).toHaveAttribute('data-calls', calls.join(' '));
    // The request is gated. Check both outcomes even if the first return is stale.
    const at = view + ' after ' + calls.join(' ');
    expect.soft(await root.getAttribute('data-first'), 'first commit ' + at).toBe('[null,null]');
    expect.soft(await output.textContent(), 'pending ' + at).toBe('[null,null]');
  };
  const reply = async (data: string | null, error: string | null = null) => {
    await page.evaluate(
      ({ id, data, error }) =>
        window.dispatchEvent(new CustomEvent('reply-' + id, { detail: { data, error } })),
      { id: calls.length, data, error },
    );
    await expect(output).toHaveText(JSON.stringify([data, error]));
    await expect(root).toHaveAttribute('data-calls', calls.join(' '));
  };

  await pending('', 'X', 'A');
  await reply('old row');
  // Leave both B requests pending. Neither prior A outcome may reappear.
  await pending('Filter', 'X', 'B');
  await pending('Filter', 'X', 'A');
  await reply(null, 'old error');
  await pending('Filter', 'X', 'B');
  await pending('Filter', 'X', 'A');
  await reply('fresh row');
  await pending('Owner', 'Y', 'A');
  await reply('Y row');
  await pending('Enable', 'Y', 'A', false);
  await pending('Enable', 'Y', 'A');
  await reply('Y updated');
  await page.evaluate(async () => {
    window.dispatchEvent(new CustomEvent('reply-2', { detail: { data: 'late B' } }));
    window.dispatchEvent(new CustomEvent('reply-4', { detail: { error: 'late B failure' } }));
    await new Promise<void>((ok) => requestAnimationFrame(() => requestAnimationFrame(() => ok())));
  });
  await expect(output).toHaveText('["Y updated",null]');
  await expect(root).toHaveAttribute('data-calls', calls.join(' '));
});
