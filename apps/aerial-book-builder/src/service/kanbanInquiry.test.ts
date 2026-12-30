import { beforeEach, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { priorHandoff, recordedReorder, reviewCompany } from './kanbanMail/company';
import { ReorderReview } from './kanbanMail/ReorderDraft';
import { quoteNoticeText } from './kanbanQuoteCheck';
import { sidecarCall } from '../hooks/useSidecar';
import type { UserAccessResponse } from './generated/types.gen';
import type { ReleasedCard } from './kanbanClient';
import type { LeanOwner } from './leanClient';
import { LeanCommands } from './leanCommands';
import { prepareReorder, reorderProblem } from './kanbanMail/reorder';
import { cardProblem, normalizedSupplier, parseCardScan } from './kanbanCards';
import {
  inquiryFields,
  inquiryNoteProblem,
  prepareInquiry,
  copyInquiry,
} from './kanbanInquiryDraft';

vi.mock('../hooks/useSidecar', () => ({ sidecarCall: vi.fn() }));
const call = vi.mocked(sidecarCall);
const context = {
  instance_id: '11111111-1111-4111-8111-111111111111',
  actor_sid: 'S-1-5-21-1-2-3-1001',
};
const owner: LeanOwner = {
  commands: new LeanCommands(),
  context,
  supervise: true,
  purchasing: true,
  procedures: false,
  valid: () => true,
  lost: vi.fn(),
};
const access: UserAccessResponse = {
  context,
  contract: 'companion-v1',
  role: 'Operator',
  permissions: {
    purchasing: true,
    prepare_purchases: true,
    assign_part_types: false,
    manage_part_types: false,
    manage_users: false,
    submit_suggestions: false,
  },
  systems: { revision: '1', enabled: ['kanban'], supervised: ['kanban'] },
};
const session = {
  getSnapshot: () => ({ access }),
  getSource: () => access,
  refreshAccess: vi.fn(async () => {}),
};
const signal = new AbortController().signal;
const addresses = {
  email: 'prices@demo.invalid',
  cc: ['desk@demo.invalid', 'day@demo.invalid'],
  bcc: ['private@demo.invalid'],
};
const row: ReleasedCard = {
  version: '2',
  changed_at: '2026-12-25',
  grid: [],
  needs_label: false,
  event_at: null,
  card: {
    card_id: 'BIN-1',
    part_number: 'CLIP-24',
    description: 'Private product details',
    source_kind: 'buy',
    source: 'Workshop',
    area: 'Stores',
    bin: 'A1',
    trigger: '4',
    stock_unit: 'EA',
    refill: '20',
    order_quantity: '2',
    order_unit: 'BOX',
    design: { item_code: 'C-24' },
    supplier: { ...addresses, price: '19.95', currency: 'USD', carriage: '8.75' },
  },
  refill: {
    request: '1',
    event: '2',
    state: 'requested',
    expected_date: null,
    reason: null,
    reference: null,
    placed_quantity: '12',
    placed_total: '12',
    remaining_quantity: '8',
    requested_quantity: '20',
    stock_unit: 'EA',
  },
};
function reply(data: object, status = 200) {
  return {
    status,
    headers: { 'Content-Type': 'application/json' },
    bodyBase64: btoa(
      String.fromCharCode(
        ...new TextEncoder().encode(
          JSON.stringify({
            contract: 'companion-v1',
            context,
            access: { revision: '0', policy: {} },
            ...data,
          }),
        ),
      ),
    ),
  };
}
function fresh(latest = row, orders: object[] = []) {
  call
    .mockResolvedValueOnce(reply({ items: [row] }))
    .mockResolvedValueOnce(reply({ supply: orders, next_offset: null }))
    .mockResolvedValueOnce(reply({ items: [latest] }));
}
const writeText = vi.fn(async (_text: string) => {});
beforeEach(() => {
  vi.clearAllMocks();
  call.mockReset();
});

const reorder = {
  owner,
  session,
  row,
  signal,
  placementDraft: '',
  note: 'Confirm A&B + 20%?\nThank you.',
};
const native = {
  id: '11111111-1111-4111-8111-111111111112',
  subject: 'Reorder request for CLIP-24',
  message:
    'Hello,\nPart CLIP-24\nRequested quantity · 8 EA\nReorder reference BIN-1/2/1\n' + reorder.note,
};

it('prepares and displays one checked, unsent draft without exposing copies, private details or BCC to the bridge', async () => {
  fresh();
  call.mockResolvedValueOnce(native);
  const preview = await prepareReorder(reorder);
  expect(preview.message).toContain('8 EA');
  expect(preview.message).toContain('A&B + 20%?');
  expect(preview.message).not.toMatch(/@|19\.95|Private product|2 BOX/);
  expect(preview.bcc).toBe(addresses.bcc[0]);
  expect(preview.cc).toBe(addresses.cc.join(', '));
  const [method, request] = call.mock.calls.at(-1)!;
  expect(method).toBe('service.kanban.reorder-draft');
  expect(request).toMatchObject({
    expected_context: context,
    command: {
      action: 'review',
      card_id: 'BIN-1',
      note: reorder.note,
      digest: '50d0a31126c6515ef5426178f26f8083de68f9346e5669c19fbd7ca6cbacc8fb',
    },
  });
  expect(JSON.stringify(request)).not.toMatch(/@|19\.95|Private product|2 BOX|mailto|<html/i);
  fresh();
  call.mockResolvedValueOnce({ displayed: true });
  await preview.display(reorder, true);
  expect(call.mock.calls.at(-1)).toEqual([
    method,
    {
      expected_context: context,
      command: { action: 'display', id: native.id, note: reorder.note },
    },
  ]);
  await expect(preview.display(reorder, true)).rejects.toThrow();
  expect(call).toHaveBeenCalledTimes(8);
});

it('does not offer another reorder, a closed card, an unsaved placement, a header or an unprivileged handoff', async () => {
  for (const invalid of [
    { ...reorder, note: 'Good\nBcc: someone' },
    { ...reorder, note: 'Note\r\nsubject: broken' },
    { ...reorder, note: 'buyer@demo.invalid' },
    { ...reorder, placementDraft: '1' },
    { ...reorder, row: { ...row, refill: null } },
    { ...reorder, row: { ...row, refill: { ...row.refill!, state: 'reordered' as const } } },
    { ...reorder, owner: { ...owner, supervise: false } },
    { ...reorder, owner: { ...owner, purchasing: false } },
    {
      ...reorder,
      session: {
        ...session,
        getSnapshot: () => ({
          access: {
            ...access,
            permissions: { ...access.permissions, prepare_purchases: undefined },
          },
        }),
      },
    },
  ]) {
    expect(reorderProblem(invalid)).toBeTruthy();
    await expect(prepareReorder(invalid)).rejects.toThrow();
  }
  expect(call).not.toHaveBeenCalled();
});

it('requires a new review after changed supply or addresses, an interrupted display, or loss of access', async () => {
  for (const problem of [
    'changed',
    'supply',
    'lost',
    'note',
    'abort',
    'unchecked',
    'interrupted',
    'malformed',
  ]) {
    fresh();
    call.mockResolvedValueOnce(native);
    const preview = await prepareReorder(reorder);
    const checked = { ...reorder };
    if (problem === 'changed')
      fresh({
        ...row,
        card: { ...row.card, supplier: { ...addresses, bcc: ['other@demo.invalid'] } },
      });
    if (problem === 'supply')
      fresh(row, [
        {
          order_id: '4',
          line_id: '00000000-0000-4000-8000-000000000001',
          revision: '2',
          po_number: '00034',
          line_number: 2,
          open_quantity: '8',
          stock_unit: 'EA',
          supplier: 'Supplier',
          expected_date: null,
          split: false,
        },
      ]);
    if (problem === 'lost') checked.owner = { ...owner, valid: () => false };
    if (problem === 'note') checked.note = 'Changed';
    if (problem === 'abort') checked.signal = AbortSignal.abort();
    if (problem === 'interrupted' || problem === 'malformed') {
      fresh();
      if (problem === 'interrupted') call.mockRejectedValueOnce(Error('private@demo.invalid'));
      else call.mockResolvedValueOnce({ displayed: 'yes' });
    }
    await expect(preview.display(checked, problem !== 'unchecked')).rejects.toThrow(/^(?!.*@)/);
    await expect(preview.display(reorder, true)).rejects.toThrow();
    const displays = call.mock.calls.filter(
      ([method, params]) =>
        method === 'service.kanban.reorder-draft' && JSON.stringify(params).includes('display'),
    );
    expect(displays.length).toBe(['interrupted', 'malformed'].includes(problem) ? 1 : 0);
    call.mockReset();
  }
});

it('rejects a malformed or recipient-bearing native preview', async () => {
  for (const unsafe of [
    { ...native, id: 'bad' },
    { ...native, subject: 'Hello\nBcc: hidden' },
    { ...native, message: 'private@demo.invalid' },
    { ...native, bcc: 'extra@demo.invalid' },
  ]) {
    fresh();
    call.mockResolvedValueOnce(unsafe);
    await expect(prepareReorder(reorder)).rejects.toThrow();
  }
});

it('keeps BCC out of the rendered draft until private review and opens nothing merely by rendering it', async () => {
  fresh();
  call.mockResolvedValueOnce(native);
  const preview = await prepareReorder(reorder);
  const html = renderToStaticMarkup(createElement(ReorderReview, { preview, open: vi.fn() }));
  expect(html).toContain('CC');
  expect(html).toContain('Show BCC');
  expect(html).toContain('desk@demo.invalid');
  expect(html).toContain('A&amp;B + 20%?');
  expect(html).not.toMatch(/private@|mailto:|href=|50d0a311/);
  expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Open unsent draft in classic Outlook/);
  expect(call).toHaveBeenCalledTimes(4);
});

