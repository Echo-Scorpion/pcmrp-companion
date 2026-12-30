import { test, expect } from '@playwright/test';
import { buildExample, hasBaseline, mountExample, original, priorChart } from './historicalExample';

test.skip(!hasBaseline(), 'The pre-cleanup work breakdown is absent from this checkout');

// Keep the real data filters, SVG paths and expand/collapse state. The test
// supplies a fixed calendar scale, inert row furniture and a synthetic response.
const standIns = {
  '../../components/Loading': 'export const Loading = () => null;',
  '../../hooks/useToast': 'const addToast=()=>{}; export const useToast = () => ({ addToast });',
  '../../hooks/usePartTypes': 'export const usePartTypes = () => ({partTypes:[]});',
  './WBTreeRow': 'export const TreeRow = ({node}) => <div>{node.id}</div>;',
  './WBBlockersBanner': 'export const WBBlockersBanner = () => null;',
  './WBGantt':
    'export const DAY_WIDTH=24; export const GanttHeader=()=>null; export const GanttRow=()=>null;',
  './scheduleHelpers': 'export const getTaskColor=()=>"#999";',
};

test('Retired breakdown draws only visible BOM occurrences and keeps the first task connected to its kit', async ({
  page,
}) => {
  const entry = `import { createRoot } from 'react-dom/client';
    import { WorkBreakdown } from './chart';
    createRoot(document.getElementById('root')).render(<WorkBreakdown/>);`;
  const example = await buildExample(
    entry,
    { 'chart.tsx': original('src/pages/schedule/WorkBreakdown.tsx') },
    {
      ...standIns,
      '../../hooks/useSidecar': `
      function task(id, task_id, children = []) {
        return {id,level:'task_operation',task_id,children,start_date:'2025-01-01',end_date:'2025-01-03'};
      }
      const section = {id:'kit',level:'aerial_kit',children:[
        task('parent',1,[task('left',2),task('right',2)])
      ]};
      function edge(from,to,edge_kind='bom_hierarchy') {
        return {id:from+'-'+to,predecessor_node_id:from,successor_node_id:to,edge_kind};
      }
      export async function sidecarCall(name) {
        if(name!=='get_work_breakdown') throw Error('Unexpected call');
        return {breakdown:[{id:'order',level:'order',children:[section]}],
          edges:[
            edge('parent','kit'),edge('left','parent'),edge('right','parent'),
            edge('left','parent'),edge('left','right','schedule_dependency'),edge('unknown','kit'),
          ]};
      }`,
    },
  );
  await page.clock.setFixedTime(new Date('2026-12-20T12:00:00Z'));
  await mountExample(page, example);
  const paths = page.locator('svg path[marker-end]');
  const expand = page.getByRole('button', { name: 'Expand all hierarchy nodes' });
  const collapse = page.getByRole('button', { name: 'Collapse all hierarchy nodes' });
  for (let round = 0; round < 2; round++) {
    await expand.click();
    await expect(page.getByText('right', { exact: true })).toBeVisible();
    await expect(paths).toHaveCount(3);
    const ends = await paths.evaluateAll((found) =>
      found.map((element) => {
        const line = element as SVGPathElement;
        return [line.getPointAtLength(0).y, line.getPointAtLength(line.getTotalLength()).y].map(
          Math.round,
        );
      }),
    );
    // Order on row zero, kit one, parent two and two uses of the same part.
    expect(ends.sort((a, b) => a[0] - b[0])).toEqual([
      [90, 54],
      [126, 90],
      [162, 90],
    ]);
    await collapse.click();
    await expect(paths).toHaveCount(0);
  }
});

test('Retired Gantt routes preserve the four historical anchor and lane conventions', async ({
  page,
}) => {
  const versions = ['corner', 'rounded', 'nearChild', 'nearParent'] as const;
  const sources = Object.fromEntries(
    versions.map((version) => [
      version + '.tsx',
      priorChart(version) + '\nexport { computeDependencyPaths as draw };',
    ]),
  );
  const imports = versions
    .map((version) => 'import {draw as ' + version + "} from './" + version + "';")
    .join('\n');
  const example = await buildExample(
    imports +
      `
    const layouts={corner,rounded,nearChild,nearParent};
    const result=[];
    const day=n=>'2025-01-'+String(n+1).padStart(2,'0');
    for(const [layout,draw] of Object.entries(layouts)){
      for(const first of [1,4])for(const left of [1,4,7])for(const right of [1,4,7]){
        const last=5-first;
        const nodes=Array.from({length:5},(_,i)=>({id:'unused'+i,level:'blank'}));
        for (const [row,x] of [[first,left],[last,right]]) {
          nodes[row]={id:'row'+row,level:'task_operation',task_id:row,start_date:day(x),end_date:day(x+1)};
        }
        const link={id:'pair',predecessor_node_id:'row'+first,successor_node_id:'row'+last,edge_kind:'bom_hierarchy'};
        const lines=draw(nodes,[link,{...link,id:'duplicate'}],new Date(day(0)+'T00:00:00').getTime(),new Set());
        result.push({layout,first,last,left,right,lines:lines.map(line=>line.d)});
      }
    }
    document.getElementById('root').textContent=JSON.stringify(result);
  `,
    sources,
    {
      ...standIns,
      '../../hooks/useSidecar': 'export const sidecarCall=()=>{throw Error("Unexpected call")};',
    },
  );
  await mountExample(page, example);
  const results: {
    layout: string;
    first: number;
    last: number;
    left: number;
    right: number;
    lines: string[];
  }[] = JSON.parse(await page.locator('#root').innerText());
  expect(results).toHaveLength(72);
  for (const { layout, first, last, left, right, lines } of results) {
    expect(lines).toHaveLength(1);
    const coordinates = lines[0].match(/-?\d+(?:\.\d+)?/g)!.map(Number);
    const route = lines[0].replace(/[^MLQ]/g, '');
    const row = layout === 'corner' || layout === 'rounded' ? 28 : 36;
    const start = (left + 1) * 24;
    const finish = right * 24;
    expect(coordinates.slice(0, 2)).toEqual([start, first * row + row / 2]);
    expect(coordinates.slice(-2)).toEqual([
      finish,
      last * row + (layout === 'corner' ? 24 : row / 2),
    ]);
    expect(coordinates[2]).toBeGreaterThan(start);
    if (layout === 'corner') {
      expect(route).toBe('MLLL');
      expect(coordinates[2]).toBe(start + 10);
    } else if (layout === 'rounded') {
      expect(route).toBe('MLQLQL');
      expect(coordinates[4]).toBe(start < finish ? (finish + start) / 2 : start + 12);
    } else {
      expect(route).toBe('MLQLQLQLQL');
      const parent = layout === 'nearParent';
      const boundary = parent ? last + Number(first > last) : first + Number(first < last);
      expect(coordinates[4]).toBe(start + 10);
      expect(coordinates[11]).toBe(boundary * row - 4);
      expect(coordinates[15]).toBe(coordinates[11]);
      expect(coordinates[16]).toBe(finish - 10);
    }
  }
});
