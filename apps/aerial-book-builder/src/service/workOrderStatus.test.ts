import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { generatedIndividual, preparedIndividual } from './individualTestFixtures';
import { packetFixture } from './workOrderPacketTestFixtures';
import { EarlierPacket } from './BookOverlapCheck';
import { WorkOrderStatus } from './WorkOrderStatus';

const original = generatedIndividual();
original.pdf!.packets[0].qty = 8;
const status = packetFixture(original, 1, Date.parse('2026-12-24T14:00:00Z'));
const render = (value: typeof status) =>
  renderToStaticMarkup(createElement(WorkOrderStatus, { status: value }))
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ');

it('shows released routing, explicit scrap and in-process counts, outstanding and replacement decision', () => {
  const page = render(status);
  expect(page).toContain('Job JOB-87 · in progress');
  expect(page).toContain('Release REL-3 · routing ROUTE-42 · target 8');
  expect(page).toContain('Last confirmed · 20 Weld · CELL-2');
  expect(page).toContain('Good 5 Scrapped 1 In process 2 Good still needed 3');
  expect(page).toContain('Replacement · 1 · pending');
  expect(page).toContain('Retaining clip 16 10 6 1 5 Movements · 2');
});

it('leaves all job quantities unresolved when adapters supply no evidence', () => {
  const value = { ...status, release: null, progress: null, materials: null };
  const page = render({ ...value, state: 'unconnected', observed_at: null, valid_until: null });
  expect(page).toContain('dispatch is not connected');
  expect(page).toContain('Unresolved · no verified job movements');
  expect(page).not.toContain('Good still needed');
  expect(page).not.toContain('JOB-87');
  expect(render({ ...value, state: 'preparation_only' })).toContain('Preparation only');
  expect(render({ ...status, progress: null, materials: null })).toContain(
    'Current operation totals and replacement decisions are unverified',
  );
});

it('explains withheld corrections and labels scrap separately from returns', () => {
  const check = structuredClone(status);
  check.components[0].uom = '';
  check.release!.state = 'correction_review';
  check.progress = null;
  const [line] = check.materials!.lines;
  line.movements.push({
    ...line.movements[1],
    movement_id: 'SCRAP-7',
    kind: 'scrap',
    quantity: '2',
  });
  line.scrapped = '2';
  line.outstanding = '7';
  const page = render(check);
  expect(page).toContain('A correction is under review');
  expect(page).toContain('job unit EA');
  expect(page).not.toContain('Good still needed');
  expect(page).toContain('Retaining clip 16 10 6 Scrapped 2 1 7 Movements · 3');
});

it('shows Book and manual requests side by side only for the selected build and revision', () => {
  const reviewed = preparedIndividual().reviewed!;
  reviewed.packets[0].root.rev_level = 'R1';
  const html = renderToStaticMarkup(
    createElement(EarlierPacket, {
      reviewed,
      confirmed: true,
      build: {
        packet_number: 1,
        sales_order: 'SO1',
        unit_parts: ['ROOT'],
        lines: [
          {
            part_number: 'UTLN-TEST',
            revision: 'R1',
            match: 'same_revision',
            quantity: '2',
            occurrences: 1,
          },
        ],
      },
    }),
  );
  expect(html).toContain('Same build and revision');
  expect(html).toContain('2 · R1');
  expect(html).toContain('3 · R1');
});