it('quotes the recorded stock remainder and separates message, subject, CC, BCC and internal information', () => {
  const result = inquiryFields(row, 'Please confirm the earliest delivery date.');
  expect(result.to).toBe(addresses.email);
  expect(result.cc).toBe('desk@demo.invalid, day@demo.invalid');
  expect(result.bcc).toBe('private@demo.invalid');
  expect(result.subject).toMatch(/inquiry.*CLIP-24/i);
  expect(result.message).toContain('8 EA');
  expect(result.message).toContain('C-24');
  expect(result.message).toContain('BIN-1/2/1');
  expect(result.message).toContain('Please confirm the earliest delivery date.');
  expect(result.message).toContain('do not ship');
  expect(result.draft).not.toMatch(/@|2 BOX|8\.75|19\.95|Private product|Stores/);
  expect(result.draft).toBe('Subject: ' + result.subject + '\n\n' + result.message);
  expect(
    inquiryFields({ ...row, card: { ...row.card, supplier: { email: addresses.email } } }, ''),
  ).toMatchObject({ cc: '', bcc: '' });
  const decimal = {
    ...row,
    refill: {
      ...row.refill!,
      placed_quantity: '12.125',
      placed_total: '12.125',
      remaining_quantity: '7.875',
    },
  };
  expect(inquiryFields(decimal, '').message).toContain('7.875 EA');
});

