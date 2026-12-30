import { beforeEach, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { sidecarCall } from '../hooks/useSidecar';
import { LeanCommands } from './leanCommands';
import type { LeanOwner } from './leanClient';
import { kanban, type ReleasedCard } from './kanbanClient';
import {
  bulkCards,
  cardCode,
  cardProblem,
  duplicateCard,
  headings,
  normalizedSupplier,
  parseCardScan,
  patchCard,
  supplierDraft,
} from './kanbanCards';
import { printLabels, printProblem, type SheetOptions } from './kanbanPaper';
import { KanbanSheets } from './KanbanSheets';
import { SupplierContact } from './KanbanSupply';
import {
  exportCards,
  exportVersions,
  importCards,
  kanbanWorkbook,
  sampleSheet,
} from './kanbanExcel';
import { saveExcel } from './excelWorkbook';

vi.mock('../hooks/useSidecar', () => ({ sidecarCall: vi.fn() }));
const call = vi.mocked(sidecarCall);
const context = {
  instance_id: '11111111-1111-4111-8111-111111111111',
  actor_sid: 'S-1-5-21-1-2-3-1001',
};
const owner: LeanOwner = {
  context,
  commands: new LeanCommands(vi.fn()),
  supervise: true,
  purchasing: true,
  procedures: true,
  valid: () => true,
  lost: vi.fn(),
};
const signal = new AbortController().signal;
const grid = ['111', '101', '111'];
const row: ReleasedCard = {
  card: {
    card_id: '007',
    part_number: '0042',
    description: 'Retaining clip',
    area: 'Stores',
    bin: 'L1',
    second_bin: 'L2',
    stock_unit: 'EA',
    trigger: '20',
    refill: '40',
    source_kind: 'buy',
    source: 'Example Supplier',
    order_quantity: '2',
    order_unit: 'BOX',
    lead_days: 5,
    procedure_id: 'WI-9',
    design: {
      template: 'write_on',
      tags: ['Bay 4', 'Clips'],
      color: 'green',
      barcode: 'CLIP-24',
      item_code: 'C-24',
      headings: { ...headings, trigger: 'At', refill: 'Bring' },
      qr_target: 'supplier',
    },
    supplier: {
      links: ['https://example.invalid/clip'],
      email: 'orders@example.invalid',
      cc: ['staff@example.invalid'],
      bcc: ['private@example.invalid'],
      price: '4.75',
      carriage: '6.00',
      currency: 'USD',
    },
    photo: { mime: 'image/png', data: 'AQID', alt: 'Clip on a blue table' },
  },
  version: '3',
  changed_at: '2026-12-24',
  event_at: null,
  refill: null,
  needs_label: true,
  has_supplier: true,
  grid,
  supplier_grid: grid,
  procedure_grid: grid,
  print_status: 'queued',
  print_id: '9',
  barcode_pattern:
    'bSbsBsBsbiBsBsbSbsbibsBsbsbSBibsBsbSBsbibsBsBsbSbibSbsbsBsBibsBSbsbsBibsbSBsbsBibSbsBsBsb',
};
const options: SheetOptions = { rows: [row], template: 'both', size: 'a6' };
function reply(data: object, status = 200) {
  return {
    status,
    headers: { 'Content-Type': 'application/json' },
    bodyBase64: btoa(JSON.stringify({ ...data, context, contract: 'companion-v1' })),
  };
}
beforeEach(() => {
  owner.commands.clear();
  call.mockReset();
  vi.clearAllMocks();
});

it('keeps explicit SOP and supplier scans passive and binds the printed action to the released version', () => {
  for (const target of ['supplier', 'procedure', 'refill'] as const) {
    const code = cardCode('007', '3', target);
    expect(parseCardScan(' ' + code.toLowerCase() + '\r')).toEqual({
      cardId: '007',
      cardVersion: '3',
      ...(target === 'refill' ? {} : { target }),
    });
  }
  for (const value of [
    'KB/007/3/',
    'KB/007/3/EMAIL',
    'KB/007/3/SOP/extra',
    'SOP/007/3',
    'KB/007/03/SUPPLIER',
    'KB/007/3/SUPPLIER/',
    'https://example.invalid',
  ])
    expect(parseCardScan(value)).toBeNull();
  expect(call).not.toHaveBeenCalled();
});

it('keeps supplier contacts off printed labels and provides matching readable keys and separate replacement pieces', () => {
  const html = renderToStaticMarkup(createElement(KanbanSheets, options));
  expect(html).not.toContain('example.invalid');
  expect(html.match(/aria-label="KB\/007\/3"/g)).toHaveLength(2);
  expect(html.match(/aria-label="KB\/007\/3\/SUPPLIER"/g)).toHaveLength(1);
  expect(html.match(/>KB\/007\/3\/SUPPLIER</g)).toHaveLength(1);
  expect(html.match(/>KB\/007\/3</g)).toHaveLength(2);
  expect(html.match(/Price USD 4.75/g)).toHaveLength(1);
  expect(html.match(/Date ordered/g)).toHaveLength(1);
  expect(html.match(/data:image\/png;base64,AQID/g)?.length).toBeGreaterThanOrEqual(3);
  expect(printLabels({ ...options, template: 'second' })).toMatchObject([
    { bin: 'L2', target: 'refill' },
  ]);
  expect(printLabels({ ...options, template: 'first', copies: 2 })).toMatchObject([
    { bin: 'L1' },
    { bin: 'L1' },
  ]);
  expect(printLabels({ ...options, template: 'back' })).toMatchObject([
    { back: true, target: 'supplier' },
  ]);
  expect(
    printLabels({ ...options, target: 'procedure' }).every((label) => label.target === 'procedure'),
  ).toBe(true);
  expect(
    printProblem({ ...options, target: 'procedure', rows: [{ ...row, procedure_grid: null }] }),
  ).toMatch(/no code/);
  expect(printProblem({ ...options, copies: 11 })).toMatch(/1 to 10/);
  expect(printProblem({ ...options, copies: 4, rows: Array(13).fill(row) })).toMatch(/150/);
  expect(
    printProblem({
      ...options,
      template: 'second',
      rows: [{ ...row, card: { ...row.card, second_bin: null } }],
    }),
  ).toMatch(/two bins/);
});

it('uses two different signed actions on one back with the barcode and write-on log, without buyer terms', () => {
  const saved = {
    ...row,
    card: { ...row.card, design: { ...row.card.design, template: 'standard' as const } },
  };
  const dual: SheetOptions = {
    ...options,
    rows: [saved],
    template: 'back',
    secondary: 'procedure',
  };
  expect(printProblem(dual)).toBe('');
  expect(printLabels(dual)).toMatchObject([
    { back: true, target: 'supplier', secondary: 'procedure' },
  ]);
  const html = renderToStaticMarkup(createElement(KanbanSheets, dual));
  expect(html.match(/class="kb-ticket"/g)).toHaveLength(1);
  expect(html.match(/class="lean-qr"/g)).toHaveLength(2);
  expect(html).toContain('aria-label="KB/007/3/SUPPLIER"');
  expect(html).toContain('aria-label="KB/007/3/SOP"');
  expect(html).toContain('aria-label="Code 39 CLIP-24"');
  expect(html).toContain('Date ordered');
  expect(html).toContain('PO number');
  expect(html).not.toMatch(/example.invalid|Price USD|Freight USD|data:image/);
  const ordinary = renderToStaticMarkup(
    createElement(KanbanSheets, { ...dual, secondary: undefined }),
  );
  expect(ordinary.match(/class="lean-qr"/g)).toHaveLength(1);
  expect(ordinary).toContain('Price USD 4.75');
  expect(printLabels({ ...dual, template: 'both' }).every((piece) => !piece.secondary)).toBe(true);
});

it('checks both grids and distinct choices for every released card before printing any back', () => {
  const dual: SheetOptions = {
    ...options,
    template: 'back',
    target: 'refill',
    secondary: 'procedure',
  };
  const second = { ...row, card: { ...row.card, card_id: '008' } };
  expect(printProblem({ ...dual, rows: [row, { ...second, procedure_grid: [] }] })).toMatch(
    /008 has no code/,
  );
  expect(printProblem({ ...dual, rows: [row, { ...second, grid: [] }] })).toMatch(
    /008 has no code/,
  );
  expect(
    printProblem({
      ...dual,
      target: 'card',
      rows: [row, { ...second, card: { ...second.card, design: { qr_target: 'procedure' } } }],
    }),
  ).toMatch(/008.*different/);
  expect(printProblem({ ...dual, target: 'supplier', secondary: 'supplier' })).toMatch(/different/);
  expect(printProblem({ ...dual, target: 'supplier', secondary: 'refill' })).toBe('');
  expect(printLabels({ ...dual, copies: 2 })).toHaveLength(2);
});

it('duplicates the design and photo without reusing a bin, retirement or signal and clears obsolete buyer details in bulk', () => {
  const fresh = duplicateCard({ ...row.card, retired: true });
  expect(fresh).toMatchObject({
    card_id: '',
    bin: '',
    second_bin: null,
    retired: false,
    photo: row.card.photo,
    design: row.card.design,
  });
  expect(cardProblem(fresh)).toBeTruthy();
  expect(cardProblem(row.card)).toBeNull();
  const changed = patchCard(row.card, { source: 'New Supplier', tags: [], color: 'red' });
  expect(changed).toMatchObject({
    supplier: null,
    design: { tags: [], color: 'red', item_code: null, qr_target: 'refill' },
  });
  expect(row.card.supplier?.email).toBe('orders@example.invalid');
  expect(patchCard(row.card, { refill: '80' }).supplier).toEqual(row.card.supplier);
  expect(patchCard(row.card, { clear_supplier: true }).supplier).toBeNull();
  expect(cardProblem(patchCard(row.card, { source: 'B', qr_target: 'supplier' }))).toMatch(
    /supplier/,
  );
  expect(
    normalizedSupplier({ price: '0', links: ['', 'https://example.invalid'], cc: [''] }),
  ).toMatchObject({
    currency: 'USD',
    price: '0',
    links: ['https://example.invalid'],
    cc: [],
  });
});

it('requires an authorized supervisor to see a copy-only inquiry and never embeds recipients in its body', () => {
  const draft = supplierDraft(row);
  for (const token of ['2 BOX', '40 EA', 'C-24', '007/3', 'do not ship'])
    expect(draft).toContain(token);
  expect(draft).not.toContain('example.invalid');
  const panel = (supervise: boolean, purchasing: boolean) =>
    renderToStaticMarkup(
      createElement(SupplierContact, {
        row,
        owner: { ...owner, supervise, purchasing },
        blocked: false,
        expanded: true,
      }),
    );
  expect(panel(true, false)).toBe('');
  expect(panel(false, true)).toBe('');
  expect(panel(true, true)).toContain('Copy email draft');
  expect(panel(true, true)).not.toMatch(/href=|mailto:/);
  expect(call).not.toHaveBeenCalled();
  for (const supplier of [
    { links: ['https://account:secret@example.invalid'] },
    { email: 'orders@example.invalid\r\nBcc:fake@example.invalid' },
    { cc: ['a@x.io'] },
    { email: 'a@x.io', bcc: ['A@x.io'] },
    { price: '-1', currency: 'USD' },
  ])
    expect(cardProblem({ ...row.card, design: null, supplier })).toBeTruthy();
});

it('exports reusable text IDs, two units, status and tags while excluding buyer contacts and inline photos', async () => {
  const workbook = kanbanWorkbook([row]);
  const [cards, status] = workbook.sheets;
  expect(cards.rows[0].slice(0, 6)).toEqual(['007', '0042', 'Retaining clip', 'EA', 20, 40]);
  expect(cards.rows[0].slice(11, 16)).toEqual([2, 'BOX', 5, 'WI-9', 'Bay 4, Clips']);
  expect(status.rows[0]).toContain('KB/007/3/SUPPLIER');
  expect(status.rows[0]).toContain('In queue');
  expect(JSON.stringify(workbook)).not.toMatch(/example.invalid|4.75|AQID/);
  for (const value of [workbook, sampleSheet]) {
    call.mockResolvedValueOnce({ saved: true });
    await expect(saveExcel(value)).resolves.toBe(true);
    expect(call).toHaveBeenLastCalledWith('service.export-excel', value);
    const sheet = value.sheets[0];
    const text = [sheet.columns, ...sheet.rows].map((line) => line.join('\t')).join('\r\n');
    const result = bulkCards(text);
    expect(result.issues).toEqual([]);
    expect(result.rows).toHaveLength(sheet.rows.length);
    expect(result.rows[0].card).toMatchObject({
      card_id: sheet.rows[0][0],
      design: { template: 'write_on' },
    });
    expect(result.rows[0].expected_version).toBe('0');
  }
  const csv = '007,0042,"Clip, red",EA,20,40,Stores,A1,A2,Buy,Practice';
  const result = bulkCards(await importCards(new File([csv], 'example.csv')));
  expect(result.rows[0].card.description).toBe('Clip, red');
  await expect(importCards(new File([csv], 'unknown.xls'))).rejects.toThrow(/XLSX/);
});

it('recovers a 100-card batch with the original command when the receipt has the wrong count', async () => {
  const cards = Array.from({ length: 100 }, (_, i) => ({ key: 'BIN-' + i, version: '4' }));
  const command = {
    cards,
    patch: { description: 'Fitting' },
    note: 'Name update',
    expected_policy: '2',
  };
  call
    .mockResolvedValueOnce(reply({ outcome: 'saved', reference: '99', revision: '0' }))
    .mockResolvedValueOnce(reply({ outcome: 'kanban_queued', reference: '100', revision: '0' }))
    .mockResolvedValueOnce(reply({ outcome: 'saved', reference: '100', revision: '0' }));
  await expect(kanban.bulk(owner, command, signal)).rejects.toThrow(/receipt/);
  await expect(owner.commands.retry(owner, signal)).rejects.toThrow(/receipt/);
  await expect(owner.commands.retry(owner, signal)).resolves.toMatchObject({
    outcome: 'saved',
    reference: '100',
  });
  expect(call.mock.calls[2][1]).toEqual(call.mock.calls[0][1]);
});

it('uses existing transport and command recovery for each new supervisor route, including stale and denied replies', async () => {
  const key = { key: '007', version: '3' };
  const policy = {
    approval_required: true,
    operator_actions: 'request' as const,
    private_tags: ['Desk'],
    headings,
  };
  call.mockResolvedValueOnce(
    reply({ next_offset: null, versions: [], prints: [], submissions: [] }),
  );
  await kanban.desk(owner, { view: 'pending' }, signal);
  expect(call).toHaveBeenLastCalledWith(
    'service.http',
    expect.objectContaining({ path: '/lean/kanban-desk', commandId: '' }),
  );
  const receipt = { revision: '4', reference: '007' };
  call.mockResolvedValueOnce(reply({ ...receipt, outcome: 'kanban_configured' }));
  await kanban.settings(owner, { expected_revision: '3', policy }, signal);
  call.mockResolvedValueOnce(reply({ ...receipt, outcome: 'kanban_submitted' }));
  await kanban.bulk(
    owner,
    { cards: [key], patch: { refill: '42' }, note: 'Check pack', expected_policy: '4' },
    signal,
  );
  call.mockResolvedValueOnce(reply({ ...receipt, outcome: 'kanban_approved' }));
  await kanban.review(owner, { submission: '4', decision: 'approve', note: 'Checked' }, signal);
  call.mockResolvedValueOnce(reply({ ...receipt, outcome: 'kanban_queued' }));
  await kanban.print(owner, { cards: [key], action: 'queue', expected_prints: ['0'] }, signal);
  expect(call.mock.calls.slice(1).map(([, params]) => params?.path)).toEqual([
    '/lean/kanban-settings',
    '/lean/kanban-bulk',
    '/lean/kanban-review',
    '/lean/confirm-labels',
  ]);
  for (const [, params] of call.mock.calls.slice(1)) {
    expect(params?.commandId).toMatch(/^[\da-f-]{36}$/);
    expect(JSON.parse(String(params?.body)).expected_context).toEqual(context);
  }
  call.mockResolvedValueOnce(reply({ error: 'kanban_policy' }, 409));
  await expect(kanban.settings(owner, { expected_revision: '3', policy }, signal)).rejects.toThrow(
    /settings/,
  );
  call.mockResolvedValueOnce(reply({ error: 'forbidden' }, 403));
  await expect(kanban.desk(owner, { view: 'pending' }, signal)).rejects.toThrow(/access/);
  expect(owner.lost).toHaveBeenCalledOnce();
});

it('recovers a lost batch with the same command and only accepts the exact ordered results', async () => {
  const cards = [
    { key: 'ONE', version: '7' },
    { key: 'TWO', version: '9' },
  ];
  const body = {
    cards,
    patch: { area: 'Bay' },
    note: 'Move to Bay',
    expected_policy: '12',
    expected_review: true,
  };
  const aggregate = { reference: '2', revision: '0', outcome: 'kanban_submitted' };
  const results = cards.map(({ key, version }, i) => ({
    key,
    previous: version,
    submission: String(100 + i),
  }));
  const complete = { ...aggregate, card_results: results };
  const recover = vi.fn();
  call
    .mockRejectedValueOnce(new Error('Connection lost'))
    .mockResolvedValueOnce(reply(aggregate))
    .mockResolvedValueOnce(reply({ ...aggregate, card_results: [results[1], results[0]] }))
    .mockResolvedValueOnce(reply(complete));
  await expect(kanban.bulk(owner, body, signal, recover)).rejects.toThrow();
  await expect(kanban.bulk(owner, body, signal)).rejects.toThrow(/original/);
  for (let n = 0; n < 2; n++) {
    await expect(owner.commands.retry(owner, signal)).rejects.toThrow(/receipt/);
    expect(owner.commands.snapshot()?.status).toBe('unconfirmed');
    expect(recover).not.toHaveBeenCalled();
  }
  await expect(owner.commands.retry(owner, signal)).resolves.toMatchObject(complete);
  expect(recover).toHaveBeenCalledOnce();
  expect(recover).toHaveBeenCalledWith(expect.objectContaining(complete));
  expect(call).toHaveBeenCalledTimes(4);
  const first = call.mock.calls[0][1];
  for (const [, sent] of call.mock.calls) expect(sent).toEqual(first);
});

it('pins bin placement to its request, outcome and next event through an interrupted connection', async () => {
  const body = {
    card_id: '007',
    version: '3',
    expected_event: '6',
    action: 'refill' as const,
    placed_quantity: '12',
    stock_unit: 'EA',
  };
  const accepted = { reference: '007/3/4', revision: '7', outcome: 'partly_refilled' };
  const write = kanban.placement('4', false);
  call
    .mockRejectedValueOnce(new Error('Connection lost'))
    .mockResolvedValueOnce(reply({ ...accepted, outcome: 'refilled' }))
    .mockResolvedValueOnce(reply({ ...accepted, reference: '007/3/1' }))
    .mockResolvedValueOnce(reply({ ...accepted, revision: '8' }))
    .mockResolvedValueOnce(reply(accepted));
  await expect(write(owner, body, signal)).rejects.toThrow();
  await expect(write(owner, body, signal)).rejects.toThrow(/original/);
  for (let i = 0; i < 3; i++) {
    await expect(owner.commands.retry(owner, signal)).rejects.toThrow(/receipt/);
    expect(owner.commands.snapshot()?.status).toBe('unconfirmed');
  }
  await expect(owner.commands.retry(owner, signal)).resolves.toMatchObject(accepted);
  expect(call.mock.calls).toHaveLength(5);
  const first = call.mock.calls[0][1];
  expect(first).toMatchObject({
    path: '/lean/refill',
    commandId: expect.stringMatching(/^[\da-f-]{36}$/),
  });
  expect(JSON.parse(String(first?.body))).toEqual({ ...body, expected_context: context });
  for (const [, sent] of call.mock.calls) expect(sent).toEqual(first);
});

it('keeps the all-placed shortcut unquantified and reports a stale attempt without replaying it', async () => {
  const body = { card_id: '007', version: '3', expected_event: '7', action: 'refill' as const };
  const write = kanban.placement('4', true);
  call.mockResolvedValueOnce(reply({ error: 'stale_lean' }, 409));
  await expect(write(owner, body, signal)).rejects.toThrow(/changed/);
  expect(owner.commands.snapshot()).toBeNull();
  expect(JSON.parse(String(call.mock.calls[0][1]?.body))).toEqual({
    ...body,
    expected_context: context,
  });
});

it('rechecks identity, selection versions and pagination while collecting Excel rows', async () => {
  const page = { items: [row], total: 2, next_offset: 1, access: { revision: '0' } };
  call
    .mockResolvedValueOnce(reply(page))
    .mockResolvedValueOnce(reply({ ...page, next_offset: null }));
  await expect(exportCards(owner, {}, [], signal, vi.fn())).rejects.toThrow(/order changed/);
  call.mockResolvedValueOnce(reply({ ...page, next_offset: null, total: 1 }));
  await expect(
    exportCards(owner, {}, [{ key: '007', version: '2' }], signal, vi.fn()),
  ).rejects.toThrow(/selected version/);
  const version = {
    ...row,
    author: 'A',
    author_name: 'Alex',
    reviewer: null,
    reviewer_name: null,
    note: 'Moved',
    review_note: null,
  };
  const print = {
    version: '3',
    action: 'printed',
    layout: 'both',
    size: 'a5',
    actor: 'A',
    actor_name: 'Alex',
    recorded_at: '2026-12-25',
  };
  call.mockResolvedValueOnce(reply({ versions: [version], prints: [print], next_offset: null }));
  const history = await exportVersions(owner, '007', signal);
  expect(history.sheets[0].rows[0]).toContain('Moved');
  expect(history.sheets[1].rows[0]).toContain('both');
  expect(JSON.stringify(history)).not.toContain('example.invalid');
  call.mockResolvedValueOnce({ saved: true });
  await expect(saveExcel(history)).resolves.toBe(true);
});
