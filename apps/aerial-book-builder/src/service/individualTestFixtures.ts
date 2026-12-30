import type {
  AssemblyResponse,
  IndividualBomNode,
  IndividualWorkResponse,
} from './generated/types.gen';
import { context, generated, tableJob } from './reportTestFixtures';

export { context, success } from './reportTestFixtures';
export const individualBasis = {
  expected_context: context,
  generation_id: 'a'.repeat(64),
  policy_revision: '1',
  business_date: '2026-11-05',
};
export function manualNode(): IndividualBomNode {
  return {
    part_number: 'UTLN-TEST',
    description: 'Weld assembly',
    model_no: '',
    rev_level: '',
    level: 0,
    qty_per: 1,
    qty_required: 1,
    on_hand: 100,
    effective_available: 100,
    part_assy: 'A',
    locate: '',
    uom: 'EA',
    item_number: '0000',
    refdesmemo: '',
    ticket_type: 'FAB',
    children: [],
    is_override: false,
    override_notes: '',
    force_work_order: false,
    comment: '',
  };
}
export function assemblyPage(): AssemblyResponse {
  return {
    contract: 'companion-v1',
    context,
    role: 'Operator',
    generation_id: individualBasis.generation_id,
    policy_revision: '1',
    cursor: '1',
    freshness: { last_load: null, is_stale: false, offline: false },
    result: {
      business_date: individualBasis.business_date,
      total: 1,
      items: [
        {
          partno: 'UTLN-TEST',
          descript: 'Weld assembly',
          part_assy: 'A',
          parttype: 'FAB',
          onhand: 100,
          area2qty: 0,
        },
      ],
    },
  };
}
export function bomJob(): IndividualWorkResponse {
  const { table: _table, ...base } = tableJob();
  return {
    ...base,
    reviewed: null,
    pdf: null,
    business_date: individualBasis.business_date,
    bom: {
      bom_id: base.job_id,
      unit_quantity: 1,
      root: manualNode(),
      planning: {
        snapshot_id: 'snapshot',
        as_of_date: individualBasis.business_date,
        policy_version: 'test',
        source_time: null,
      },
      source: { last_load: null, is_stale: false, offline: false },
    },
  };
}
export function preparedIndividual(): IndividualWorkResponse {
  return {
    ...bomJob(),
    job_id: '2'.repeat(32),
    operation: 'prepare',
    bom: null,
    reviewed: {
      preparation_id: '2'.repeat(32),
      source: { last_load: null, is_stale: false, offline: false },
      warning_ids: [],
      missing_drawings: [],
      drawing_problems: [],
      planning: {
        snapshot_id: 'snapshot',
        as_of_date: individualBasis.business_date,
        policy_version: 'test',
        source_time: null,
      },
      skipped: [],
      packets: [
        {
          part_number: 'UTLN-TEST',
          qty: 3,
          root: { ...manualNode(), qty_required: 3 },
          drawing_exclusion: null,
          drawings: [{ sha256: 'd'.repeat(64), byte_length: 20, page_count: 1 }],
        },
      ],
    },
  };
}
export function generatedIndividual(): IndividualWorkResponse {
  const original = {
    ...generated().pdf!.artifact,
    page_count: 2,
    page_sizes: [
      [612, 792],
      [612, 792],
    ] as [number, number][],
  };
  return {
    ...bomJob(),
    job_id: '3'.repeat(32),
    operation: 'generate',
    bom: null,
    pdf: {
      preparation_id: '2'.repeat(32),
      source: { last_load: null, is_stale: false, offline: false },
      artifact: original,
      packets: [
        {
          part_number: 'UTLN-TEST',
          qty: 3,
          has_drawing: true,
          artifact: { ...original, artifact_id: '5'.repeat(32) },
        },
      ],
      skipped: [],
    },
  };
}
