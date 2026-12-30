import type { PartMasterFields } from './generated/types.gen';

export const partFieldLabels: Record<keyof PartMasterFields, string> = {
  description: 'Description',
  unit: 'Stock unit',
  part_kind: 'pc/MRP class',
  part_type: 'Part type',
  location: 'Location',
};

export function partFieldValue(name: keyof PartMasterFields, value?: string | null) {
  if (name === 'part_kind') return value === 'A' ? 'Assembly' : value === 'P' ? 'Part' : '—';
  return value || '—';
}

export const partFieldNames = Object.keys(partFieldLabels) as (keyof PartMasterFields)[];

// A field changed by both parties starts with the new master value. The editor
// can deliberately re-enter the proposed value after reviewing the conflict.
export function onCurrentMaster(
  before: PartMasterFields,
  proposed: PartMasterFields,
  current: PartMasterFields,
): PartMasterFields {
  const merged = { ...current };
  for (const field of partFieldNames) {
    if ((current[field] ?? '') === (before[field] ?? '')) {
      Object.assign(merged, { [field]: proposed[field] });
    }
  }
  return merged;
}