it('prevents header injection, duplicate private recipients, embedded addresses and unsafe notes', () => {
  for (const value of [
    'Bcc: Buyer',
    'Type\n  Subject: please',
    'x\r\nCc: name',
    'private@demo.invalid',
    'bad\u0000line',
    'a'.repeat(601),
  ])
    expect(inquiryNoteProblem(value)).toBeTruthy();
  expect(inquiryNoteProblem('Please confirm minimum pack.\nThank you.')).toBeNull();
  for (const supplier of [
    { ...addresses, email: '' },
    { ...addresses, cc: ['PRIVATE@demo.invalid'] },
    { ...addresses, email: 'buyer@demo.invalid\nBcc:lost@demo.invalid' },
    { ...addresses, bcc: ['bad'] },
  ])
    expect(() => inquiryFields({ ...row, card: { ...row.card, supplier } }, '')).toThrow();
  expect(() =>
    inquiryFields(
      { ...row, card: { ...row.card, design: { item_code: 'private@demo.invalid' } } },
      '',
    ),
  ).toThrow();
  expect(() => inquiryFields({ ...row, refill: null }, '')).toThrow();
  expect(() => inquiryFields({ ...row, card: { ...row.card, source_kind: 'make' } }, '')).toThrow();
});

it('rechecks signed card, rights and open balances on every explicit copy and never submits a command', async () => {
  fresh();
  const preview = await prepareInquiry(owner, session, row, signal);
  expect(preview.quantity).toBe('8 EA');
  const fields = inquiryFields(row, 'When can you deliver?');
  for (const field of ['to', 'cc', 'bcc', 'subject', 'message', 'draft'] as const) {
    fresh();
    await copyInquiry({
      owner,
      session,
      row,
      preview,
      field,
      note: 'When can you deliver?',
      signal,
      writeText,
    });
    expect(writeText).toHaveBeenLastCalledWith(fields[field]);
    if (field !== 'bcc') expect(fields[field]).not.toContain('private@demo.invalid');
  }
  expect(writeText).toHaveBeenCalledTimes(6);
  expect(session.refreshAccess).toHaveBeenCalledTimes(7);
  for (const [, request] of call.mock.calls) {
    expect(request?.commandId).toBe('');
    expect(['/lean/cards', '/lean/kanban-desk']).toContain(request?.path);
    expect(request?.body).not.toMatch(/@|When can|8\.75|19\.95/);
  }
});

