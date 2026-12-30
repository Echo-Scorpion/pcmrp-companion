import { useContext } from 'react';
import { PartTypePaletteContext } from './partTypePalette';

export function EngineeringPartTypeSelect({
  value,
  onChange,
  disabled,
  allowAutomatic = true,
}: {
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
  allowAutomatic?: boolean;
}) {
  const types = useContext(PartTypePaletteContext);
  return (
    <label>
      Part type
      <select
        value={value}
        disabled={disabled || !types}
        onChange={(e) => onChange(e.target.value)}
      >
        <option value="" disabled={!allowAutomatic}>
          Automatic
        </option>
        {value && !types?.some((t) => t.name === value) && <option value={value}>{value}</option>}
        {types?.map((t) => (
          <option key={t.name} value={t.name}>
            {t.name}
          </option>
        ))}
      </select>
    </label>
  );
}
