import { readFileSync } from 'node:fs';
import { readWorkRequests, reviewWorkRequest } from './generated/sdk.gen';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { purchaseDetail, saveOrder, submitSavedDraft } from './purchaseClient';
import { recordedOrder } from '../../tests/fixtures/receiverEvidence';
import { sidecarCall } from '../hooks/useSidecar';
import {
  pollInventoryEvents,
  readOperatorRecovery,
  readOperatorReadiness,
  readOperatorTrace,
  readBinderHistory,
  recordBinderCheck,
  queryInventory,
  configureCompanyCatalog,
  readPartPlanning,
  setPartLead,
  subscribeInventory,
} from './client';
import { serviceFetch } from './transport';
import { catalogReads } from './catalogReads';
import { openBom, saveBomDraft } from './engineeringBomClient';
import {
  readEngineeringWorkspace,
  changeEngineeringWorkspace,
  readEngineeringBomAnalysis,
} from './client';
import { RemoteStreamRejection } from '../lib/remoteFetch';
import { queryLibrary, readLibraryContent, readLibraryStatus } from './client';
import {
  classifyParts,
  prepareServiceBook,
  prepareServiceReport,
  readServiceReportPreparation,
  calculateServiceReportTable,
  generateServiceReport,
  readServiceReportJob,
  readServiceReportPdf,
  prepareServiceWorkOrders,
  generateServiceWorkOrders,
  readServiceWorkOrders,
  readServiceWorkOrderPdf,
  calculateServiceWorkOrderBom,
  searchServiceAssemblies,
  readReportComponents,
  readWorkOrderComponents,
  searchOpenSalesOrders,
  readServiceAccess,
  listServiceUsers,
  readServicePolicy,
  searchServiceAccounts,
  saveServiceUser,
  submitServiceSuggestion,
  listServiceSuggestions,
  listMySuggestions,
  reviewServiceSuggestion,
  savePersonalMenu,
  createSupplierQuoteRequest,
  createSupplierQuoteBatch,
  getSupplierQuoteRequest,
  listSupplierQuoteRequests,
  recordSupplierQuoteReply,
  recordSupplierQuoteReplies,
  savePurchaseDraft,
  updatePurchaseOrder,
  listPurchaseOrders,
  getPurchaseOrder,
  readBuyerReport,
} from './client';

vi.mock('../hooks/useSidecar', () => ({ sidecarCall: vi.fn() }));
const call = vi.mocked(sidecarCall);
const context = {
  instance_id: '11111111-1111-4111-8111-111111111111',
  actor_sid: 'S-1-5-21-1-2-3-1001',
};
const command = '00000000-0000-4000-8000-000000000001';
const streamId = '00000000-0000-4000-8000-000000000002';
const headers = { 'X-PCMRP-Contract': 'companion-v1' as const };
const librarySelection = {
  resource_id: '22222222-2222-4222-8222-222222222222',
  generation_id: 'a'.repeat(64),
};

const reportRequest = {
  expected_context: context,
  generation_id: 'a'.repeat(64),
  policy_revision: '1',
  business_date: '2026-11-03',
  table_id: 'b'.repeat(64),
  sales_order: ['SO1'],
  visible_parts: [],
};

// These signed endpoints belong to the capture or staff training entry, never desktop IPC.
const separateEntries = [
  '/lean/kanban-phone',
  '/lean/kanban-phone-save',
  '/lean/sop-phone',
  '/lean/sop-send',
  '/lean/sop-mobile-route',
  '/lean/sop-mobile-source',
  '/lean/sop-mobile-upload',
  '/lean/sop-mobile-save',
  '/lean/skills-witness-phone',
  '/lean/skills-sign',
  '/lean/sop-staff-manual',
  '/lean/sop-protected-pdf',
];

it.each(separateEntries)(
  'keeps %s outside the desktop bridge even with a command ID',
  async (path) => {
    call.mockReset();
    for (const id of ['', command]) {
      const requestHeaders = new Headers({ ...headers, 'Content-Type': 'application/json' });
      if (id) requestHeaders.set('X-PCMRP-Command-Id', id);
      await expect(
        serviceFetch('https://pcmrp-service.invalid' + path, {
          method: 'POST',
          headers: requestHeaders,
          body: JSON.stringify({ expected_context: context }),
        }),
      ).rejects.toThrow('Unsupported service request');
      expect(call).not.toHaveBeenCalled();
    }
  },
);

it('admits every signed desktop Lean, user and profile route through IPC and never repeats a write on capacity', async () => {
  const spec = JSON.parse(
    readFileSync(new URL('../../../../contracts/service/openapi.json', import.meta.url), 'utf8'),
  );
  const paths = Object.keys(spec.paths).filter((path) => /^\/(lean|profile|users)\//.test(path));
  expect(paths.length).toBeGreaterThan(30);
  expect(paths).toEqual(expect.arrayContaining(separateEntries));
  for (const path of paths) {
    if (separateEntries.includes(path)) continue;
    call.mockReset();
    const write = spec.paths[path].post.parameters.some(
      (p: { name: string }) => p.name === 'X-PCMRP-Command-Id',
    );
    const requestHeaders = new Headers({ ...headers, 'Content-Type': 'application/json' });
    if (write) requestHeaders.set('X-PCMRP-Command-Id', command);
    call.mockResolvedValue(write ? reply({ error: 'capacity' }, 503) : reply({}));
    const result = await serviceFetch('https://pcmrp-service.invalid' + path, {
      method: 'POST',
      headers: requestHeaders,
      body: JSON.stringify({ expected_context: context }),
    });
    expect(result.status, path).toBe(write ? 503 : 200);
    expect(
      call.mock.calls.map(([method, params]) => [method, params?.path, params?.commandId]),
      path,
    ).toEqual([['service.http', path, write ? command : '']]);
  }
});

it.each([
  '/lean/skills-sessions',
  '/lean/sop-copies',
  '/lean/sop-copy',
  '/lean/sop-approval-pdfs',
  '/lean/skills-file',
])('retries the signed %s read on a busy service', async (path) => {
  call.mockResolvedValueOnce(reply({ error: 'capacity' }, 503)).mockResolvedValueOnce(reply({}));
  const result = await serviceFetch('https://pcmrp-service.invalid' + path, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ expected_context: context }),
  });
  expect(result.status).toBe(200);
  expect(call).toHaveBeenCalledTimes(2);
});

it('relays BOM discovery and analysis reads, and sends an engineering change once', async () => {
  const discover = { query: { action: 'discover' as const, query: 'Weld' } };
  call.mockResolvedValueOnce(reply({ error: 'capacity' }, 503)).mockResolvedValueOnce(reply({}));
  expect((await readEngineeringWorkspace({ headers, body: discover })).response?.status).toBe(200);
  call.mockResolvedValueOnce(reply({}));
  await readEngineeringBomAnalysis({
    headers,
    body: { mode: 'where_used', parent_part_number: 'SUB-1' },
  });
  call.mockResolvedValueOnce(reply({ error: 'capacity' }, 503));
  expect(
    (
      await changeEngineeringWorkspace({
        headers: { ...headers, 'X-PCMRP-Command-Id': command },
        body: {
          expected_context: context,
          command: {
            action: 'request_part',
            part_number: 'VARIANT',
            reason: 'Serial configuration',
          },
        },
      })
    ).response?.status,
  ).toBe(503);
  expect(call.mock.calls.map(([, params]) => [params?.path, params?.commandId])).toEqual([
    ['/engineering/bom/workspace', ''],
    ['/engineering/bom/workspace', ''],
    ['/engineering/bom/analysis', ''],
    ['/engineering/bom/command', command],
  ]);
});

