import { useRef } from 'react';

export function usePickerSelection(
  selected: string[],
  onSelect: (values: string[], generation: string) => void,
) {
  const anchor = useRef<{ page: object; value: string } | null>(null);

  return (page: object, generation: string, visible: string[], value: string, shift = false) => {
    const previous = anchor.current;
    const start = shift && previous?.page === page ? visible.indexOf(previous.value) : -1;
    const end = visible.indexOf(value);
    if (start < 0 || end < 0) {
      anchor.current = { page, value };
      onSelect(
        selected.includes(value) ? selected.filter((id) => id !== value) : [...selected, value],
        generation,
      );
      return;
    }

    // Extend the last ordinary click's checked or unchecked state across the visible list.
    const next = new Set(selected);
    const checking = next.has(visible[start]);
    for (const id of visible.slice(Math.min(start, end), Math.max(start, end) + 1)) {
      if (checking) next.add(id);
      else next.delete(id);
    }
    if (next.size !== selected.length) onSelect([...next], generation);
  };
}
