import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { buildExample, mountExample } from './historicalExample';

// Exercise the surviving local print panel independently of the service-mode workflows.
// Render the source under review, but never bind a desktop bridge or printer.
const entry = `import { createRoot } from 'react-dom/client';
  import { PrintHistory } from './src/components/PrintHistory';
  createRoot(document.getElementById('root')).render(<PrintHistory open onClose={()=>{}}/>);`;

const fixture = `
const delivery = 29;
const rows = Array.from({length: 36}, (_, index) => ({
  id: index+1, parent_job_id:delivery, status: index<3?'completed':'pending',
  data:{document_type:'full_production_book',document_name:'Group '+(index+1)},
  type:'print_document',retry_count:0,created_at:'2026-12-24T12:00:00Z'
}));
const requests=[];
const output=document.createElement('output');
document.body.appendChild(output);
function check(allowed) {
  if (!allowed) throw Error('Unexpected print request');
}
export async function sidecarCall(method, body) {
  if (method==='list_print_jobs') return structuredClone(rows.slice(-body.limit).reverse());
  if (method==='get_production_document_delivery'){
    check(body.delivery_id===delivery);
    return {print_jobs:structuredClone(rows)};
  }
  check(body.requested_by==='Operator');
  if (method==='cancel_production_book_remaining') {
    check(body.delivery_id===delivery);
    for (const row of rows) if (row.status==='pending') row.status='cancelled';
    return {job_summary:{cancelled:33,completed:3,failed:0,running:0},print_jobs:structuredClone(rows)};
  }
  const current=rows.find(x=>x.id===body.job_id);
  check(current);
  if (method==='cancel_production_document_job') {
    check(current.status==='pending');
    current.status='cancelled';
    return {status:current.status};
  }
  check(method==='reprint_production_document_job' && current.status==='cancelled');
  check(body.idempotency_key && body.confirmed_after_queue_check===false);
  check(!rows.some(r=>r.data.supersedes_job_id===current.id));
  requests.push(current.id);
  output.textContent=requests.join(',');
  const id=rows.length+1;
  rows.push({...current,id,status:'pending',data:{
    ...current.data, document_name:'New attempt '+id, supersedes_job_id:current.id,
  }});
  return {status:'pending',job_id:id};
}
`;

test('Print History reaches every cancelled Book group and offers only the newest attempt', async ({
  page,
}) => {
  const files = [
    'components/PrintHistory.tsx',
    'components/Loading.tsx',
    'lib/statusColors.ts',
    'lib/jobTime.ts',
  ];
  const source = Object.fromEntries(
    files.map((file) => [
      'src/' + file,
      readFileSync(new URL('../../src/' + file, import.meta.url), 'utf8'),
    ]),
  );
  const example = await buildExample(entry, source, {
    '../hooks/useCurrentUser':
      'export const useCurrentUser=()=>({currentUser:{display_name:"Operator"}});',
    '../hooks/useToast': 'export const useToast=()=>({addToast:()=>{}});',
    '../hooks/useSidecar': fixture,
  });
  // A private secure origin for the real browser UUID API. Never contact a server.
  const origin = 'https://print-history.invalid/';
  await page.route('**/*', (route) =>
    route.request().url() === origin
      ? route.fulfill({ contentType: 'text/html', body: '<!doctype html>' })
      : route.abort(),
  );
  await page.goto(origin);
  await mountExample(page, example);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const continuation = button('Print cancelled group');
  const group = (n: number) => page.getByText('Group ' + n, { exact: true });
  await expect(button('Cancel Print')).toHaveCount(15);
  await expect(group(4)).toHaveCount(0);
  await button('Show older history').press('Enter');
  await expect(button('Cancel Print')).toHaveCount(30);
  await button('Cancel remaining').click();
  await expect(page.getByText('All groups and attempts for Book 29')).toBeVisible();
  await expect(continuation).toHaveCount(33);
  await expect(button('Reprint Print')).toHaveCount(3);
  await expect(page.getByText(/^Group \d+$/)).toHaveText(
    Array.from({ length: 36 }, (_, index) => 'Group ' + (36 - index)),
  );
  await expect(button('Show older history')).toHaveCount(0);
  await button('Recent history').click();
  await expect(group(4)).toHaveCount(0);
  await button('All groups').click();
  await expect(continuation).toHaveCount(33);
  await group(4).scrollIntoViewIfNeeded();
  await expect(group(4)).toBeInViewport();
  await continuation.last().press('Enter');
  await expect(page.locator('output')).toHaveText('4');
  await expect(page.getByText('New attempt 37')).toBeVisible();
  await expect(continuation).toHaveCount(32);
  await button('Cancel Print').click();
  await expect(continuation).toHaveCount(33);
  await continuation.first().click();
  await expect(page.locator('output')).toHaveText('4,37');
  await expect(page.getByText('New attempt 38')).toBeVisible();
  await expect(continuation).toHaveCount(32);
  await expect(button('Reprint Print')).toHaveCount(3);
});