it('sends only the personal reads without a command and never retries a review or layout save', async () => {
  const writes = { ...headers, 'X-PCMRP-Command-Id': command };
  call.mockResolvedValueOnce(reply({})).mockResolvedValue(reply({ error: 'capacity' }, 503));
  await listMySuggestions({ headers, body: { expected_context: context } });
  await reviewServiceSuggestion({
    headers: writes,
    body: {
      expected_context: context,
      suggestion_id: '8',
      expected_revision: '1',
      state: 'resolved',
    },
  });
  await savePersonalMenu({
    headers: writes,
    body: { expected_context: context, expected_revision: null, layout: 'top' },
  });
  expect(
    call.mock.calls.map(([method, params]) => [method, params?.path, params?.commandId]),
  ).toEqual([
    ['service.http', '/suggestions/mine', ''],
    ['service.http', '/suggestions/review', command],
    ['service.http', '/users/navigation', command],
  ]);
});

it('reads trace evidence without sending a command', async () => {
  call.mockResolvedValue(reply({}));
  await readOperatorTrace({ headers, body: { expected_context: context, part_number: 'UTEM' } });
  expect(
    call.mock.calls.map(([method, params]) => [method, params?.path, params?.commandId]),
  ).toEqual([['service.http', '/operations/trace', '']]);
});

it('reads readiness evidence without sending a command', async () => {
  call.mockResolvedValue(reply({}));
  await readOperatorReadiness({ headers, body: { expected_context: context } });
  expect(
    call.mock.calls.map(([method, params]) => [method, params?.path, params?.commandId]),
  ).toEqual([['service.http', '/operations/readiness', '']]);
});

it('reads the signed-in operator queue through the native service without a command', async () => {
  call.mockResolvedValue(reply({}));
  await readOperatorRecovery({ headers, body: { expected_context: context } });
  expect(
    call.mock.calls.map(([method, params]) => [method, params?.path, params?.commandId]),
  ).toEqual([['service.http', '/operations/recovery', '']]);
});

it('reads binder evidence separately and never retries an unconfirmed physical check', async () => {
  const target = {
    expected_context: context,
    job_id: '9'.repeat(32),
    kind: 'report' as const,
    artifact_id: '3'.repeat(32),
    sha256: 'a'.repeat(64),
    device_id: crypto.randomUUID(),
    group_id: crypto.randomUUID(),
  };
  call.mockResolvedValueOnce(reply({})).mockResolvedValueOnce(reply({ error: 'capacity' }, 503));
  await readBinderHistory({ headers, body: { target, before: null } });
  const result = await recordBinderCheck({
    headers: { ...headers, 'X-PCMRP-Command-Id': command },
    body: {
      target,
      expected_revision: 0,
      check: {
        packet: 1,
        checker: 'JK',
        missing_pages: '',
        finding: 'unknown',
        reprint_reason: null,
      },
    },
  });
  expect(result.response?.status).toBe(503);
  expect(
    call.mock.calls.map(([method, params]) => [method, params?.path, params?.commandId]),
  ).toEqual([
    ['service.http', '/operations/binder-history', ''],
    ['service.http', '/operations/binder-check', command],
  ]);
});

it('routes manager requests through the service, keeping anonymous password proofs on the native path', async () => {
  call.mockResolvedValue(reply({}));
  await readWorkRequests({ headers, body: { expected_context: context } });
  await reviewWorkRequest({
    headers: { ...headers, 'X-PCMRP-Command-Id': command },
    body: { action: 'domains', domains: [], expected_revision: '1', expected_context: context },
  });
  await configureCompanyCatalog({
    headers: { ...headers, 'X-PCMRP-Command-Id': command },
    body: {
      catalog: 'tags',
      choices: ['Hardware'],
      allow_new: false,
      expected_revision: '0',
      expected_context: context,
    },
  });
  expect(
    call.mock.calls.map(([method, params]) => [method, params?.path, params?.commandId]),
  ).toEqual([
    ['service.http', '/users/requests', ''],
    ['service.http', '/users/decide-request', command],
    ['service.http', '/users/configure-catalog', command],
  ]);
  for (const path of ['/auth/request-code', '/auth/use-code']) {
    await expect(
      serviceFetch('https://pcmrp-service.invalid' + path, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: '{}',
      }),
    ).rejects.toThrow();
  }
  expect(call).toHaveBeenCalledTimes(3);
});

it('sends employee reads and a single permission change through the signed service transport', async () => {
  call.mockResolvedValue(reply({}));
  await readServiceAccess({ headers, body: {} });
  await listServiceUsers({ headers, body: {} });
  const search = { query: 'Erin', limit: 12 };
  await searchServiceAccounts({ headers, body: search });
  const body = {
    account_name: 'OFFICE\\Employee',
    expected_context: context,
    expected_sid: null,
    expected_revision: null,
    enabled: true,
    permissions: { assign_part_types: false, manage_part_types: true, manage_users: false },
  };
  await saveServiceUser({ headers: { ...headers, 'X-PCMRP-Command-Id': command }, body });
  expect(
    call.mock.calls.map(([method, request]) => [method, request?.path, request?.commandId]),
  ).toEqual([
    ['service.http', '/users/access', ''],
    ['service.http', '/users/list', ''],
    ['service.http', '/users/search-accounts', ''],
    ['service.http', '/users/save', command],
  ]);
  expect(call.mock.calls[2][1]?.body).toBe(JSON.stringify(search));
  expect(call.mock.calls[3][1]?.body).toBe(JSON.stringify(body));
});

it('uses quote routing for configured types and accepts policies from earlier services', async () => {
  const values = {
    part_types: [
      { name: 'PURCHASED', shortage_destination: 'mrp' },
      { name: 'WELD', shortage_destination: 'work-orders' },
    ],
  };
  call.mockResolvedValueOnce(reply({ values, quote_destinations: ['PURCHASED'] }));
  const updated = await readServicePolicy({ headers });
  expect(updated.data?.values.part_types.map((type) => type.shortage_destination)).toEqual([
    'quotes',
    'work-orders',
  ]);
  call.mockResolvedValueOnce(reply({ values }));
  const previous = await readServicePolicy({ headers });
  expect(previous.data?.values).toEqual(values);
});

it('signs purchase revisions but reads the shared approval queue without consuming command IDs', async () => {
  call.mockResolvedValue(reply({}));
  const write = { ...headers, 'X-PCMRP-Command-Id': command };
  await readBuyerReport({ headers, body: { part_number: '010' } });
  await listPurchaseOrders({ headers, body: { queue: 'approval' } });
  await getPurchaseOrder({ headers, body: { order_id: '1' } });
  await savePurchaseDraft({
    headers: write,
    body: {
      expected_context: context,
      supplier_id: 'V1',
      lines: [{ part_number: '010', reply_revision: '1', request_id: '7' }],
    },
  });
  await updatePurchaseOrder({
    headers: write,
    body: {
      expected_context: context,
      order_id: '1',
      expected_revision: '2',
      action: 'submit',
    },
  });
  expect(
    call.mock.calls.map(([method, request]) => [method, request?.path, request?.commandId]),
  ).toEqual([
    ['service.http', '/purchase-orders/report', ''],
    ['service.http', '/purchase-orders/list', ''],
    ['service.http', '/purchase-orders/detail', ''],
    ['service.http', '/purchase-orders/save', command],
    ['service.http', '/purchase-orders/command', command],
  ]);
});

