import Big from 'big.js';
import { businessDate, readReportJob } from './reportProtocol';
import type { ReportExplanation, ReportTableRow, ReportWorkResponse } from './generated/types.gen';

const quantity = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= 512 && /^(0|[1-9]\d*)(\.\d+)?$/.test(value);

function check(value: unknown): asserts value {
  if (!value) throw new Error('The allocation breakdown does not match this Report.');
}

/** Verify the retained receipt and reconcile the split. Never allocate supply on this device. */
export function reportExplanation(
  reply: ReportWorkResponse,
  job: ReportWorkResponse,
  row: ReportTableRow,
  salesOrders: readonly string[],
): ReportExplanation | null {
  const { explanation, ...original } = reply;
  const read = readReportJob(original, job.context);
  check(
    read.job_id === job.job_id &&
      read.generation_id === job.generation_id &&
      read.business_date === job.business_date &&
      read.policy_revision === job.policy_revision &&
      read.state_revision === job.state_revision &&
      !!read.table &&
      read.table.table_id === job.table?.table_id,
  );
  if (explanation == null) return null;
  const {
    contributions,
    unassigned_required,
    unassigned_to_make,
    allocated_elsewhere,
    material_starts,
    materials,
  } = explanation;
  check(
    explanation.part_number === row.part_number &&
      quantity(unassigned_required) &&
      quantity(unassigned_to_make) &&
      quantity(allocated_elsewhere) &&
      Array.isArray(contributions),
  );
  let required = new Big(unassigned_required);
  let make = new Big(unassigned_to_make);
  const remaining = new Set(salesOrders);
  for (const item of contributions) {
    check(remaining.delete(item.sales_order) && quantity(item.required) && quantity(item.to_make));
    required = required.plus(item.required);
    make = make.plus(item.to_make);
  }
  check(required.eq(row.qty_required) && make.eq(row.net_needed) && Array.isArray(materials));
  if (!materials.length) {
    check(material_starts === null);
    return explanation;
  }
  check(quantity(material_starts) && !material_starts.includes('.') && make.gte(material_starts));
  const seen = new Set<string>();
  for (const part of materials) {
    check(
      typeof part.part_number === 'string' &&
        part.part_number.trim() &&
        !seen.has(part.part_number) &&
        quantity(part.required) &&
        quantity(part.on_hand) &&
        new Big(part.on_hand).lte(part.required) &&
        quantity(part.supports) &&
        !part.supports.includes('.') &&
        new Big(part.supports).gte(material_starts) &&
        make.gte(part.supports) &&
        typeof part.limiting === 'boolean' &&
        Array.isArray(part.receipts),
    );
    seen.add(part.part_number);
    for (const receipt of part.receipts) {
      check(
        typeof receipt.supply_id === 'string' &&
          receipt.supply_id.trim() &&
          quantity(receipt.quantity) &&
          (receipt.timing === 'undated'
            ? receipt.available_date === null
            : businessDate(receipt.available_date)) &&
          ['expected', 'undated', 'overdue', 'after_need', 'need_unknown'].includes(receipt.timing),
      );
    }
  }
  return explanation;
}