it('clears the path to copying on changed recipients, item, order coverage, request, card or interrupted read', async () => {
  fresh();
  const preview = await prepareInquiry(owner, session, row, signal);
  const options = {
    owner,
    session,
    row,
    preview,
    field: 'draft' as const,
    note: '',
    signal,
    writeText,
  };
  for (const latest of [
    { ...row, refill: null },
    { ...row, version: '3' },
    { ...row, refill: { ...row.refill!, event: '3' } },
    { ...row, card: { ...row.card, card_id: 'OTHER' } },
    { ...row, card: { ...row.card, design: { item_code: 'NEW' } } },
    { ...row, card: { ...row.card, supplier: { ...addresses, bcc: ['new@demo.invalid'] } } },
    { ...row, card: { ...row.card, supplier: { ...addresses, email: 'new@demo.invalid' } } },
  ]) {
    fresh(latest);
    await expect(copyInquiry(options)).rejects.toThrow();
  }
  fresh(row, [
    {
      order_id: '4',
      line_id: '00000000-0000-4000-8000-000000000001',
      revision: '2',
      po_number: '00034',
      line_number: 2,
      open_quantity: '8',
      stock_unit: 'EA',
    },
  ]);
  await expect(copyInquiry(options)).rejects.toThrow(/order/i);
  await expect(copyInquiry({ ...options, signal: AbortSignal.abort() })).rejects.toThrow();
  expect(writeText).not.toHaveBeenCalled();
});

it('stops on loss of preparation, supervision or purchasing privileges and does not expose clipboard errors', async () => {
  for (const unauthorized of [
    { ...owner, supervise: false },
    { ...owner, purchasing: false },
    { ...owner, valid: () => false },
  ])
    await expect(prepareInquiry(unauthorized, session, row, signal)).rejects.toThrow();
  expect(call).not.toHaveBeenCalled();
  fresh();
  const preview = await prepareInquiry(owner, session, row, signal);
  const options = {
    owner,
    session,
    row,
    preview,
    field: 'bcc' as const,
    note: '',
    signal,
    writeText,
  };
  const denied = {
    ...session,
    getSnapshot: () => ({
      access: { ...access, permissions: { ...access.permissions, prepare_purchases: false } },
    }),
  };
  await expect(copyInquiry({ ...options, session: denied })).rejects.toThrow();
  call.mockResolvedValueOnce(reply({ error: 'forbidden' }, 403));
  await expect(copyInquiry(options)).rejects.toThrow();
  expect(owner.lost).toHaveBeenCalledOnce();
  expect(writeText).not.toHaveBeenCalled();
  fresh();
  writeText.mockRejectedValueOnce(new Error('private@demo.invalid'));
  await expect(copyInquiry(options)).rejects.toThrow(/clipboard/i);
});

