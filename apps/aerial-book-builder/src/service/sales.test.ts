import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { sidecarCall } from '../hooks/useSidecar';
import type { SalesChange, SalesDetail, SalesDocument } from './generated/types.gen';
import SalesEditor from './SalesEditor';
import { SalesDocumentView } from './SalesPaper';
import { SalesNotice, SalesPager } from './SalesRegister';
import {
  emptyDelivery,
  emptyLine,
  emptyOrder,
  estimate,
  reportWindow,
  salesIssue,
  salesReviewState,
  type SalesIntent,
  validateDocument,
} from './salesState';
import {
  salesChange,
  salesCustomers,
  salesOrders,
  saveCustomer,
  salesDetail,
  salesList,
  salesParts,
  salesReport,
  salesSource,
  type SalesSession,
} from './salesClient';

vi.mock('../hooks/useSidecar', () => ({ sidecarCall: vi.fn() }));
const call = vi.mocked(sidecarCall);
const context = {
  instance_id: '11111111-1111-4111-8111-111111111111',
  actor_sid: 'S-1-5-21-1-2-3-1001',
};
const seller: SalesSession = {
  context,
  onAccessLost: vi.fn(),
  supervisor: true,
  generation: 'b'.repeat(64),
};
const envelope = { contract: 'companion-v1', context } as const;
const receipt = { ...envelope, order_id: '12', revision: '2', status: 'open' };
const reply = (value: unknown, status = 200) => ({
  status,
  headers: { 'Content-Type': 'application/json' },
  bodyBase64: btoa(JSON.stringify(value)),
});
const signal = new AbortController().signal;
const change: SalesChange = {
  expected_context: context,
  expected_generation: seller.generation,
  action: 'confirm',
  reason: 'Independent commitment',
  order_id: '12',
  expected_revision: '1',
};
const doc: SalesDocument = {
  ...emptyOrder(),
  customer: 'North utility',
  account_number: 'P01',
  customer_po: 'PO-100',
  ordered_on: '2026-12-01',
  currency: 'USD',
  bill_to: '110 Main',
  ship_to: 'South dock',
  terms: 'Net 30',
  lines: [
    {
      ...emptyLine(),
      line_id: 'a'.repeat(32),
      part_number: 'COMP',
      description: 'Bracket',
      unit: 'EA',
      unit_price: '12.555',
      quantity: '10',
      discount_pct: '10',
      tax_pct: '5.125',
      requested_on: '2026-12-17',
      promised_on: '2026-12-20',
      required_on: '2026-12-18',
      comments: 'Check alignment',
    },
  ],
};
const record: SalesDetail = {
  ...envelope,
  order: {
    order_id: '12',
    order_number: 'CS-000012',
    revision: '2',
    status: 'open',
    ordered_on: doc.ordered_on,
    customer: doc.customer,
    customer_po: doc.customer_po,
    line_count: 1,
    due_on: '2026-12-18',
  },
  latest_revision: '2',
  document: doc,
  history: [],
  generation_id: seller.generation,
  totals: estimate(doc),
  origin: null,
  balances: {
    ['a'.repeat(32)]: {
      amounts: estimate(doc),
      fulfilled: '3',
      firm: '7',
      remaining: '7',
      unreleased: '0',
      projected: '7',
      blocked: null,
      first_promised_on: '2026-12-17',
    },
  },
};