it('reads receipts, debits and balances in one PO detail request without a command', async () => {
  const order = recordedOrder();
  const delivery = { available: false, operations: [] };
  call.mockResolvedValueOnce(reply({ contract: 'companion-v1', context, order, delivery }));
  const saved = await purchaseDetail(
    { context, onAccessLost: vi.fn() },
    order.order_id,
    new AbortController().signal,
  );
  expect(saved.delivery).toEqual(delivery);
  expect(saved.order.balances).toEqual(order.balances);
  expect(saved.order.receipts[2]).toMatchObject({
    operation: 'reject_receipt',
    receiver_number: '000117',
    packing_slip: '00081',
    debit_number: '000984',
    credit: { resolution: 'credit_received', reference: 'CN-005' },
    replacement_order_id: '00044',
  });
  expect(call).toHaveBeenCalledTimes(1);
  expect(call.mock.calls[0][1]).toMatchObject({
    path: '/purchase-orders/detail',
    body: JSON.stringify({ order_id: order.order_id }),
    commandId: '',
  });
});

it('sends supplier RFQs and replies as commands and reads saved quotes without a command ID', async () => {
  call.mockResolvedValue(reply({}));
  const write = { ...headers, 'X-PCMRP-Command-Id': command };
  const suppliers = [{ supplier_id: 'V1', name: 'Supply' }];
  const requests = ['P1', 'P2'].map((number) => ({
    lines: [{ part_number: number, description: number, quantity: '1', stock_unit: 'EA' }],
    suppliers,
  }));
  await createSupplierQuoteBatch({ headers: write, body: { expected_context: context, requests } });
  await createSupplierQuoteRequest({
    headers: write,
    body: {
      expected_context: context,
      lines: [{ part_number: 'P1', description: 'Bracket', quantity: '7', stock_unit: 'EA' }],
      suppliers: [{ supplier_id: 'A', name: 'Supplier A' }],
    },
  });
  await recordSupplierQuoteReply({
    headers: write,
    body: {
      expected_context: context,
      request_id: '1',
      supplier_id: 'A',
      part_number: 'P1',
      expected_revision: null,
      price: '15.50',
      price_basis: 'pack',
      units_per_pack: '10',
      currency: 'USD',
    },
  });
  await recordSupplierQuoteReplies({
    headers: write,
    body: {
      expected_context: context,
      request_id: '1',
      supplier_id: 'A',
      lines: [
        {
          part_number: 'P1',
          expected_revision: '1',
          price: '18.25',
          price_basis: 'pack',
          units_per_pack: '5',
          currency: 'USD',
          freight: '0',
          lot_charge: '0',
          discount_percent: '0',
          tax_percent: '0',
        },
      ],
    },
  });
  await listSupplierQuoteRequests({ headers, body: { part_number: 'P1' } });
  await getSupplierQuoteRequest({ headers, body: { request_id: '1' } });
  expect(
    call.mock.calls.map(([method, request]) => [method, request?.path, request?.commandId]),
  ).toEqual([
    ['service.http', '/quotes/create-batch', command],
    ['service.http', '/quotes/create', command],
    ['service.http', '/quotes/reply', command],
    ['service.http', '/quotes/reply-batch', command],
    ['service.http', '/quotes/list', ''],
    ['service.http', '/quotes/detail', ''],
  ]);
});

it('opens an exact engineering BOM and reuses the same signed command after a lost save response', async () => {
  const authority = { context, onAccessLost: vi.fn() };
  const signal = new AbortController().signal;
  const fields = {
    parent_part_number: '0007',
    source_fingerprint: 'a'.repeat(64),
    expected_revision: 0,
    lines: [],
  };
  const bom = {
    ...fields,
    description: 'Fixture',
    source_revision: 'A',
    source_lines: [],
    draft: null,
  };
  const opened = { context, contract: 'companion-v1', bom };
  const saved = {
    ...bom,
    draft: {
      revision: 1,
      source_fingerprint: fields.source_fingerprint,
      actor_sid: context.actor_sid,
      saved_at: '2026-12-07T08:00:00Z',
      lines: [],
    },
  };
  call.mockResolvedValueOnce(reply(opened));
  expect(await openBom(authority, '0007', signal)).toEqual(bom);
  call
    .mockResolvedValueOnce(reply({ error: 'unavailable' }, 503))
    .mockResolvedValueOnce(reply({ ...opened, bom: saved }));
  await expect(saveBomDraft(authority, fields, signal)).rejects.toThrow(/could not be confirmed/);
  expect(await saveBomDraft(authority, fields, signal)).toEqual(saved);
  const events = call.mock.calls.map(([, request]) => request!);
  expect(events.map((event) => event.path)).toEqual([
    '/engineering/bom/open',
    '/engineering/bom/save',
    '/engineering/bom/save',
  ]);
  expect(events[0].commandId).toBe('');
  expect(events[1].commandId).toMatch(/^[\da-f-]{36}$/);
  expect(events[2].commandId).toBe(events[1].commandId);
  expect(JSON.parse(String(events[2].body))).toEqual({ ...fields, expected_context: context });
  expect(authority.onAccessLost).not.toHaveBeenCalled();
});

it('keeps read access after a refused engineering edit and rejects a mismatched read context', async () => {
  const authority = { context, onAccessLost: vi.fn() };
  const signal = new AbortController().signal;
  const fields = {
    parent_part_number: '0007',
    source_fingerprint: 'a'.repeat(64),
    expected_revision: 0,
    lines: [],
  };
  call.mockResolvedValueOnce(reply({ error: 'forbidden' }, 403));
  await expect(saveBomDraft(authority, fields, signal)).rejects.toThrow(/permission/);
  expect(authority.onAccessLost).not.toHaveBeenCalled();
  call.mockResolvedValueOnce(
    reply({
      contract: 'companion-v1',
      context: { ...context, actor_sid: 'S-1-5-21-1-2-3-1002' },
      bom: {},
    }),
  );
  await expect(openBom(authority, '0007', signal)).rejects.toThrow(/session changed/);
  expect(authority.onAccessLost).toHaveBeenCalledOnce();
});

it('submits a suggestion with its command ID and reads the inbox without one', async () => {
  call.mockResolvedValue(reply({}));
  const body = { expected_context: context, message: 'Show the current print group.' };
  await submitServiceSuggestion({ headers: { ...headers, 'X-PCMRP-Command-Id': command }, body });
  await listServiceSuggestions({ headers, body: { limit: 10, before_id: '52' } });
  expect(
    call.mock.calls.map(([method, request]) => [method, request?.path, request?.commandId]),
  ).toEqual([
    ['service.http', '/suggestions/submit', command],
    ['service.http', '/suggestions/list', ''],
  ]);
  expect(call.mock.calls[0][1]?.body).toBe(JSON.stringify(body));
  expect(JSON.parse(String(call.mock.calls[1][1]?.body))).toEqual({ limit: 10, before_id: '52' });
});