it('drops the previous contacts if a signed card read redacts supplier data during review', async () => {
  fresh();
  const preview = await prepareInquiry(owner, session, row, signal);
  const redacted = { ...row, card: { ...row.card, supplier: null } };
  for (const afterSupply of [false, true]) {
    if (afterSupply) fresh(redacted);
    else call.mockResolvedValueOnce(reply({ items: [redacted] }));
    await expect(
      copyInquiry({
        owner,
        session,
        row,
        preview,
        field: 'bcc',
        note: '',
        signal,
        writeText,
      }),
    ).rejects.toThrow(/supplier details changed/i);
  }
  expect(owner.lost).toHaveBeenCalledTimes(2);
  expect(writeText).not.toHaveBeenCalled();
});

it('recognizes only the current request across later placements and older versions', () => {
  const reorder = { operation_id: native.id, status: 'uncertain' as const };
  const history = [
    { recorded_at: '2026-12-25', version: '2', refill: { ...row.refill!, event: '1' }, reorder },
  ];
  expect(recordedReorder(row, history)).toEqual({ ...reorder, event: '1' });
  expect(recordedReorder({ ...row, version: '3' }, history)).toBeUndefined();
  expect(
    recordedReorder({ ...row, refill: { ...row.refill!, request: '3', event: '3' } }, history),
  ).toBeUndefined();
  expect(recordedReorder(row, [{ ...history[0], reorder: null }])).toBeUndefined();
});

it('blocks a duplicate Outlook handoff on accepted and unresolved status with no write', async () => {
  for (const status of ['accepted', 'uncertain', 'refused', 'blocked', 'disabled', 'ready']) {
    call.mockResolvedValueOnce(
      reply(
        status === 'ready' || status === 'disabled'
          ? { status }
          : { status, operation_id: native.id, event: '1' },
      ),
    );
    const existing = await priorHandoff(reorder);
    expect(!!existing).toBe(status === 'accepted' || status === 'uncertain');
  }
  expect(call).toHaveBeenCalledTimes(6);
});

const company = {
  status: 'ready',
  event: '2',
  expires: Math.floor(Date.now() / 1000) + 300,
  preview_sha256: 'a'.repeat(64),
  preview: {
    to: addresses.email,
    cc: addresses.cc,
    bcc: addresses.bcc,
    subject: native.subject,
    message: [
      'Hello,',
      '',
      'Please prepare this reorder and confirm the pack size, price and delivery date.',
      'Part CLIP-24',
      'Your item C-24',
      'Requested quantity · 8 EA (stock units)',
      'Reorder reference BIN-1/2/1',
      '',
      'Please wait for an approved purchase order before shipping.',
      '',
      'Thank you',
    ].join('\n'),
    incoming: [],
  },
};

it('compares only available supply during company review and never changes the stock request', async () => {
  const line = {
    order_id: '1',
    revision: '2',
    line_id: native.id,
    line_number: 1,
    po_number: '000007',
    stock_unit: 'EA',
    supplier: 'Fixture',
    expected_date: null,
    split: false,
  };
  const offer = (incoming: object[]) =>
    call.mockResolvedValueOnce(reply({ ...company, preview: { ...company.preview, incoming } }));
  for (const linked_card of [null, 'BIN-2']) {
    for (const ticks of [1, 7_999_999, 8_000_000, 8_000_001, 40_000_000]) {
      const open_quantity = (ticks / 1_000_000).toFixed(6);
      offer([{ ...line, open_quantity, linked_card }]);
      const result = await reviewCompany(reorder);
      if (result.status !== 'ready') throw new Error('Missing review');
      expect(result.preview.quantity).toBe('8 EA');
      expect(result.preview.message).toBe(company.preview.message);
      expect(result.preview.warnings).toHaveLength(1);
      const warning = quoteNoticeText(result.preview.warnings[0]);
      expect(warning).toContain('000007');
      if (linked_card) {
        expect(warning).toContain('Already linked to BIN-2');
        expect(warning).not.toMatch(/may cover|short on this line/);
      } else if (ticks >= 8_000_000) {
        expect(warning).toContain('may cover');
      } else {
        expect(warning).toContain(String((8_000_000 - ticks) / 1_000_000) + ' EA short');
      }
    }
  }
  const valid = { ...line, open_quantity: '8' };
  for (const incoming of [
    [valid, valid],
    [{ ...valid, revision: '0' }],
    [{ ...valid, order_id: '01' }],
    [{ ...valid, open_quantity: 8 }],
    [{ ...valid, linked_card: '?' }],
  ]) {
    offer(incoming);
    await expect(reviewCompany(reorder)).rejects.toThrow();
  }
  // Every review makes exactly one read. No handoff or second request follows.
  expect(call).toHaveBeenCalledTimes(15);
});

