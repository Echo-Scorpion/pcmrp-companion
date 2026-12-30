import type { ReportIntent } from './reportProtocol';
import type {
  InventoryResponse,
  ReportPreparationResponse,
  ReportWorkResponse,
} from './generated/types.gen';

export const context = {
  instance_id: '11111111-1111-4111-8111-111111111111',
  actor_sid: 'S-1-5-21-1-2-3-1001',
};
export const tableIntent: Extract<ReportIntent, { kind: 'table' }> = {
  kind: 'table',
  expected_context: context,
  generation_id: 'a'.repeat(64),
  policy_revision: '1',
  business_date: '2026-11-04',
  sales_order: ['SO1'],
  aerials: [],
  unit_types: [],
};
export function tableJob(): ReportWorkResponse {
  return {
    contract: 'companion-v1',
    context,
    job_id: '1'.repeat(32),
    operation: 'table',
    generation_id: 'a'.repeat(64),
    policy_revision: '1',
    business_date: '2026-11-04',
    state: 'completed',
    state_revision: '3',
    error: null,
    table: {
      table_id: 'b'.repeat(64),
      aerial_parts: ['ROOT'],
      planning: {
        mode: 'canonical',
        authoritative_path: 'canonical',
        writes_permitted: false,
        snapshot_id: 'snapshot',
        as_of_date: '2026-11-04',
        policy_version: 'test',
        freshness: { last_load: null, is_stale: false, offline: false },
      },
      items: [
        {
          part_number: 'COMP',
          description: 'Part',
          ticket_type: 'Fab',
          qty_required: 3,
          on_hand: -1,
          net_needed: 4,
          lead_days: 2.5,
          lead_source: 'override',
        },
      ],
    },
    reviewed: null,
    pdf: null,
  };
}

export function inventoryBasis(): InventoryResponse {
  return {
    contract: 'companion-v1',
    context,
    role: 'Operator',
    generation_id: 'a'.repeat(64),
    policy_revision: '1',
    cursor: '1',
    freshness: { last_load: null, is_stale: false, offline: false },
    result: {
      total: 0,
      items: [],
      planning: {
        mode: 'canonical',
        authoritative_path: 'canonical',
        writes_permitted: false,
        snapshot_id: 'snapshot',
        policy_version: 'test',
        as_of_date: '2026-11-04',
      },
      aggregates: {
        onhand: 0,
        onorder: 0,
        avail: 0,
        area2qty: 0,
        system_demand: 0,
        allocated_supply: 0,
        open_purchase_supply: 0,
        to_make: 0,
      },
    },
  };
}
export function prepared(warning = false): ReportPreparationResponse {
  const { job_id: _job, operation: _operation, table: _table, pdf: _pdf, ...base } = tableJob();
  const id = '2'.repeat(32);
  return {
    ...base,
    preparation_id: id,
    error: null,
    reviewed: {
      preparation_id: id,
      source: { last_load: null, is_stale: warning, offline: false },
      warning_ids: warning ? [`${id}:source`] : [],
      missing_drawings: [],
      drawing_problems: [],
    },
  };
}
export function generated(): ReportWorkResponse {
  return {
    ...tableJob(),
    operation: 'generate',
    job_id: '3'.repeat(32),
    table: null,
    pdf: {
      preparation_id: '2'.repeat(32),
      source: { last_load: null, is_stale: false, offline: false },
      artifact: {
        version: 1,
        artifact_id: '4'.repeat(32),
        byte_length: 123,
        sha256: 'c'.repeat(64),
        page_count: 1,
        page_sizes: [[612, 792]],
      },
    },
  };
}
export function success<T>(data: T) {
  return {
    data,
    error: undefined,
    request: new Request('https://fixture.invalid'),
    response: new Response('', { status: 200 }),
  };
}
