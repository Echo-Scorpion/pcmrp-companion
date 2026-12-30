import type { BookComponentPage, BookWorkResponse } from './generated/types.gen';
import { context, tableJob } from './reportTestFixtures';

export function bookPage(): BookComponentPage {
  return {
    selection: {
      sales_order: ['SO1'],
      aerials: [],
      forced_work_order_part_numbers: [],
      sections: {},
    },
    first_unit: 'UTLN-TEST',
    unit_parts: ['UTLN-TEST'],
    sales_order: 'SO1',
    rows: [],
    total: 0,
    packet_count: 2,
    unit_count: 1,
    component_count: 0,
    work_order_count: 0,
    shortage_count: 0,
    comment_count: 0,
  };
}

export function bookJob(): BookWorkResponse {
  const source = tableJob();
  const planning = source.table!.planning;
  return {
    contract: 'companion-v1',
    context,
    generation_id: source.generation_id,
    policy_revision: '3',
    business_date: source.business_date,
    job_id: 'b'.repeat(32),
    state_revision: '3',
    operation: 'prepare',
    state: 'completed',
    error: null,
    delivery: null,
    reviewed: {
      preparation_id: 'b'.repeat(32),
      root_parts: ['UTLN-TEST'],
      planning,
      source: planning.freshness,
      missing_drawings: [],
      drawing_problems: [],
      warning_ids: [],
      components: bookPage(),
    },
  };
}