const alternate = {
  email: 'second@demo.invalid',
  to_more: ['extra@demo.invalid'],
  cc: ['shop@demo.invalid'],
  bcc: ['private2@demo.invalid'],
  subject: 'Check available packs',
  message: 'Confirm freight.',
};
const presets = {
  ...addresses,
  to_more: ['north@demo.invalid'],
  subject: 'Primary request',
  message: 'Check lead time.',
  second_email: alternate,
};
const selected = {
  ...row,
  card: { ...row.card, supplier: presets },
  mailChoice: 'second' as const,
};

it('chooses one approved contact group per scan, retaining all recipients and guarding exported text', () => {
  expect(parseCardScan('KB/BIN-1/2/SUPPLIER2')).toEqual({
    cardId: 'BIN-1',
    cardVersion: '2',
    target: 'supplier2',
  });
  expect(normalizedSupplier(presets)).toMatchObject(presets);
  const primary = inquiryFields({ ...selected, mailChoice: 'primary' }, '');
  const second = inquiryFields(selected, 'Additional note');
  expect(primary.to).toBe(addresses.email + ', north@demo.invalid');
  expect(primary.subject).toBe('Primary request');
  expect(primary.message).toContain('Check lead time.');
  expect(second.to).toBe('second@demo.invalid, extra@demo.invalid');
  expect(second.subject).toBe(alternate.subject);
  expect(second.bcc).toBe(alternate.bcc[0]);
  expect(second.message).toContain(alternate.message);
  expect(second.message).toContain('Additional note');
  expect(second.message).toContain('8 EA');
  expect(second.draft).not.toMatch(/@|Check lead time/);
  for (const patch of [
    { email: 'extra@demo.invalid' },
    { message: 'copy@demo.invalid' },
    { subject: 'Header\nbcc: private' },
    { to_more: Array(8).fill('more@demo.invalid') },
  ]) {
    expect(
      cardProblem({
        ...row.card,
        supplier: { ...presets, second_email: { ...alternate, ...patch } },
      }),
    ).toBeTruthy();
  }
});

it('binds an unsent native draft to the same saved second template as the native test', async () => {
  const message = company.preview.message.replace(
    'BIN-1/2/1',
    'BIN-1/2/1\n\n' + alternate.message + '\n\n' + reorder.note,
  );
  call
    .mockResolvedValueOnce(reply({ items: [selected] }))
    .mockResolvedValueOnce(reply({ supply: [], next_offset: null }))
    .mockResolvedValueOnce(reply({ items: [selected] }))
    .mockResolvedValueOnce({ ...native, message, subject: alternate.subject });
  const draft = await prepareReorder({ ...reorder, row: selected });
  expect(draft.to).toBe('second@demo.invalid, extra@demo.invalid');
  const [method, request] = call.mock.calls.at(-1)!;
  expect(method).toBe('service.kanban.reorder-draft');
  expect(request).toMatchObject({
    command: { digest: '19146f86f29ec20f7cd5258dcd4629e447d7436ca53df71d0c939c47972f18a6' },
  });
  expect(JSON.stringify(request)).not.toContain('@');
  await expect(
    draft.display({ ...reorder, row: { ...selected, mailChoice: 'primary' } }, true),
  ).rejects.toThrow();
});

