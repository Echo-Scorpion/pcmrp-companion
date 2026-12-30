import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { HandheldContext } from '../handheld/language';
import { changeCardMethod, headings } from '../service/kanbanCards';
import type { Card } from '../service/kanbanClient';
import { Fields } from './Fields';
import { Review } from './Review';
import { draftCard, normalizedCard, prepareSave } from './draft';
import { sendCard, verifyCurrent, type PhoneView } from './requests';

const base: PhoneView = {
  context: {
    actor_sid: 'S-1-5-21-1-2-3-1001',
    instance_id: 'c9438fcb-c513-49a4-ac11-241de7269ebb',
  },
  contract: 'companion-v1',
  card_id: 'BIN-5',
  version: '0',
  card: null,
  policy_revision: '4',
  approval_required: true,
  purchasing: false,
  procedures: false,
  headings,
  restricted_tags: ['Restricted fixture'],
};
const purchase: Card = {
  ...draftCard(base),
  part_number: 'SPACER',
  source_kind: 'buy',
  source: 'Move',
  area: 'Stores',
  bin: 'A',
  trigger: '18',
  refill: '24',
  order_quantity: '2',
  order_unit: 'Box',
};

describe('Staff phone editor and review', () => {
  it('reviews a change of purpose without altering the original description or units', () => {
    const card = { ...purchase, description: 'Retaining clip', used_for: 'Fixture A' };
    const view = { ...base, card, version: '2' };
    const next = { ...card, used_for: '  Fixture B  ' };
    const plan = prepareSave(view, next, 'Use the new fixture');
    const approved = JSON.parse(plan.body).rows[0].card;
    expect(approved).toMatchObject({
      used_for: 'Fixture B',
      description: 'Retaining clip',
      stock_unit: 'EA',
    });
    const labels = renderToStaticMarkup(
      createElement(
        HandheldContext.Provider,
        { value: { language: 'es', choose: vi.fn() } },
        createElement(Review, { view, card: approved, note: 'Use the new fixture' }),
      ),
    );
    for (const part of ['Propósito', 'Fixture A', 'Fixture B']) expect(labels).toContain(part);
  });

  it('limits both fields and QR actions to the current grants', () => {
    const controls = (view: PhoneView) =>
      renderToStaticMarkup(
        createElement(Fields, { view, card: purchase, update: vi.fn(), picture: vi.fn() }),
      );
    const plain = controls(base);
    expect(plain).toContain('Restricted fixture');
    expect(plain).toContain('capture="environment"');
    expect(plain).toContain('Purchase quantity');
    for (const value of ['Supplier details', 'BCC', 'value="supplier"', 'value="procedure"']) {
      expect(plain).not.toContain(value);
      expect(controls({ ...base, purchasing: true, procedures: true })).toContain(value);
    }
    expect(plain).not.toContain('Search Wikimedia');
  });

  it('shows exactly which buyer fields are removed while preserving literal names in Spanish', () => {
    const card: Card = {
      ...purchase,
      design: { qr_target: 'supplier' },
      supplier: {
        email: 'quotes@example.invalid',
        bcc: ['private@example.invalid'],
        links: ['https://example.invalid/washers'],
        currency: 'USD',
        price: '3.75',
      },
    };
    const view = { ...base, purchasing: true, version: '9', card };
    const next = { ...card, source_kind: 'move' as const };
    const reason = 'Move these boxes';
    const exact = normalizedCard(view, next);
    const shown = renderToStaticMarkup(
      createElement(
        HandheldContext.Provider,
        { value: { language: 'es', choose: vi.fn() } },
        createElement(Review, { view, card: exact, note: reason }),
      ),
    );
    expect(shown).toContain('Otro supervisor debe aprobar');
    expect(shown).toContain('Comprar');
    expect(shown).toContain('Trasladar');
    expect(shown).toContain('>Move</td>');
    expect(shown).toContain(reason);
    for (const value of [
      'private@example.invalid',
      '3.75',
      'Box',
      'https://example.invalid/washers',
    ])
      expect(shown).toContain(value + '</td><td data-change="true">—</td>');
    const plan = prepareSave(view, next, reason);
    expect(JSON.parse(plan.body).rows[0].card).toEqual(exact);
    expect(exact).toMatchObject({
      supplier: null,
      order_quantity: null,
      order_unit: null,
      design: { qr_target: 'refill' },
    });
    expect(plan.body).not.toContain('example.invalid');
  });
});

it('changing a replenishment method never restores the previous supplier on a round trip', () => {
  for (const qr_target of ['supplier', 'supplier2', 'refill', 'procedure'] as const)
    for (const method of ['move', 'make'] as const) {
      const original: Card = {
        ...purchase,
        supplier: { email: 'old@example.invalid' },
        design: { qr_target, item_code: 'OLD', barcode: '009', tags: ['Rack'] },
      };
      const next = { ...original, ...changeCardMethod(original, method) };
      const again = { ...next, ...changeCardMethod(next, 'buy') };
      for (const draft of [next, again]) {
        expect(draft).toMatchObject({
          source: '',
          order_unit: null,
          order_quantity: null,
          supplier: null,
          trigger: original.trigger,
          refill: original.refill,
          design: {
            barcode: '009',
            tags: ['Rack'],
            item_code: null,
            qr_target: qr_target === 'procedure' ? 'procedure' : 'refill',
          },
        });
      }
      expect(original.supplier?.email).toBe('old@example.invalid');
      expect(original.design?.item_code).toBe('OLD');
    }
});

