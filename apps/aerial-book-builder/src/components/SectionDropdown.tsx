import { useState, useRef, useEffect, useCallback } from 'react';
import { ChevronDown } from 'lucide-react';

interface SectionItem {
  key: string;
  label: string;
  color?: string;
}

interface SectionDropdownProps {
  label: string;
  items: SectionItem[];
  checked: Record<string, boolean>;
  onChange: (key: string, value: boolean) => void;
}

export function SectionDropdown({ label, items, checked, onChange }: SectionDropdownProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [focusedIndex, setFocusedIndex] = useState(-1);
  const ref = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<(HTMLLabelElement | null)[]>([]);

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  // Focus the item when focusedIndex changes
  useEffect(() => {
    if (isOpen && focusedIndex >= 0 && focusedIndex < items.length) {
      itemRefs.current[focusedIndex]?.focus();
    }
  }, [focusedIndex, isOpen, items.length]);

  // Reset focus index when closing
  useEffect(() => {
    if (!isOpen) {
      queueMicrotask(() => setFocusedIndex(-1));
    }
  }, [isOpen]);

  const handleButtonKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      switch (e.key) {
        case 'Escape':
          setIsOpen(false);
          break;
        case 'ArrowDown':
          e.preventDefault();
          if (!isOpen) {
            setIsOpen(true);
            setFocusedIndex(0);
          } else {
            setFocusedIndex(0);
          }
          break;
        case 'ArrowUp':
          e.preventDefault();
          if (!isOpen) {
            setIsOpen(true);
            setFocusedIndex(items.length - 1);
          } else {
            setFocusedIndex(items.length - 1);
          }
          break;
      }
    },
    [isOpen, items.length],
  );

  const handleItemKeyDown = useCallback(
    (e: React.KeyboardEvent, index: number) => {
      switch (e.key) {
        case 'Escape':
          e.preventDefault();
          setIsOpen(false);
          // Return focus to the trigger button
          ref.current?.querySelector('button')?.focus();
          break;
        case 'ArrowDown':
          e.preventDefault();
          setFocusedIndex(index < items.length - 1 ? index + 1 : 0);
          break;
        case 'ArrowUp':
          e.preventDefault();
          setFocusedIndex(index > 0 ? index - 1 : items.length - 1);
          break;
        case 'Enter':
        case ' ':
          e.preventDefault();
          onChange(items[index].key, !checked[items[index].key]);
          break;
      }
    },
    [items, checked, onChange],
  );

  const checkedCount = items.filter((i) => checked[i.key]).length;

  return (
    <div className="relative" ref={ref} role="group" aria-label={label}>
      <button
        onClick={() => setIsOpen((o) => !o)}
        onKeyDown={handleButtonKeyDown}
        className="flex items-center gap-1.5 rounded-lg border border-surface-3 bg-surface-2 px-3 py-1.5 text-sm text-steel hover:text-lift hover:border-surface-4 cursor-pointer"
        aria-label={`${label} selection`}
        aria-expanded={isOpen}
        aria-haspopup="listbox"
      >
        {label} ({checkedCount}/{items.length})
        <ChevronDown size={14} className={`transition-transform ${isOpen ? 'rotate-180' : ''}`} />
      </button>

      {isOpen && (
        <div
          className="absolute z-40 mt-1 w-56 rounded-lg border border-surface-3 bg-surface-2 shadow-lg py-1"
          role="listbox"
          aria-multiselectable="true"
          aria-label={label}
        >
          {items.map((item, index) => (
            <label
              key={item.key}
              ref={(el) => {
                itemRefs.current[index] = el;
              }}
              tabIndex={-1}
              onKeyDown={(e) => handleItemKeyDown(e, index)}
              className={`flex items-center gap-2 px-3 py-1.5 text-sm text-steel hover:bg-surface-3 cursor-pointer outline-none ${
                focusedIndex === index ? 'bg-surface-3' : ''
              }`}
              role="option"
              aria-selected={checked[item.key] ?? false}
            >
              <input
                type="checkbox"
                checked={checked[item.key] ?? false}
                onChange={(e) => onChange(item.key, e.target.checked)}
                className="accent-sky"
                tabIndex={-1}
              />
              {item.color && (
                <span
                  className="h-2.5 w-2.5 rounded-full flex-shrink-0"
                  style={{ backgroundColor: item.color }}
                />
              )}
              {item.label}
            </label>
          ))}
        </div>
      )}
    </div>
  );
}