it('checks every primary before offering a company handoff and binds it to the chosen preset', async () => {
  const preview = {
    ...company.preview,
    to: alternate.email,
    to_more: alternate.to_more,
    cc: alternate.cc,
    bcc: alternate.bcc,
    subject: alternate.subject,
    message: company.preview.message.replace('BIN-1/2/1', 'BIN-1/2/1\n\n' + alternate.message),
  };
  call.mockResolvedValueOnce(reply({ ...company, preview: { ...preview, to_more: [] } }));
  await expect(reviewCompany({ ...reorder, row: selected })).rejects.toThrow();
  call.mockResolvedValueOnce(reply({ ...company, preview }));
  const result = await reviewCompany({ ...reorder, row: selected });
  if (result.status !== 'ready') throw Error('Missing preview');
  expect(result.preview.to).toBe('second@demo.invalid, extra@demo.invalid');
  expect(result.preview.subject).toBe(alternate.subject);
  await expect(
    result.submit({ ...reorder, row: { ...selected, mailChoice: 'primary' } }, native.id, true),
  ).rejects.toThrow();
});

it('uses one signed consent and recovers a missing response by reading status only', async () => {
  const operation = native.id;
  call.mockResolvedValueOnce(reply(company));
  const result = await reviewCompany(reorder);
  if (result.status !== 'ready') throw Error('Missing review');
  call.mockRejectedValueOnce(Error('Unavailable'));
  call.mockResolvedValueOnce(reply({ status: 'accepted', operation_id: operation, event: '2' }));
  const recorded = await result.submit(reorder, operation, true);
  expect(recorded.status).toBe('accepted');
  expect(recorded.operation_id).toBe(operation);
  expect(call).toHaveBeenCalledTimes(3);
  expect(JSON.stringify(call.mock.calls[1])).not.toMatch(
    /@|demo.invalid|Private product|BOX|19\.95/,
  );
  await expect(result.submit(reorder, operation, true)).rejects.toThrow();
  expect(call).toHaveBeenCalledTimes(3);
});

it('requires a current review, later consent and exact status without automatic retries', async () => {
  for (const situation of ['consent', 'placement', 'changed', 'mismatch', 'no reply']) {
    call.mockReset().mockResolvedValueOnce(reply(company));
    const result = await reviewCompany(reorder);
    if (result.status !== 'ready') throw Error('Missing review');
    const attempt = { ...reorder };
    if (situation === 'placement') attempt.placementDraft = '1';
    if (situation === 'changed')
      attempt.row = { ...row, card: { ...row.card, supplier: { ...addresses, bcc: [] } } };
    if (situation === 'mismatch' || situation === 'no reply') {
      call.mockRejectedValueOnce(Error('No confirmation'));
      if (situation === 'mismatch')
        call.mockResolvedValueOnce(
          reply({ status: 'accepted', event: '2', operation_id: context.instance_id }),
        );
      else call.mockRejectedValueOnce(Error('No status'));
      const answer = await result.submit(attempt, native.id, true);
      expect(answer).toMatchObject({ status: 'uncertain', operation_id: native.id });
      expect(call).toHaveBeenCalledTimes(3);
    } else {
      await expect(result.submit(attempt, native.id, situation !== 'consent')).rejects.toThrow();
      expect(call).toHaveBeenCalledTimes(1);
    }
  }
});

it('rejects confusing company previews before exposing a submit action', async () => {
  for (const edit of [
    { bcc: [] },
    { to: 'elsewhere@demo.invalid' },
    { message: company.preview.message.replace('8 EA', '20 BOX') },
    { message: company.preview.message + '\nBcc: hidden@demo.invalid' },
    { incoming: [{ stock_unit: 'CRATE' }] },
  ]) {
    call.mockResolvedValueOnce(reply({ ...company, preview: { ...company.preview, ...edit } }));
    await expect(reviewCompany(reorder)).rejects.toThrow();
  }
  call.mockResolvedValueOnce(reply({ status: 'disabled' }));
  expect((await reviewCompany(reorder)).status).toBe('disabled');
});
