import { expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ReleasedCard as CardView } from './kanbanClient';
import {
  bulkCards,
  cardProblem,
  withCardPhotoLabel,
  parseCardScan,
  verifySelection,
  starterCard,
  supplyChange,
} from './kanbanCards';
import { KanbanSheets } from './KanbanSheets';
import { SupplyFollowup } from './KanbanDetail';
import { cardDifferences } from './kanbanFields';
import { printProblem } from './kanbanPaper';
import { kanbanWorkbook } from './kanbanExcel';

const card: CardView = {
  version: '3',
  needs_label: true,
  changed_at: '2026-12-24',
  event_at: null,
  refill: null,
  grid: ['1111111', '1000001', '1011101', '1000001', '1111111'],
  card: {
    ...starterCard(),
    card_id: 'RACK-3',
    part_number: 'P-1',
    trigger: '20',
    refill: '40',
    stock_unit: 'EA',
    source_kind: 'buy',
    source: 'North',
    order_unit: 'BOX',
    order_quantity: '2',
    area: 'Stores',
    bin: 'B-12',
    second_bin: 'B-14',
    procedure_id: 'PROC-4',
  },
};

it('reviews and prints independent codes for both procedures, keeping IDs out of the QR', () => {
  const both: CardView = {
    ...card,
    procedure_grid: card.grid,
    second_procedure_grid: card.grid,
    card: { ...card.card, second_procedure_id: 'PROC-7', design: { qr_target: 'procedure2' } },
  };
  expect(cardProblem(both.card)).toBeNull();
  for (const second_procedure_id of [null, 'PROC-4', 'not an id'])
    expect(cardProblem({ ...both.card, second_procedure_id })).toBeTruthy();
  expect(cardDifferences(card.card, both.card).fields).toContain('Second SOP');
  expect(parseCardScan('KB/RACK-3/3/SOP2')).toEqual({
    cardId: 'RACK-3',
    cardVersion: '3',
    target: 'procedure2',
  });
  expect(parseCardScan('KB/RACK-3/3/SOP3')).toBeNull();
  const options = { rows: [both], template: 'back', size: 'a6', secondary: 'procedure' } as const;
  const fixture = { ...options, rows: [both] };
  expect(printProblem(fixture)).toBe('');
  expect(printProblem({ ...fixture, rows: [{ ...both, second_procedure_grid: null }] })).toContain(
    'RACK-3',
  );
  const html = renderToStaticMarkup(createElement(KanbanSheets, fixture));
  expect(html).toContain('aria-label="KB/RACK-3/3/SOP2"');
  expect(html).toContain('aria-label="KB/RACK-3/3/SOP"');
  const sheet = kanbanWorkbook([both]).sheets[0];
  expect(bulkCards(sheet.rows[0].join('\t')).rows[0].card.second_procedure_id).toBe('PROC-7');
});

it('pairs both bin labels with one human-readable request code and a separate pull card', () => {
  const html = renderToStaticMarkup(
    createElement(KanbanSheets, { rows: [card], template: 'both', size: 'standard', pencil: true }),
  );
  expect(html.match(/aria-label="KB\/RACK-3\/3"/g)).toHaveLength(3);
  for (const field of [
    'RACK-3',
    'P-1',
    'B-12',
    'B-14',
    'Stores',
    '40 EA',
    '20 EA',
    '2 BOX',
    'North',
    'PROC-4',
    'Buy',
  ])
    expect(html).toContain(field);
  expect(cardProblem(card.card)).toBeNull();
  expect(parseCardScan('  KB/RACK-3/3\r')).toEqual({ cardId: 'RACK-3', cardVersion: '3' });
  expect(parseCardScan('rack-3')).toEqual({ cardId: 'RACK-3' });
  expect(parseCardScan('KB/RACK-3/0')).toBeNull();
  expect(parseCardScan('SOP/PROC-4')).toBeNull();
});

it('prevents a stale or incomplete reprint even when the part is unchanged', () => {
  const versions = [{ key: 'RACK-3', version: '3' }];
  expect(verifySelection(versions, [card])).toEqual([card]);
  expect(() => verifySelection(versions, [{ ...card, version: '4' }])).toThrow(/changed/);
  expect(() => verifySelection(versions, [])).toThrow(/changed/);
  expect(() =>
    verifySelection(versions, [{ ...card, card: { ...card.card, retired: true } }]),
  ).toThrow(/changed/);
});

