import type { Page } from '@playwright/test';
import type {
  LeadDecision,
  LeadGroup,
  LeadObservation,
  LeadQuery,
  LeadReceipt,
  LeadReport,
  LeadReview,
  LeadSourceReport,
} from '../../src/service/generated/types.gen';

type Reply = { status: number; data: unknown };
declare global {
  interface Window {
    __timingService?: (path: string, raw: string, commandId?: string) => Promise<Reply>;
  }
}

// One practice supplier, three completed orders and one return. The full-usable
// times 6, 9 and 10 with weights 1, 2 and 3 give 54 / 6 = 9 calendar days.
const supplier = { supplier_id: 'V7', part_number: 'FAB-001', unit: 'EA' };
const purchase: LeadGroup = {
  basis: { ...supplier, kind: 'buy', revision: null, site: 'North dock', lot: 'Over 1 to 10' },
  supplier_name: 'North Supply',
  latest: null,
  evidence: '1'.repeat(64),
  estimate: {
    days: 9,
    samples: 3,
    excluded: 1,
    overdue: 0,
    scored: 3,
    on_time: 2,
    minimum: 6,
    maximum: 10,
    mean: 25 / 3,
    median: 9,
    raw_weighted: 9,
    weighted: 9,
    oldest: '2026-01-07',
    newest: '2026-03-11',
  },
};

const quantities = {
  quantity: '10',
  purchase_quantity: '2',
  purchase_unit: 'BX',
  units_per_purchase: '5',
  arrived: '10',
  usable: '10',
  held: '0',
  corrected: '0',
  returned: '0',
  short: '0',
  outstanding: '0',
};
function direct(
  reference: string,
  start: string,
  finish: string,
  promised: string,
  days: number,
  weight: number,
): LeadObservation {
  return {
    ...quantities,
    reference,
    source: 'order',
    opened: start,
    approved: start,
    start,
    requested: promised,
    promised,
    first_promised: promised,
    first_arrival: finish,
    full_arrival: finish,
    first_available: finish,
    full_usable: finish,
    first_days: days,
    first_arrival_days: days,
    arrival_days: days,
    opened_to_receipt_days: days,
    full_days: days,
    clearance_days: 0,
    used_days: days,
    weight,
    on_time: finish <= promised,
    first_on_time: finish <= promised,
  };
}

const orders: LeadObservation[] = [
  {
    ...quantities,
    source: 'order',
    reference: '000732',
    opened: '2026-03-12',
    approved: '2026-03-12',
    start: '2026-03-12',
    requested: '2026-03-20',
    first_arrival: '2026-03-18',
    full_arrival: '2026-03-18',
    first_available: '2026-03-18',
    first_days: 6,
    first_arrival_days: 6,
    arrival_days: 6,
    opened_to_receipt_days: 6,
    usable: '8',
    short: '2',
    returned: '2',
    exclusions: ['returned'],
  },
  {
    ...quantities,
    source: 'release',
    reference: '000731',
    agreement_id: '23',
    opened: '2026-02-20',
    approved: '2026-03-01',
    start: '2026-03-01',
    requested: '2026-03-06',
    first_arrival: '2026-03-05',
    full_arrival: '2026-03-09',
    first_available: '2026-03-05',
    full_usable: '2026-03-11',
    first_arrival_days: 4,
    first_days: 4,
    arrival_days: 8,
    opened_to_receipt_days: 17,
    full_days: 10,
    clearance_days: 2,
    weight: 3,
    used_days: 10,
    first_promised: '2026-03-07',
    promised: '2026-03-09',
    first_on_time: false,
    on_time: true,
  },
  direct('000730', '2026-02-01', '2026-02-10', '2026-02-08', 9, 2),
  direct('000729', '2026-01-01', '2026-01-07', '2026-01-07', 6, 1),
];

