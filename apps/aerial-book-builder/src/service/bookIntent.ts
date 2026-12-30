import { isContext, record } from '../lib/remoteProtocol';
import { documentIdentity } from './documentOriginal';
import type { GenerateBookBody, PrepareBookBody } from './generated/types.gen';

export type BookIntent =
  | ({ kind: 'prepare' } & PrepareBookBody)
  | ({ kind: 'generate' } & GenerateBookBody);

export function validBookIntent(value: unknown): value is BookIntent {
  if (!record(value) || !isContext(value.expected_context)) return false;
  if (value.kind === 'prepare') {
    return (
      typeof value.generation_id === 'string' &&
      /^[a-f0-9]{64}$/.test(value.generation_id) &&
      typeof value.policy_revision === 'string' &&
      /^\d+$/.test(value.policy_revision) &&
      typeof value.business_date === 'string' &&
      record(value.sections) &&
      [value.aerials, value.sales_order, value.forced_work_order_part_numbers].every(
        (list) =>
          list == null || (Array.isArray(list) && list.every((id) => typeof id === 'string')),
      ) &&
      [value.aerials, value.sales_order].filter((list) => Array.isArray(list) && list.length)
        .length === 1
    );
  }
  return (
    value.kind === 'generate' &&
    typeof value.preparation_id === 'string' &&
    documentIdentity.test(value.preparation_id) &&
    ['pdf', 'print'].includes(String(value.delivery_mode)) &&
    Array.isArray(value.accepted_warning_ids) &&
    value.accepted_warning_ids.every(
      (id) => typeof id === 'string' && id.startsWith(`${value.preparation_id}:`),
    )
  );
}