it('lets purchasing supervisors update an outstanding reorder without offering another reorder', () => {
  const refill = {
    event: '2',
    request: '1',
    state: 'reordered' as const,
    reference: 'PO 74',
    expected_date: '2027-01-10',
    reason: null,
  };
  const controls = (
    supervise: boolean,
    purchasing: boolean,
    state: NonNullable<CardView['refill']>['state'],
  ) =>
    renderToStaticMarkup(
      createElement(SupplyFollowup, {
        owner: { supervise, purchasing },
        refill: { ...refill, state },
        blocked: false,
        save: () => {},
      }),
    );
  const buyer = controls(true, true, 'reordered');
  expect(buyer).toContain('Update supply details');
  expect(buyer).not.toContain('Mark reordered');
  expect(buyer).toContain('PO 74');
  expect(buyer).toContain('2027-01-10');
  expect(buyer).toContain('disabled');
  expect(controls(true, false, 'reordered')).toBe('');
  expect(controls(false, true, 'reordered')).toBe('');
  expect(controls(true, true, 'cancelled')).toBe('');
  expect(controls(true, true, 'refilled')).toBe('');
  expect(controls(true, false, 'requested')).toContain('Mark reordered');
  expect(controls(true, false, 'requested')).not.toContain('PO 74');
  expect(supplyChange(refill, ' PO 74 ', '2027-01-10')).toBeNull();
  expect(supplyChange(refill, '', '')).toBeNull();
  expect(supplyChange(refill, '', '2027-01-13')).toEqual({
    reference: null,
    expected_date: '2027-01-13',
  });
  expect(supplyChange(refill, ' PO 74 line 4 ', '')).toEqual({
    reference: 'PO 74 line 4',
    expected_date: null,
  });
});

it('previews every tab-separated row and refuses duplicates, incomplete data and invalid quantities', () => {
  const line = 'rack-3\tp-1\tClip\tEA\t20\t40\tStores\tB-12\tB-14\tBuy\tNorth\t2\tBOX\t6\tPROC-4';
  const { rows, issues } = bulkCards(line);
  expect(issues).toEqual([]);
  expect(rows[0].card).toMatchObject({
    card_id: 'RACK-3',
    part_number: 'P-1',
    second_bin: 'B-14',
    order_quantity: '2',
    lead_days: 6,
  });
  expect(bulkCards([line, line, 'BROKEN'].join('\n')).issues).toHaveLength(2);
  for (const bad of ['NaN', '-1', '0.000', '3e4', '4.0001'])
    expect(bulkCards(line.replace('40', bad)).issues.length).toBeGreaterThan(0);
});

it('uses the part as an accessible photo label when the author skips Image description', () => {
  const optional = {
    ...card.card,
    photo: { alt: '   ', data: 'AQID', mime: 'image/png' as const },
  };
  expect(cardProblem(optional)).toBeNull();
  expect(withCardPhotoLabel(optional).photo?.alt).toBe('Part P-1');
  expect(optional.photo.alt).toBe('   ');
  const long = { ...optional, description: 'A'.repeat(96) };
  expect(withCardPhotoLabel(long).photo?.alt.length).toBeLessThanOrEqual(96);
  expect(
    cardProblem({ ...optional, photo: { ...optional.photo, alt: 'a'.repeat(97) } }),
  ).toBeTruthy();
  expect(
    withCardPhotoLabel({ ...optional, photo: { ...optional.photo, alt: 'Steel pin' } }).photo?.alt,
  ).toBe('Steel pin');
});
it('draws a physical trim guide at each occupied ticket edge except on full-bleed paper', () => {
  const preview = (size: 'compact' | 'a4', cutLines?: boolean) =>
    renderToStaticMarkup(
      createElement(KanbanSheets, { rows: [card], template: 'both', size, cutLines }),
    );
  expect(preview('compact').match(/class="kb-cut-lines"/g)).toHaveLength(3);
  expect(preview('compact', false)).not.toContain('kb-cut-lines');
  expect(preview('a4')).not.toContain('kb-cut-lines');
});