it('drops prior supplier identifiers and private terms on every phone exit from Buy', () => {
  for (const qr_target of ['supplier', 'supplier2', 'refill'] as const)
    for (const source_kind of ['make', 'move'] as const)
      for (const approval_required of [false, true]) {
        const card: Card = {
          ...purchase,
          design: { qr_target, item_code: 'VENDOR-991', barcode: '0041', tags: ['A'] },
          supplier: {
            email: 'quote@example.invalid',
            bcc: ['hidden@example.invalid'],
            links: ['https://example.invalid/a', 'https://example.invalid/b'],
            price: '3.75',
            currency: 'USD',
          },
        };
        const view = { ...base, card, approval_required, purchasing: true, version: '8' };
        const after = { ...card, source_kind, source: 'Bay 7' };
        const plan = prepareSave(view, after, 'Change method');
        const next = JSON.parse(plan.body).rows[0].card;
        expect(next).toMatchObject({
          stock_unit: card.stock_unit,
          trigger: card.trigger,
          refill: card.refill,
          source_kind,
          source: 'Bay 7',
          order_unit: null,
          order_quantity: null,
          supplier: null,
          design: { qr_target: 'refill', barcode: '0041', tags: ['A'] },
        });
        expect(plan.body).not.toMatch(/example\.invalid|VENDOR-991|3\.75|Box/);
        expect(card.design?.item_code).toBe('VENDOR-991');
        expect(normalizedCard(view, next)).toEqual(next);
      }
});

it('revalidates every combination of phone grants and review policy before leaving edit mode', async () => {
  const signal = new AbortController().signal;
  for (const existing of [false, true]) {
    const view: PhoneView = existing ? { ...base, version: '7', card: purchase } : base;
    for (let mask = 0; mask < 64; mask++) {
      const changed: PhoneView = {
        ...view,
        purchasing: !!(mask & 1),
        procedures: !!(mask & 2),
        approval_required: !(mask & 4),
        policy_revision: mask & 8 ? '5' : '4',
        restricted_tags: mask & 16 ? [] : view.restricted_tags,
        version: mask & 32 ? '8' : view.version,
      };
      const calls: string[] = [];
      const check = verifyCurrent(view, signal, async (url) => {
        calls.push(String(url));
        return Response.json(
          String(url).endsWith('/session')
            ? {
                context: view.context,
                contract: view.contract,
              }
            : changed,
        );
      });
      if (mask) await expect(check).rejects.toMatchObject({ code: 'changed' });
      else await expect(check).resolves.toBeUndefined();
      expect(calls).toEqual(['/capture/api/session', '/capture/api/card']);
    }
    for (const context of [
      { ...view.context, actor_sid: 'S-1-5-21-1-2-3-1002' },
      { ...view.context, instance_id: '5850c23a-12b3-4c87-8419-4da78441207c' },
    ]) {
      const seen: string[] = [];
      await expect(
        verifyCurrent(view, signal, async (url) => {
          seen.push(String(url));
          return Response.json({ context, contract: view.contract });
        }),
      ).rejects.toMatchObject({ code: 'switch' });
      expect(seen).toEqual(['/capture/api/session']);
    }
  }
});

it('replays the reviewed phone bytes and identity after each uncertain receipt', async () => {
  const signal = new AbortController().signal;
  for (const approval_required of [false, true])
    for (const version of ['0', '17', '9007199254740993']) {
      const view = { ...base, version, approval_required, card: version === '0' ? null : purchase };
      const edit = { ...purchase, bin: 'R7' };
      const plan = prepareSave(view, edit, ' Move the bin ');
      const good = {
        context: view.context,
        contract: view.contract,
        outcome: approval_required ? 'kanban_submitted' : 'saved',
        reference: view.card_id,
        revision: approval_required ? '74' : String(BigInt(version) + 1n),
      };
      const command = JSON.parse(plan.body);
      expect(command).toMatchObject({
        expected_context: view.context,
        expected_review: approval_required,
        expected_policy: view.policy_revision,
        note: 'Move the bin',
        rows: [{ expected_version: version, card: { bin: 'R7' } }],
      });
      edit.bin = 'Changed after review';
      const attempts: Array<[string, string | null, string]> = [];
      for (const reply of [
        { ...good, reference: 'BIN-7' },
        { ...good, outcome: 'unrelated' },
        { ...good, card_results: [] },
        { ...good, revision: '0' },
        ...(approval_required ? [] : [{ ...good, revision: String(BigInt(version) + 2n) }]),
        good,
      ]) {
        const pending = sendCard(plan, signal, async (url, init) => {
          attempts.push([
            String(url),
            new Headers(init?.headers).get('X-PCMRP-Command-Id'),
            String(init?.body),
          ]);
          return Response.json(reply);
        });
        if (reply === good) await expect(pending).resolves.toEqual(good);
        else await expect(pending).rejects.toMatchObject({ code: 'retry' });
      }
      expect(attempts.length).toBe(approval_required ? 5 : 6);
      for (const attempt of attempts)
        expect(attempt).toEqual(['/capture/api/save-card', plan.id, plan.body]);
    }
});