it('uses generated Individual helpers with the authenticated command and original identities', async () => {
  call.mockResolvedValue(reply({ error: 'capacity' }, 503));
  const commandHeaders = { ...headers, 'X-PCMRP-Command-Id': command };
  await calculateServiceWorkOrderBom({
    headers: commandHeaders,
    body: {
      expected_context: context,
      generation_id: 'a'.repeat(64),
      policy_revision: '1',
      business_date: '2026-11-05',
      part_number: 'COMP',
    },
  });
  await prepareServiceWorkOrders({
    headers: commandHeaders,
    body: {
      expected_context: context,
      generation_id: 'a'.repeat(64),
      policy_revision: '1',
      business_date: '2026-11-05',
      library: librarySelection,
      items: [{ part_number: 'COMP', qty: 3 }],
    },
  });
  await generateServiceWorkOrders({
    headers: commandHeaders,
    body: {
      expected_context: context,
      preparation_id: 'c'.repeat(32),
      accepted_warning_ids: [],
    },
  });
  expect(call.mock.calls.map((row) => row[1]?.path)).toEqual([
    '/work-orders/bom',
    '/work-orders/prepare',
    '/work-orders/generate',
  ]);
  expect(call.mock.calls.map((row) => row[1]?.commandId)).toEqual([command, command, command]);
  call.mockClear();
  call.mockResolvedValue(reply({ state: 'completed' }));
  await searchServiceAssemblies({ headers, body: { query: 'utln', limit: 1, offset: 0 } });
  await readReportComponents({ headers, body: { part_number: 'COMP', path: [], offset: 0 } });
  await readWorkOrderComponents({ headers, body: { part_number: 'COMP', offset: 0 } });
  await searchOpenSalesOrders({ headers, body: { query: 'utln', limit: 1, offset: 0 } });
  await readServiceWorkOrders({ headers, body: { job_id: 'c'.repeat(32) } });
  await readServiceWorkOrderPdf({
    headers,
    body: { job_id: 'c'.repeat(32), artifact_id: 'd'.repeat(32), sha256: 'a'.repeat(64) },
  });
  expect(call.mock.calls.map((row) => row[1]?.path)).toEqual([
    '/inventory/assemblies',
    '/inventory/components',
    '/inventory/work-order-components',
    '/sales-orders/search',
    '/work-orders/job-status',
    '/work-orders/pdf-content',
  ]);
  expect(call.mock.calls.every((row) => row[1]?.commandId === '')).toBe(true);
});

it.each([
  '/inventory/plan-action',
  '/work-orders/bom',
  '/work-orders/prepare',
  '/work-orders/generate',
  '/books/prepare',
  '/books/generate',
  '/books/print-claim',
])('submits document command %s once through central IPC', async (path) => {
  call.mockResolvedValue(reply({ error: 'capacity' }, 503));
  const body = path.endsWith('/prepare')
    ? {
        expected_context: context,
        generation_id: 'a'.repeat(64),
        policy_revision: '1',
        business_date: '2026-11-05',
        library: librarySelection,
        items: [{ part_number: 'COMP', qty: 3 }],
      }
    : { expected_context: context, preparation_id: 'c'.repeat(32), accepted_warning_ids: [] };
  const response = await serviceFetch('https://pcmrp-service.invalid' + path, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json', 'X-PCMRP-Command-Id': command },
    body: JSON.stringify(body),
  });
  expect(response.status).toBe(503);
  expect(call).toHaveBeenCalledTimes(1);
  expect(call).toHaveBeenCalledWith(
    'service.http',
    expect.objectContaining({ path, commandId: command }),
  );
  expect(JSON.parse(call.mock.calls[0][1]?.body as string)).toEqual(body);
});

it.each([
  '/inventory/assemblies',
  '/inventory/components',
  '/inventory/work-order-components',
  '/inventory/supply-preview',
  '/inventory/plan-review',
  '/purchase-orders/promise-score',
  '/sales-orders/search',
  '/work-orders/job-status',
  '/work-orders/pdf-content',
  '/books/job-status',
  '/books/pdf-content',
])('retries only known capacity refusal for service read %s', async (path) => {
  vi.useFakeTimers();
  call
    .mockResolvedValueOnce(reply({ error: 'capacity' }, 503))
    .mockResolvedValueOnce(reply({ state: 'completed' }));
  const pending = serviceFetch('https://pcmrp-service.invalid' + path, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify(
      path === '/inventory/assemblies' ? { query: 'utln', limit: 1 } : { job_id: 'c'.repeat(32) },
    ),
  }).then(
    (response) => response.status,
    (error) => String(error),
  );
  await vi.runAllTimersAsync();
  expect(await pending).toBe(200);
  expect(call).toHaveBeenCalledTimes(2);
  expect(call.mock.calls[1]).toEqual(call.mock.calls[0]);
  expect(call).toHaveBeenLastCalledWith(
    'service.http',
    expect.objectContaining({ path, commandId: '' }),
  );
});

it('submits a Report table command once with its reviewed backend date', async () => {
  call.mockResolvedValue(reply({ error: 'capacity' }, 503));
  const body = {
    expected_context: context,
    generation_id: reportRequest.generation_id,
    policy_revision: '1',
    business_date: reportRequest.business_date,
    sales_order: ['SO1'],
  };
  const result = await calculateServiceReportTable({
    headers: { ...headers, 'X-PCMRP-Command-Id': command },
    body,
  });
  expect(result.response?.status).toBe(503);
  expect(call).toHaveBeenCalledTimes(1);
  expect(call).toHaveBeenCalledWith(
    'service.http',
    expect.objectContaining({
      path: '/reports/table',
      commandId: command,
    }),
  );
  expect(JSON.parse(call.mock.calls[0][1]?.body as string)).toEqual(body);
});

it('never automatically repeats retained Report generation', async () => {
  call.mockResolvedValue(reply({ error: 'unavailable' }, 503));
  const body = {
    expected_context: context,
    preparation_id: 'c'.repeat(32),
    accepted_warning_ids: ['c'.repeat(32) + ':source'],
  };
  const result = await generateServiceReport({
    headers: { ...headers, 'X-PCMRP-Command-Id': command },
    body,
  });
  expect(result.response?.status).toBe(503);
  expect(call).toHaveBeenCalledTimes(1);
  expect(call).toHaveBeenCalledWith(
    'service.http',
    expect.objectContaining({
      path: '/reports/generate',
      commandId: command,
    }),
  );
  expect(JSON.parse(call.mock.calls[0][1]?.body as string)).toEqual(body);
});

it.each([
  [
    '/reports/job-status',
    () => readServiceReportJob({ headers, body: { job_id: 'c'.repeat(32) } }),
  ],
  [
    '/reports/pdf-content',
    () =>
      readServiceReportPdf({
        headers,
        body: {
          job_id: 'c'.repeat(32),
          artifact_id: 'd'.repeat(32),
          sha256: 'a'.repeat(64),
          offset: 0,
        },
      }),
  ],
] as const)('retries capacity only for Report read %s', async (path, read) => {
  vi.useFakeTimers();
  call
    .mockResolvedValueOnce(reply({ error: 'capacity' }, 503))
    .mockResolvedValueOnce(reply({ state: 'completed' }));
  const pending = read();
  await vi.runAllTimersAsync();
  expect((await pending).response?.status).toBe(200);
  expect(call).toHaveBeenCalledTimes(2);
  expect(call.mock.calls[1]).toEqual(call.mock.calls[0]);
  expect(call).toHaveBeenLastCalledWith(
    'service.http',
    expect.objectContaining({ path, commandId: '' }),
  );
});