function build(open: boolean) {
  const group: LeadGroup = {
    basis: {
      part_number: open ? 'FAB-003' : 'FAB-002',
      kind: 'make',
      supplier_id: null,
      site: null,
      unit: 'EA',
      revision: 'B',
      lot: 'Over 10 to 100',
    },
    supplier_name: null,
    latest: null,
    evidence: (open ? '3' : '2').repeat(64),
    estimate: open
      ? { samples: 0, excluded: 1, overdue: 1, scored: 0, on_time: 0 }
      : {
          days: 2,
          samples: 1,
          excluded: 0,
          overdue: 0,
          scored: 1,
          on_time: 1,
          oldest: '2026-04-03',
          newest: '2026-04-03',
          minimum: 2,
          maximum: 2,
          mean: 2,
          median: 2,
          weighted: 2,
          raw_weighted: 2,
        },
  };
  const row: LeadObservation = {
    source: 'job',
    reference: open ? 'JOB-22' : 'JOB-21',
    quantity: '12',
    start: '2026-04-01',
    requested: '2026-04-04',
    released_at: '2026-04-01T14:00:00Z',
    ...(open
      ? { overdue: true, exclusions: ['open' as const] }
      : {
          completed_at: '2026-04-03T20:00:00Z',
          full_usable: '2026-04-03',
          full_days: 2,
          elapsed_hours: 54,
          active_hours: 1,
          labor_hours: 2,
          on_time: true,
          weight: 1,
          used_days: 2,
        }),
  };
  return { group, observations: [row] };
}

const sources = [{ group: purchase, observations: orders }, build(false), build(true)];
const as_of = '2026-10-08';

export function timingFixture() {
  const reviews: LeadDecision[] = [];
  const commands = new Map<string, Reply>();
  return (path: string, raw: string, commandId?: string): Reply => {
    const input = JSON.parse(raw) as LeadQuery | LeadReview;
    const common = { contract: 'companion-v1', context: input.expected_context } as const;
    const latest = reviews[0] ?? null;
    if (path === '/lead-times/review' && 'action' in input && commandId) {
      const prior = commands.get(commandId);
      if (prior) return prior;
      if (
        input.basis.part_number !== purchase.basis.part_number ||
        input.expected_evidence !== purchase.evidence ||
        input.expected_revision !== (latest?.revision ?? '0') ||
        !input.reason.trim() ||
        (input.action === 'withdraw' && latest?.action !== 'publish')
      )
        return { status: 409, data: { error: 'stale_lead' } };
      const decision: LeadDecision = {
        basis: purchase.basis,
        estimate: purchase.estimate,
        evidence: purchase.evidence,
        days: input.action === 'publish' ? 9 : null,
        action: input.action,
        revision: String(reviews.length + 1),
        reason: input.reason,
        reviewer: 'A. Supervisor',
        changed_at: input.action === 'publish' ? '2026-10-08T14:00:00Z' : '2026-10-08T14:15:00Z',
      };
      reviews.unshift(decision);
      const result = { status: 200, data: { ...common, decision } satisfies LeadReceipt };
      commands.set(commandId, result);
      return result;
    }
    if (path === '/lead-times/query' && 'kind' in input) {
      const { kind, basis, search = '', offset = 0, limit = 30 } = input;
      const matches = sources.filter(
        ({ group, observations }) =>
          group.basis.kind === kind &&
          (basis
            ? group.basis.part_number === basis.part_number
            : [
                group.basis.part_number,
                group.supplier_name,
                group.basis.supplier_id,
                group.basis.revision,
                ...observations.map((row) => row.reference),
              ]
                .join(' ')
                .toLowerCase()
                .includes(search.toLowerCase())),
      );
      const data: LeadReport = {
        ...common,
        kind,
        available: true,
        as_of,
        total: matches.length,
        groups: (basis ? matches : matches.slice(offset, offset + limit)).map(({ group }) =>
          kind === 'buy' ? { ...group, latest } : group,
        ),
        observations: basis ? (matches[0]?.observations.slice(offset, offset + limit) ?? []) : [],
        reviews: basis && kind === 'buy' ? reviews.slice(0, 10) : [],
      };
      return { status: 200, data };
    }
    if (path === '/lead-times/history') {
      const data: LeadSourceReport = {
        ...common,
        as_of,
        total: 1,
        captured: true,
        generation_id: 'a'.repeat(64),
        lines: [
          {
            ...supplier,
            supplier_name: purchase.supplier_name,
            po_number: '000730',
            item_number: '01',
            order_date: '2026-02-01',
            due_date: '2026-02-08',
            last_receipt: '2026-02-10',
            ordered: '2',
            received: '2',
            rejected: '0',
            unit: 'BX',
            stock_unit: 'EA',
            outcome: 'late',
            elapsed_days: 9,
            exclusion: 'unproven',
          },
        ],
      };
      return { status: 200, data };
    }
    throw new Error('Unexpected Lead Times practice request');
  };
}

export async function registerTimingFixture(page: Page) {
  await page.exposeFunction('__timingService', timingFixture());
}