beforeEach(() => {
  vi.clearAllMocks();
  call.mockReset();
  vi.stubGlobal(
    'fetch',
    vi.fn(() => {
      throw new Error('Unexpected network');
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

it('sends only the new named sales routes through service IPC and binds a change to a command ID', async () => {
  call.mockResolvedValue(reply({ ...envelope, items: [], total: 0, basis: 'a'.repeat(64) }));
  await salesSource(seller, { query: 'SO-10' }, signal);
  await salesParts(seller, { query: 'COMP' }, signal);
  await salesList(seller, { status: 'draft' }, signal);
  await salesReport(seller, { mode: 'open' }, signal);
  call.mockResolvedValueOnce(reply(record));
  await salesDetail(seller, { order_id: '12', revision: '2' }, signal);
  call.mockResolvedValueOnce(reply(receipt));
  await salesChange(seller, change, signal);
  expect(
    call.mock.calls.map(([method, request]) => [method, request?.path, request?.commandId]),
  ).toEqual([
    ['service.http', '/sales/source', ''],
    ['service.http', '/sales/parts', ''],
    ['service.http', '/sales/list', ''],
    ['service.http', '/sales/report', ''],
    ['service.http', '/sales/detail', ''],
    ['service.http', '/sales/change', expect.stringMatching(/^[a-f0-9-]{36}$/)],
  ]);
  expect(call.mock.calls[5][1]?.body).toBe(JSON.stringify(change));
});

it('rejects unpinned report pages and responses that quietly switch to another report', async () => {
  const first = 'a'.repeat(64);
  const changed = 'b'.repeat(64);
  call.mockResolvedValue(reply({ ...envelope, items: [], total: 42, basis: changed }));
  await expect(salesReport(seller, { mode: 'open', offset: 40 }, signal)).rejects.toThrow(
    /Refresh/,
  );
  expect(call).not.toHaveBeenCalled();
  await expect(
    salesReport(seller, { mode: 'open', offset: 40, basis: first }, signal),
  ).rejects.toThrow(/Refresh/);
  expect(call).toHaveBeenCalledTimes(1);
});

it('pins both directions to the first result and restarts at page one on explicit refresh', async () => {
  const filters = { mode: 'open', query: 'North' } as const;
  const response = { ...envelope, items: [], total: 41, basis: 'c'.repeat(64) };
  call.mockResolvedValueOnce(reply(response));
  const initial = await salesReport(seller, { ...filters, ...reportWindow(1) }, signal);
  const second = { refresh: 1, offset: 40, basis: initial.basis };
  call.mockResolvedValueOnce(reply(response));
  await salesReport(seller, { ...filters, ...reportWindow(1, second) }, signal);
  call.mockResolvedValueOnce(reply({ error: 'sales_report_changed' }, 409));
  const back = { ...second, offset: 0 };
  await expect(
    salesReport(seller, { ...filters, ...reportWindow(1, back) }, signal),
  ).rejects.toThrow(/Refresh/);
  call.mockResolvedValueOnce(reply({ ...response, total: 42, basis: 'd'.repeat(64) }));
  const refreshed = await salesReport(seller, { ...filters, ...reportWindow(2, second) }, signal);
  expect(refreshed.total).toBe(42);
  const start = { ...filters, limit: 40, offset: 0 };
  expect(call.mock.calls.map(([, request]) => JSON.parse(String(request?.body)))).toEqual([
    start,
    { ...start, offset: 40, basis: initial.basis },
    { ...start, basis: initial.basis },
    start,
  ]);
});

it('never retries a write automatically and reuses its exact ID only after explicit recovery', async () => {
  call.mockResolvedValueOnce(reply({ error: 'capacity' }, 503));
  await expect(salesChange(seller, change, signal)).rejects.toMatchObject({ uncertain: true });
  expect(call).toHaveBeenCalledTimes(1);
  call.mockResolvedValue(reply(receipt));
  await salesChange(seller, change, signal);
  expect(call.mock.calls[0][1]).toEqual(call.mock.calls[1][1]);
  await salesChange(seller, change, signal);
  expect(call.mock.calls[2][1]?.commandId).not.toEqual(call.mock.calls[1][1]?.commandId);
});

it('drops foreign and forbidden data, refuses foreign commands and never adopts another revision', async () => {
  const foreign = { ...context, actor_sid: 'S-1-5-21-1-2-3-1002' };
  call.mockResolvedValueOnce(reply({ ...record, context: foreign }));
  await expect(salesDetail(seller, { order_id: '12' }, signal)).rejects.toThrow(/access changed/);
  call.mockResolvedValueOnce(reply({ error: 'forbidden' }, 403));
  await expect(salesList(seller, {}, signal)).rejects.toThrow(/access changed/);
  expect(seller.onAccessLost).toHaveBeenCalledTimes(2);
  await expect(
    salesChange(seller, { ...change, expected_context: foreign }, signal),
  ).rejects.toThrow(/another sign-in/);
  expect(call).toHaveBeenCalledTimes(2);
  call.mockResolvedValueOnce(reply(record));
  await expect(salesDetail(seller, { order_id: '12', revision: '1' }, signal)).rejects.toThrow(
    /different/,
  );
  call.mockResolvedValueOnce(reply({ error: 'sales_stale' }, 409));
  await expect(salesChange(seller, change, signal)).rejects.toThrow(/newer revision/);
});

it('matches the Python estimate exactly and never turns unknown price or tax into zero', () => {
  expect(estimate(doc)).toEqual({
    gross: '125.55',
    discount: '12.56',
    net: '112.99',
    tax: '5.79',
    total: '118.78',
  });
  expect(estimate({ ...doc, currency: 'KWD' })?.gross).toBe('125.550');
  expect(estimate({ ...doc, currency: 'JPY' })?.gross).toBe('126');
  expect(estimate({ ...doc, currency: null })).toBeNull();
  expect(estimate({ ...doc, lines: [{ ...doc.lines[0], unit_price: null }] })).toBeNull();
  expect(estimate({ ...doc, lines: [{ ...doc.lines[0], tax_pct: null }] })).toBeNull();
  expect(
    estimate({ ...doc, lines: [{ ...doc.lines[0], unit_price: '0', tax_pct: '0' }] })?.total,
  ).toBe('0.00');
});

it('requires all three dates on a firm release, bounds the allowance and preserves unknown draft terms', () => {
  const blanket = {
    ...doc,
    lines: [
      {
        ...doc.lines[0],
        blanket: true,
        quantity: '50',
        releases: [
          { ...emptyDelivery(), quantity: '10' },
          { ...emptyDelivery(), quantity: '15' },
        ],
      },
    ],
  };
  expect(validateDocument(blanket, false)).toBeUndefined();
  expect(validateDocument(blanket, true)).toMatch(/requested, promised and required/);
  expect(
    validateDocument({ ...doc, lines: [{ ...blanket.lines[0], quantity: '24.999999' }] }, false),
  ).toMatch(/exceed/);
  expect(
    validateDocument({ ...doc, lines: [{ ...doc.lines[0], tax_pct: '100.01' }] }, false),
  ).toMatch(/percentages/);
  expect(validateDocument(doc, true)).toBeUndefined();
});

it('renders keyboard-labeled fields and a customer acknowledgment separate from internal actions', () => {
  const editor = renderToStaticMarkup(
    createElement(SalesEditor, {
      active: true,
      seller,
      propose: vi.fn(),
      back: vi.fn(),
    }),
  );
  for (const text of [
    'Bill to',
    'Ship to',
    'Part number',
    'Requested',
    'Promised',
    'Required',
    'Blanket line',
    'Review draft',
  ])
    expect(editor).toContain(text);
  const paper = renderToStaticMarkup(createElement(SalesDocumentView, { record, paper: true }));
  for (const text of [
    'Sales order acknowledgment',
    'CS-000012',
    'South dock',
    'Check alignment',
    '118.78',
    '2026-12-18',
    'Unposted',
  ])
    expect(paper).toContain(text);
  expect(paper).not.toMatch(/Record fulfillment|to planning|<button|actor_sid/);
  const schedule = renderToStaticMarkup(
    createElement(SalesDocumentView, { record, paper: true, scheduleOnly: true }),
  );
  expect(schedule).toContain('Delivery schedule');
  expect(schedule).not.toMatch(/Pricing|118.78/);
});

it('keeps impossible receipt outcomes pending and recovers each action with the exact command', async () => {
  const cases: [SalesChange['action'], string, string][] = [
    ['save', 'open', 'draft'],
    ['duplicate', 'open', 'draft'],
    ['confirm', 'draft', 'open'],
    ['amend', 'cancelled', 'held'],
    ['fulfill', 'held', 'fulfilled'],
    ['hold', 'open', 'held'],
    ['resume', 'held', 'open'],
    ['cancel', 'fulfilled', 'cancelled'],
  ];
  for (const [action, impossible, accepted] of cases) {
    const body: SalesChange = { ...change, action, reason: 'Recover ' + action };
    if (action === 'amend' || action === 'save') body.document = doc;
    if (action === 'duplicate') {
      body.order_id = body.expected_revision = null;
      body.template = { source: 'companion', order_number: 'CS-000012', revision: '1' };
    }
    if (action === 'fulfill')
      body.fulfillment = { line_id: 'a'.repeat(32), quantity: '7', fulfilled_on: '2026-12-22' };
    const next = action === 'duplicate' ? { ...receipt, order_id: '13', revision: '1' } : receipt;
    call.mockResolvedValueOnce(reply({ ...next, status: impossible }));
    const start = call.mock.calls.length;
    await expect(salesChange(seller, body, signal)).rejects.toMatchObject({ uncertain: true });
    expect(call.mock.calls).toHaveLength(start + 1);
    call.mockResolvedValueOnce(reply({ ...next, status: accepted }));
    const result = await salesChange(seller, body, signal);
    expect(result.status).toBe(accepted);
    expect(call.mock.calls[start + 1][1]).toEqual(call.mock.calls[start][1]);
  }
});

it('distinguishes historic inquiries from current orders even near the revision limit', async () => {
  for (const latest of ['3', '9007199254740993', '9223372036854775807']) {
    const previous = (BigInt(latest) - 1n).toString();
    const older = {
      ...record,
      order: { ...record.order, revision: previous },
      latest_revision: latest,
    };
    call.mockResolvedValue(reply(older));
    await expect(salesDetail(seller, { order_id: '12' }, signal)).rejects.toThrow(/different/);
    const requested = { order_id: '12', revision: previous };
    await expect(salesDetail(seller, requested, signal)).resolves.toEqual(older);
    call.mockResolvedValueOnce(reply({ ...older, latest_revision: '1' }));
    await expect(salesDetail(seller, requested, signal)).rejects.toThrow(/different/);
    call.mockResolvedValueOnce(reply(record));
    await expect(salesDetail(seller, { order_id: '12' }, signal)).resolves.toEqual(record);
  }
});

it('counts date-only fulfillment edits while preserving a single underlying Sales draft', () => {
  const delivery: SalesIntent = {
    action: 'fulfill',
    generation: seller.generation,
    target: {
      lineId: 'a'.repeat(32),
      label: 'Line 1',
      part: 'COMP',
      remaining: '7',
      unit: 'EA',
      required: '2026-12-18',
    },
  };
  const edit: SalesIntent = { action: 'amend', generation: seller.generation, document: doc };
  for (const reason of ['', 'Reason'])
    for (const quantity of ['', '1'])
      for (const dateEdited of [true, false]) {
        const input = [reason, quantity, dateEdited] as const;
        expect(salesReviewState(delivery, false, ...input)).toBe(
          input.some(Boolean) ? 'draft' : null,
        );
        expect(salesReviewState(edit, false, ...input)).toBeNull();
        for (const intent of [delivery, edit])
          expect(salesReviewState(intent, true, ...input)).toBe('pending');
      }
});

it('points every incomplete commitment at a named editable field without blocking an incomplete draft', () => {
  const fields = [
    'account_number',
    'customer',
    'customer_po',
    'bill_to',
    'ship_to',
    'terms',
    'currency',
  ] as const;
  const lineFields = [
    'unit',
    'unit_price',
    'tax_pct',
    'requested_on',
    'promised_on',
    'required_on',
  ] as const;
  const editor = renderToStaticMarkup(
    createElement(SalesEditor, { active: true, seller, propose: vi.fn(), back: vi.fn() }),
  );
  expect(editor).toContain('Go to field');
  for (const field of fields) {
    const incomplete = { ...doc, [field]: field === 'currency' ? null : ' ' };
    expect(salesIssue(incomplete, true)?.field).toBe(field);
    expect(salesIssue(incomplete, false)).toBeUndefined();
    expect(editor).toContain('name="' + field + '"');
  }
  for (const field of lineFields) {
    const incomplete = {
      ...doc,
      lines: [{ ...doc.lines[0], [field]: field === 'unit' ? '' : null }],
    };
    expect(salesIssue(incomplete, true)?.field).toBe('lines.0.' + field);
    expect(salesIssue(incomplete, false)).toBeUndefined();
    expect(editor).toContain('name="lines.0.' + field + '"');
  }
  const part = (n: number) => ({
    ...doc,
    lines: [{ ...doc.lines[0], part_number: 'ß'.repeat(n) }],
  });
  expect(salesIssue(part(128), false)).toBeUndefined();
  expect(salesIssue(part(129), false)?.field).toBe('lines.0.part_number');
});

it('identifies the exact release outside its remaining allowance or fulfilled floor', () => {
  const release = { ...doc.lines[0], quantity: '3' };
  const blanket = { ...doc.lines[0], line_id: 'b'.repeat(32), blanket: true };
  for (const [quantity, valid] of [
    ['2.999999', false],
    ['3', true],
    ['9', true],
    ['9.000001', false],
  ] as const) {
    const releases = [
      { ...release, line_id: 'c'.repeat(32), quantity: '1' },
      { ...release, quantity },
    ];
    const document = { ...doc, lines: [{ ...blanket, releases }] };
    const issue = salesIssue(document, true, record);
    expect(issue?.field).toBe(valid ? undefined : 'lines.0.releases.1.quantity');
    if (!valid) expect(issue?.message).toMatch(/Line 1 · Release 2/);
  }
});

it('gives each matching part and release a distinct fulfillment control and keeps it off the paper copy', () => {
  const item = doc.lines[0];
  const release = (key: string) => ({ ...item, line_id: key.repeat(32), quantity: '5' });
  const document = {
    ...doc,
    lines: [
      { ...item, serial: 'SN1' },
      {
        ...item,
        line_id: 'b'.repeat(32),
        serial: 'SN2',
        blanket: true,
        releases: [release('c'), release('d')],
      },
    ],
  };
  const balances = Object.fromEntries(
    ['a', 'b', 'c', 'd'].map((key) => [key.repeat(32), record.balances['a'.repeat(32)]]),
  );
  const props = { record: { ...record, document, balances }, propose: vi.fn() };
  const schedule = renderToStaticMarkup(createElement(SalesDocumentView, props));
  for (const target of [
    'Line 1 · Serial SN1',
    'Line 2 · Release 1 · Serial SN2',
    'Line 2 · Release 2 · Serial SN2',
  ])
    expect(schedule).toContain('aria-label="Record fulfillment · ' + target + ' · COMP"');
  const paper = renderToStaticMarkup(createElement(SalesDocumentView, { ...props, paper: true }));
  expect(paper).not.toContain('Record fulfillment');
});

it('never claims a vanished inquiry page contains the final row and offers a way back', () => {
  for (const offset of [0, 40, 80])
    for (const total of [0, 1, 39, 40, 41, 79, 80, 81]) {
      const pager = renderToStaticMarkup(
        createElement(SalesPager, { offset, total, change: vi.fn() }),
      );
      const rows = Array.from({ length: total }, (_, i) => i + 1).slice(offset, offset + 40);
      if (rows.length) expect(pager).toContain(rows[0] + '–' + rows.at(-1) + ' of ' + total);
      else if (!offset) expect(pager).toContain('0 results');
      else {
        expect(pager).toContain('First page');
        expect(pager).not.toContain(' of ' + total);
      }
    }
  const retry = renderToStaticMarkup(
    createElement(SalesNotice, { error: 'Read interrupted', retry: vi.fn() }),
  );
  const reset = renderToStaticMarkup(
    createElement(SalesNotice, { empty: 'No matching orders', reset: vi.fn() }),
  );
  expect(retry).toContain('Try again');
  expect(reset).toContain('Clear filters');
});

it('sends address searches and mixed orders through the named bridge and retries a lost customer receipt exactly', async () => {
  const generation_id = seller.generation;
  call.mockResolvedValue(reply({ ...envelope, generation_id, items: [], detail: null, total: 0 }));
  await salesCustomers(seller, { query: 'River' }, signal);
  await salesOrders(seller, { origin: 'all' }, signal);
  const write = {
    expected_context: context,
    expected_generation: generation_id,
    expected_revision: '0',
    customer_id: null,
    header: { customer: 'North', account_number: 'C-000001', ship_via: '', terms: '' },
    addresses: [],
    contacts: [],
  };
  call.mockResolvedValueOnce(reply({ error: 'capacity' }, 503));
  await expect(saveCustomer(seller, write, signal)).rejects.toMatchObject({ uncertain: true });
  call.mockResolvedValueOnce(reply({ ...envelope, customer_id: 'a'.repeat(64), revision: '1' }));
  await expect(saveCustomer(seller, write, signal)).resolves.toMatchObject({ revision: '1' });
  expect(call.mock.calls.map(([, r]) => r?.path)).toEqual([
    '/sales/customers',
    '/sales/orders',
    '/sales/save-customer',
    '/sales/save-customer',
  ]);
  expect(call.mock.calls[2][1]?.commandId).toBeTruthy();
  expect(call.mock.calls[2]).toEqual(call.mock.calls[3]);
});
it('rejects stale or mismatched customer details and receipts', async () => {
  const customer_id = 'a'.repeat(64),
    generation_id = seller.generation;
  call.mockResolvedValueOnce(reply({ ...envelope, generation_id: 'c'.repeat(64) }));
  await expect(salesCustomers(seller, {}, signal)).rejects.toThrow(/changed/);
  call.mockResolvedValueOnce(
    reply({ ...envelope, generation_id, detail: { customer_id: 'd'.repeat(64) } }),
  );
  await expect(salesCustomers(seller, { customer_id }, signal)).rejects.toThrow(/customer/i);
  call.mockResolvedValueOnce(reply({ ...envelope, customer_id, revision: '5' }));
  await expect(
    saveCustomer(
      seller,
      {
        expected_context: context,
        expected_generation: generation_id,
        expected_revision: '1',
        customer_id,
        header: null,
        contacts: [],
        addresses: [],
      },
      signal,
    ),
  ).rejects.toMatchObject({ uncertain: true });
});