it('routes Report preparation once and preserves queue-full feedback', async () => {
  call.mockResolvedValue(reply({ error: 'capacity' }, 503));
  const result = await prepareServiceReport({
    headers: { ...headers, 'X-PCMRP-Command-Id': command },
    body: reportRequest,
  });
  expect(result.response?.status).toBe(503);
  expect(call).toHaveBeenCalledTimes(1);
  expect(call).toHaveBeenCalledWith(
    'service.http',
    expect.objectContaining({ path: '/reports/prepare', commandId: command }),
  );
  expect(JSON.parse(call.mock.calls[0][1]?.body as string)).toEqual(reportRequest);
});

it('retries only capacity refusal for the generated Report status read', async () => {
  vi.useFakeTimers();
  call
    .mockResolvedValueOnce(reply({ error: 'capacity' }, 503))
    .mockResolvedValueOnce(reply({ state: 'queued' }));
  const pending = readServiceReportPreparation({
    headers,
    body: { preparation_id: 'c'.repeat(32) },
  });
  await vi.runAllTimersAsync();
  expect((await pending).response?.status).toBe(200);
  expect(call.mock.calls).toHaveLength(2);
  expect(call.mock.calls[1]).toEqual(call.mock.calls[0]);
  expect(call).toHaveBeenLastCalledWith(
    'service.http',
    expect.objectContaining({ path: '/reports/status', commandId: '' }),
  );
});

it('routes generated library operations through the central native service transport', async () => {
  call.mockResolvedValue(reply({ contract: 'companion-v1', context }));
  await readLibraryStatus({ headers, body: {} });
  await queryLibrary({ headers, body: { ...librarySelection, query: 'Part', limit: 50 } });
  await readLibraryContent({
    headers,
    body: { ...librarySelection, item_id: 'drawing-one', sha256: 'b'.repeat(64), offset: 0 },
  });
  expect(call.mock.calls.map(([method, body]) => [method, body?.path])).toEqual([
    ['service.http', '/library/status'],
    ['service.http', '/library/query'],
    ['service.http', '/library/content'],
  ]);
  expect(call.mock.calls.every(([, body]) => body?.commandId === '')).toBe(true);
  expect(fetch).not.toHaveBeenCalled();
});

it('retries refused library capacity with the same pinned content selection', async () => {
  vi.useFakeTimers();
  call.mockResolvedValueOnce(reply({ error: 'capacity' }, 503)).mockResolvedValue(reply({}));
  const pending = readLibraryContent({
    headers,
    body: { ...librarySelection, item_id: 'drawing-one', sha256: 'b'.repeat(64), offset: 8388608 },
  });
  await vi.runAllTimersAsync();
  expect((await pending).response?.status).toBe(200);
  expect(call.mock.calls).toHaveLength(2);
  expect(call.mock.calls[1]).toEqual(call.mock.calls[0]);
});

it.each([401, 403, 426, 503])(
  'preserves stream refusal status %i through the generated client',
  async (status) => {
    call.mockImplementation(async (method) => {
      if (method === 'service.stream.open') return { streamId };
      if (method === 'service.stream.read') return { bodyBase64: '', done: true, status };
      return null;
    });
    const errors: unknown[] = [];
    const result = await subscribeInventory({ headers, onSseError: (error) => errors.push(error) });
    for await (const event of result.stream) expect.fail(JSON.stringify(event));
    expect(errors).toHaveLength(1);
    expect(errors[0]).toBeInstanceOf(RemoteStreamRejection);
    expect(errors[0]).toMatchObject({ status });
    expect(call).toHaveBeenLastCalledWith('service.stream.close', { streamId });
  },
);
const notice = {
  context,
  contract: 'companion-v1',
  cursor: '3',
  policy_revision: '2',
  generation_id: 'a'.repeat(64),
  kind: 'policy_changed',
};
const reply = (value: unknown, status = 200) => ({
  status,
  headers: { 'Content-Type': 'application/json' },
  bodyBase64: btoa(JSON.stringify(value)),
});

