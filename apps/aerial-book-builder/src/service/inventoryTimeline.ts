import Big from 'big.js';
import { record } from '../lib/remoteProtocol';
import { planningPartNumber } from './deliveryEvidence';
import type { Evidence } from './generated/types.gen';
import { demandSource, supplyEligibility, supplySource } from './purchasingEvidence';
import { businessDate } from './reportProtocol';

export function areaLabel(slot: string) {
  return slot === 'STORES'
    ? 'Stores'
    : slot === 'AREA2'
      ? 'Paint'
      : slot.replace(/^AREA(\d+)$/, 'Area $1');
}

const classifications = {
  AVAILABLE: 'Eligible',
  RESTRICTED: 'Restricted',
  EXCLUDED: 'Excluded',
  UNREVIEWED: 'Unreviewed',
} as const;
const coverageLabels = {
  stock: 'from stock',
  by_need: 'due by need',
  after_need: 'due after need',
  overdue: 'overdue',
  unknown_date: 'with timing unknown',
  short: 'short after planned supply',
};
type TimelineEvent = {
  id: string;
  date: string | null;
  title: string;
  label: string;
  quantity: number;
  coverage: string[];
  links: string[];
};

const amount = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);

/** Present the service's allocations. No first-in, first-out assumption or second netting pass. */
export function inventoryTimeline(partNumber: string, evidence: Evidence) {
  const part = planningPartNumber(partNumber);
  const areas: { slot: string; quantity: number; classification: string }[] = [];
  const events: TimelineEvent[] = [];
  const supplies = new Map<unknown, Evidence['supply'][number]>();
  const needs = new Map<unknown, TimelineEvent>();
  let physical = Big(0);
  let restricted = Big(0);
  for (const row of evidence.supply) {
    const id = row.supply_id;
    if (
      typeof id !== 'string' ||
      !id ||
      supplies.has(id) ||
      row.part_number !== part ||
      !amount(row.quantity)
    )
      return null;
    supplies.set(id, row);
    if (row.kind === 'inventory_area') {
      const slot = id.slice(`supply:area:${part}:`.length);
      if (
        id !== `supply:area:${part}:${slot}` ||
        !slot ||
        (row.area_slot != null && row.area_slot !== slot) ||
        typeof row.classification !== 'string' ||
        !Object.hasOwn(classifications, row.classification) ||
        row.eligible !== (row.classification === 'AVAILABLE')
      )
        return null;
      const classification = classifications[row.classification as keyof typeof classifications];
      if (row.eligible || row.classification === 'RESTRICTED')
        physical = physical.plus(row.quantity);
      if (row.classification === 'RESTRICTED') restricted = restricted.plus(row.quantity);
      areas.push({ slot, quantity: row.quantity, classification });
    } else if (
      row.kind === 'aggregate_on_order' ||
      (row.kind === 'purchase_line' && row.open_commitment)
    ) {
      events.push({
        id,
        date: businessDate(row.available_date) ? row.available_date : null,
        title: supplySource(row),
        label: row.kind === 'purchase_line' ? 'Expected' : 'Check balance',
        quantity: row.quantity,
        coverage: [supplyEligibility(row)],
        links: [],
      });
    }
  }
  for (const row of evidence.demands) {
    const id = row.demand_id;
    if (
      typeof id !== 'string' ||
      !id ||
      needs.has(id) ||
      row.part_number !== part ||
      !amount(row.quantity)
    )
      return null;
    const coverage: string[] = [];
    const amounts = row.coverage;
    if (record(amounts)) {
      for (const [bucket, label] of Object.entries(coverageLabels)) {
        const n = amounts[bucket];
        if (amount(n) && n > 0) coverage.push(`${n} ${label}`);
      }
    }
    const source = demandSource(row);
    const event: TimelineEvent = {
      id,
      date: businessDate(row.need_by_date) ? row.need_by_date : null,
      title: source.title,
      label: row.kind ? 'Planning need' : 'Required',
      quantity: row.quantity,
      coverage,
      links: source.route ? [source.route] : [],
    };
    events.push(event);
    needs.set(id, event);
  }
  for (const row of evidence.inventory_deficits) {
    const need = needs.get(row.demand_id);
    if (!need || row.part_number !== part || !amount(row.quantity)) return null;
    need.links.push(`Also restores ${row.quantity} of negative stock`);
  }
  for (const row of evidence.allocations) {
    const supply = supplies.get(row.supply_id);
    const need = needs.get(row.demand_id);
    if (!need || !supply || row.part_number !== part || !amount(row.quantity)) return null;
    if (supply.kind === 'purchase_line') {
      const due = businessDate(supply.available_date) ? supply.available_date : 'Date unknown';
      need.links.push(`${row.quantity} from ${supplySource(supply)} · ${due}`);
    }
  }
  events.sort((a, b) =>
    (a.date ?? '~') < (b.date ?? '~') ? -1 : (a.date ?? '~') > (b.date ?? '~') ? 1 : 0,
  );
  return { areas, events, physical: physical.toFixed(), restricted: restricted.toFixed() };
}
