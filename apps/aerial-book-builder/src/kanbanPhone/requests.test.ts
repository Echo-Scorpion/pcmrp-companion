import { describe, expect, it, vi } from 'vitest';
import { cardQuery, draftCard, prepareSave } from './draft';
import { openCard, sendCard, verifyCurrent, type PhoneView } from './requests';
import { headings } from '../service/kanbanCards';

const context = {
  actor_sid: 'S-1-5-21-1-2-3-1001',
  instance_id: 'c9438fcb-c513-49a4-ac11-241de7269ebb',
};
const envelope = { contract: 'companion-v1' as const, context };
const initial: PhoneView = {
  ...envelope,
  card_id: 'BIN-5',
  card: null,
  version: '0',
  policy_revision: '4',
  approval_required: true,
  purchasing: false,
  procedures: false,
  headings,
  restricted_tags: ['Private'],
};
const card = {
  ...draftCard(initial),
  part_number: 'CLIP',
  area: 'Cell',
  bin: 'R',
  trigger: '20',
  refill: '40',
  source: 'Cell 1',
  lead_days: 2,
};
const existing: PhoneView = { ...initial, approval_required: false, card, version: '9' };
const note = 'Change the bin';
const query = cardQuery('BIN-5', 'new');
const signal = new AbortController().signal;
const mock = (...rows: (object | number)[]) =>
  vi.fn(async (_url: RequestInfo | URL, _req?: RequestInit) => {
    const row = rows.shift();
    if (!row) throw Error('No network fixture');
    return typeof row === 'number'
      ? Response.json({ error: 'unavailable' }, { status: row })
      : Response.json({ ...envelope, ...row });
  });

describe('One exact Windows-authenticated handheld Kanban card', () => {
  it('accepts a typed ID or a current label only, never a link or SOP pairing ticket', () => {
    expect(cardQuery(' kb/bin-5/9/supplier ', 'edit')).toEqual({
      card_id: 'BIN-5',
      intent: 'edit',
      label_version: '9',
    });
    for (const value of [
      'https://fixture.invalid/',
      'KB/BIN-5/00',
      'SOP/A',
      'KB/ID/2/EXTRA',
      '#pair=' + 'A'.repeat(32),
    ])
      expect(() => cardQuery(value, 'edit')).toThrow();
    expect(() => cardQuery('KB/BIN-5/9', 'new')).toThrow();
  });
  it('sends only an empty session request and bounded selection to the existing staff relay', async () => {
    const send = mock({}, initial);
    expect(await openCard(query, signal, send)).toEqual(initial);
    expect(send.mock.calls.map((call) => call[0])).toEqual([
      '/capture/api/session',
      '/capture/api/card',
    ]);
    expect(send.mock.calls[0][1]?.body).toBe('{}');
    expect(JSON.parse(String(send.mock.calls[1][1]?.body))).toEqual({
      ...query,
      expected_context: context,
    });
    for (const [, opts] of send.mock.calls) {
      expect(opts).toMatchObject({
        credentials: 'same-origin',
        mode: 'same-origin',
        redirect: 'error',
        cache: 'no-store',
        method: 'POST',
      });
      expect(new Headers(opts?.headers).has('X-PCMRP-Command-Id')).toBe(false);
    }
  });
  it('refuses a changed identity, mismatched grants, stale label or redacted supplier data', async () => {
    const changed = { ...context, actor_sid: 'S-1-5-21-1-2-3-1002' };
    for (const row of [
      { ...existing, context: changed },
      { ...existing, purchasing: undefined },
      { ...existing, version: '10' },
      { ...existing, card: { ...card, supplier: { email: 'demo@example.invalid' } } },
    ])
      await expect(
        openCard(cardQuery('KB/BIN-5/9', 'edit'), signal, mock({}, row)),
      ).rejects.toThrow();
    await expect(
      verifyCurrent(existing, signal, mock({}, { ...existing, policy_revision: '5' })),
    ).rejects.toThrow();
    const send = mock({ context: changed });
    await expect(verifyCurrent(existing, signal, send)).rejects.toThrow();
    expect(send).toHaveBeenCalledOnce();
  });
  it('checks identity, buyer and procedure rights, stock and the entire note before saving', () => {
    for (const fields of [
      { card_id: 'OTHER' },
      { retired: true },
      { refill: '0' },
      { lead_days: 35000 },
      { procedure_id: 'SOP' },
      { supplier: { email: 'demo@example.invalid' }, source_kind: 'buy' as const },
    ])
      expect(() => prepareSave(initial, { ...card, ...fields }, note)).toThrow();
    expect(() => prepareSave(existing, card, note)).toThrow();
    expect(() => prepareSave(initial, card, ' ')).toThrow();
    const buyer = { ...initial, purchasing: true };
    const planned = prepareSave(
      buyer,
      {
        ...card,
        source_kind: 'buy',
        supplier: {
          price: '12.50',
          email: 'team@example.invalid',
          bcc: [' internal@example.invalid '],
        },
        design: { template: 'write_on', qr_target: 'supplier' },
      },
      note,
    );
    expect(JSON.parse(planned.body)).toMatchObject({
      expected_context: context,
      expected_policy: '4',
      expected_review: true,
      rows: [
        {
          expected_version: '0',
          card: {
            design: { template: 'write_on', headings },
            supplier: { currency: 'USD', bcc: ['internal@example.invalid'] },
          },
        },
      ],
    });
  });
  it('keeps an uncertain command frozen, rechecks the same context, and accepts only the reviewed outcome', async () => {
    const plan = prepareSave(initial, card, note);
    const receipt = { reference: 'BIN-5', revision: '118', outcome: 'kanban_submitted' };
    const send = mock(503, { ...receipt, outcome: 'saved' }, receipt);
    await expect(sendCard(plan, signal, send)).rejects.toThrow();
    await expect(sendCard(plan, signal, send)).rejects.toThrow();
    expect(await sendCard(plan, signal, send)).toMatchObject(receipt);
    for (const [path, opts] of send.mock.calls) {
      expect(path).toBe('/capture/api/save-card');
      expect(opts?.body).toBe(plan.body);
      expect(new Headers(opts?.headers).get('X-PCMRP-Command-Id')).toBe(plan.id);
    }
    const proposal = prepareSave(existing, { ...card, bin: 'L' }, note);
    for (const bad of [
      receipt,
      { ...receipt, reference: 'OTHER', revision: '10', outcome: 'saved' },
      { ...receipt, revision: '11', outcome: 'saved' },
    ])
      await expect(sendCard(proposal, signal, mock(bad))).rejects.toThrow();
    expect(
      (
        await sendCard(
          proposal,
          signal,
          mock({ reference: 'BIN-5', revision: '10', outcome: 'saved' }),
        )
      ).revision,
    ).toBe('10');
  });
});