beforeEach(() => {
  call.mockReset();
  vi.stubGlobal(
    'fetch',
    vi.fn(() => {
      throw new Error('Unexpected browser networking');
    }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('shares only matching live catalog requests and gives each reader an independent reply', async () => {
  const source = {};
  const detach = catalogReads.attach(() => source);
  let finish!: (value: ReturnType<typeof reply>) => void;
  const held = new Promise<ReturnType<typeof reply>>((resolve) => {
    finish = resolve;
  });
  call.mockReturnValue(held);
  const stop = new AbortController();
  const read = (search = 'BOLT', signal?: AbortSignal) =>
    queryInventory({ headers, body: { search }, signal });
  try {
    const cancelled = read('BOLT', stop.signal).catch(() => null);
    const first = read();
    const second = read();
    const other = read('PLATE');
    await vi.waitFor(() =>
      expect(call.mock.calls.some(([, request]) => String(request?.body).includes('PLATE'))).toBe(
        true,
      ),
    );
    stop.abort();
    finish(reply({ rows: ['A'] }));
    const [a, b] = await Promise.all([first, second]);
    await Promise.all([cancelled, other]);
    expect(a.data).toEqual({ rows: ['A'] });
    expect(b.data).toEqual(a.data);
    expect(b.data).not.toBe(a.data);
    expect(call).toHaveBeenCalledTimes(2);
    await read();
    expect(call).toHaveBeenCalledTimes(3);
  } finally {
    detach();
  }
});

it('never joins an old read across an employee, source, refresh, write or abandoned request', async () => {
  let source = {};
  const detach = catalogReads.attach(() => source);
  let finish!: (value: ReturnType<typeof reply>) => void;
  const held = new Promise<ReturnType<typeof reply>>((resolve) => {
    finish = resolve;
  });
  call.mockImplementation((_, params) => (params?.commandId ? Promise.resolve(reply({})) : held));
  const read = (signal?: AbortSignal) =>
    readPartPlanning({ headers, body: { part_number: 'X' }, signal }).catch(() => null);
  const stop = new AbortController();
  try {
    const requests = [read(stop.signal)];
    await vi.waitFor(() => expect(call).toHaveBeenCalledTimes(1));
    stop.abort();
    requests.push(read());
    await vi.waitFor(() => expect(call).toHaveBeenCalledTimes(2));
    source = {};
    requests.push(read());
    await vi.waitFor(() => expect(call).toHaveBeenCalledTimes(3));
    catalogReads.invalidate();
    requests.push(read());
    await vi.waitFor(() => expect(call).toHaveBeenCalledTimes(4));
    const save = () =>
      classifyParts({
        headers: { ...headers, 'X-PCMRP-Command-Id': command },
        body: {
          expected_context: context,
          expected_revision: '1',
          parts: [{ part_number: 'X', ticket_type: 'FAB' }],
        },
      });
    await Promise.all([save(), save()]);
    requests.push(read());
    await vi.waitFor(() => expect(call).toHaveBeenCalledTimes(7));
    detach();
    requests.push(read());
    await vi.waitFor(() => expect(call).toHaveBeenCalledTimes(8));
    finish(reply({}));
    await Promise.all(requests);
  } finally {
    finish(reply({}));
    detach();
  }
});

it('loads refreshed part details after the gateway briefly refuses capacity', async () => {
  const details = { generation_id: 'b'.repeat(64), result: { on_hand: 6.25, net_needed: 1.75 } };
  call.mockResolvedValueOnce(reply({ error: 'capacity' }, 503)).mockResolvedValue(reply(details));
  const result = await readPartPlanning({ headers, body: { part_number: 'COMP' } });
  expect(result.response?.status).toBe(200);
  expect(result.data).toEqual(details);
  expect(call).toHaveBeenCalledTimes(2);
});

it.each([0, 0.999])(
  'spaces a final busy catalog read within the original 900 ms budget at jitter %s',
  async (jitter) => {
    vi.useFakeTimers();
    const random = vi.spyOn(Math, 'random').mockReturnValue(jitter);
    try {
      const start = Date.now();
      const sent: number[] = [];
      call.mockImplementation(async () => {
        sent.push(Date.now() - start);
        return sent.length < 3 ? reply({ error: 'capacity' }, 503) : reply({ result: {} });
      });
      const pending = readPartPlanning({ headers, body: { part_number: 'COMP' } });
      await vi.runAllTimersAsync();
      expect((await pending).response?.status).toBe(200);
      expect(sent).toEqual([0, Math.floor(200 + jitter * 150), Math.floor(800 + jitter * 100)]);
    } finally {
      random.mockRestore();
    }
  },
);

it('keeps native rejections on their own schedule and aborts a pending catalog retry', async () => {
  vi.useFakeTimers();
  const random = vi.spyOn(Math, 'random').mockReturnValue(0);
  try {
    const request = { headers, body: { part_number: 'COMP' } };
    call
      .mockRejectedValueOnce('Native service capacity occupied')
      .mockResolvedValueOnce(reply({ error: 'capacity' }, 503))
      .mockResolvedValueOnce(reply({ result: {} }));
    const start = Date.now();
    const first = readPartPlanning(request);
    await vi.runAllTimersAsync();
    expect((await first).response?.status).toBe(200);
    expect(Date.now() - start).toBe(600);
    call.mockReset().mockResolvedValue(reply({ error: 'capacity' }, 503));
    const stop = new AbortController();
    const second = readPartPlanning({ ...request, signal: stop.signal });
    await vi.advanceTimersByTimeAsync(750);
    expect(call).toHaveBeenCalledTimes(2);
    stop.abort();
    await vi.runAllTimersAsync();
    expect((await second).error).toMatchObject({ name: 'AbortError' });
    expect(call).toHaveBeenCalledTimes(2);
  } finally {
    random.mockRestore();
  }
});

it('bounds repeated busy reads and preserves the final refusal', async () => {
  vi.useFakeTimers();
  call.mockResolvedValue(reply({ error: 'capacity' }, 503));
  const pending = readPartPlanning({ headers, body: { part_number: 'COMP' } });
  await vi.runAllTimersAsync();
  const result = await pending;
  expect(result.response?.status).toBe(503);
  expect(result.error).toEqual({ error: 'capacity' });
  expect(call).toHaveBeenCalledTimes(3);
  expect(
    call.mock.calls.every((args) => JSON.stringify(args) === JSON.stringify(call.mock.calls[0])),
  ).toBe(true);
});

it('retries a read refused by native admission before it was sent', async () => {
  vi.useFakeTimers();
  call
    .mockRejectedValueOnce('Native service capacity occupied')
    .mockResolvedValue(reply({ result: {} }));
  const pending = readPartPlanning({ headers, body: { part_number: 'COMP' } });
  await vi.runAllTimersAsync();
  expect((await pending).response?.status).toBe(200);
  expect(call).toHaveBeenCalledTimes(2);
});

function prepareSelectedBook(signal?: AbortSignal) {
  return prepareServiceBook({
    headers: { ...headers, 'X-PCMRP-Command-Id': command },
    body: {
      expected_context: context,
      generation_id: 'a'.repeat(64),
      policy_revision: '1',
      business_date: '2026-11-05',
      library: librarySelection,
      sales_order: ['SO1', 'SO2'],
      sections: {},
      check_current_library: true,
    },
    signal,
  });
}

it('waits for local Book admission, then sends the same journaled selection exactly once', async () => {
  vi.useFakeTimers();
  const accepted = { state: 'queued' };
  const send = vi.fn().mockResolvedValue(reply(accepted));
  call
    .mockRejectedValueOnce('Native service capacity occupied')
    .mockRejectedValueOnce('Native service capacity occupied')
    .mockImplementation(send);
  const pending = prepareSelectedBook();
  await vi.runAllTimersAsync();
  expect((await pending).data).toEqual(accepted);
  expect(send).toHaveBeenCalledTimes(1);
  expect(call).toHaveBeenCalledTimes(3);
  expect(
    call.mock.calls.every((args) => JSON.stringify(args) === JSON.stringify(call.mock.calls[0])),
  ).toBe(true);
  expect(call.mock.calls[0][1]).toMatchObject({ path: '/books/prepare', commandId: command });
  expect(JSON.parse(call.mock.calls[0][1]?.body as string).sales_order).toEqual(['SO1', 'SO2']);
});

it('bounds the wait for local Book capacity and propagates the final refusal', async () => {
  vi.useFakeTimers();
  call.mockRejectedValue('Native service capacity occupied');
  const pending = prepareSelectedBook();
  await vi.runAllTimersAsync();
  expect((await pending).error).toBe('Native service capacity occupied');
  expect(call).toHaveBeenCalledTimes(7);
});

it.each([
  { kind: 'single', parts: ['BRACKET'] },
  { kind: 'bulk', parts: ['BRACKET', 'FRAME'] },
])(
  'waits for a free connection before sending a retained $kind part type change',
  async ({ parts }) => {
    vi.useFakeTimers();
    const body = {
      expected_context: context,
      expected_revision: '4',
      parts: parts.map((part_number) => ({ part_number, ticket_type: 'FAB' })),
    };
    const send = vi.fn().mockResolvedValue(reply({ status: 'applied' }));
    call.mockRejectedValueOnce('Native service capacity occupied').mockImplementation(send);
    const pending = classifyParts({ headers: { ...headers, 'X-PCMRP-Command-Id': command }, body });
    await vi.runAllTimersAsync();
    expect((await pending).data).toEqual({ status: 'applied' });
    expect(send).toHaveBeenCalledTimes(1);
    expect(call.mock.calls[0]).toEqual(call.mock.calls[1]);
    expect(call.mock.calls[1][1]).toMatchObject({ commandId: command, body: JSON.stringify(body) });
  },
);

it('retains the first server response or uncertain reply for a part type change', async () => {
  const change = () =>
    classifyParts({
      headers: { ...headers, 'X-PCMRP-Command-Id': command },
      body: {
        expected_context: context,
        expected_revision: '4',
        parts: [{ part_number: 'BRACKET', ticket_type: null }],
      },
    });
  call
    .mockResolvedValueOnce(reply({ error: 'capacity' }, 503))
    .mockRejectedValueOnce('Native service worker stopped');
  expect((await change()).response?.status).toBe(503);
  expect((await change()).error).toBe('Native service worker stopped');
  expect(call).toHaveBeenCalledTimes(2);
});

it('can cancel a Book while it is waiting for a local slot', async () => {
  vi.useFakeTimers();
  call.mockRejectedValue('Native service capacity occupied');
  const abort = new AbortController();
  const pending = prepareSelectedBook(abort.signal);
  await vi.advanceTimersByTimeAsync(0);
  abort.abort();
  await vi.runAllTimersAsync();
  expect((await pending).error).toMatchObject({ name: 'AbortError' });
  expect(call).toHaveBeenCalledTimes(1);
});

it.each([400, 401, 403, 409, 422, 503])(
  'keeps the first HTTP %s reply for a Book command',
  async (status) => {
    call.mockResolvedValue(reply({ error: 'capacity' }, status));
    expect((await prepareSelectedBook()).response?.status).toBe(status);
    expect(call).toHaveBeenCalledTimes(1);
  },
);

it('does not re-send a Book when the native request was started and its reply is uncertain', async () => {
  call.mockRejectedValue('Native service worker stopped');
  expect((await prepareSelectedBook()).error).toBe('Native service worker stopped');
  expect(call).toHaveBeenCalledTimes(1);
});

it.each(['', 'invalid', '00000000-0000-0000-0000-000000000000'])(
  'does not wait to send a Book without a valid command identity (%j)',
  async (commandId) => {
    call.mockRejectedValue('Native service capacity occupied');
    await expect(
      serviceFetch('https://pcmrp-service.invalid/books/prepare', {
        method: 'POST',
        headers: {
          ...headers,
          'Content-Type': 'application/json',
          'X-PCMRP-Command-Id': commandId,
        },
        body: '{}',
      }),
    ).rejects.toBe('Native service capacity occupied');
    expect(call).toHaveBeenCalledTimes(1);
  },
);

it.each([
  [503, { error: 'unavailable' }],
  [503, { error: 'capacity', unexpected: true }],
  [401, { error: 'unauthorized' }],
  [403, { error: 'forbidden' }],
  [426, { error: 'incompatible_contract' }],
  [404, { error: 'not_found' }],
  [409, { error: 'context_changed' }],
])('does not retry a read with status %i and a non-capacity result %j', async (status, error) => {
  call.mockResolvedValue(reply(error, status));
  const result = await readPartPlanning({ headers, body: { part_number: 'COMP' } });
  expect(result.response?.status).toBe(status);
  expect(call).toHaveBeenCalledTimes(1);
});

it('does not retry uncertain transport failures', async () => {
  call.mockRejectedValue('Native service worker stopped');
  await readPartPlanning({ headers, body: { part_number: 'COMP' } });
  expect(call).toHaveBeenCalledTimes(1);
});

it.each(['gateway', 'native'])('does not replay a command refused by %s capacity', async (kind) => {
  if (kind === 'gateway') call.mockResolvedValue(reply({ error: 'capacity' }, 503));
  else call.mockRejectedValue('Native service capacity occupied');
  await setPartLead({
    headers: { ...headers, 'X-PCMRP-Command-Id': command },
    body: { expected_context: context, expected_revision: '1', part_number: 'COMP', days: 5 },
  });
  expect(call).toHaveBeenCalledTimes(1);
});

it('cancels a superseded detail read during backoff without sending it again', async () => {
  vi.useFakeTimers();
  const abort = new AbortController();
  call.mockResolvedValue(reply({ error: 'capacity' }, 503));
  const pending = readPartPlanning({
    headers,
    body: { part_number: 'COMP' },
    signal: abort.signal,
  });
  await vi.advanceTimersByTimeAsync(0);
  expect(call).toHaveBeenCalledTimes(1);
  abort.abort();
  await vi.runAllTimersAsync();
  const result = await pending;
  expect(result.error).toMatchObject({ name: 'AbortError' });
  expect(call).toHaveBeenCalledTimes(1);
});

it('sends generated POST reads without command identities and decodes a large response', async () => {
  const result = { result: { items: [{ partno: 'BOLT', descript: 'a'.repeat(20000) }] } };
  call.mockResolvedValue(reply(result));
  expect((await queryInventory({ headers, body: { search: 'BOLT' } })).data).toEqual(result);
  expect(call).toHaveBeenCalledExactlyOnceWith('service.http', {
    method: 'POST',
    path: '/inventory/query',
    contract: 'companion-v1',
    commandId: '',
    cursor: '',
    contentType: 'application/json',
    body: '{"search":"BOLT"}',
  });
  expect(fetch).not.toHaveBeenCalled();
});

it('retains the displayed context, expected revision and command on conflicts', async () => {
  const response = {
    context,
    contract: 'companion-v1',
    status: 'stale_revision',
    policy_revision: '6',
    cursor: '9',
    reason: null,
  };
  const body = {
    expected_context: context,
    expected_revision: '5',
    part_number: 'BOLT',
    days: 1.5,
  };
  call.mockResolvedValue(reply(response, 409));
  const result = await setPartLead({
    headers: { ...headers, 'X-PCMRP-Command-Id': command },
    body,
  });
  expect(result.response?.status).toBe(409);
  expect(result.error).toEqual(response);
  expect(call).toHaveBeenCalledExactlyOnceWith(
    'service.http',
    expect.objectContaining({
      path: '/policy/part-lead',
      commandId: command,
      body: JSON.stringify(body),
    }),
  );
});

it('does not retry a lost write response or invoke the local dispatcher', async () => {
  call.mockRejectedValue(new Error('Response lost'));
  const result = await setPartLead({
    headers: { ...headers, 'X-PCMRP-Command-Id': command },
    body: { expected_context: context, expected_revision: '5', part_number: 'BOLT', days: null },
  });
  expect(result.error).toBeInstanceOf(Error);
  expect(call).toHaveBeenCalledTimes(1);
  expect(fetch).not.toHaveBeenCalled();
});

it.each([
  'https://pcmrp-pilot.invalid/policy',
  'https://pcmrp-service.invalid/reports',
  'https://pcmrp-service.invalid/policy?actor=Administrator',
])('refuses destination or route selection: %s', async (url) => {
  await expect(serviceFetch(url, { headers })).rejects.toThrow('Unsupported service request');
  expect(call).not.toHaveBeenCalled();
});

it('rejects forged actor headers and oversized UTF-8 requests before native IPC', async () => {
  await expect(
    serviceFetch('https://pcmrp-service.invalid/policy', {
      headers: { ...headers, 'X-Actor': 'Administrator' },
    }),
  ).rejects.toThrow('Unsupported');
  await expect(
    serviceFetch('https://pcmrp-service.invalid/inventory/query', {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: 'é'.repeat(131073),
    }),
  ).rejects.toThrow('Invalid service request body');
  expect(call).not.toHaveBeenCalled();
});

it('makes a cursor poll as a finite authenticated service read without opening a stream', async () => {
  call.mockResolvedValueOnce(reply({ cursor: '2', next_cursor: '2', events: [] }, 200));
  const result = await pollInventoryEvents({ headers: { ...headers, 'Last-Event-ID': '2' } });
  expect(result.data?.cursor).toBe('2');
  expect(call.mock.calls).toEqual([
    ['service.http', expect.objectContaining({ method: 'GET', path: '/events/poll', cursor: '2' })],
  ]);
});

it('streams a split typed notice and releases the native handle on early exit', async () => {
  const frame = `id: 3\nevent: policy_changed\ndata: ${JSON.stringify(notice)}\n\n`;
  const chunks = [frame.slice(0, 40), frame.slice(40)];
  call.mockImplementation(async (method) => {
    if (method === 'service.stream.open') return { streamId };
    if (method === 'service.stream.read')
      return { bodyBase64: btoa(chunks.shift() ?? ''), done: false };
    return null;
  });
  const result = await subscribeInventory({ headers: { ...headers, 'Last-Event-ID': '2' } });
  for await (const event of result.stream) {
    expect(event).toEqual(notice);
    break;
  }
  expect(call.mock.calls.filter(([method]) => method === 'service.stream.close')).toEqual([
    ['service.stream.close', { streamId }],
  ]);
  expect(call.mock.calls[0]).toEqual([
    'service.stream.open',
    expect.objectContaining({ path: '/events', cursor: '2' }),
  ]);
});

it('closes an iterator after failed native read-ahead without an unhandled cancellation', async () => {
  let readCount = 0;
  let sawFailure = () => {};
  const failedRead = new Promise<void>((resolve) => {
    sawFailure = resolve;
  });
  call.mockImplementation(async (method) => {
    if (method === 'service.stream.open') return { streamId };
    if (method === 'service.stream.read') {
      readCount++;
      if (readCount === 1)
        return { bodyBase64: btoa(`data: ${JSON.stringify(notice)}\n\n`), done: false };
      sawFailure();
      throw new Error('Native event connection ended');
    }
    return null;
  });
  const result = await subscribeInventory({ headers });
  expect((await result.stream.next()).value).toEqual(notice);
  await failedRead;
  await vi.waitFor(() => {
    expect(call).toHaveBeenLastCalledWith('service.stream.close', { streamId });
  });
  await result.stream.return();
  expect(readCount).toBe(2);
  expect(call.mock.calls.filter(([method]) => method === 'service.stream.close')).toHaveLength(1);
});

it.each([
  { ...notice, cursor: 3 },
  { ...notice, cursor: '9223372036854775808' },
  { ...notice, actor: 'Administrator' },
  { ...notice, generation_id: '../source' },
  { ...notice, contract: 'pilot-v2' },
])('rejects malformed service events and closes their stream', async (event) => {
  call.mockImplementation(async (method) => {
    if (method === 'service.stream.open') return { streamId };
    if (method === 'service.stream.read')
      return { bodyBase64: btoa(`data: ${JSON.stringify(event)}\n\n`), done: false };
    return null;
  });
  const result = await subscribeInventory({ headers });
  await expect(result.stream.next()).rejects.toThrow('Invalid Inventory event payload');
  expect(call).toHaveBeenLastCalledWith('service.stream.close', { streamId });
});

it('accepts an explicit resync and does not automatically renew a refused stream', async () => {
  const resync = {
    context,
    contract: 'companion-v1',
    cursor: '3',
    policy_revision: '2',
    generation_id: 'a'.repeat(64),
    resync: true,
    events: [],
    next_cursor: '3',
  };
  call.mockImplementation(async (method) => {
    if (method === 'service.stream.open') return { streamId };
    if (method === 'service.stream.read')
      return { bodyBase64: btoa(`event: resync\ndata: ${JSON.stringify(resync)}\n\n`), done: true };
    return null;
  });
  const first = await subscribeInventory({ headers });
  expect((await first.stream.next()).value).toEqual(resync);
  await first.stream.return();
  call.mockReset().mockRejectedValue(new Error('Forbidden'));
  const errors: unknown[] = [];
  const refused = await subscribeInventory({ headers, onSseError: (error) => errors.push(error) });
  for await (const event of refused.stream) expect.fail(JSON.stringify(event));
  expect(errors).toHaveLength(1);
  expect(call).toHaveBeenCalledTimes(1);
});

async function retrySubmission(expected: string, revision: string, quantity: string) {
  const buyer = { context, onAccessLost: vi.fn() };
  const signal = new AbortController().signal;
  const line = {
    request_id: '29',
    part_number: '007',
    reply_revision: '7',
    purchase_quantity: '2',
  };
  const draft = { order_id: '54', expected_revision: expected, supplier_id: 'V1', lines: [line] };
  const order = {
    order_id: '54',
    revision,
    status: 'draft',
    document: { supplier_id: 'V1', lines: [{ ...line, purchase_quantity: quantity }] },
  };
  const env = { contract: 'companion-v1', context };
  const submitted = { ...order, revision: String(BigInt(revision) + 1n), status: 'submitted' };
  call
    .mockResolvedValueOnce(reply({ error: 'temporarily_unavailable' }, 503))
    .mockResolvedValueOnce(reply({ ...env, order }))
    .mockResolvedValueOnce(reply({ ...env, order: submitted }));
  await expect(saveOrder(buyer, draft, signal)).rejects.toThrow(/could not be confirmed/);
  const saved = await saveOrder(buyer, draft, signal);
  expect(call.mock.calls[0][1]?.commandId).toBeTruthy();
  expect(call.mock.calls[1][1]?.commandId).toBe(call.mock.calls[0][1]?.commandId);
  return submitSavedDraft(buyer, draft, saved.order, signal);
}

it('stops a retried submission when another buyer changed the draft after a lost save reply', async () => {
  await expect(retrySubmission('1', '3', '8')).rejects.toThrow(/review/i);
  expect(call.mock.calls.map(([, r]) => r?.path)).toEqual([
    '/purchase-orders/save',
    '/purchase-orders/save',
  ]);
});

it.each([
  ['1', '2'],
  ['9007199254740992', '9007199254740993'],
])(
  'submits the exact saved draft on retry after losing the reply for revision %s',
  async (before, saved) => {
    await expect(retrySubmission(before, saved, '2')).resolves.toMatchObject({
      order: { status: 'submitted' },
    });
    expect(call.mock.calls.map(([, r]) => r?.path)).toEqual([
      '/purchase-orders/save',
      '/purchase-orders/save',
      '/purchase-orders/command',
    ]);
    expect(JSON.parse(String(call.mock.calls[2][1]?.body))).toMatchObject({
      order_id: '54',
      expected_revision: saved,
      action: 'submit',
    });
  },
);

it('reopens the matching draft after a repeat award and never substitutes another revision', async () => {
  const buyer = { context, onAccessLost: vi.fn() };
  const line = { request_id: '29', part_number: '007', reply_revision: '7' };
  const input = { supplier_id: 'V1', lines: [line] };
  const env = { contract: 'companion-v1', context };
  const state = {
    order_id: '54',
    revision: '1',
    supplier_id: 'V1',
    status: 'draft',
    parts: ['007'],
  };
  function attempt(revision: string) {
    const order = {
      ...state,
      document: {
        supplier_id: 'V1',
        change: 'issue_po',
        lines: [{ ...line, offer: { revision } }],
      },
    };
    call
      .mockResolvedValueOnce(reply({ error: 'quote_already_ordered' }, 409))
      .mockResolvedValueOnce(reply({ ...env, orders: [state], next_before_id: null }))
      .mockResolvedValueOnce(reply({ ...env, order }));
    return saveOrder(buyer, input, new AbortController().signal);
  }
  await expect(attempt('7')).resolves.toMatchObject({ order: { order_id: '54' } });
  await expect(attempt('8')).rejects.toThrow(/already has a purchase order/);
  expect(call.mock.calls.map(([, r]) => r?.path)).toEqual(
    [1, 2].flatMap(() => [
      '/purchase-orders/save',
      '/purchase-orders/list',
      '/purchase-orders/detail',
    ]),
  );
});
