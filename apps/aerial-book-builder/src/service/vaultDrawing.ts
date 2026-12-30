import type { DrawingRelease } from './generated/types.gen';
import type { VaultDetail } from './vaultDetail';

export type VaultMatch = 'incomplete' | 'unlinked' | 'unknown' | 'different' | 'matches';

// A visible display name may occur more than once, even across system and custom
// properties. A property from a partial page never establishes a unique mapping.
function singleField(detail: VaultDetail, name: string) {
  const rows = detail.properties.filter(
    (row) => row.name.trim().toLowerCase() === name.toLowerCase(),
  );
  const row = rows[0];
  return rows.length === 1 && row.type === 'text' && row.status === 'value' ? row.value : undefined;
}

export function compareVaultDrawing(detail: VaultDetail, release: DrawingRelease): VaultMatch {
  if (
    detail.subject.kind !== 'file' ||
    detail.section !== 'properties' ||
    detail.more ||
    detail.coverage !== 'complete'
  )
    return 'incomplete';
  if (
    new Set(detail.properties.map((row) => row.id)).size !== detail.properties.length ||
    singleField(detail, 'Part Number') !== release.part_number ||
    singleField(detail, 'Drawing Number') !== release.drawing_number
  )
    return 'unlinked';
  if (!detail.subject.revision?.trim()) return 'unknown';
  return detail.subject.revision === release.drawing_revision ? 'matches' : 'different';
}
