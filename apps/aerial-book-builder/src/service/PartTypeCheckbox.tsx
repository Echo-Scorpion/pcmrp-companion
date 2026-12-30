import type { PartTypeSelection } from './partTypeSelection';

export function PartTypeCheckbox({
  part,
  selection,
  disabled = false,
  label = `Select ${part} for part type change`,
}: {
  part: string;
  selection: PartTypeSelection;
  disabled?: boolean;
  label?: string;
}) {
  return (
    <input
      type="checkbox"
      disabled={disabled}
      data-part-number={part}
      data-row-checkbox
      aria-label={label}
      title={label}
      className="h-4 w-4 shrink-0 cursor-pointer accent-sky"
      checked={selection.has(part)}
      onClick={(event) => event.stopPropagation()}
      onChange={(event) =>
        selection.check(
          event.currentTarget,
          event.nativeEvent instanceof MouseEvent && event.nativeEvent.shiftKey,
        )
      }
    />
  );
}
