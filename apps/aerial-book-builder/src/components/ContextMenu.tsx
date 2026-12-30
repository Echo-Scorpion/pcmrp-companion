import { useEffect, useRef, useCallback, useState } from 'react';
import type { LucideIcon } from 'lucide-react';

export interface ContextMenuItem {
  label: string;
  icon?: LucideIcon;
  onClick: () => void;
  disabled?: boolean;
}

interface ContextMenuProps {
  x: number;
  y: number;
  items: ContextMenuItem[];
  onClose: () => void;
}

export function ContextMenu({ x, y, items, onClose }: ContextMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const [focusedIndex, setFocusedIndex] = useState(() => {
    const firstEnabled = items.findIndex((item) => !item.disabled);
    return firstEnabled >= 0 ? firstEnabled : 0;
  });

  // Close on click outside
  const handleClickOutside = useCallback(
    (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    },
    [onClose],
  );

  useEffect(() => {
    document.addEventListener('mousedown', handleClickOutside);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [handleClickOutside]);

  // Focus the item when focusedIndex changes (and on mount)
  useEffect(() => {
    itemRefs.current[focusedIndex]?.focus();
  }, [focusedIndex]);

  // Keyboard navigation within the menu
  const handleMenuKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      switch (e.key) {
        case 'Escape':
          e.preventDefault();
          e.stopPropagation();
          onClose();
          break;
        case 'ArrowDown': {
          e.preventDefault();
          let next = focusedIndex;
          do {
            next = next < items.length - 1 ? next + 1 : 0;
          } while (items[next]?.disabled && next !== focusedIndex);
          setFocusedIndex(next);
          break;
        }
        case 'ArrowUp': {
          e.preventDefault();
          let next = focusedIndex;
          do {
            next = next > 0 ? next - 1 : items.length - 1;
          } while (items[next]?.disabled && next !== focusedIndex);
          setFocusedIndex(next);
          break;
        }
        case 'Home':
          e.preventDefault();
          setFocusedIndex(items.findIndex((i) => !i.disabled));
          break;
        case 'End':
          e.preventDefault();
          for (let i = items.length - 1; i >= 0; i--) {
            if (!items[i].disabled) {
              setFocusedIndex(i);
              break;
            }
          }
          break;
        case 'Tab':
          // Trap focus within menu
          e.preventDefault();
          if (e.shiftKey) {
            let next = focusedIndex;
            do {
              next = next > 0 ? next - 1 : items.length - 1;
            } while (items[next]?.disabled && next !== focusedIndex);
            setFocusedIndex(next);
          } else {
            let next = focusedIndex;
            do {
              next = next < items.length - 1 ? next + 1 : 0;
            } while (items[next]?.disabled && next !== focusedIndex);
            setFocusedIndex(next);
          }
          break;
      }
    },
    [focusedIndex, items, onClose],
  );

  // Adjust position to keep menu within viewport
  useEffect(() => {
    if (!menuRef.current) return;
    const rect = menuRef.current.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    if (rect.right > vw) {
      menuRef.current.style.left = `${x - rect.width}px`;
    }
    if (rect.bottom > vh) {
      menuRef.current.style.top = `${y - rect.height}px`;
    }
  }, [x, y]);

  return (
    <div
      ref={menuRef}
      role="menu"
      aria-label="Context menu"
      className="fixed z-50 bg-surface-2 border border-surface-3 rounded-lg shadow-lg py-1 min-w-[180px]"
      style={{ left: x, top: y }}
      onKeyDown={handleMenuKeyDown}
    >
      {items.map((item, idx) => {
        const Icon = item.icon;
        return (
          <button
            key={item.label}
            ref={(el) => {
              itemRefs.current[idx] = el;
            }}
            role="menuitem"
            tabIndex={focusedIndex === idx ? 0 : -1}
            onClick={() => {
              if (!item.disabled) {
                item.onClick();
                onClose();
              }
            }}
            disabled={item.disabled}
            className={`flex items-center gap-2 w-full px-3 py-2 text-sm text-left transition-colors outline-none
                       ${
                         item.disabled
                           ? 'text-off cursor-not-allowed'
                           : 'text-lift hover:bg-surface-3 focus:bg-surface-3 cursor-pointer'
                       }`}
          >
            {Icon && <Icon size={14} className={item.disabled ? 'text-off' : 'text-steel'} />}
            {item.label}
          </button>
        );
      })}
    </div>
  );
}
