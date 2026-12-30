import { useContext, type CSSProperties } from 'react';
import { ChevronDown, LoaderCircle } from 'lucide-react';
import { AssignmentContext, PartTypePaletteContext } from './partTypePalette';
import './partTypeBadge.css';

export type PartTypeColors = readonly { name: string; color?: string | null }[];

const productionColors: Record<string, string> = {
  WELD: '#ED1C23',
  FAB: '#17AEEB',
  ASSEMBLY: '#22C55E',
  SUB_ASSEMBLY: '#F59E0B',
  PURCHASED: '#9CA3AF',
  RAW_MATERIAL: '#F97316',
  SHIPOUT: '#8B5CF6',
};

export function PartTypeAssignmentBadge({
  partNumber,
  typeName,
  partTypes,
  onEdit,
  disabled,
}: {
  partNumber: string;
  typeName?: string | null;
  partTypes?: PartTypeColors;
  onEdit?: () => void;
  disabled?: boolean;
}) {
  const assignment = useContext(AssignmentContext);
  const change = onEdit && assignment?.get(partNumber.trim().toUpperCase());
  const shown = change ? (change.name ?? 'pc/MRP') : typeName;
  const saving = change?.saving;
  const description = saving
    ? change.name
      ? `Saving ${change.name}`
      : 'Restoring the pc/MRP classification'
    : `Current part type: ${shown || 'Unspecified'}`;
  const badge = <PartTypeBadge typeName={shown} partTypes={partTypes} />;
  if (!onEdit) return badge;
  return (
    <button
      type="button"
      className="part-type-assignment"
      aria-label={`Change type for ${partNumber}`}
      aria-description={description}
      aria-busy={saving || undefined}
      title={saving ? description : `Change type for ${partNumber}`}
      disabled={disabled || saving}
      onClick={onEdit}
    >
      {badge}
      {saving ? (
        <LoaderCircle className="motion-safe:animate-spin" size={13} aria-hidden="true" />
      ) : (
        <ChevronDown size={13} aria-hidden="true" />
      )}
    </button>
  );
}

export default function PartTypeBadge({
  typeName,
  partTypes,
  color,
}: {
  typeName?: string | null;
  partTypes?: PartTypeColors;
  color?: string | null;
}) {
  const label = typeName?.trim();
  const key = label?.toUpperCase() ?? '';
  const palette = useContext(PartTypePaletteContext);
  const registryColor = (partTypes ?? palette)?.find(
    (type) => type.name.trim().toUpperCase() === key,
  )?.color;
  const ink = [color, registryColor, productionColors[key.replaceAll(' ', '_')]].find(
    (value) => typeof value === 'string' && /^#[a-f\d]{6}$/i.test(value),
  );

  return (
    <span
      className="service-part-type"
      title={label || 'Unspecified'}
      data-part-type={key}
      style={ink ? ({ '--part-type-color': ink } as CSSProperties) : undefined}
    >
      {label || 'Unspecified'}
    </span>
  );
}
